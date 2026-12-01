# CLAUDE.md: Creator Voice Agent

Read `PLAN.md` first. It is the source of truth. Work one phase at a time.

## Commands (created during the phases shown)
- Install: `pnpm i`
- Local DB: `docker compose up -d`
- Database, first time: `cp .env.example .env && pnpm db:bootstrap`
- Migrate and seed: `pnpm db:migrate && pnpm db:seed`
- Checks, before saying a task is done: `pnpm lint && pnpm typecheck && pnpm test`
- Evals (Phase 3+): `pnpm evals` (scripted), `pnpm evals:live` (Claude, costs money)
- Simulator (Phase 3+): `pnpm sim --tenant creator-ananya --phone +919800000001`

## Hard rules
1. **Tenant safety:** `tenantId` and `callId` come only from the verified service token or call metadata, never from tool arguments or LLM output. Ids passed to tools must belong to that tenant and call.
2. **Numbers come from code:** spoken prices, budgets, dates and times come from tool results or config, rendered by templates.
3. **No commitments:** negotiation goes to HANDOFF.
4. **Business logic lives in `packages/core`.** Handlers, controllers and jobs are thin.
5. **Providers sit behind interfaces** with fakes. Everything runs with `PROVIDERS_MODE=fake`.
6. **Never bypass `BookingService`.** The Postgres exclusion constraint is the final guard. Booking writes are idempotent.
7. **Validate edges with Zod:** env, config, tools, DTOs, webhooks, LLM output, raw SQL results.
8. **No secrets or raw PII** in logs or traces.
9. **Time:** store UTC; speak in the tenant timezone; read dates back in full with a computed weekday.
10. **Voice style:** short sentences, no markdown, spoken numbers, max 3 options.
11. **WhatsApp needs recorded consent** from the caller.

## TypeORM rules
- Only `packages/db` imports TypeORM. `engine` and `agent-worker` never depend on it.
- `synchronize` and `migrationsRun` are `false` everywhere, including tests.
- Review all generated migrations. Hand-write extensions, exclusions, RLS, grants, composite FKs and partial indexes.
- Never edit a merged migration; add a new one.
- All tenant queries run inside `withTenant`. Never expose a raw `DataSource`.
- Runtime and tests connect as `app_runtime`, never the owner role.
- Reject undefined or null filter values.
- No cascades, eager or lazy relations. No `save()` on bookings.
- Declare an explicit type on every `@Column`.
- No network calls inside a transaction. `withTenant` may rerun its work after a deadlock.
- New tables need RLS (enabled and forced), a policy, grants and a tenant-scoped foreign key. Tests enforce this.
- Map Postgres errors by code (`23P01` overlap, `23505` unique), never by message.

## Claude API rules
- Model IDs come from env. Set effort explicitly.
- Conversation history is append-only; state changes are appended system messages.
- Keep system prompt and tool definitions stable for caching.
- Handle `refusal` and `max_tokens` stop reasons.

## Working style
- Check docs or installed types for external APIs. Pin exact versions.
- Small commits. One-line reason for each new dependency.
- Write tests with the code. Test booking races and tenant isolation first.
- If the plan is ambiguous or wrong, stop and ask with a proposed default.
- End each phase with `docs/phase-N.md`: built, deviations, open issues.

## Conventions
- TypeScript strict, ESM, Node 24. NestJS modules per domain.
- Typed domain errors in `packages/shared/errors`, mapped at the edge.
- UUID v7 ids, generated in code.
- One trace per call; a span per turn and tool call.
