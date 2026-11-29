# Demo data CLI

Historical seeding is also available as `pnpm test:cli seed`. For continuous
server heartbeats and application/website events, use the [testing CLI](../cli/README.md).

Run from the repository root after `pnpm install`. Use a development PostgreSQL
database with Tianji migrations applied. The command reads `DATABASE_URL` from
your environment, falling back to `src/server/.env`, just like the server.
The server does not need to be running.

Find your workspace ID in **Settings > Workspace**. A workspace must already exist;
the tool never chooses a workspace automatically.

```sh
# Inspect options or preview without connecting to the database.
pnpm seed --help
pnpm seed all --workspace-id <workspace-id> --count 200 --days 1 --dry-run

# Create both an application and a website with activity in the last 24 hours.
pnpm seed all --workspace-id <workspace-id> --count 200 --days 1

# Populate only the module you are working on.
pnpm seed application --workspace-id <workspace-id> --count 50 --days 7
pnpm seed website --workspace-id <workspace-id> --count 500 --days 30

# Append another 200 sessions to the website currently open in the dashboard.
pnpm seed website --workspace-id <workspace-id> --website-id <website-id> --count 200 --days 1
```

The target defaults to `all`. `--count` is the number of users/sessions **per
resource**, from 1 to 5000 (default 200); `--days` is the history window, from 1 to
365 (default 1, the last 24 hours). Each user has a name, example email, plan and company, several
page/screen views, and a custom event with a plan property. Device, language,
location and version values vary. Session times are randomly scattered across
the requested window, so hourly traffic varies instead of following fixed intervals.
Each session's events span one minute; one session ends at the current time so
realtime views also have data. Page/screen view counts are random as well.

By default, each run creates new resources named `Demo App ...` and/or
`Demo Website ...`. To populate an existing website, use the `website` target
with `--website-id` from its dashboard URL. The website must be active and belong
to the specified workspace. Repeating this command appends new sessions and
events to that website; without `--website-id`, it creates new resources.
Existing data is preserved, and no login accounts are created. The output includes
the target IDs and dashboard paths. All rows and a workspace audit entry are
written in one transaction; failure rolls back the entire run. Delete a demo
resource through its dashboard settings when you no longer need it.

This is a local developer command with direct database access, not a remote
`tianji-cli` command. It seeds PostgreSQL application/website analytics only;
it does not seed ClickHouse, billing, monitoring, or other modules. For website
dashboards, run the development server without `CLICKHOUSE_URL` so analytics
queries read the seeded PostgreSQL data. Dry-run checks arguments and prints the
intended scope; it does not validate database access or whether the workspace
or website exists.

The old server command still works with an explicit workspace:

```sh
pnpm --filter @tianji/server db:seed:website --workspace-id <workspace-id>
```

Run the focused tests without a database:

```sh
pnpm --filter @tianji/server exec vitest run tests/seeds/demo.spec.ts
```
