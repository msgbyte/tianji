# Contributor Guide

## Language

- English is the primary language for all repository content, including documentation, PRDs, plans, code comments, examples, UI source strings, and commit/PR text.
- Write new and updated content in English regardless of the language used in the request, unless another language is explicitly required. Follow the translation and localized-test-fixture rules below for localization.

## Development Tips
- Install Node.js 22.14.0+ and pnpm 9.7.1.
- Run `pnpm install` in the repo root to bootstrap all workspace packages.
- Use `pnpm dev` to start the server and client concurrently for local development.
- Run `pnpm build` to generate production assets.
- Prefer reusing existing hooks, components, utilities, and other project assets instead of creating new implementations.

## Database Migrations
- All migrations must be generated and managed exclusively through the Prisma CLI, based on changes to `schema.prisma`.
- Do not manually create migration directories or SQL files, edit generated migration SQL, or add custom SQL or data backfills to migrations.

## Serialization Boundaries
- Treat all tRPC HTTP inputs as JSON wire values; objects such as `Date` arrive in their serialized form unless a transformer is explicitly configured.
- For date inputs, use `z.coerce.date<Date>()` at the server boundary, or validate an ISO date string and convert it before use.
- Cover the serialized wire value in route tests. Do not test date inputs only by passing a native `Date` directly to a caller.

## Translation Files
All user-facing copy must be written in English and wrapped with the project's `t()` translation function. Do not add Chinese copy directly in source code.

Do not use `{{count}}` as a translation interpolation variable. Use `{{num}}` or another descriptive name, with a matching key in `t()` options, for example: `t('{{num}} items', { num: total })`.

When generating code, **do not modify** any JSON files in `src/client/public/locales`. These translations are managed separately.

## Audit Logs
- Record every successful authenticated persistent create, update, and delete operation, plus permission and API key changes, in the workspace audit log.
- Prefer the shared audited workspace mutation procedures. If an endpoint bypasses them, write the audit log explicitly after success. Include the actor, action, target, and redacted changed fields; never persist secrets.

## Testing Instructions
- CI configuration is under `.github/workflows`.
- Run `pnpm check:type` and `pnpm build` to mirror CI checks.
- Execute `pnpm test` to run Vitest across packages (or `pnpm -r test` for individual packages).
- Focus on one test with `pnpm vitest run -t "<test name>"`.
- Do not use Chinese text in test cases; use Spanish for localized test fixtures and assertions.

## Development Testing CLI

- Use `pnpm test:cli --help` for the dedicated repository testing CLI. Implementation and documentation are in `src/server/tests/cli/`; this is separate from the published Worker management CLI.
- Use `pnpm test:cli seed all --workspace-id <id> --count 200 --days 1` to create application and website fixtures randomly scattered over the last 24 hours (the default window). Use `--days` for longer history and add `--dry-run` to preview. `pnpm seed` remains an alias. Seeding uses `DATABASE_URL` from the environment or `src/server/.env`, creates new Demo resources, prints their IDs, and writes an audit entry in the same transaction. Use a development database; historical seeding targets PostgreSQL only.
- To append fixtures to an existing website, use `pnpm test:cli seed website --workspace-id <id> --website-id <id> --count 200 --days 1`. Use the website ID from the user's current dashboard URL; omitting it creates a different resource. The website must be active and belong to the workspace. Existing rows are preserved.
- Use `pnpm test:cli server --url http://localhost:12345 --workspace-id <id>` to continuously report synthetic server heartbeats and changing metrics. `--name` selects the stable server identity; reserve test names to avoid replacing an existing server's status. Stopping heartbeats makes the server offline after `--offline-after` seconds (default: interval times ten).
- Use `pnpm test:cli application --url http://localhost:12345 --application-id <id>` or `pnpm test:cli website --url http://localhost:12345 --website-id <id>` to continuously report identified users, views, and custom events through the real HTTP ingestion routes. These commands require existing resource IDs and a running Tianji server.
- Live modes support `--interval`, `--duration` (seconds; default unlimited), and `--request-timeout`. Event modes support `--users`. Run server and event commands in separate terminals to exercise them together. Ctrl+C/SIGTERM stops the loop and prints counts; any failed request makes the exit code nonzero. There is no automatic cleanup.
- Keep HTTP acceptance, persistence, and dashboard verification distinct. Heartbeats use the cache and do not validate workspace existence; website events are queued for batch persistence. These commands cover server status and application/website analytics, not every Tianji module.
- Run focused checks with `pnpm --filter @tianji/server exec vitest run tests/cli/live.spec.ts tests/seeds/demo.spec.ts`. These tests use a local HTTP fixture or mocked database; verify real persistence and online/offline transitions separately against disposable services.

## PR instructions
- Title your PR using Angular commit style, e.g. `feat: add new feature`.
