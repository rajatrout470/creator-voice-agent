# Phase 2: MCP server

## Built

- `@cva/shared`: service tokens (HS256, 60 seconds, one audience, bound to a tenant and call).
- `@cva/scheduling-intake`: strict Zod schemas for the 11 MVP tools. It imports no domain code, so the engine can use it.
- `apps/mcp-scheduling`: MCP v2 over Streamable HTTP, stateless, with health and readiness endpoints.
- `@cva/db` now exports a small facade. The TypeORM `DataSource` is private to the package.

## Gate

| Requirement                                           | Evidence                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| Each tool through a real MCP client                   | `contract.test.ts`, "each tool"                             |
| Forged, expired and unauthenticated requests rejected | `contract.test.ts` and `service-token.test.ts`              |
| Ids from another tenant or call rejected              | `contract.test.ts`, "ids from elsewhere"                    |
| Audit event for every call, including invalid ones    | `contract.test.ts`, "audit" and "errors"                    |
| One error shape                                       | Every failure in the tests is parsed with the shared schema |
| p95 under 100 ms with fakes                           | 10 to 21 ms locally, 40 sequential calls per tool           |

247 tests. 29 deliberate breakages were tried: 28 are caught. The other removes one of two overlapping audience checks, and is equivalent. The first CI run failed: a Phase 1 test's cleanup expired holds belonging to other test files. It was reproduced, and the test's cleanup is now limited to its own tenants. After that, the full suite passed 25 consecutive local runs.

## Decisions

- **Low-level MCP server.** The SDK sends thrown error messages to the client and would answer invalid input itself, so calls are caught, validated and audited in one place.
- **MCP 2026-07-28 only.** Older protocol versions, browsers, streams and bodies over 64 KB are refused.
- **The model cannot send a booking confirmation.** Only the calendar job will, once the meeting link exists.
- **Plain `node:http`, not NestJS.** The server has three routes.
- **An audit failure is logged but does not fail the call**, because the work is already done.

## Open issues

- **Starting a call (needed at the start of Phase 3).** The worker and simulator have no database access, so something must turn a dialed number into a tenant and call. Proposed: an authenticated `POST /calls` on this server.
- **Shared secret.** Anyone holding it can mint a token for any tenant. The `POST /calls` endpoint should return the token, so that workers never hold the secret. It also needs rotation.
- A timed-out tool may still finish. All tools are safe to repeat.
- A token is accepted after its call has ended, until it expires.
- `transfer_to_human` always records a callback. Live transfer arrives with the voice worker.
- The form link has no token or URL until 5b.
- Shutdown closes the port at once. Phase 6 must add a delay matched to the load balancer.
- There is no rate limiting until Phase 6.
