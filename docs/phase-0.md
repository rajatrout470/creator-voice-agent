# Phase 0: Foundation

## Built

- pnpm + Turborepo workspace with all 15 packages from PLAN.md. Only `config` and `shared` contain code; the rest are placeholders.
- `@cva/config`: `loadEnv(app)` validates only what each app needs, with per-provider fake/real modes. Errors never include values.
- `@cva/shared`: redacting logger (pino is not exposed) and tracing that redacts every exported span.
- Lint rules and tests for the layering in PLAN.md section 3.
- Postgres 16 through Docker on `127.0.0.1:5445`.
- GitHub Actions: lint, typecheck, build and test, with actions pinned by commit.

## Verified

- 70 tests, lint, typecheck and build on macOS and in a clean native Linux (arm64) container with a frozen lockfile.
- Eight deliberate breakages of redaction, env safety and import rules were each caught by the tests.
- Postgres starts, and `btree_gist` can be installed.

## Gate status

- Clean checkout installs, builds and tests: **met**
- CI green: **not yet verified**. No GitHub remote exists, so the workflow has never run.

## Deviations and decisions

- TypeScript 6.0.3, not 7: typescript-eslint 8.74 supports versions below 6.1.
- OpenTelemetry 2.12.1 and API 1.9.1, not 3.x: LiveKit Agents and Langfuse need 2.x. `sdk-trace-node` 2.12.0 is marked deprecated upstream; revisit when they move.
- pnpm 10.34.9, pinned by hash. Node 24.23.0 is downloaded by pnpm for this project only.
- Production refuses fake providers. Razorpay variables arrive with Phase 7.
- Both STT keys are supported until the spike chooses a provider.
- The spans' exporter is injected; Langfuse is connected in Phase 4.

## Open issues

- An emulated x86 container run was killed (exit 137, probably memory: the Docker VM has 4 GB). GitHub's x86 runners will be the first x86 check.
- Redaction is pattern-based. It cannot detect names or spoken-out numbers in free text, so never log transcripts under arbitrary keys. Ten or more digits in a row are treated as a phone number.
- `app_owner` and `app_runtime` in `.env.example` are created in Phase 1.
