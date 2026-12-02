import { NotificationProvider } from './type.js';
import { baseContentTokenizer } from '../token/index.js';
import { execa } from 'execa';
import { logger } from '../../../utils/logger.js';

interface ApprisePayload {
  appriseUrl: string;
}

function validateAppriseUrl(appriseUrl: unknown): string {
  if (typeof appriseUrl !== 'string') {
    throw new Error('Invalid Apprise URL');
  }

  const trimmed = appriseUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    /[\x00-\x1f\x7f]/.test(trimmed) ||
    /\s/.test(trimmed) ||
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
  ) {
    throw new Error('Invalid Apprise URL');
  }

  return trimmed;
}

// Fork from https://github.com/louislam/uptime-kuma/blob/HEAD/server/notification-providers/smtp.js
export const apprise: NotificationProvider = {
  send: async (notification, title, message) => {
    const payload = notification.payload as unknown as ApprisePayload;
    const appriseUrl = validateAppriseUrl(payload?.appriseUrl);

    const content = baseContentTokenizer.parse(message);

    const args = ['-vv', '-b', content];
    if (title) {
      args.push('-t', title);
    }
    args.push('--', appriseUrl);

    const { stdout } = await execa('apprise', args);

    const output = stdout ? stdout.toString() : '';

    if (!output) {
      throw new Error('Apprise notification failed: apprise not available');
    }

    if (output.includes('ERROR')) {
      logger.error('[Apprise] Notification send failed');
      throw new Error('Apprise notification failed');
    }
  },
};
