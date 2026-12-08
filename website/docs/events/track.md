---
sidebar_position: 1
---

# Event Tracking

You can track user actions on your website. Tianji provides a simple way to do that.

## Using Script Tag

if you are using script tag, you just need to call `track` function in any where after you inject script

```ts
tianji.track('home_button_click', {
  button: 'signup',
});
```

## Using SDK

if you are using sdk, you just need to call `reportEvent()` function after you `initTianjiTracker()`

```ts
import { initTianjiTracker, reportEvent } from 'tianji-client-sdk';

initTianjiTracker({
  url: backendUrl,
  websiteId,
});
    
reportEvent('home_button_click', {
  button: 'signup',
});
```

## Event Naming

We recommend naming events in lowercase `snake_case` using `<location>_<object>_<action>` or `<location>_<object>` (for example, `home_button_click`, `checkout_purchase_complete`, `app_error`). See the [Event Naming Convention](./naming.md) for the full guide.
