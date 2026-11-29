---
sidebar_position: 1
---

# Image requests

AI Gateway forwards the following POST endpoints for `openai` and `custom` providers:

```text
/api/ai/<workspaceId>/<gatewayId>/<provider>/v1/images/generations
/api/ai/<workspaceId>/<gatewayId>/<provider>/v1/images/edits
/api/ai/<workspaceId>/<gatewayId>/<provider>/v1/images/variations
```

Use `openai` for `https://api.openai.com`, or `custom` for the gateway's custom base URL. A trailing `/v1` is accepted without duplication; other path prefixes are retained. The upstream provider must support the selected endpoint and model.

Authentication follows the existing gateway rules: when a model API key is stored, send a Tianji API key belonging to a workspace member. Otherwise, the caller's bearer key is forwarded to the provider.

JSON and multipart requests retain their body, query parameters, and multipart boundaries. Multipart files and responses are streamed without saving images to disk. Upstream status codes, response headers, and response bodies pass through without retries. Image requests do not apply the gateway's custom model name override.

Image requests are direct passthrough calls. They do not create AI Gateway log entries, record payloads, calculate usage or cost, or trigger quota alerts. No database migration is required. Existing chat logging and pricing are unchanged.

## Remote images in Cloudflare chat completions

When the custom gateway points to `https://api.cloudflare.com/client/v4/accounts/<account-id>/ai/v1`, Tianji automatically downloads remote `image_url` parts in chat completions and sends them to Cloudflare as Base64 data URLs. Callers can send image links from any public host without configuring the gateway. This works for streaming and non-streaming requests. Existing data URLs pass through, and gateway logs keep the original request.

Supply a direct HTTP or HTTPS link on the default port that serves JPEG, PNG, WebP, or GIF. Tianji rejects private addresses, embedded credentials, and redirects. Image hosts receive no gateway credentials. Signed image URLs, including their query parameters, are part of the original request in the gateway log.

When the gateway uses a caller-supplied Cloudflare token, Tianji checks the token against the account's Workers AI model catalog before downloading any images. Gateways with a stored key use the existing workspace member check.

Within each request, Tianji downloads one image at a time, up to 4 MiB per image, 8 MiB and eight images per request. Requests over the size or image count limit receive HTTP 413. The access check and downloads share a 15-second timeout once a slot is available.

Each server process has eight slots for requests requiring conversion by default. A streaming request releases its slot when Cloudflare returns response headers and can continue streaming while the next request uploads its images. A non-streaming request holds its slot until the response completes. Set `AI_GATEWAY_CF_IMAGE_CONCURRENCY` to a positive integer to tune this for the process's memory budget. Each active upload can hold both Base64 data and the SDK's serialized request body.

When all slots are busy, up to 32 more requests wait in arrival order for up to 30 seconds. Image downloads start only after admission. Disconnecting removes a waiting request. A full queue or an expired wait returns HTTP 503.
