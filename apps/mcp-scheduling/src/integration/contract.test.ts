import { once } from 'node:events';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { CallContext } from '@cva/core';
import { openDatabase, type Database } from '@cva/db';
import { FakeCalendar, FakeMessaging } from '@cva/integrations';
import { TOOLS, toolErrorSchema, type ToolName, type ToolOutput } from '@cva/scheduling-intake';
import { createLogger, mintServiceToken, newId, startTracing, withSpan } from '@cva/shared';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { propagation, context } from '@opentelemetry/api';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createApp } from '../app.js';
import { AUDIENCE } from '../server.js';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    ownerUrl: string;
    runtimeUrl: string;
  }
}

const SECRET = 'contract-test-secret-contract-test';
const TIMEOUT_MS = 500;
const NOW = new Date('2026-12-01T04:30:00Z');
const FROM = '2026-12-02T10:00:00+05:30';
const TO = '2026-12-04T20:00:00+05:30';
const DAY: [string, string][] = [['10:00', '13:00']];
const SCREENING = {
  category: 'skincare',
  deliverables: ['instagram reel'],
  budgetMinInr: 60_000,
  budgetMaxInr: 80_000,
};
const INTAKE = {
  ...SCREENING,
  brand: 'Test Brand',
  callerRole: 'manager',
  timeline: 'January',
  hasBrief: false,
};

const exporter = new InMemorySpanExporter();
const tracing = startTracing({ service: 'test', exporter });
const calendar = new FakeCalendar();
const logs: string[] = [];
let now = NOW;
let database: Database;
let app: ReturnType<typeof createApp>;
let url: URL;

beforeAll(async () => {
  database = await openDatabase(inject('runtimeUrl'), 20);
  app = createApp({
    database,
    calendar,
    messaging: new FakeMessaging(),
    clock: { now: () => now },
    log: createLogger({ service: 'test', destination: { write: (line) => void logs.push(line) } }),
    secret: SECRET,
    timeoutMs: TIMEOUT_MS,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  url = new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`);
});
afterAll(async () => {
  app.server.closeAllConnections();
  app.server.close();
  await database.close();
  await tracing.shutdown();
});

const phone = () => `+9198${String(Math.floor(Math.random() * 1e11)).padStart(11, '0')}`;

async function newTenant(extra = {}) {
  const dialed = phone();
  const { tenantId, hostIds } = await database.createTenant({
    name: 'T',
    slug: newId(),
    timezone: 'Asia/Kolkata',
    phoneE164: dialed,
    hosts: [
      {
        name: 'A',
        email: 'a@example.com',
        role: 'creator',
        bufferMin: 15,
        workingHours: { 0: DAY, 1: DAY, 2: DAY, 3: DAY, 4: DAY, 5: DAY, 6: DAY },
      },
    ],
    rule: {
      minBudgetInr: 50_000,
      blockedCategories: ['betting'],
      allowedDeliverables: [],
      rateCardUrl: 'https://example.com/r.pdf',
      ...extra,
    },
    services: [],
    faqs: [{ question: 'Do you travel for shoots?', answer: 'Yes, within India.' }],
  });
  const newCall = (caller: string | null = phone()) =>
    app.services.contacts.beginCall({
      dialedE164: dialed,
      callerE164: caller,
      livekitRoom: newId(),
    });
  return { tenantId, hostId: hostIds[0]!, newCall };
}

/** A real MCP client. It mints a token per request, as the voice worker will. */
async function connect(ctx: CallContext) {
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set(
        'authorization',
        `Bearer ${await mintServiceToken(ctx, { secret: SECRET, audience: AUDIENCE })}`,
      );
      const carrier: Record<string, string> = {};
      propagation.inject(context.active(), carrier);
      for (const [k, v] of Object.entries(carrier)) headers.set(k, v);
      return fetch(input, { ...init, headers });
    },
  });
  await client.connect(transport);
  const raw = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });
  return {
    client,
    raw,
    async ok<N extends ToolName>(
      name: N,
      args: Record<string, unknown> = {},
    ): Promise<ToolOutput<N>> {
      const result = await raw(name, args);
      expect(result.isError, JSON.stringify(result.structuredContent)).toBe(false);
      expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(
        result.structuredContent,
      );
      return TOOLS[name].output.parse(result.structuredContent) as ToolOutput<N>;
    },
    async fails(name: string, args: Record<string, unknown> = {}) {
      const result = await raw(name, args);
      expect(result.isError).toBe(true);
      return toolErrorSchema.parse(result.structuredContent).error;
    },
  };
}
type Tools = Awaited<ReturnType<typeof connect>>;

async function sql(query: string, params: unknown[] = []) {
  const admin = new pg.Client({ connectionString: inject('adminUrl') });
  await admin.connect();
  try {
    return (await admin.query(query, params)).rows as Record<string, unknown>[];
  } finally {
    await admin.end();
  }
}
const audits = (ctx: CallContext) =>
  sql('SELECT action, input, result, actor FROM audit_event WHERE "callId" = $1 ORDER BY id', [
    ctx.callId,
  ]);

let tenant: Awaited<ReturnType<typeof newTenant>>;
let ctx: CallContext;
let tools: Tools;
beforeEach(async () => {
  now = NOW;
  calendar.failing = false;
  calendar.busy.clear();
  calendar.onRequest = () => undefined;
  tenant = await newTenant();
  ctx = await tenant.newCall();
  tools = await connect(ctx);
});

const findSlots = async (t = tools) =>
  (await t.ok('find_slots', { kind: 'discovery', dateFrom: FROM, dateTo: TO })).slots;
const hold = async (t = tools) => {
  const [slot] = await findSlots(t);
  const result = await t.ok('hold_slot', { slotId: slot!.slotId });
  return result.hold!;
};

describe('each tool', () => {
  it('is listed with closed schemas that never mention the tenant or call', async () => {
    const { tools: listed } = await tools.client.listTools();
    expect(listed.map((t) => t.name).sort()).toEqual(Object.keys(TOOLS).sort());
    for (const tool of listed) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/tenant|callId|phone/i);
    }
  });

  it('lookup_caller', async () => {
    expect(await tools.ok('lookup_caller')).toEqual({ caller: { known: false, kind: 'unknown' } });
    expect(await (await connect(await tenant.newCall(null))).ok('lookup_caller')).toEqual({
      caller: null,
    });
  });

  it('screen_collab', async () => {
    expect(await tools.ok('screen_collab', SCREENING)).toEqual({ decision: 'fit', reason: 'ok' });
    expect(
      await tools.ok('screen_collab', { ...SCREENING, category: 'betting app' }),
    ).toMatchObject({ decision: 'blocked' });
  });

  it('create_lead', async () => {
    const first = await tools.ok('create_lead', {
      ...INTAKE,
      budgetMinInr: null,
      budgetMaxInr: null,
    });
    expect(first.decision).toBe('unknown_budget');
    expect(await tools.ok('create_lead', INTAKE)).toEqual({
      leadId: first.leadId,
      decision: 'fit',
    });
  });

  it('find_slots', async () => {
    expect((await findSlots()).map((s) => s.start)).toEqual([
      '2026-12-02T04:30:00.000Z',
      '2026-12-02T05:00:00.000Z',
      '2026-12-02T05:30:00.000Z',
    ]);
    const evening = { kind: 'discovery', dateFrom: FROM, dateTo: TO, partOfDay: 'evening' };
    expect(await tools.ok('find_slots', evening)).toEqual({ slots: [] });
  });

  it('hold_slot', async () => {
    const [slot] = await findSlots();
    const other = await connect(await tenant.newCall());
    const [same] = await findSlots(other);
    const held = await tools.ok('hold_slot', { slotId: slot!.slotId });
    expect(held).toMatchObject({
      conflict: false,
      nextSlots: [],
      hold: { start: slot!.start, expiresAt: '2026-12-01T04:40:00.000Z' },
    });
    expect(await tools.ok('hold_slot', { slotId: slot!.slotId })).toEqual(held);
    const conflict = await other.ok('hold_slot', { slotId: same!.slotId });
    expect(conflict).toMatchObject({ hold: null, conflict: true });
    expect(conflict.nextSlots).toHaveLength(3);
  });

  it('release_hold', async () => {
    const { holdId } = await hold();
    expect(await tools.ok('release_hold', { holdId })).toEqual({ released: true });
    expect(await tools.ok('release_hold', { holdId })).toEqual({ released: false });
  });

  it('book_discovery_call', async () => {
    const { holdId, start } = await hold();
    const { leadId } = await tools.ok('create_lead', INTAKE);
    const booked = await tools.ok('book_discovery_call', { holdId, leadId });
    expect(booked).toEqual({ bookingId: holdId, start });
    expect(await tools.ok('book_discovery_call', { holdId, leadId })).toEqual(booked);
  });

  it('record_consent and send_whatsapp', async () => {
    expect(await tools.ok('send_whatsapp', { template: 'form_link' })).toEqual({
      queued: false,
      reason: 'no_consent',
    });
    await tools.ok('record_consent', { channel: 'whatsapp' });
    expect(await tools.ok('send_whatsapp', { template: 'rate_card' })).toEqual({
      queued: true,
      reason: null,
    });
    const rows = await sql('SELECT payload FROM notification WHERE "tenantId" = $1', [
      tenant.tenantId,
    ]);
    expect(rows).toEqual([{ payload: { url: 'https://example.com/r.pdf' } }]);
  });

  it('transfer_to_human', async () => {
    const result = await tools.ok('transfer_to_human', {
      reason: 'price',
      summary: 'wants a discount',
    });
    expect(result.transferred).toBe(false);
    expect(result.callbackId).not.toBeNull();
  });

  it('answer_faq', async () => {
    expect((await tools.ok('answer_faq', { query: 'will you travel?' })).entries).toHaveLength(1);
    expect(await tools.ok('answer_faq', { query: 'zzz' })).toEqual({ entries: [] });
  });
});

describe('authentication', () => {
  const post = async (headers: Record<string, string>, body = '{}', method = 'POST') => {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      ...(method === 'POST' ? { body } : {}),
    });
    return { status: res.status, text: await res.text() };
  };
  const bearer = async (o = {}, identity: CallContext = ctx) => ({
    authorization: `Bearer ${await mintServiceToken(identity, { secret: SECRET, audience: AUDIENCE, ...o })}`,
  });

  it('rejects missing, malformed, forged, misdirected and expired tokens identically', async () => {
    const attempts = [
      {},
      { authorization: 'Bearer ' },
      { authorization: 'Bearer a.b.c' },
      { authorization: `Basic ${SECRET}` },
      { authorization: `Bearer ${SECRET}` },
      await bearer({ secret: 'x'.repeat(40) }),
      await bearer({ audience: 'api' }),
      await bearer({ now: new Date(Date.now() - 120_000) }),
      await bearer({ now: new Date(Date.now() + 120_000) }),
      await bearer({}, { tenantId: 'x', callId: ctx.callId }),
    ];
    for (const headers of attempts) {
      expect(await post(headers as Record<string, string>)).toEqual({
        status: 401,
        text: '{"error":"unauthorized"}',
      });
    }
    expect(await audits(ctx)).toEqual([]);
  });

  it('accepts no identity from headers, query or body', async () => {
    const other = await newTenant();
    const headers = { 'x-tenant-id': other.tenantId, 'x-call-id': newId() };
    expect((await post(headers)).status).toBe(401);
    const stray = await tools.fails('lookup_caller', { tenantId: other.tenantId });
    expect(stray).toEqual({
      code: 'invalid_input',
      message: 'invalid fields: arguments',
      retryable: false,
    });
    expect(await tools.ok('lookup_caller')).toBeDefined();
    expect((await audits(ctx)).map((a) => a.result)).toEqual(['invalid_input', 'ok']);
  });

  it('answers before reading an unauthenticated body', async () => {
    // Promises a body and never sends it.
    const req = request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '1000' },
    });
    req.flushHeaders();
    const [res] = (await once(req, 'response')) as [{ statusCode: number }];
    expect(res.statusCode).toBe(401);
    req.destroy();
  });

  it('refuses browsers, other methods, legacy clients and oversized bodies', async () => {
    const auth = await bearer();
    const accept = { accept: 'application/json, text/event-stream' };
    expect((await post({ ...auth, origin: 'https://evil.example' })).status).toBe(403);
    expect(await post(auth, '', 'GET')).toEqual({
      status: 405,
      text: '{"error":"method not allowed"}',
    });
    expect(await post(auth, '', 'DELETE')).toEqual({
      status: 405,
      text: '{"error":"method not allowed"}',
    });
    expect(
      (await post({ ...auth, ...accept }, JSON.stringify({ pad: 'x'.repeat(70_000) }))).status,
    ).toBe(413);
    const legacy = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'lookup_caller', arguments: {} },
    };
    const answer = await post({ ...auth, ...accept }, JSON.stringify(legacy));
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.text).not.toContain('caller"');
    expect(await audits(ctx)).toEqual([]);
  });

  it('opens no long-lived streams', async () => {
    await expect(tools.client.listen({ toolsListChanged: true })).rejects.toThrow();
  });

  it('keeps simultaneous callers apart', async () => {
    const contexts = await Promise.all(
      Array.from({ length: 10 }, async () => (await newTenant()).newCall()),
    );
    const results = await Promise.all(
      contexts.map(async (c) =>
        (await connect(c)).ok('create_lead', { ...INTAKE, brand: c.tenantId }),
      ),
    );
    for (const [i, { leadId }] of results.entries()) {
      const rows = await sql('SELECT brand, "tenantId", "callId" FROM lead WHERE id = $1', [
        leadId,
      ]);
      expect(rows).toEqual([{ brand: contexts[i]!.tenantId, ...contexts[i]! }]);
    }
  });
});

describe('ids from elsewhere', () => {
  it.each(['another tenant', 'another call'])(
    'are not found when they belong to %s',
    async (kind) => {
      const { holdId } = await hold();
      const { leadId } = await tools.ok('create_lead', INTAKE);
      const [, slot] = await findSlots();
      const attacker = await connect(
        await (kind === 'another call' ? tenant : await newTenant()).newCall(),
      );
      const { leadId: own } = await attacker.ok('create_lead', INTAKE);
      expect((await attacker.fails('hold_slot', { slotId: slot!.slotId })).code).toBe('not_found');
      expect((await attacker.fails('book_discovery_call', { holdId, leadId })).code).toBe(
        'not_found',
      );
      expect((await attacker.fails('book_discovery_call', { holdId, leadId: own })).code).toBe(
        'not_found',
      );
      expect(await attacker.ok('release_hold', { holdId })).toEqual({ released: false });
      expect(await tools.ok('book_discovery_call', { holdId, leadId })).toMatchObject({
        bookingId: holdId,
      });
    },
  );

  it('are rejected when a valid token names a call in another tenant, or no call', async () => {
    const other = await newTenant();
    for (const forged of [
      { tenantId: other.tenantId, callId: ctx.callId },
      { tenantId: tenant.tenantId, callId: newId() },
    ]) {
      const t = await connect(forged);
      for (const name of Object.keys(TOOLS)) expect((await t.fails(name)).code).toBe('not_found');
    }
  });
});

describe('errors', () => {
  it.each([
    ['screen_collab', { ...SCREENING, budgetMinInr: 1.5 }, 'budgetMinInr'],
    ['screen_collab', { ...SCREENING, deliverables: [] }, 'deliverables'],
    ['screen_collab', { ...SCREENING, category: 'x'.repeat(201) }, 'category'],
    ['create_lead', { ...INTAKE, decision: 'fit' }, 'arguments'],
    ['find_slots', { kind: 'discovery', dateFrom: '2026-12-02T10:00:00', dateTo: TO }, 'dateFrom'],
    ['find_slots', { kind: 'consult', dateFrom: FROM, dateTo: TO }, 'kind'],
    ['hold_slot', { slotId: "' OR true --" }, 'slotId'],
    ['send_whatsapp', { template: 'confirmation' }, 'template'],
    ['send_whatsapp', { template: 'form_link', to: '+919800000001' }, 'arguments'],
  ])('%s rejects bad input, naming only the field', async (name, args, field) => {
    const error = { code: 'invalid_input', message: `invalid fields: ${field}`, retryable: false };
    expect(await tools.fails(name, args)).toEqual(error);
    expect(await audits(ctx)).toMatchObject([{ action: `tool:${name}`, result: 'invalid_input' }]);
  });

  it.each(['nope', 'constructor', '__proto__', 'toString'])(
    'reports %s as an unknown tool',
    async (name) => {
      expect((await tools.fails(name)).code).toBe('unknown_tool');
    },
  );

  it('maps domain errors', async () => {
    const [slot] = await findSlots();
    now = new Date(NOW.getTime() + 16 * 60_000);
    expect((await tools.fails('hold_slot', { slotId: slot!.slotId })).code).toBe('offer_expired');
    const { holdId } = await hold();
    const { leadId } = await tools.ok('create_lead', { ...INTAKE, category: 'betting' });
    expect((await tools.fails('book_discovery_call', { holdId, leadId })).code).toBe(
      'lead_not_eligible',
    );
    await tools.ok('create_lead', INTAKE);
    now = new Date(now.getTime() + 11 * 60_000);
    expect((await tools.fails('book_discovery_call', { holdId, leadId })).code).toBe(
      'hold_expired',
    );
  });

  it('reports a missing rate card', async () => {
    const bare = await newTenant({ rateCardUrl: undefined });
    const t = await connect(await bare.newCall());
    await t.ok('record_consent', { channel: 'whatsapp' });
    expect((await t.fails('send_whatsapp', { template: 'rate_card' })).code).toBe('not_configured');
  });

  it('reports provider failure and slowness as retryable, and recovers', async () => {
    const args = { kind: 'discovery', dateFrom: FROM, dateTo: TO };
    calendar.failing = true;
    expect(await tools.fails('find_slots', args)).toMatchObject({
      code: 'provider_unavailable',
      retryable: true,
    });
    calendar.failing = false;
    calendar.onRequest = () => new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS + 200));
    expect(await tools.fails('find_slots', args)).toMatchObject({
      code: 'timeout',
      retryable: true,
    });
    calendar.onRequest = () => undefined;
    await tools.ok('find_slots', args);
    expect((await audits(ctx)).map((a) => a.result)).toEqual([
      'provider_unavailable',
      'timeout',
      'ok',
    ]);
  });

  it('hides unexpected failures from the client and logs them redacted', async () => {
    const original = app.services.faqs.search;
    app.services.faqs.search = () =>
      Promise.reject(new Error('db password hunter2 for +919800000001'));
    try {
      const error = { code: 'internal', message: 'something went wrong', retryable: true };
      expect(await tools.fails('answer_faq', { query: 'x' })).toEqual(error);
    } finally {
      app.services.faqs.search = original;
    }
    const logged = logs.filter((l) => l.includes('tool failed')).join();
    expect(logged).toContain('answer_faq');
    expect(logged).not.toContain('9800000001');
  });

  it('never returns output outside its schema', async () => {
    const original = app.services.contacts.lookupCaller;
    const leaky = { known: true, kind: 'brand' as const, phone: '+919800000001' };
    app.services.contacts.lookupCaller = () => Promise.resolve(leaky);
    try {
      expect((await tools.fails('lookup_caller')).code).toBe('internal');
    } finally {
      app.services.contacts.lookupCaller = original;
    }
  });
});

describe('audit', () => {
  it('records every call with redacted input and its outcome', async () => {
    await tools.ok('transfer_to_human', { reason: 'r', summary: 'call +919800000001 or a@b.com' });
    await tools.fails('nope', { secret: 'x' });
    expect(await audits(ctx)).toEqual([
      {
        actor: 'agent',
        action: 'tool:transfer_to_human',
        input: { reason: 'r', summary: 'call [phone] or [email]' },
        result: 'ok',
      },
      {
        actor: 'agent',
        action: 'tool:unknown:nope',
        input: { secret: '[redacted]' },
        result: 'unknown_tool',
      },
    ]);
  });

  it('does not turn a finished booking into an error when the audit cannot be written', async () => {
    const { holdId } = await hold();
    const { leadId } = await tools.ok('create_lead', INTAKE);
    const original = app.audit.record;
    app.audit.record = () => Promise.reject(new Error('disk full'));
    try {
      expect(await tools.ok('book_discovery_call', { holdId, leadId })).toMatchObject({
        bookingId: holdId,
      });
    } finally {
      app.audit.record = original;
    }
    expect(logs.join()).toContain('audit event was not written');
  });
});

describe('operations', () => {
  it('continues the trace of the caller', async () => {
    let traceId = '';
    await withSpan('turn', {}, async (span) => {
      traceId = span.spanContext().traceId;
      await tools.ok('lookup_caller');
    });
    await tracing.flush();
    const span = exporter.getFinishedSpans().findLast((s) => s.name === 'tool:lookup_caller');
    expect(span?.spanContext().traceId).toBe(traceId);
    expect(span?.attributes).toMatchObject({ outcome: 'ok', callId: ctx.callId });
  });

  it('reports health and readiness without authentication or detail', async () => {
    const get = async (path: string) => {
      const res = await fetch(new URL(path, url));
      return [res.status, await res.text()];
    };
    expect(await get('/health')).toEqual([200, '{"status":"ok"}']);
    expect(await get('/ready')).toEqual([200, '{"status":"ready"}']);
    expect(await get('/')).toEqual([404, '{"error":"not found"}']);
  });

  it('answers quickly at the 95th percentile', async () => {
    const { leadId } = await tools.ok('create_lead', INTAKE);
    const [slot] = await findSlots();
    const { holdId } = (await tools.ok('hold_slot', { slotId: slot!.slotId })).hold!;
    const calls: [ToolName, Record<string, unknown>][] = [
      ['lookup_caller', {}],
      ['screen_collab', SCREENING],
      ['create_lead', INTAKE],
      ['find_slots', { kind: 'discovery', dateFrom: FROM, dateTo: TO }],
      ['hold_slot', { slotId: slot!.slotId }],
      ['release_hold', { holdId: newId() }],
      ['record_consent', { channel: 'whatsapp' }],
      ['send_whatsapp', { template: 'rate_card' }],
      ['transfer_to_human', { reason: 'r', summary: 's' }],
      ['answer_faq', { query: 'travel' }],
      ['book_discovery_call', { holdId, leadId }],
    ];
    expect(calls.map(([name]) => name).sort()).toEqual(Object.keys(TOOLS).sort());
    const report: Record<string, number> = {};
    for (const [name, args] of calls) {
      const times: number[] = [];
      for (let i = 0; i < 40; i++) {
        const started = performance.now();
        await tools.ok(name, args);
        times.push(performance.now() - started);
      }
      report[name] = Math.round(times.sort((a, b) => a - b)[37]!);
    }
    process.stdout.write(`p95 ms: ${JSON.stringify(report)}\n`);
    // The 100 ms gate is for local runs. Shared CI machines run other test files at the same
    // time, so there this only catches a serious regression.
    expect(Math.max(...Object.values(report))).toBeLessThan(process.env.CI ? 500 : 100);
  }, 60_000);
});
