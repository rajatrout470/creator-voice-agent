import type { CalendarPort, MessagingPort, NotificationTemplate } from '@cva/core';
import { overlaps, type TimeRange } from '@cva/shared';

/** Deterministic in-memory calendar. */
export class FakeCalendar implements CalendarPort {
  readonly busy = new Map<string, TimeRange[]>();
  failing = false;
  /** Runs on every request, for tests that need something to happen at that moment. */
  onRequest: () => void | Promise<void> = () => undefined;

  async freeBusy(host: { id: string }, window: TimeRange): Promise<TimeRange[]> {
    await this.onRequest();
    if (this.failing) throw new Error('fake calendar is down');
    return (this.busy.get(host.id) ?? []).filter((range) => overlaps(range, window));
  }
}

export interface SentMessage {
  to: string;
  template: NotificationTemplate;
  vars: Record<string, string>;
}

export class FakeMessaging implements MessagingPort {
  readonly sent: SentMessage[] = [];
  failing = false;
  onRequest: () => void | Promise<void> = () => undefined;

  async sendTemplate(to: string, template: NotificationTemplate, vars: Record<string, string>) {
    await this.onRequest();
    if (this.failing) throw new Error('fake messaging is down');
    this.sent.push({ to, template, vars });
    return { messageId: `fake-${this.sent.length}` };
  }
}
