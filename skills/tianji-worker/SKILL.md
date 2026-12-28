---
name: tianji-worker
description: Use when creating, testing, deploying, invoking, debugging, scheduling, pausing, or rolling back Tianji Workers, or managing their environment variables and shared modules.
---

# Tianji Worker

Operate Tianji Workers using the dashboard, CLI, and supported management API.

## Start here

1. Identify the requested operation, Tianji server, workspace, and existing Worker ID or new Worker name. Use existing configuration where available; never guess a target.
2. Use the signed-in dashboard to change, test, or manually run code. Before using an API for inspection or deletion, confirm the supported operations in the target instance's `/open/_document` as described in [Connect and inspect](references/operations.md#connect-and-inspect).
3. Read [Common operations](references/operations.md) for configuration preservation and execution rules. Do not call internal dashboard procedures directly.
4. Before writing or modifying code, read [Runtime reference](references/agent-reference.md). Tianji's sandbox differs from Node.js, browsers, and Cloudflare Workers.
5. For an existing Worker, inspect its current code, visibility, active state, cron settings, and revisions before changing it. Preserve unrelated settings. A request for sample code alone does not authorize deployment or public access.

## Choose the supported interface

| Task                                                   | Interface                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Create a local project; pull compiled code             | `tianji worker init`; `tianji worker pull`                                 |
| Create or update a deployed Worker                     | Dashboard **Add Worker** or editor                                         |
| Test draft code and payloads                           | Signed-in workspace owner or admin in dashboard **Test with Current Code** |
| Invoke an active Public Worker                         | HTTP `/api/worker/{workspaceId}/{workerId}`                                |
| Run saved code and inspect logs                        | Dashboard **Execute** and **Executions**                                  |
| Configure cron, variables, or module bindings           | Dashboard edit form                                                       |
| Inspect or roll back code revisions                    | Dashboard **Revisions**                                                   |
| Pause or resume                                        | Dashboard active state control                                            |
| Delete                                                 | Dashboard or supported OpenAPI operation with workspace admin rights       |

New Workers default to Private. Change visibility only with explicit authorization. Remote CLI and API deployment are unavailable. If dashboard access is missing, report the operation that needs it.

## Runtime essentials

```js
export default {
  async fetch(payload, context) {
    return { ok: true, trigger: context.type };
  },
};
```

- Use `context.env` for Text/Secret values and `request` for outbound HTTP. No Node APIs, `process.env`, or browser `fetch`.
- Validate payloads. `context.type` is `http`, `cron`, `manual`, or `test`. Only HTTP executions include `context.request`.
- `kv` is temporary Worker-scoped storage. Use `kv.workspace` only for intentional workspace sharing; neither is a durable database.
- Draft tests isolate KV, omit saved Secrets, and reject API key authentication. Public HTTP(S) requests can still cause real side effects. Never print or return Secret values.

## Verify and report

For code changes, provide valid and invalid example payloads and required environment-variable names. After a requested mutation, re-read the Worker and verify the intended settings. Check execution results and logs for runtime success: saving code or receiving HTTP 200 alone is insufficient.

Report the target, changes, verification performed, and any remaining uncertainty. Distinguish draft tests, manual executions, public HTTP requests, and actual scheduled runs.
