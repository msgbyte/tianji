import {
  fetchAIGatewayUrl,
  fetchPublicAIGatewayImage,
} from '../../utils/aiGatewayUrl.js';
import { env } from '../../utils/env.js';
import {
  promCloudflareChatImageDownloadDuration,
  promCloudflareChatImages,
} from '../../utils/prometheus/client.js';

const cloudflareWorkersAI =
  /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f\d]{32}\/ai\/v1\/?$/i;
const imageLimit = 4 * 1024 * 1024;
const requestLimit = 2 * imageLimit;
let activeRequests = 0;
const waitingRequests = new Set<() => void>();

class ImageInputError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

async function acquireImageSlot(signal: AbortSignal, imageCount: number) {
  signal.throwIfAborted();
  if (activeRequests < env.aiGatewayCfImageConcurrency) {
    activeRequests++;
    return;
  }
  if (waitingRequests.size >= 32) {
    throw new ImageInputError(503, 'Chat image download queue is full.');
  }

  await new Promise<void>((resolve, reject) => {
    const grant = () => {
      cleanup();
      resolve();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new ImageInputError(503, 'Chat image download queue timed out.'));
    }, 30_000);
    function cleanup() {
      waitingRequests.delete(grant);
      promCloudflareChatImages.dec({ state: 'queued' }, imageCount);
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
    }
    waitingRequests.add(grant);
    promCloudflareChatImages.inc({ state: 'queued' }, imageCount);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function downloadImage(url: URL, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const tooLarge = () =>
    new ImageInputError(413, 'Chat images exceed the download size limit.');
  if (limit <= 0) throw tooLarge();
  const response = await fetchPublicAIGatewayImage(url, signal);
  if (!response.ok || !response.body) {
    throw new ImageInputError(400, 'Could not download the chat image.');
  }
  const mime = response.headers
    .get('content-type')
    ?.split(';')[0]
    .trim()
    .toLowerCase();
  if (
    !mime ||
    !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime)
  ) {
    throw new ImageInputError(400, 'Unsupported chat image content type.');
  }

  // Only an uncompressed response declares the size of the bytes we read.
  const declared = response.headers.has('content-encoding')
    ? null
    : response.headers.get('content-length');
  const length = declared === null ? null : Number(declared);
  if (length !== null && length > limit) throw tooLarge();

  // Encode in multiples of three so only the final block needs base64 padding.
  const block = Buffer.allocUnsafe(48 * 1024);
  let used = 0;
  let size = 0;
  let data = `data:${mime};base64,`;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw tooLarge();
      for (let offset = 0; offset < value.length; ) {
        const count = Math.min(value.length - offset, block.length - used);
        block.set(value.subarray(offset, offset + count), used);
        offset += count;
        used += count;
        if (used === block.length) {
          data += block.toString('base64');
          used = 0;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!size || (length !== null && length !== size)) {
    throw new ImageInputError(400, 'Empty or incomplete chat image.');
  }
  return { url: data + block.toString('base64', 0, used), size };
}

export function getCloudflareChatImageRequest(
  baseUrl: string | null | false | undefined,
  messages: any[]
) {
  if (!baseUrl || !cloudflareWorkersAI.test(baseUrl)) return;
  const images: { message: number; part: number; url: URL }[] = [];
  for (const [message, entry] of messages.entries()) {
    if (!Array.isArray(entry?.content)) continue;
    for (const [part, content] of entry.content.entries()) {
      if (content?.type !== 'image_url') continue;
      const value = content.image_url?.url;
      if (typeof value === 'string' && /^data:/i.test(value)) continue;
      const url = typeof value === 'string' ? URL.parse(value) : null;
      if (!url) throw new ImageInputError(400, 'Invalid chat image URL.');
      if (images.length === 8)
        throw new ImageInputError(
          413,
          'At most eight chat images can be downloaded.'
        );
      images.push({ message, part, url });
    }
  }
  if (!images.length) return;
  let hasSlot = false;
  return {
    async download(signal: AbortSignal, callerApiKey?: string) {
      await acquireImageSlot(signal, images.length);
      hasSlot = true;
      promCloudflareChatImages.inc({ state: 'processing' }, images.length);
      signal.throwIfAborted();
      const controller = new AbortController();
      const timeout = AbortSignal.timeout(15_000);
      const downloadSignal = AbortSignal.any([
        signal,
        timeout,
        controller.signal,
      ]);
      const result = messages.slice();
      let remaining = requestLimit;
      try {
        if (callerApiKey) {
          // Authenticate the caller against this account before contacting image hosts.
          const authUrl = baseUrl.replace(
            /\/v1\/?$/i,
            '/models/search?per_page=1'
          );
          const response = await fetchAIGatewayUrl(authUrl, {
            headers: { Authorization: `Bearer ${callerApiKey}` },
            signal: downloadSignal,
          }).catch(() => {
            downloadSignal.throwIfAborted();
            throw new ImageInputError(
              502,
              'Could not verify Cloudflare account access.'
            );
          });
          await response.body?.cancel();
          if (!response.ok)
            throw new ImageInputError(
              response.status,
              'Cloudflare rejected the Workers AI account access check.'
            );
        }
        for (const { message, part, url } of images) {
          const finishDownload =
            promCloudflareChatImageDownloadDuration.startTimer();
          const image = await downloadImage(
            url,
            Math.min(imageLimit, remaining),
            downloadSignal
          );
          finishDownload();
          remaining -= image.size;
          if (result[message] === messages[message]) {
            result[message] = {
              ...messages[message],
              content: messages[message].content.slice(),
            };
          }
          const content = result[message].content;
          content[part] = {
            ...content[part],
            image_url: { ...content[part].image_url, url: image.url },
          };
        }
        return result;
      } catch (error) {
        controller.abort();
        if (error instanceof ImageInputError) throw error;
        if (timeout.aborted)
          throw new ImageInputError(504, 'Chat image download timed out.');
        throw new ImageInputError(400, 'Could not download the chat image.');
      }
    },
    release() {
      if (!hasSlot) return;
      hasSlot = false;
      promCloudflareChatImages.dec({ state: 'processing' }, images.length);
      const next = waitingRequests.values().next().value;
      if (next) next();
      else activeRequests--;
    },
  };
}
