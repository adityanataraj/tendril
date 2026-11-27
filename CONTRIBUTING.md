# Contributing to Tendril

Thanks for helping! A few guidelines keep the project easy to work on.

## Setup

See "Local development" in the [README](README.md). In short: Node 22+, pnpm 10, PostgreSQL, Redis, then `pnpm install && pnpm db:migrate && pnpm dev`.

## Where things go

- **Business rules** (scoring, retention math, trigger logic, parsing) belong in `packages/core` as pure functions with unit tests. They should have no database or network access.
- **Data access and side effects** live in `apps/api/src/services`. Routers (`trpc/routers`, `rest/`) should stay thin: validate input, check permissions, call a service.
- **Every write** that changes customer data goes through a service function, so audit logging, revenue tracking, webhooks and health recalculation happen consistently.
- **Schema changes**: edit `packages/db/src/schema.ts`, run `pnpm db:generate`, and commit the generated SQL migration.
- **Integrations** go in `apps/api/src/integrations/<name>.ts`. Accept an injectable `fetch` so they can be tested without network access (see `engine.test.ts`).

## Before opening a pull request

```bash
pnpm typecheck
pnpm test
pnpm build
```

Add tests for new behaviour. API tests run against a real Postgres database (`tendril_test`), and background jobs run inline during tests.

## Reporting security issues

Please don't open public issues for vulnerabilities. Email the maintainers or use GitHub's private vulnerability reporting instead.

## License

By contributing you agree that your contributions are licensed under the AGPL-3.0 (or MIT for `packages/sdk`).
