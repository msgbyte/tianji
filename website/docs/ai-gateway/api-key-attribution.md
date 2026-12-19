---
sidebar_position: 2
---

# API key attribution

AI Gateway records which API key initiated each logged request, allowing a single user or workspace to separate traffic, token usage, and spend across multiple services without creating separate Tianji accounts.

Attribution is recorded automatically for all logged AI Gateway endpoints, including OpenAI Chat Completions, OpenAI Responses (HTTP and WebSocket), Anthropic Messages, Gemini native endpoints, AI Router routes, and AI Model endpoints.

## How keys are stored and displayed

AI Gateway never stores full API keys in gateway logs. What is stored and displayed depends on whether the gateway has a stored upstream Model API Key or runs in BYOK (Bring Your Own Key) mode.

### Tianji API keys (stored Model API Key)

When an AI Gateway has a stored upstream Model API Key, callers authenticate with a Tianji API key created in **Settings → API Keys**:

- Each log entry stores:
  - A deterministic, non-secret key ID derived from a one-way hash (`key_<16 hex chars>`) for collision-free filtering and aggregation.
  - A masked display identifier keeping the leading prefix and last 4 characters (for example, `sk_a1b2c3d4...9f2a`).
  - A snapshot of the key's **Description** at the time of the request.
- **Display priority**:
  - When a key has a **Description**, Gateway Logs, Log Details, Observer, and Analytics display the description (for example, `OpenClaw` or `Home Assistant`).
  - Gateway Logs and Log Details render the description snapshot recorded at request time; **Analytics → API Keys** resolves live metadata for observed keys, so renaming an active key in **Settings → API Keys** updates its displayed name and active/revoked status in Analytics automatically.
  - When a key has no description, Tianji displays its masked identifier (for example, `sk_ed84d5da...9f2a`).
- **Revoking or rotating keys**:
  - Deleting or expiring a Tianji API key does **not** remove its historical logs or Analytics data.
  - Revoked keys keep their recorded description and masked identifier and are labeled **Revoked**.
  - If you rotate a key and assign the same description to the replacement key, Tianji disambiguates both entries with their masked identifiers (for example, `Home Assistant (sk_1a2b3c4d...e5f6)` and `Home Assistant (sk_9f8e7d6c...1234, Revoked)`).

### BYOK mode (caller-supplied provider keys)

When an AI Gateway does **not** store an upstream Model API Key, callers send their own upstream provider key directly (such as OpenAI, Anthropic, OpenRouter, DeepSeek, or Gemini):

- Only the **masked identifier** (vendor prefix + distinguishing characters + `...` + last 4 characters, such as `sk-proj-a1b2c3d4...o5p6`, `sk-ant-api03-a1b2c3d4...s9t0`, `sk-or-v1-a1b2c3d4...o5p6`, or `AIzaSyB1c2d3e4...p5q6`) is persisted to the database. Neither the full provider key nor any hash of the external secret is stored.
- Logs, search results, Log Details, Observer metadata, and Analytics display and group BYOK traffic by its masked identifier. Because Tianji does not manage external provider keys, BYOK keys are not labeled **Revoked**.

:::note Privacy boundaries
Gateway Logs do not enumerate or preload all possible API keys. In **Analytics → API Keys**, the metadata endpoint resolves non-secret display info only for the exact key IDs observed in the selected time range—it never returns full API keys and never exposes unused API keys.
:::

## Filtering logs and inspecting details

- **Gateway Logs tab**:
  - The **API Key** column shows each request's key description (or masked identifier when unnamed / BYOK).
  - Use the **Search by API Key** input next to the Log ID search box to filter logs by key description, masked prefix/suffix (for example, `OpenClaw`, `sk_ed84d5da`, `...o5p6`), or key ID. Avoid pasting raw secrets; if a standard-format API key is pasted accidentally, the browser redacts it to its masked identifier before sending the search request so the raw secret is never transmitted in URL query parameters or access logs.
- **Log Detail drawer & Observer**:
  - Displays the **API Key** label alongside its masked identifier so you can match requests directly to keys in **Settings → API Keys** or external provider consoles.
  - The live Gateway Log Observer also searches across key descriptions and masked identifiers.

## Cost and token breakdown in Analytics

Open the **Analytics → API Keys** tab on any AI Gateway to inspect per-key usage for the selected time range:

- **Usage Summary by API Key**: Total requests, input tokens, output tokens, cache tokens, and cost per API key (plus a **No API Key** row for historical logs recorded before attribution was enabled).
- **Request Count by API Key**, **Cost by API Key**, and **Token Usage by API Key**: Time-series charts grouped by API key.

:::info Image passthrough endpoints
Direct image passthrough endpoints (`/v1/images/*`) do not create gateway log entries and are not included in API key attribution logs or Analytics. See [Image requests](./images.md) for details.
:::
