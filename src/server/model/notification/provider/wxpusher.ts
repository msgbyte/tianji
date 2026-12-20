import type { NotificationProvider } from './type.js';
import { baseContentTokenizer } from '../token/index.js';

interface WxPusherResponse {
  code?: number;
  data?: { code?: number }[];
}

export const wxpusher: NotificationProvider = {
  send: async (notification, title, message) => {
    // Keep "Token" in the field name for workspace and audit log redaction.
    const payload = notification.payload as { simplePushToken?: unknown };
    const value = payload?.simplePushToken;
    const spt = typeof value === 'string' ? value.trim() : '';
    if (!/^SPT_[A-Za-z0-9_-]+$/.test(spt)) {
      throw new Error('Invalid WxPusher simple push token');
    }

    const content = [title, baseContentTokenizer.parse(message)]
      .filter(Boolean)
      .join('\n\n');

    let result: WxPusherResponse;
    try {
      const response = await fetch(
        'https://wxpusher.zjiecode.com/api/send/message/simple-push',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ spt, content, contentType: 1 }),
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!response.ok) {
        throw new Error('Unexpected HTTP status');
      }

      result = (await response.json()) as WxPusherResponse;
    } catch {
      // Transport errors and response bodies may contain the token.
      throw new Error('WxPusher notification request failed');
    }

    if (
      result?.code !== 1000 ||
      !Array.isArray(result.data) ||
      result.data.length !== 1 ||
      result.data[0]?.code !== 1000
    ) {
      throw new Error('WxPusher did not accept the notification');
    }
  },
};
