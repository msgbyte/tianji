# Common Worker operations

## Contents

- [Connect and inspect](#connect-and-inspect)
- [Create, pull, and deploy](#create-pull-and-deploy)
- [Test drafts and execute saved code](#test-drafts-and-execute-saved-code)
- [Read logs and troubleshoot](#read-logs-and-troubleshoot)
- [Manage environment variables](#manage-environment-variables)
- [Configure schedules](#configure-schedules)
- [Review and roll back revisions](#review-and-roll-back-revisions)
- [Pause, resume, and delete](#pause-resume-and-delete)

## Connect and inspect

Self-hosted servers require `ENABLE_FUNCTION_WORKER=true` and a server restart. Select the intended workspace in the dashboard. Start at `/worker`; creation is `/worker/add`, details `/worker/{workerId}`, and editing `/worker/{workerId}/edit` or `/worker/{workerId}/editor`.

For OpenAPI, use an API key whose user has the required workspace permissions. Obtain credentials through the user's existing secure configuration; do not paste or print them. The following shell examples assume `TIANJI_SERVER_URL`, `TIANJI_WORKSPACE_ID`, and `TIANJI_API_KEY` are already set. `TIANJI_SERVER_URL` is the instance URL without the `/open` suffix. These variables are conventions for the examples, not CLI configuration.

Before inspecting or deleting a Worker through OpenAPI, retrieve the target's live OpenAPI document.

```bash
curl --fail-with-body --silent --show-error \
  "${TIANJI_SERVER_URL%/}/open/_document"
```

Check `paths`, parameters, security and the server URL. Keep authenticated requests on the intended instance. If the document is unavailable, use the dashboard. Inspect the current code, active state, schedule, environment variables and module pins before changing an existing Worker.

Use the signed-in dashboard for all code changes, visibility changes, tests, manual execution, activation, rollback, and shared module validation and publication. API keys and Bearer tokens cannot perform these actions. Do not call internal tRPC endpoints directly or forward browser cookies to an API client.

## Create, pull, and deploy

### Dashboard

Use **Add Worker**, enter its name and code, configure variables, test with representative payloads, then save with the intended active state. Use plain JavaScript in the dashboard unless the server enables `ENABLE_FUNCTION_WORKER_TYPESCRIPT_SUPPORT=true`. Local CLI projects compile TypeScript into a bundle.

### CLI

Check the installed CLI before use:

```bash
tianji --help
tianji worker --help
tianji login
tianji worker init my-worker
cd my-worker
npm install
npm run build
```

If the CLI is unavailable, build it from the Tianji repository using its documented prerequisites (Node.js 22.14+ and pnpm):

```bash
git clone https://github.com/msgbyte/tianji.git
cd tianji
pnpm install
pnpm --dir packages/cli build
cd packages/cli
pnpm link --global
```

`tianji login` saves the server URL, workspace ID, and API key in `~/.config/tianji/config.json`. Do not print that file. Check the project's `.tianjirc` before pulling to confirm the target.

- `tianji worker pull <worker-id>` downloads deployed **compiled JavaScript** into `src/index.ts`; it does not recover original source files or dependencies. Use a clean directory or review local changes first. If the generated template already contains that file, inspect it before rerunning with `--overwrite`; that flag discards the existing file. Check `.tianjirc` after a failed pull, since initialization may already have changed it.
- To publish a local build, review `dist/index.js` and paste it into the dashboard editor. Preserve visibility, active state, schedule, variables, owner, and module pins unless the user requested changes. Verify the saved settings afterward.

## Test drafts and execute saved code

### Draft test

Use the dashboard editor's **Test with Current Code** action. Check valid and invalid inputs and important external-service errors. Inspect the test result and logs.

Only a workspace owner or admin may test new or changed code, module bindings, or variables. A member with write access or the Worker's owner may test an unchanged Worker without Secret variables. Tests can use saved Text values but never load saved Secrets. For drafts, imports preserve existing pins for used aliases.

Tests use `context.type === 'test'` and isolated KV. The workspace audit log records the outcome. Tests do not save code, configuration, or normal execution-history records. Public HTTP(S) requests can still have real effects. Private networks, cluster service addresses, cloud metadata, redirects, and proxy overrides are blocked. Do not substitute a manual execution for a rejected test.

### Public HTTP invocation

New Workers default to **Private**. Only enable **Public** visibility when explicitly authorized. Anyone can invoke an active Public Worker without Tianji credentials. This runs saved code with the saved environment and live KV. Never substitute a public call for a draft test.

For webhooks, configure the sender to use the Worker URL. Verify the sender and validate the payload before taking action. Example request:

```bash
curl --request POST --header 'Content-Type: application/json' \
  --data '{"message":"hello"}' \
  'https://<your-tianji-host>/api/worker/<workspace-id>/<worker-id>'
```

The endpoint accepts `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. JSON body fields override matching query parameters in `payload`. Only `context.type === 'http'` includes `context.request` with `method`, `url`, and `headers`. Tianji filters credentials such as session cookies.

Check the response and execution logs. HTTP `400` indicates an inactive Worker, `403` private visibility, `404` an unknown Worker, `429` rate limiting, and `500` an execution failure.

### Manual execution

Choose **Execute** on an active Worker, or use **Execute Preview** with payload fields. These run **saved code** with `context.type === 'manual'`, the saved environment and live KV. Replaying a prior input also runs the current saved code. Verify the outcome in execution history.

## Read logs and troubleshoot

Open the Worker's **Executions** tab, find the relevant timestamp/trigger, and open its detail panel to inspect status, result/error, logs, duration, and resource usage. **Statistics** provides aggregate behavior; it cannot prove a particular run succeeded. Draft test logs appear in the test result instead of this history.


| Symptom                                      | Check                                                                  |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| Worker feature missing                       | Server feature flag and restart; selected workspace                    |
| 401/403 on management calls                  | Server URL, key/workspace match, actor ownership/permissions           |
| Manual execution unavailable                 | Dashboard login, workspace write access, and active state              |
| Missing environment value                    | Exact key, Text/Secret setup, saved versus draft configuration         |
| `fetch`, `process`, or Node APIs unavailable | Use sandbox `request`, `context.env`, and documented globals           |
| Schedule stopped                             | Check active state, cron expression and timezone                       |
| Test passes but live run fails               | Trigger type, actual payload, environment and KV scope                 |
| KV errors or missing state                   | Runtime limits/TTL; test isolation; KV is temporary storage            |

If the needed UI or authenticated session is unavailable, explain the exact missing access and next dashboard step. Do not substitute an invented API route.

## Manage environment variables

Use **Environment Variables** in the edit form. Text values are readable; saved Secrets expose only their identity and whether a value exists. Runtime code reads both through `context.env.KEY`. Never log/return Secrets or replace them with redaction placeholders.

Preserve unrelated rows and leave saved Secret values untouched unless the user requested rotation. Use secure input for new values. Keys must be unique and match `^[A-Za-z_][A-Za-z0-9_]*$` with at most 255 characters. Verify the saved configuration without revealing values.

## Configure schedules

Use the edit form to enable cron on an active Worker and preview its next runs. Schedules must run no more often than once per minute. Check the workspace timezone, which defaults to UTC. Scheduled runs receive `{}` and `context.type === 'cron'`. Verify a scheduled execution in history. To disable only scheduling, turn off cron while preserving the active state.

## Review and roll back revisions

Use **Revisions** to compare and select a revision in the dashboard. Rollback restores code and pinned shared-module bindings. The current name, description, active state, cron configuration, and environment variables remain unchanged. Verify the resulting code and settings before testing.

## Pause, resume, and delete

Use **Deactivate** or **Activate** in the dashboard and verify the state. This preserves cron fields. Inactive Workers cannot run over HTTP, manually, or on a schedule. To stop only public calls, set visibility to **Private**.

For explicitly requested permanent removal, first retain any code/configuration the user needs, then use the dashboard delete action or the deletion operation discovered in the target document. This requires workspace admin permissions. Use pausing when the request is only to stop normal triggers; deleting is not necessary. After deletion, verify the Worker no longer appears in the list.
