# Development testing CLI

Run `pnpm test:cli --help` from the repository root after `pnpm install`.
This CLI provides historical fixtures and continuous HTTP simulations for server
status, application analytics, and website analytics. It is separate from the
published Worker management CLI (`tianji-cli`). No additional dependencies are needed.

## Historical fixtures

Use a development PostgreSQL database with migrations applied and an existing
workspace. Find the workspace ID in **Settings > Workspace**.

```sh
pnpm test:cli seed all --workspace-id <workspace-id> --count 200 --days 1 --dry-run
pnpm test:cli seed all --workspace-id <workspace-id> --count 200 --days 1
pnpm test:cli seed website --workspace-id <workspace-id> --website-id <website-id> --count 200 --days 1
```

Seeding reads `DATABASE_URL` from the environment or `src/server/.env`, creates
new Demo resources by default, and prints their IDs. To append to the website
currently open in the dashboard, use `seed website --website-id <website-id>`;
existing data is preserved, and the website must belong to the workspace.
Session times are randomly scattered
over the last 24 hours by default; use `--days` for a longer history window.
It does not need a running server.
The existing `pnpm seed` alias still works. See the [seed guide](../seeds/README.md)
for transaction, cleanup, and PostgreSQL/ClickHouse details.

## Continuous simulations

Start Tianji separately with `pnpm dev`. Live commands require an explicit base
URL and existing development resource IDs; they do not read database credentials
or create application/website resources. Use IDs printed by `seed` or shown in
the dashboard URLs. The URL may include a deployment path prefix.

```sh
# Keep a synthetic server online, updating CPU, memory, and network metrics.
pnpm test:cli server --url http://localhost:12345 --workspace-id <workspace-id>

# Observe online -> offline shortly after stopping the command.
pnpm test:cli server --url http://localhost:12345 --workspace-id <workspace-id> --name test-cli-server --interval 2 --offline-after 10 --duration 60

# Report identified users, screen/page views, and custom events continuously.
pnpm test:cli application --url http://localhost:12345 --application-id <application-id> --users 10 --interval 1
pnpm test:cli website --url http://localhost:12345 --website-id <website-id> --users 10 --interval 1

# Bounded run for an automated smoke test.
pnpm test:cli application --url http://localhost:12345 --application-id <application-id> --duration 30
```

Run the server and event commands in separate terminals to exercise both together.
Without `--duration`, they continue until Ctrl+C or SIGTERM. Signals and duration
expiry cancel pending requests and interval waits, then print a summary.

- `server` posts to `/serverStatus/report` with the reporter version header. Its
  name is stable across ticks and runs (`test-cli-server` by default). Use another
  `--name` for each additional server. Reusing a name updates the same server entry;
  choose names reserved for tests. The offline threshold defaults to ten times
  the interval. Metrics are synthetic and never read local machine information.
- `application` and `website` post to their `/api/<module>/send` routes. One user
  is selected per tick, cycling through `--users` (default 5). Each user is
  identified once, then reports two views followed by a `test_action` custom event,
  repeating continuously. Distinct user agents and per-user session tokens keep
  sessions separate on the same IP. Test identities remain stable across runs.
- Intervals are in seconds (server default 5, events default 1). Requests run
  sequentially; a slow service reduces the rate instead of building a queue.
  `--request-timeout` defaults to 10 seconds. A failed request is counted and the
  next tick continues, allowing recovery after service interruptions. Events are
  not replayed after ambiguous failures, since a timeout may occur after a write.
- The summary counts requests, accepted requests (including profile reports),
  failures, cancellations, accepted heartbeats, and accepted events. A run with
  any failed request exits with code 1; a clean duration expiry or Ctrl+C exits
  with code 0. Cancelled requests have an unknown server-side outcome. Output
  never includes session tokens or upstream response bodies.

These commands submit real test data. They cover these three ingestion paths,
not every Tianji module or load testing. There is no automatic data cleanup.
Delete seeded resources through their dashboard settings when finished; stopped
test servers become offline and can be cleared from the server dashboard.

## Verification boundaries

An accepted heartbeat confirms the report endpoint responded; check the server
dashboard for cache updates and online/offline behavior. The heartbeat endpoint
does not validate workspace existence, so use a real workspace ID. An accepted
application event has completed the synchronous write path. Website events are
queued for batch persistence: HTTP acceptance alone does not prove they reached
PostgreSQL/ClickHouse or became visible in a dashboard. Inspect the target
dashboard or database when validating end-to-end behavior.

Focused tests use an isolated local HTTP server and do not need a database:

```sh
pnpm --filter @tianji/server exec vitest run tests/cli/live.spec.ts tests/seeds/demo.spec.ts
```

They cover protocol payloads, stable sessions, continuous reporting, HTTP errors,
request timeouts, cancellation, and argument validation. Live verification must
separately exercise real Tianji routes with a disposable database and cache; do
not describe a mock HTTP test as proof of real event persistence.
