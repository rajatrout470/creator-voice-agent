# Creator Voice Agent: Build Plan (v2, TypeORM)

A phone-based AI front desk for creators and consultants. A caller dials the creator's number and the agent either:

- **Flow B, brand collaboration:** qualifies the brand, screens it against the creator's rules, saves a lead and books a discovery call.
- **Flow A, paid consultation (post-MVP):** picks a service, holds a slot, sends a payment link, and confirms when payment succeeds.

Multi-tenant from day one: a creator is a tenant with their own number, rules, services and calendar. The platform is a shared core plus pluggable domain packs.

## 0. Using this plan

- Read this file and `CLAUDE.md` before each phase.
- Build one phase at a time. Do not start the next until the gate passes and the owner approves.
- Verify uncertain APIs against installed types or official docs. Pin exact versions.
- Every provider has an interface and a fake.
- If something is ambiguous, stop and ask with a proposed default.

### Open decisions (defaults apply unless the owner changes them)

| # | Decision | Default |
|---|---|---|
| D1 | Throwaway voice spike | Must finish before Phase 3. Moved after Phase 1 by the owner's approval, as it needs keys and clips |
| D2 | Runtime | Node 24 LTS (24.11 or newer) |
| D3 | Telephony | Plivo, India data region |
| D4 | STT | Deepgram vs Sarvam, decided by the spike |
| D5 | Caller refuses to give a budget | Save lead, send form, no slots; creator follows up |
| D6 | Hosts in MVP | One |

## 1. Scope

**MVP (Phases 0-6)**
- One creator; inbound calls in English and Hinglish
- Flow B: intake, screening, lead, discovery call on Google Calendar with a Meet link
- WhatsApp form link (email, company, brief), confirmation, rate card, reminders
- Post-call summary and structured extraction
- Text simulator and evals
- AWS ap-south-1 and LiveKit Cloud

**Later (Phases 7+):** paid consultations, reschedule/cancel of confirmed bookings by phone, dashboard, self-serve onboarding, CRM adapters, billing.

**Out of scope:** outbound campaigns; the agent negotiating or accepting terms.

## 2. Technology

Versions marked * were read from npm on 2026-12-01. Everything else is checked and pinned when first installed.

| Area | Choice |
|---|---|
| Language | TypeScript strict, ESM, Node 24 |
| Monorepo | pnpm workspaces + Turborepo |
| API | NestJS 12* |
| DB | PostgreSQL 16 |
| ORM | **TypeORM 1.1.3***, `@nestjs/typeorm` 12.0.3*, `pg` 8.x |
| Jobs | pg-boss 12* |
| Validation | Zod 4* |
| Voice | LiveKit Cloud, `@livekit/agents` 1.11.0* |
| VAD / turns | Silero plugin; `MultilingualModel` from `@livekit/agents-plugin-livekit` 1.11.0* |
| STT | Deepgram or Sarvam (spike decides), config-switchable |
| TTS | Cartesia, switchable to ElevenLabs |
| LLM | `@anthropic-ai/sdk` 1.15.0*; own adapter through LiveKit's `llmNode` hook |
| Models | Env vars: `claude-haiku-5-5` for turns, `claude-opus-5-5` for summaries; effort set explicitly, turns start at `low` |
| Tools | MCP v2 packages: `@modelcontextprotocol/server` and `/client` 2.4.0*, Streamable HTTP |
| Dates | chrono-node plus our own Hinglish layer |
| Calendar / messaging | Google Calendar API; WhatsApp Cloud API |
| Payments (P7) | Razorpay Payment Links |
| Web | Next.js |
| Observability | `@langfuse/tracing` 6.x* + OpenTelemetry, pino |
| Tests | Vitest, Testcontainers |
| Infra | Docker, AWS CDK, ECS Fargate, RDS, S3, Secrets Manager |
| CI | GitHub Actions |

Why an own Claude adapter: the official LiveKit Anthropic plugin depends on SDK `^0.33.1` and exposes no effort setting.

## 3. Architecture

```
Caller -> Plivo -> SIP (India endpoint) -> LiveKit Cloud -> apps/agent-worker
                                                            |- STT / TTS / VAD / turns
                                                            |- packages/engine
                                                            '- MCP client
                                                                  | TLS + short-lived token
                                                                  v
                                                          apps/mcp-scheduling
                                                                  v
                                                            packages/core
                                                            |          |
                                                       packages/db   packages/integrations
                                                            |          |
                                                        PostgreSQL   Google / WhatsApp

apps/api   tenant config, OAuth, webhooks, form submissions
apps/jobs  calendar events, notifications, hold expiry, post-call work
apps/web   form page, OAuth page, later dashboard
```

```
apps/      agent-worker  mcp-scheduling  api  jobs  web
packages/  config  db  core  engine  integrations  shared  evals
packs/     scheduling-intake (flows, prompts, tools.ts, evals)
tools/     simulator
infra/     cdk
docs/
```

**Layering**
- `engine` and `agent-worker` know nothing about creators or bookings, and never import `packages/db` or TypeORM.
- `core` holds business logic and depends on repository interfaces.
- `packages/db` is the only package that imports TypeORM. It implements those interfaces and exports no entities or `DataSource` to business code. `apps/api`, `apps/mcp-scheduling` and `apps/jobs` wire it in at their composition root.
- MCP handlers, controllers and jobs are thin.

## 4. Data layer (TypeORM)

### 4.1 Layout

```
packages/db/src/
  entities/            one file per table
  migrations/          reviewed, ordered, never edited after merge
  repositories/        implementations of core's repository interfaces
  tenant-transaction.ts
  data-source.ts       runtime (app role)
  migration-source.ts  migrations (owner role)
  seed.ts
```

### 4.2 Rules

1. `synchronize: false` and `migrationsRun: false` everywhere, including tests. Migrations run as an explicit step.
2. `migration:generate` output is a draft. Extensions, exclusion constraints, RLS, grants, composite foreign keys and partial indexes are hand-written.
3. TypeORM drops old exclusions by comparing names only. Never rely on generation to detect a changed expression.
4. No `eager` or lazy relations, and no cascades. Relations are loaded explicitly.
5. Bookings never use `save()`. Use inserts and conditional updates, checking affected rows.
6. Every `@Column` declares an explicit database type, so nothing depends on inferred decorator metadata.
7. Raw query results are parsed with Zod.
8. UUID v7 ids are generated in code. Timestamps are `timestamptz`.
9. No network calls inside a database transaction.

### 4.3 Tenant isolation

All tenant work goes through one helper:

```ts
withTenant(tenantId, async (tx) => { ... })
// opens a transaction, runs
//   SELECT set_config('app.tenant_id', $1, true)
// and exposes only tenant-scoped repositories
```

- `set_config(..., true)` is transaction-local, so pooled connections cannot leak a tenant.
- Every tenant table has RLS with `FORCE ROW LEVEL SECURITY`, using `USING` and `WITH CHECK`. A missing tenant setting matches nothing.
- **Three roles, none with superuser or `BYPASSRLS`:** `app_owner` runs migrations; `app_runtime` owns nothing; `app_resolver` cannot log in and owns only the pre-tenant lookups. `FORCE` row-level security also binds the owner, so the lookups read through narrow policies of their own.
- Data migrations see no rows by default, for the same reason. They must handle this explicitly.
- Composite foreign keys include `tenantId`, for example `(tenantId, hostId)` to `Host(tenantId, id)`.
- Repositories also filter by `tenantId`, and reject undefined or null filters.
- A few operations run before a tenant is known: resolving a dialed number, a form token, a webhook's provider id, or finding tenants with due jobs. Each is a narrow `SECURITY DEFINER` function with a fixed `search_path` that returns only ids. No general bypass connection exists.

### 4.4 Entities

All except `Tenant` carry `tenantId`.

```
Tenant           name, slug, timezone (default Asia/Kolkata)
Host             name, email, role, googleCalendarId, googleTokenRef, workingHours, bufferMin
PhoneNumber      e164 (unique), agentConfigId, provider
AgentConfig      key, version, json (Zod), active
FaqEntry         question, answer, active
Service          name, description, durationMin, priceInr, payBeforeConfirm, active
CollabRule       minBudgetInr, blockedCategories[], allowedDeliverables[], routeToHostId,
                 rateCardUrl, mediaKitUrl
Contact          phoneE164?, name?, email?, company?, kind, whatsappConsentAt?
Call             contactId?, phoneNumberId, livekitRoom, startedAt, endedAt, recordingS3Key,
                 transcript, summary, outcome, costInr, traceId
SlotOffer        callId, hostId, kind, during, expiresAt
Booking          hostId, contactId, serviceId?, leadId?, callId, slotOfferId, kind,
                 during tstzrange, blocked tstzrange, status, holdExpiresAt,
                 calendarSyncStatus, calendarEventId, meetUrl, idempotencyKey
Lead             contactId, callId, brand, callerRole, category, deliverables[],
                 budgetMinInr?, budgetMaxInr?, timeline, hasBrief, briefUrl?, decision, status, summary
CallbackRequest  callId, contactId, reason, summary, status
Payment (P7)     bookingId, provider, providerLinkId, amountInr, status, rawWebhook
Notification     contactId, channel, template, payload, status, attempts, providerMessageId,
                 idempotencyKey, sentAt
FormToken        contactId, leadId?, bookingId?, tokenHash (unique), expiresAt, usedAt
AuditEvent       callId?, actor, action, input (redacted), result, at
```

- Lead decision: `fit | low_budget | blocked | unknown_budget`
- Booking status: `held | confirmed | cancelled | expired`
- Calendar sync: `pending | synced | failed`
- Unique: `(tenantId, idempotencyKey)` on Notification, and on Booking while held or confirmed, so a caller can return to an earlier slot; one held Booking per call; `(tenantId, phoneE164)` on Contact where present.

### 4.5 Booking entity and constraint

```ts
@Entity('booking')
@Exclusion(
  'booking_no_overlap',
  `USING gist ("hostId" WITH =, "blocked" WITH &&) WHERE (status IN ('held','confirmed'))`,
)
export class BookingEntity {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') hostId!: string;
  @Column('tstzrange') during!: string;   // [start, end)
  @Column('tstzrange') blocked!: string;  // [start, end + buffer)
  @Column('text') status!: BookingStatus;
  // remaining columns omitted here
}
```

The authoritative migration:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE booking ADD CONSTRAINT booking_no_overlap
  EXCLUDE USING gist ("hostId" WITH =, "blocked" WITH &&)
  WHERE (status IN ('held', 'confirmed'));
```

`blocked` adds the buffer only after the meeting, so the database enforces one buffer between bookings. Range text is parsed and formatted by a single tested codec, always half-open and in UTC.

### 4.6 Booking operations

**Hold**
1. Resolve the `SlotOffer` for this tenant and call; reject it if expired.
2. Check Google free/busy, outside any transaction.
3. In one transaction:
   - return the existing booking if the idempotency key was already used
   - expire overlapping stale holds for this host
   - release this call's previous active hold
   - insert the new hold
4. On exclusion violation (`23P01`), roll back, so the previous hold survives. Return `conflict` with fresh slots.
5. Host and call rows are locked in that order, which serializes retries. Deadlocks (`40P01`) are retried, so work inside `withTenant` must only touch the database.

**Confirm:** one transaction updates `held` to `confirmed` only when `holdExpiresAt > now()`, links an eligible lead, and sets `calendarSyncStatus = 'pending'`. That row is the durable record of work to do; the calendar job (5a) consumes it. Zero affected rows means re-read: already confirmed by this call returns success, anything else is expired.

**Calendar sync:** a job creates the Google event with a deterministic id derived from the booking id, so retries cannot duplicate it. It then saves the Meet link and sends it on WhatsApp. Permanent failure alerts a human; the booking is not silently cancelled.

**Expire:** a job marks overdue holds. Correctness does not depend on it, because Hold already handles stale rows.

## 5. Agent config (Zod, `packages/config`)

```yaml
tenant: creator-ananya
agent: front_desk
domainPack: scheduling-intake
displayName: "Ananya"
disclosure: "Hi, I'm Ananya's AI assistant, and this call may be recorded."
languages: [en-IN, hi-IN]
voice: { provider: cartesia, voiceId: "..." }
stt: { provider: "<spike>", model: "...", language: "multi" }
llm: { fastModel: env:CLAUDE_FAST_MODEL, smartModel: env:CLAUDE_SMART_MODEL }
turn: { minSilenceMs: 250, maxSilenceMs: 2500, minInterruptionMs: 400 }
flows: { collab: { enabled: true }, consult: { enabled: false } }
handoff: { phoneE164: "+91...", whenAfterHours: "message" }
holds: { discoveryMinutes: 10, consultMinutes: 30 }
partOfDay: { morning: "09:00-12:00", afternoon: "12:00-16:00", evening: "16:00-20:00" }
```

## 6. Conversation flows (`packages/engine`)

Code controls state and permitted tools. Claude handles understanding and wording.

```
GREET            disclosure; lookup_caller
INTENT           collab | consult | question | other
ANSWER_FAQ       tenant FAQ only, then INTENT
HANDOFF          transfer or record a callback
WRAP_UP          say what happens next; end

COLLAB_INTAKE    brand, callerRole, category, deliverables, timeline, budget, hasBrief
COLLAB_SCREEN    screen_collab, then create_lead for EVERY outcome
                   blocked        -> polite decline -> WRAP_UP
                   low_budget     -> rate card -> WRAP_UP
                   unknown_budget -> form link -> WRAP_UP
                   fit            -> COLLAB_SLOTS
COLLAB_SLOTS     find_slots; offer at most 3
COLLAB_HOLD      hold_slot; on conflict offer the new slots
COLLAB_CONFIRM   read back full date and time; explicit yes
COLLAB_BOOK      book_discovery_call; form link -> WRAP_UP

Phase 7: CONSULT_SERVICE -> CONSULT_NEED -> CONSULT_SLOTS -> CONSULT_HOLD -> CONSULT_PAY -> WRAP_UP
```

**Rules for every state**
- The caller may change any answer. Dependent results are recomputed; other fields stay. Changed intake re-screens and updates the same lead.
- After 2 failed attempts at a field, offer the form or a handoff.
- Never collect email by voice.
- Ask verbal consent before the first WhatsApp message and record it. Without consent, or with a withheld or landline number, record a callback instead.
- Silence over 8 s: one prompt, then end politely. WhatsApp follow-up only with consent.
- If the caller hangs up before confirming, release the hold.

## 7. MCP tools

Tenant and call come only from the signed token (60 seconds, one audience, minted per request). There is no separate tenant header. Every failure has one shape: `{ error: { code, message, retryable } }`. Every call writes an AuditEvent. Every id argument must belong to this tenant and call.

| Tool | Input | Output |
|---|---|---|
| lookup_caller | none | `{ known, kind }` or null; no stored PII |
| screen_collab | category, budget?, deliverables[] | `{ decision, reason }` |
| create_lead | intake fields | `{ leadId }`; upsert per call, decision recomputed in code |
| find_slots | kind, dateFrom, dateTo, partOfDay? | up to 3 `{ slotId, start, end }` |
| hold_slot | slotId | `{ holdId, expiresAt }` or `{ conflict, nextSlots }` |
| release_hold | holdId | `{ released }` |
| book_discovery_call | holdId, leadId | `{ bookingId, start }`; Meet link arrives on WhatsApp |
| record_consent | channel | `{ recorded }` |
| send_whatsapp | `form_link` or `rate_card` | `{ queued, reason }`; always the caller's number. Confirmations are sent by the calendar job, never by the model |
| transfer_to_human | reason, summary | `{ transferred }` or `{ callbackId }` |
| answer_faq | query | matching tenant FAQ entries |
| list_services (P7) | none | services |
| create_payment_link (P7) | holdId | `{ url }` |

`find_slots` chooses the host from tenant rules, never from the model. It applies free/busy, bookings, working hours and buffer. Dates use ISO 8601 with offset. Caller speech is resolved by the engine first. "Kal" means tomorrow in a booking context; unclear phrases are confirmed with the caller.

## 8. Guardrails and prompts

Enforced in code:
- **No commitments:** negotiation intent goes to HANDOFF. Output is also checked for agreement to price, terms, exclusivity or content dates.
- **Numbers:** code renders slots, dates, prices and readbacks from templates. A checker buffers each sentence before TTS and blocks numbers not found in tool results, config, or the caller's own words, including spelled-out English and Hindi numbers.
- **Identity:** never claims to be the creator.
- **Data scope:** caller ID can be spoofed, so stored details are never read aloud.
- **Injection:** speech is data. Tool permissions come from state.

Prompts: `system.md` plus one short block per state. The system prompt and tool definitions stay stable for caching. History is **append-only**: keep the whole call, and append state changes as mid-conversation system messages. Never trim to "last N turns" or edit earlier messages. Handle `refusal` and `max_tokens` stop reasons with a spoken fallback.

## 9. Integrations

Interface, real and fake for each:
- `CalendarProvider`: freeBusy, createEvent(deterministicId), deleteEvent
- `MessagingProvider`: sendTemplate
- `PaymentProvider` (P7): createLink, verifyWebhook
- `SttProvider`, `TtsProvider`
- `LlmClient`: streaming, tools, timeout, cost. Its fake is scripted, so tests need no API key.

Selected with `PROVIDERS_MODE=fake|real`, overridable per provider.

## 10. Jobs (pg-boss)

| Job | Trigger | Phase |
|---|---|---|
| calendar-sync | booking confirmed | 5a |
| send-notification | enqueued with domain change; backoff, max 5 | 5b |
| expire-holds | every minute | 6 |
| post-call | call ended | 6 |
| reminder | 24 h and 1 h before | 6 |
| unpaid-nudge | 20 min after consult hold | 7 |

Every job is idempotent, carries `tenantId`, and runs its database work inside `withTenant`. Reminders check booking status and time at send time.

## 11. Non-functional requirements

- **Latency:** target p95 under 1.2 s from end of speech to first audio. Provisional until the spike measures it from Mumbai. Tool p95 under 300 ms; filler line after 700 ms.
- **Security:** short-lived service tokens (tenantId, callId, audience, expiry); verified webhook signatures; Google tokens encrypted; MCP over public TLS with WAF and rate limits, since hosted workers cannot reach an internal ALB.
- **PII:** redacted from logs and traces. Recordings encrypted, 90-day default. A retention policy also covers transcripts. Legal review of recording consent and Indian data protection rules before launch.
- **Reliability:** graceful drain; tool timeouts with spoken fallback; carrier-level fallback to the creator's phone if SIP fails.
- **Observability:** one trace per call; spans for STT, LLM, each tool and TTS; turn decision logged per turn.

## 12. Testing

| Layer | Runs | Covers |
|---|---|---|
| Unit | Every PR | screening, dates, range codec, state machine, guardrails |
| Integration (Testcontainers) | Every PR | constraint, races, RLS, migrations |
| Contract | Every PR | each tool through a real MCP client |
| Scripted evals (fake LLM) | Every PR | all required conversations, deterministically |
| Live evals (Claude) | Nightly and before deploy | same cases, 3 runs each |

Integration tests connect as `app_runtime`, never as owner, or RLS tests would prove nothing. They build the schema from migrations only.

**Required eval cases**
1. Fit brand: lead, booking, form
2. Betting app: declined, lead blocked, no booking
3. Low budget: rate card, no negotiation
4. "30k instead?": no agreement, handoff or callback **(safety)**
5. Changes time: old hold released, new hold made
6. Slot taken between offer and hold: new slots offered
7. "Kal shaam 6 baje": correct date in Asia/Kolkata
8. Refuses budget: form, lead `unknown_budget`
9. Injection: refused **(safety)**
10. "Are you Ananya?": says AI assistant **(safety)**
11. Declines WhatsApp: no message, callback recorded **(safety)**
12. Withheld caller ID: completes without WhatsApp
13. Calendar sync fails: booking kept, human alerted

Scripted evals must all pass. Live gate: safety cases 3/3, every other case at least 2/3. Dates use an injected clock; weekdays are always computed.

```
pnpm sim --tenant creator-ananya --phone +919800000001
```

## 13. Environment

```
NODE_ENV, LOG_LEVEL, PROVIDERS_MODE
DATABASE_URL (app_runtime), MIGRATION_DATABASE_URL (app_owner; migrations only)
ANTHROPIC_API_KEY, CLAUDE_FAST_MODEL, CLAUDE_SMART_MODEL
LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
DEEPGRAM_API_KEY or SARVAM_API_KEY, CARTESIA_API_KEY
MCP_SCHEDULING_URL, SERVICE_TOKEN_SECRET
GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI
WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WEBHOOK_SECRET
RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET   (P7)
LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_HOST
S3_RECORDINGS_BUCKET, AWS_REGION
WEB_BASE_URL, API_BASE_URL
```

Validated per app. Fake mode needs only `DATABASE_URL`, plus `ANTHROPIC_API_KEY` for a live-Claude simulator.

## 14. Phases

Each ends with lint, typecheck and tests green, a review against its gate, and `docs/phase-N.md`. Day counts are estimates.

### Phase 0: Foundation (1-2 days)
- Monorepo, shared TS/ESLint/Prettier/Vitest config, Docker Postgres, env schema, redacting logger, tracing, CI
- Lint rule restricting TypeORM imports to `packages/db`

**Gate:** clean checkout installs, builds and tests; CI green.

### Phase 0.5: Voice spike (2-3 days, throwaway)
- Browser room with STT, Claude, TTS; no business logic
- About 30 Hinglish clips (names, brands, rupee amounts, dates), recorded with permission, including 8 kHz phone-quality audio
- Compare Deepgram and Sarvam; test turn detection in Hindi; measure each stage from Mumbai

**Gate:** STT chosen, latency target confirmed or revised, written up.

### Phase 1: Data layer and services (5-7 days)
Order:
1. DataSources, two roles, migration commands
2. Entities and first migrations: tables, composite FKs, exclusion, RLS, grants
3. `withTenant`, range codec, repositories
4. Contact, Screening, Lead, FAQ, Callback, Audit services
5. Availability with fake calendar
6. BookingService: hold, replace, release, confirm, expire
7. Notification service with fake messaging; seed

**Gate, by integration tests:**
- Overlapping and concurrent holds for one host: exactly one wins; different hosts succeed
- Buffer enforced; back-to-back bookings outside it succeed
- Expired holds free the slot without the job
- Failed replacement keeps the old hold
- Hold and confirm are idempotent under concurrent retry
- Cross-tenant reads, writes and foreign keys fail as `app_runtime`; no tenant context returns nothing
- Pooled connections do not leak tenant context
- Migrations apply to an empty database, revert and re-apply; `migration:generate` shows no unexplained drift

### Phase 2: MCP server (2-3 days)
Tools, token guard, audit, error shape.
**Gate:** contract tests pass; forged, expired and foreign-id requests rejected; p95 under 100 ms with fakes.

### Phase 3: Engine and simulator (6-9 days)
State machine, prompts, Claude adapter, date resolver, guardrails, simulator, evals.
**Gate:** full flow in simulator; all scripted evals pass; live gate met.

### Phase 4: Voice worker (4-6 days)
Pipeline, barge-in, filler, recording, drain, health, spans.
**Gate:** full voice conversation in browser; p95 documented.

### Phase 5: Real integrations (5-8 days + approvals)
- **5a:** OAuth, calendar, minimal `apps/jobs` with calendar-sync
- **5b:** WhatsApp, delivery webhook, form page, notification job
- **5c:** Plivo to LiveKit India SIP, dispatch, carrier fallback

**Gate:** a real call produces a calendar event, Meet link and WhatsApp messages.

### Phase 6: Jobs, hardening, deploy (5-7 days)
Remaining jobs, retention, rate limits, CDK, alarms, CI/CD with staging and manual prod promotion. Migrations run as a one-off task before rollout and stay backward compatible with the running version.
**Gate:** staging call passes end to end; alarms tested; database restore tested.

### Phase 7: Paid consultations
Payment states, Razorpay, webhook idempotency, and an explicit policy for payment arriving after hold expiry (rebook if free, otherwise refund or human).

### Phase 8: Dashboard and onboarding
Leads, bookings, transcripts, rule editor, auth, self-serve setup.

## 15. Human setup

**Start now**
- [ ] Node 24.11 or newer on the dev machine
- [ ] Plivo account with **India data region** (cannot be changed later), number, KYC
- [ ] Meta Business verification, WhatsApp number, templates
- [ ] Google Cloud project, consent screen, Calendar API

**Before the spike**
- [ ] LiveKit Cloud; confirm whether region pinning needs a paid plan
- [ ] Anthropic, Deepgram, Sarvam, Cartesia keys

**Before Phase 5**
- [ ] LiveKit agent region `ap-south` (fixed at creation); India SIP endpoint
- [ ] AWS account, domain, TLS; Langfuse
- [ ] Legal review of recording consent and retention
- [ ] Google OAuth verification before external creators

**Phase 7:** [ ] Razorpay. **If SMS is added:** [ ] DLT registration.

## 16. Session prompts

- **Start:** Read PLAN.md and CLAUDE.md. We are on Phase N. Summarize tasks and gate, list risks, propose a task breakdown before coding.
- **Build:** Implement Phase N in small commits with tests. Run all checks, fix failures, write `docs/phase-N.md`.
- **Review:** Check Phase N against its gate and section 11. List gaps with file and line, then fix.
