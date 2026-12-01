import { DomainError, redact, type Clock } from '@cva/shared';
import type { CallContext, Contact, Faq, Lead, LeadIntake, NotificationTemplate } from './model.js';
import type { MessagingPort, TenantResolver, UnitOfWork } from './ports.js';
import { screenCollab, type ScreeningInput, type ScreeningResult } from './screening.js';

const E164 = /^\+[1-9]\d{6,14}$/;

export class ContactService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly resolver: TenantResolver,
    private readonly clock: Clock,
  ) {}

  /** Entry point for a call. A withheld or malformed caller number gives an anonymous contact. */
  async beginCall(input: {
    dialedE164: string;
    callerE164: string | null;
    livekitRoom: string;
  }): Promise<CallContext> {
    const number = await this.resolver.byDialedNumber(input.dialedE164);
    if (!number) throw new DomainError('not_found', 'dialed number is not configured');
    const { tenantId, phoneNumberId } = number;
    const phone = input.callerE164 && E164.test(input.callerE164) ? input.callerE164 : null;
    return this.uow.withTenant(tenantId, async (repos) => {
      const contact = phone
        ? await repos.contacts.findOrCreateByPhone(phone)
        : await repos.contacts.createAnonymous();
      const call = await repos.calls.start({
        phoneNumberId,
        livekitRoom: input.livekitRoom,
        contactId: contact.id,
        at: this.clock.now(),
      });
      return { tenantId, callId: call.id };
    });
  }

  /** Caller ID can be spoofed, so this reveals nothing that was stored earlier. */
  async lookupCaller(ctx: CallContext): Promise<{ known: boolean; kind: Contact['kind'] } | null> {
    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      const call = await repos.calls.get(ctx.callId);
      const contact = call?.contactId ? await repos.contacts.get(call.contactId) : null;
      return contact?.phoneE164 ? { known: contact.kind !== 'unknown', kind: contact.kind } : null;
    });
  }

  async callExists(ctx: CallContext): Promise<boolean> {
    return this.uow.withTenant(
      ctx.tenantId,
      async (repos) => (await repos.calls.get(ctx.callId)) !== null,
    );
  }

  async recordWhatsappConsent(ctx: CallContext): Promise<void> {
    await this.uow.withTenant(ctx.tenantId, async (repos) => {
      const call = await repos.calls.get(ctx.callId);
      if (!call?.contactId) throw new DomainError('not_found', 'call has no contact');
      await repos.contacts.recordConsent(call.contactId, this.clock.now());
    });
  }
}

export class LeadService {
  constructor(private readonly uow: UnitOfWork) {}

  async screen(ctx: CallContext, input: ScreeningInput): Promise<ScreeningResult> {
    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      const rule = await repos.rules.collab();
      if (!rule) throw new DomainError('not_configured', 'collaboration rules are not configured');
      return screenCollab(rule, input);
    });
  }

  /** Saved for every outcome. The decision is always recomputed here, never accepted from outside. */
  async save(ctx: CallContext, intake: LeadIntake): Promise<Lead> {
    if (!intake.brand.trim()) throw new DomainError('invalid_input', 'brand is required');
    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      const rule = await repos.rules.collab();
      if (!rule) throw new DomainError('not_configured', 'collaboration rules are not configured');
      const call = await repos.calls.lock(ctx.callId);
      if (!call?.contactId) throw new DomainError('not_found', 'call has no contact');
      return repos.leads.upsert(
        ctx.callId,
        call.contactId,
        intake,
        screenCollab(rule, intake).decision,
      );
    });
  }
}

export class CallbackService {
  constructor(private readonly uow: UnitOfWork) {}

  async request(
    ctx: CallContext,
    input: { reason: string; summary: string },
  ): Promise<{ callbackId: string }> {
    return this.uow.withTenant(ctx.tenantId, async (repos) => {
      const call = await repos.calls.get(ctx.callId);
      if (!call?.contactId) throw new DomainError('not_found', 'call has no contact');
      return {
        callbackId: await repos.callbacks.upsert(
          ctx.callId,
          call.contactId,
          input.reason,
          input.summary,
        ),
      };
    });
  }
}

export class FaqService {
  constructor(private readonly uow: UnitOfWork) {}

  /** Best matches by shared words. Returns nothing rather than a weak guess. */
  async search(ctx: CallContext, query: string): Promise<Faq[]> {
    const words = wordsOf(query);
    const faqs = await this.uow.withTenant(ctx.tenantId, (repos) => repos.faqs.active());
    return faqs
      .map((faq) => ({ faq, score: [...wordsOf(faq.question)].filter((w) => words.has(w)).length }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ faq }) => faq);
  }
}

const COMMON = new Set(
  'the and you your are can what when where how for with does have this that our will kya hai aap'.split(
    ' ',
  ),
);
const wordsOf = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{M}\p{Nd}]{3,}/gu) ?? []).filter((w) => !COMMON.has(w)),
  );

export class AuditService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly clock: Clock,
  ) {}

  async record(
    tenantId: string,
    event: {
      callId: string | null;
      actor: 'agent' | 'system' | 'user';
      action: string;
      input: unknown;
      result: string;
    },
  ): Promise<void> {
    await this.uow.withTenant(tenantId, (repos) =>
      repos.audit.append({ ...event, input: redact(event.input) ?? null, at: this.clock.now() }),
    );
  }
}

export type QueueResult =
  { queued: true; notificationId: string } | { queued: false; reason: 'no_phone' | 'no_consent' };

export class NotificationService {
  static readonly MAX_ATTEMPTS = 5;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly messaging: MessagingPort,
    private readonly clock: Clock,
  ) {}

  /** The recipient is always this call's contact. One message per template and call. */
  async queue(
    ctx: CallContext,
    template: NotificationTemplate,
    payload: Record<string, string> = {},
  ): Promise<QueueResult> {
    return this.uow.withTenant(ctx.tenantId, async (repos): Promise<QueueResult> => {
      const call = await repos.calls.get(ctx.callId);
      const contact = call?.contactId ? await repos.contacts.get(call.contactId) : null;
      if (!contact?.phoneE164) return { queued: false, reason: 'no_phone' };
      if (!contact.whatsappConsentAt) return { queued: false, reason: 'no_consent' };
      if (template === 'rate_card') {
        const url = (await repos.rules.collab())?.rateCardUrl;
        if (!url) throw new DomainError('not_configured', 'no rate card is configured');
        payload = { url };
      }
      const { id } = await repos.notifications.enqueue({
        contactId: contact.id,
        template,
        payload,
        idempotencyKey: `${template}:${ctx.callId}`,
      });
      return { queued: true, notificationId: id };
    });
  }

  /** Claims first, so two workers never send the same message. The send is outside any transaction. */
  async deliver(tenantId: string, id: string): Promise<'sent' | 'retry' | 'failed' | 'skipped'> {
    const claimed = await this.uow.withTenant(tenantId, async (repos) => {
      const notification = await repos.notifications.claim(id);
      if (!notification) return null;
      return { notification, contact: await repos.contacts.get(notification.contactId) };
    });
    if (!claimed) return 'skipped';
    const { notification, contact } = claimed;

    if (!contact?.phoneE164 || !contact.whatsappConsentAt) {
      await this.uow.withTenant(tenantId, (repos) =>
        repos.notifications.markFailedAttempt(id, false),
      );
      return 'failed';
    }
    let messageId: string;
    try {
      ({ messageId } = await this.messaging.sendTemplate(
        contact.phoneE164,
        notification.template,
        notification.payload,
      ));
    } catch {
      const retry = notification.attempts < NotificationService.MAX_ATTEMPTS;
      await this.uow.withTenant(tenantId, (repos) =>
        repos.notifications.markFailedAttempt(id, retry),
      );
      return retry ? 'retry' : 'failed';
    }
    await this.uow.withTenant(tenantId, (repos) =>
      repos.notifications.markSent(id, messageId, this.clock.now()),
    );
    return 'sent';
  }
}
