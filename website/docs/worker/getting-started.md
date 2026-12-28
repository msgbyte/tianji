---
sidebar_position: 1
title: Worker Getting Started
description: Create, test, configure, schedule, and deploy your first Tianji Worker.
---

# Worker Getting Started

Tianji Worker lets you run small functions over HTTP, from the signed-in dashboard, or on a schedule. A worker can receive webhooks, call external APIs, read environment variables, and store short-lived data.

This guide walks you through creating and publishing your first worker in the Tianji dashboard. If you want an AI coding agent to generate the source code, see the [Worker Agent Reference](./agent-reference.md).

For an installable skill covering code generation and common operations, [download the Tianji Worker Skill](./agent-skill.md).

## Before you start

Worker is disabled by default on self-hosted Tianji instances. Add this environment variable to the Tianji server and restart it:

```bash
ENABLE_FUNCTION_WORKER=true
```

After Worker is enabled, open **Worker** from the Tianji sidebar.

## Ask an Agent to write your Worker

You do not need to write the Worker code by hand. Give the [Worker Agent Reference](./agent-reference.md) to your coding agent so it can learn Tianji's runtime and generate compatible code.

### If your Agent can open web pages

Copy the following prompt, replace the placeholders, and send it to your Agent:

```text
First, read the Tianji Worker Agent Reference completely:
https://tianji.dev/docs/worker/agent-reference

Then create a Tianji Worker for me.

Target: dashboard JavaScript
Purpose: <what the Worker should do>
Input: <payload fields and validation rules>
Environment variables: <variable names only; do not include Secret values>
External APIs: <APIs the Worker should call, or none>
Temporary data: <what to store in KV, or none>
Output: <the expected result>

Return the Worker source code and example test payloads. Do not deploy it.
```

For example, replace `Purpose` with “receive a webhook and forward a short message to my team webhook,” then list the required payload fields and environment-variable names.

### If your Agent cannot open web pages

1. Open the [Worker Agent Reference](./agent-reference.md).
2. Copy the entire page.
3. Paste it into your conversation with the Agent.
4. Add your Worker requirements using the prompt above.

Do not paste real API keys or passwords into the conversation. Give the Agent environment-variable names such as `API_TOKEN`; add the actual values later as **Secret** variables in Tianji.

After the Agent returns code:

1. Review the environment-variable names it requires.
2. Paste the code into the Tianji Worker editor.
3. Add Text and Secret variables in Tianji.
4. Run the provided valid and invalid test payloads.
5. Save and activate the worker only after the results are correct.

## Create your first worker

1. Open **Worker** in the dashboard.
2. Click **Add Worker**.
3. Enter a name and an optional description.
4. Paste the following code into the editor.

```js
export default {
  async fetch(payload, context) {
    const name = typeof payload.name === 'string' ? payload.name : 'world';

    return {
      message: `Hello, ${name}!`,
      trigger: context.type,
      timestamp: new Date().toISOString(),
    };
  },
};
```

Every worker exports a `fetch` method. Tianji calls it with:

- `payload`: input values sent to the worker.
- `context` describes the trigger and configured environment variables.

The value returned by `fetch` becomes the worker result.

## Test before saving

Sign in to the dashboard to test code. API keys cannot start tests. Only workspace owners and admins can test new code or change code, module bindings, or environment variables for a test. A member with write access or the Worker's owner can test an unchanged Worker if it has no Secret variables.

Tests use isolated KV and never load saved Secrets. They use saved Text values unless you supply a replacement set of variables for the test. Supply temporary test credentials if needed. Public HTTP(S) requests can still have real effects. Tests block private networks, cluster service addresses, cloud metadata, redirects, and proxy overrides even when `ALLOW_PRIVATE_NETWORK_REQUESTS=true`.

Each test has a 30-second deadline and allows up to 10 requests with a 1 MiB limit per request body and response body. The sandbox CPU timeout still applies. A user can start 10 tests per rolling minute and run one at a time across workspaces. Each workspace allows 30 starts per rolling minute and three concurrent tests. Tests appear in the workspace audit log and stay out of the saved Worker's execution history.

To test with a payload, open the advanced editor, enter `name` and `Tianji` in the preview fields, and choose **Test with Current Code**. This sends the following payload.

```json
{
  "name": "Tianji"
}
```

The result should look similar to:

```json
{
  "message": "Hello, Tianji!",
  "trigger": "test",
  "timestamp": "2026-08-16T00:00:00.000Z"
}
```

Use `console.log`, `console.warn`, or `console.error` while debugging. Tianji displays these messages in the execution details.

## Run saved code

Open an active Worker and choose **Execute**, or fill in **Payload** and choose **Execute Preview**. Preview values are strings. Both actions use the saved code and environment, can call real services, and add an entry to **Executions**. Replay also runs the current saved code.

Use a signed-in dashboard session to test, run manually, save, change visibility, activate, deactivate, or roll back code. API keys, Bearer tokens, CLI deployment and direct OpenAPI calls cannot perform these operations.

## Call a worker over HTTP

New Workers default to **Private**. With workspace write access, turn off **Private Worker**, keep the Worker **Active**, and save it. Copy the API URL from the Worker preview. Anyone with the URL can run the saved code without a Tianji session or API key.

### Restore an existing endpoint after an upgrade

Workers with a recorded publication keep their URLs. Earlier versions stored **Public** by default and did not record the dashboard selection or the trigger in execution history. Those records appear as **Private** and return `403` until a workspace writer, admin, or owner confirms access.

1. Reload the dashboard, especially if an editor was open during the upgrade. Review the saved code, environment, and webhook sender verification.
2. To restore the original URL, turn off **Private Worker** and save. Changing only this switch leaves the code, secrets, module bindings, revision, and schedule untouched. If someone else changed the Worker, reload and review their changes before publishing.
3. Check that the Worker is **Active** and test the URL with a safe payload. Ordinary saves and revision rollbacks preserve visibility and activation.

Before switching traffic back, check clients that previously sent up to 10 MiB of JSON or used `Authorization` or `X-Api-Key`. The public route now accepts 1 MiB. Move sender verification to a dedicated webhook header on both sides. String responses are served as plain text. Public executions cannot reach private network addresses, even when other jobs can.

### Send a request

Try the greeting Worker with a query parameter:

```bash
curl 'https://<your-tianji-host>/api/worker/<workspace-id>/<worker-id>?name=Tianji'
```

The endpoint accepts `GET`, `POST`, `PUT`, `PATCH`, and `DELETE`. `HEAD` also runs the Worker and returns no response body. CORS preflight requests (`OPTIONS`) do not run it. Tianji combines query parameters and JSON body fields in `payload`. In this example the body overrides the query parameter, so the Worker greets `Ada`:

```bash
curl --request POST \
  --header 'Content-Type: application/json' \
  --data '{"name":"Ada"}' \
  'https://<your-tianji-host>/api/worker/<workspace-id>/<worker-id>?name=Tianji'
```

For a webhook, enter the same endpoint URL in the sending service. Verify the sender and validate the payload before forwarding messages or making changes. Keep credentials out of URLs, logs, and return values. Set visibility back to **Private** to stop public calls while keeping manual runs and schedules available.

## Handle different triggers

`context.type` tells you why the worker is running:

| Type | When it is used |
| --- | --- |
| `http` | A request reached the public Worker endpoint |
| `cron` | A configured schedule triggered the worker |
| `manual` | A user ran the saved worker from Tianji |
| `test` | A user tested code in the editor |

Only HTTP calls include `context.request`. It contains `method`, `url`, and lowercase `headers`. Tianji omits `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization`, and `X-Api-Key`. Use a dedicated webhook header for sender verification.

The endpoint accepts up to 1 MiB of JSON. Within a workspace, each client IP can start 60 executions per rolling minute with up to 5 running at once. The workspace allows 300 starts per minute and 15 concurrent runs. HTTP executions have a 30-second deadline and the same outbound network restrictions as editor tests. They use the saved Worker's environment and KV.

Behind a reverse proxy, [configure `CLIENT_IP_HEADER`](../install/environment.md#worker-test-limits) so unrelated senders do not share the proxy's IP quota.

```js
if (context.type === 'http' && context.request.method !== 'POST') {
  return { error: 'Expected a POST webhook' };
}
```

## Add environment variables and secrets

Open the worker's environment-variable section and add:

- **Text** variables for non-sensitive settings such as a base URL.
- **Secret** variables for API keys, tokens, and passwords.

Read both types from `context.env`:

```js
const apiBaseUrl = context.env.API_BASE_URL;
const apiToken = context.env.API_TOKEN;
```

Variable names can contain letters, numbers, and underscores, but must start with a letter or underscore. Names must be unique within a worker.

Tianji replaces configured Secret values with `[secret]` in captured logs. A worker can still send or return a secret, so do not log or return credentials intentionally.

## Call an external API

Use the global `request` function for outbound HTTP requests:

```js
export default {
  async fetch(payload, context) {
    const apiBaseUrl = context.env.API_BASE_URL;
    const apiToken = context.env.API_TOKEN;

    if (!apiBaseUrl || !apiToken) {
      throw new Error('API configuration is missing');
    }

    const response = await request({
      method: 'GET',
      url: `${apiBaseUrl}/items`,
      params: { query: String(payload.query ?? '') },
      headers: { Authorization: `Bearer ${apiToken}` },
      timeout: 10_000,
    });

    return {
      status: response.status,
      data: response.data,
    };
  },
};
```

`request` accepts an Axios-style configuration and returns `status`, `headers`, and `data`. The browser `fetch` API is not available in the Worker sandbox.

## Store short-lived data

Use the global `kv` object when a worker needs temporary state:

```js
export default {
  async fetch(payload) {
    const key = `count:${String(payload.name ?? 'anonymous')}`;
    const current = (await kv.get(key)) ?? 0;
    const next = Number(current) + 1;

    await kv.set(key, next, 60 * 60 * 1000);

    return { count: next };
  },
};
```

The available operations are:

- `kv.get(key)`
- `kv.set(key, value, ttlMilliseconds?)`
- `kv.delete(key)`

Data stored with `kv` is private to the current worker. Use `kv.workspace` only when multiple workers in the same workspace intentionally share temporary data.

KV is a cache rather than a durable database. Entries expire and may be evicted, so your worker must handle missing values. The default TTL is 10 minutes and the maximum TTL is 24 hours. See the [Worker Agent Reference](./agent-reference.md#kv-contract) for the complete limits and error codes.

## Run on a schedule

Enable **Cron Schedule** in the worker editor and enter a cron expression. The minimum interval is one minute. Schedules use the workspace timezone, or UTC when no workspace timezone is configured.

Common expressions:

| Expression | Meaning |
| --- | --- |
| `*/5 * * * *` | Every 5 minutes |
| `0 * * * *` | At the start of every hour |
| `0 9 * * 1-5` | At 09:00, Monday through Friday |

You can restrict a worker to scheduled runs:

```js
export default {
  async fetch(payload, context) {
    if (context.type !== 'cron') {
      return { skipped: true, reason: 'cron only' };
    }

    const webhookUrl = context.env.WEBHOOK_URL;
    if (!webhookUrl) {
      throw new Error('WEBHOOK_URL is not configured');
    }

    const response = await request({
      method: 'POST',
      url: webhookUrl,
      data: { executedAt: new Date().toISOString() },
      timeout: 10_000,
    });

    return { delivered: response.status >= 200 && response.status < 300 };
  },
};
```

## Develop with the CLI

The dashboard is the quickest way to create a worker. Use the CLI when you want a local TypeScript project, third-party dependencies, version control, and a repeatable build.

Build and link the current CLI from the Tianji repository:

```bash
git clone https://github.com/msgbyte/tianji.git
cd tianji
pnpm install
pnpm --dir packages/cli build
cd packages/cli
pnpm link --global
```

Create and build a project locally.

```bash
tianji login
tianji worker init my-worker
cd my-worker
npm install
npm run build
```

`tianji login` asks for your Tianji server URL, workspace ID, and API key. To publish, review `dist/index.js`, paste it into the dashboard editor, test it, and save your changes.

To download an existing worker into an empty directory:

```bash
tianji worker pull <worker-id>
npm install
```

Pulling into an existing project does not replace `src/index.ts` unless you explicitly pass `--overwrite`. Configure environment variables, secrets, visibility, and cron in the dashboard. Do not put credentials in source code or `.tianjirc`.

## Troubleshooting

### `Function worker is not enabled`

Set `ENABLE_FUNCTION_WORKER=true` on the Tianji server and restart it.

### `fetch is not defined`

Make sure the worker has a default export containing a `fetch` method, as shown in the first example.

### An HTTP call fails

| Status | What to check |
| --- | --- |
| `400` | The Worker is inactive. Check its active state. |
| `403` | The Worker is private. Confirm that public access is intended before changing visibility. |
| `404` | Check `ENABLE_FUNCTION_WORKER` and the workspace and Worker IDs in the URL. |
| `413` | The JSON body exceeds 1 MiB. |
| `429` | The caller or workspace hit a rate or concurrency limit. Wait before retrying. |
| `500` | Execution failed. Inspect the logs in **Executions**. |
| `503` | Check connectivity to the configured Redis instance. |

### The dashboard returns 403

Check workspace permissions and sign in again if your session expired. Use HTTPS or localhost. Reverse proxies must preserve the original host, scheme, `Origin`, `Referer` and `Sec-Fetch-Site`. Browser policies that suppress the same-origin referring page or fetch metadata prevent code operations.

### TypeScript causes a syntax error in the dashboard

Use plain JavaScript in the dashboard. TypeScript syntax requires the server option `ENABLE_FUNCTION_WORKER_TYPESCRIPT_SUPPORT`. CLI projects compile TypeScript before uploading it.

### A KV value disappears

KV data expires and may be evicted. Use an external durable database when the data must not be lost.

## Generate a worker with an Agent

Follow [Ask an Agent to write your Worker](#ask-an-agent-to-write-your-worker) to give the reference to your Agent. The [Worker Agent Reference](./agent-reference.md) provides the precise runtime contract, type definitions, sandbox restrictions, KV limits, generation checklist, and a more detailed prompt template.
