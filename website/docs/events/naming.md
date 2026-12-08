---
sidebar_position: 2
---

# Event Naming Convention

Consistent event names make analytics dashboards, funnels, filters, and queries easier to read and maintain across **Website**, **Application**, and **Telemetry** tracking.

## Recommended Format

Use lowercase `snake_case` separated by underscores (`_`), following one of two patterns:

- **`<location>_<object>_<action>`** — Use when a specific user action or state transition happens.
  - `<location>`: Where the event occurs (page, screen, component, feature, or module, e.g., `home`, `login`, `nav`, `checkout`, `api`, `app`).
  - `<object>`: The target element, entity, or concept involved (e.g., `button`, `form`, `pricing`, `purchase`, `request`).
  - `<action>`: A base-form verb describing what happened (e.g., `click`, `submit`, `view`, `complete`, `fail`, `change`).
- **`<location>_<object>`** — Use for lifecycle, status, or system events where the noun itself is already clear without a trailing verb (e.g., `app_error`, `app_background`, `app_foreground`, `api_request`).

## Examples

| Event Name | Pattern | Scenario |
| --- | --- | --- |
| `app_error` | `<location>_<object>` | Uncaught runtime or render error in an app |
| `app_background` | `<location>_<object>` | App moved to the background |
| `app_foreground` | `<location>_<object>` | App returned to the foreground |
| `api_request` | `<location>_<object>` | API request completed |
| `api_request_fail` | `<location>_<object>_<action>` | API request failed before receiving a response |
| `home_button_click` | `<location>_<object>_<action>` | User clicked a button on the home page or screen |
| `login_form_submit` | `<location>_<object>_<action>` | User submitted the login form |
| `nav_pricing_click` | `<location>_<object>_<action>` | User clicked the pricing link in navigation |
| `checkout_purchase` | `<location>_<object>` | User triggered a purchase action on checkout |
| `checkout_purchase_complete` | `<location>_<object>_<action>` | User completed a purchase |
| `settings_theme_change` | `<location>_<object>_<action>` | User changed theme in settings |
| `readme_badge_view` | `<location>_<object>_<action>` | Telemetry badge loaded in a README |

## Guidelines

1. **Use lowercase letters, numbers, and underscores only.** Avoid spaces, Title Case, camelCase, or hyphens so event names stay uniform across HTML attributes, SDK calls, HTTP payloads, and dashboard filters.
2. **Use base-form verbs consistently.** Prefer `click`, `submit`, `view`, `complete`, `fail` rather than mixing tenses (`clicked`, `failed`, `submitting`).
3. **Keep event names fixed and put variable values in event data.** Tianji groups metrics by event name, so embedding dynamic IDs or paths into the name fragments one metric into thousands. For example, report `api_request` with `{ method: 'GET', path: '/users/123' }` instead of `GET /users/123`.
4. **Stay within the 50-character limit.** Application and website event names are capped at 50 characters; keep each segment concise.
5. **Never include secrets or PII in event names or event data.** Omit passwords, tokens, API keys, and raw request bodies.

## Good vs. Avoid

| Avoid | Recommended | Reason |
| --- | --- | --- |
| `App Error` | `app_error` | Uses lowercase `snake_case` instead of spaces and Title Case |
| `API Request Failed` | `api_request_fail` | Uses underscores and a base-form verb |
| `submit-login-form` | `login_form_submit` | Follows `<location>_<object>_<action>` order with underscores |
| `Button Clicked` | `home_button_click` | Includes location context and uses a base-form verb |
| `GET /users/123` | `api_request` + `{ method, path }` | Keeps dynamic values in event data so events aggregate cleanly |
| `myEvent` | `readme_badge_view` | Descriptive `snake_case` instead of ambiguous camelCase |
