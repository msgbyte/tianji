---
sidebar_position: 21
---

# Prometheus API Metrics

Tianji exposes Prometheus metrics at `/_prom/metrics`. Set `OBSERVABILITY_PROMETHEUS_METRICS_PATH` to change this path.

## HTTP Requests

`http_request_duration_seconds` records each HTTP request once, with `method`, `route`, and `code` labels.

- OpenAPI requests use route templates, such as `/open/workspace/{workspaceId}/website/{websiteId}`. IDs and query values are excluded.
- Single tRPC requests use the procedure path, such as `/trpc/website.info`.
- All tRPC batch requests use `/trpc/batch`, including batches containing only one procedure. Different procedure combinations share this label.
- Unrecognized non-batch API paths use `/open` or `/trpc`.

HTTP 5xx requests per second, grouped by route:

```promql
sum by (route) (
  rate(http_request_duration_seconds_count{
    route!="/health", route!="/", route!="N/A",
    namespace=~"$namespace", instance=~"$instance", app=~"$app",
    code=~"5[0-9]{2}"
  }[$__rate_interval])
)
```

These examples use Grafana variables. Remove the `namespace`, `instance`, or `app` filters if your scrape configuration does not provide those labels, and replace `$__rate_interval` with a range such as `5m` when querying Prometheus directly.

## Individual Procedure Calls

Use `trpc_request_duration_seconds` to see each procedure separately, including calls inside a batch and calls through OpenAPI. Its labels are `route` (for example, `website.info`), `type` (`query`, `mutation`, or `subscription`), and `status` (`success` or `error`). Each procedure invocation reaching the metrics middleware is counted separately, including repeated calls to the same procedure in a batch.

Create Grafana panels with the following queries and use `{{route}}` as the legend.

Calls per second:

```promql
sum by (route) (
  rate(trpc_request_duration_seconds_count{
    namespace=~"$namespace", instance=~"$instance", app=~"$app"
  }[$__rate_interval])
)
```

Failed calls per second:

```promql
sum by (route) (
  rate(trpc_request_duration_seconds_count{
    namespace=~"$namespace", instance=~"$instance", app=~"$app",
    status="error"
  }[$__rate_interval])
)
```

95th percentile procedure duration in seconds:

```promql
histogram_quantile(0.95,
  sum by (le, route) (
    rate(trpc_request_duration_seconds_bucket{
      namespace=~"$namespace", instance=~"$instance", app=~"$app"
    }[$__rate_interval])
  )
)
```

Procedure errors include validation and authorization failures, not just server errors. These metrics have no HTTP `code` label. A mixed-result HTTP batch can return `207`, and a streaming batch can return `200` even when a procedure fails; use `status="error"` to find those failures. Requests rejected before the procedure metrics middleware runs, such as calls to unknown procedures, are only visible in HTTP metrics.

After deploying the change, new procedure failures are recorded as `status="error"`. Historical samples previously recorded as successful are not rewritten.

## Cloudflare Workers AI Chat Images

In Grafana, open **Dashboards → New → Import**, upload the <a href="/grafana/cloudflare-chat-images.json" download>Cloudflare chat images dashboard JSON</a> and select the Prometheus data source that scrapes Tianji.

The **Processing and queued images** panel counts remote `image_url` parts on the Cloudflare Workers AI chat route. It excludes images already supplied as data URLs.

- **processing** counts all remote images in requests holding an image slot. A request with three images contributes three from admission until it releases the slot, even though it downloads one image at a time.
- **queued** counts all remote images in requests waiting for a slot. They leave the queue when admitted, cancelled, or timed out.

Configure Prometheus to scrape each Tianji instance individually. The dashboard sums their gauges by state. Activity that starts and ends between scrapes can go unobserved.

```promql
sum by (state) (tianji_ai_gateway_cloudflare_chat_images)
```

**Cloudflare chat image download time (5m average)** shows the mean time per successful remote image across all instances over the last five minutes. Each image is timed from the start of its download through reading and base64-encoding the last byte. Queueing, Cloudflare authentication, upload and inference are outside this interval. The graph shows a gap when there are no successful downloads or too few scrapes.

## AI Gateway usage

The <a href="/grafana/cloudflare-chat-images.json" download>dashboard JSON</a> includes two panels you can copy into an existing dashboard. Both aggregate across scraped Tianji instances by `gatewayId`. The request chart stacks gateways in time intervals starting at five minutes and widening for longer time ranges. The cost panel shows the total for the selected time range.

- **Requests by gateway** counts metered attempts on the OpenAI Chat, OpenAI Responses, Anthropic Messages and Gemini routes, including upstream failures. Each metered WebSocket `response.create` counts once. AI Router attributes each attempt to the gateway handling it.
- **Cost by gateway (USD)** sums the USD prices saved in gateway logs, including fractional cents. The cost appears when the log is finalized, which can fall in a later time range than the request.

Prometheus estimates these totals from counter increases between scrapes. Per-gateway history starts with the first scrape of the updated server. Activity before a series is first scraped can be missed.
