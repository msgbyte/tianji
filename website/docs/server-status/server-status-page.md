---
sidebar_position: 2
---

# Server Status Page

You can create a server status page for user to show your server status to public which wanna make others know.

## Configure custom domain

You can config your status page in your own domain, for example: `status.example.com`

set it in page config, and create a `CNAME` record in your DNS dashboard.

```
CNAME status.example.com tianji.example.com
```

Visit `status.example.com` to open your page. A custom domain serves its assigned page on deep links too, including `/p/other-page`. Use the dashboard hostname to open a different page by slug.

Existing status and static pages keep their saved internal DNS names, such as `intranet` or `status.corp1`, when you edit the page. New and replacement domains must be fully qualified domain names. If you clear a legacy name, you cannot bind it again. IP addresses, localhost names, and the dashboard hostname configured in `PUBLIC_URL` remain reserved.

When `PUBLIC_URL` is set, configure your reverse proxy to overwrite `X-Forwarded-Host` with the original browser host for legacy internal names. Without that header, Tianji treats an internal `Host` as a possible upstream service name and serves the dashboard. Fully qualified page domains can still use the original `Host` directly. Never pass through a client-supplied forwarding header.

If your reverse proxy caches pages, include the original hostname in the cache key and respect `Vary` and `Cache-Control` response headers. This keeps page responses separate across domains and content types.

### Troubleshooting

If you will throw 500 error, it looks like your Reverse Proxy is not configured correctly.

Please make sure your reverse proxy include your new status route.

for example:
```
server {
  listen 80;
  server_name tianji.example.com status.example.com;
  listen 443 ssl;
}
```
