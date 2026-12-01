import { z } from 'zod';

// Tenant and call are never arguments: they come from the verified service token.
// Objects are strict, so any extra argument is rejected.
const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.uuid();
const instant = z.iso.datetime({ offset: true });
const inr = z.int().min(0).max(2_000_000_000).nullable();
const part = z.enum(['morning', 'afternoon', 'evening']);
const decision = z.enum(['fit', 'low_budget', 'blocked', 'unknown_budget']);

const screening = {
  category: text(200).describe('What the brand sells, for example "skincare"'),
  deliverables: z.array(text(100)).min(1).max(20).describe('For example "instagram reel"'),
  budgetMinInr: inr.describe('Null if the caller did not give a budget'),
  budgetMaxInr: inr.describe('Null if the caller did not give a budget'),
};
const slot = z.strictObject({ slotId: id, start: instant, end: instant });
const none = z.strictObject({});

interface ToolDefinition {
  description: string;
  input: z.ZodObject;
  output: z.ZodObject;
}

export const TOOLS = {
  lookup_caller: {
    description: 'Whether this caller has been in touch before. Returns no stored details.',
    input: none,
    output: z.strictObject({
      caller: z
        .strictObject({ known: z.boolean(), kind: z.enum(['brand', 'client', 'unknown']) })
        .nullable(),
    }),
  },
  screen_collab: {
    description: "Checks a collaboration against the creator's rules.",
    input: z.strictObject(screening),
    output: z.strictObject({
      decision,
      reason: z.enum([
        'ok',
        'category',
        'deliverables',
        'budget_below_minimum',
        'budget_not_given',
      ]),
    }),
  },
  create_lead: {
    description:
      'Saves the collaboration request. Call again to correct it. Use for every outcome.',
    input: z.strictObject({
      brand: text(200),
      callerRole: text(100),
      ...screening,
      timeline: text(200),
      hasBrief: z.boolean(),
    }),
    output: z.strictObject({ leadId: id, decision }),
  },
  find_slots: {
    description: 'Up to three free times for a discovery call.',
    input: z.strictObject({
      kind: z.literal('discovery'),
      dateFrom: instant,
      dateTo: instant,
      partOfDay: part.optional(),
    }),
    output: z.strictObject({ slots: z.array(slot).max(3) }),
  },
  hold_slot: {
    description: 'Holds an offered time briefly. Replaces any earlier hold made on this call.',
    input: z.strictObject({ slotId: id }),
    output: z.strictObject({
      hold: z
        .strictObject({ holdId: id, start: instant, end: instant, expiresAt: instant })
        .nullable(),
      conflict: z.boolean(),
      nextSlots: z.array(slot).max(3),
    }),
  },
  release_hold: {
    description: 'Gives up a held time.',
    input: z.strictObject({ holdId: id }),
    output: z.strictObject({ released: z.boolean() }),
  },
  book_discovery_call: {
    description:
      'Confirms a held time after the caller has said yes. The meeting link follows on WhatsApp.',
    input: z.strictObject({ holdId: id, leadId: id }),
    output: z.strictObject({ bookingId: id, start: instant }),
  },
  record_consent: {
    description: 'Records that the caller agreed to receive WhatsApp messages.',
    input: z.strictObject({ channel: z.literal('whatsapp') }),
    output: z.strictObject({ recorded: z.literal(true) }),
  },
  send_whatsapp: {
    description: "Queues a message to the caller's own number. Needs recorded consent.",
    input: z.strictObject({ template: z.enum(['form_link', 'rate_card']) }),
    output: z.strictObject({
      queued: z.boolean(),
      reason: z.enum(['no_phone', 'no_consent']).nullable(),
    }),
  },
  transfer_to_human: {
    description: 'Hands the conversation to a person.',
    input: z.strictObject({ reason: text(200), summary: text(2000) }),
    output: z.strictObject({ transferred: z.boolean(), callbackId: id.nullable() }),
  },
  answer_faq: {
    description: "Entries from the creator's FAQ that match a question. Empty if none do.",
    input: z.strictObject({ query: text(500) }),
    output: z.strictObject({
      entries: z.array(z.strictObject({ question: z.string(), answer: z.string() })).max(3),
    }),
  },
} as const satisfies Record<string, ToolDefinition>;

export type ToolName = keyof typeof TOOLS;
export type ToolInput<N extends ToolName> = z.output<(typeof TOOLS)[N]['input']>;
export type ToolOutput<N extends ToolName> = z.input<(typeof TOOLS)[N]['output']>;

export const isToolName = (name: string): name is ToolName => Object.hasOwn(TOOLS, name);

/** The only shape a failed tool call ever has. */
export const toolErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.enum([
      'invalid_input',
      'not_found',
      'not_configured',
      'offer_expired',
      'hold_expired',
      'already_confirmed',
      'lead_not_eligible',
      'provider_unavailable',
      'unknown_tool',
      'timeout',
      'internal',
    ]),
    message: z.string(),
    /** Safe to repeat the same call. */
    retryable: z.boolean(),
  }),
});
export type ToolError = z.infer<typeof toolErrorSchema>;
