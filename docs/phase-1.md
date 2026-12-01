# Phase 1: Data layer and services

## Built

- `@cva/shared`: domain errors, UUID v7, timezone helpers.
- `@cva/core`: screening, availability, booking, contacts, leads, callbacks, FAQ, notifications, audit. It depends on interfaces, never on TypeORM.
- `@cva/db`: 17 tables, 2 migrations, tenant-scoped unit of work, repositories, range codec, seed, and `db:*` commands.
- `@cva/integrations`: fake calendar and messaging.

## Gate

| Requirement                                                 | Evidence                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------- |
| Concurrent holds: exactly one wins; different hosts succeed | `booking.test.ts`: 12 simultaneous callers, and a direct SQL insert |
| Buffer enforced                                             | Service boundaries at 44/45 minutes, plus the constraint            |
| Expired holds free the slot without the job                 | `booking.test.ts`                                                   |
| Failed replacement keeps the old hold                       | `booking.test.ts`, including two calls swapping slots               |
| Idempotent hold and confirm under concurrent retry          | `booking.test.ts`                                                   |
| Screening decisions match the rules                         | `rules.test.ts`                                                     |
| Cross-tenant access impossible as `app_runtime`             | `isolation.test.ts`, `defense.test.ts`                              |
| Pooled connections do not leak the tenant                   | `isolation.test.ts`, with a pool of one                             |
| Migrations apply, revert, re-apply; no drift                | `migrations.test.ts`                                                |

186 tests. 30 distinct deliberate breakages of booking, consent, isolation and migration code were tried. At first, four survived and one did not apply. After adding tests, all 30 are caught. The full suite passed 30 consecutive runs after a test-data collision was fixed.

## Deviations

- **Order:** built before the voice spike (D1).
- **`app_resolver` role added:** `FORCE` row-level security also restricts the owner, so owner-owned lookups would return nothing.
- **Job queue:** confirming records pending work in the booking row. pg-boss arrives in 5a.
- **Time:** expiry uses the injected application clock, not database `now()`, so tests and evals are deterministic. Servers need synchronized clocks.
- **Deliverables:** a request with no allowed deliverable is screened as `blocked`.
- **Budget:** the top of the brand's range decides; a lone figure is used as given.
- **NestJS:** not used here. Modules wrap these services in later phases.
- TypeORM and domain interfaces are separate, so rows are mapped and parsed with Zod.

## Open issues

- A worker that dies between claiming and sending leaves a notification in `sending`. Phase 5b needs a reclaim rule; WhatsApp sends cannot be made exactly-once.
- Slot offers accumulate. Phase 6 needs a retention job, and a role allowed to delete.
- Form tokens and payments have tables but no services until 5b and 7.
- FAQ matching is by shared words; it does not understand synonyms or Hindi script for English questions.
- `pg` prints a deprecation warning from TypeORM's schema inspector, used only by the drift test. It matters before a move to pg 9.
- The seed phone number is a placeholder.
