import { NotificationProvider } from './type.js';
import { baseContentTokenizer } from '../token/index.js';
import axios from 'axios';
import dayjs from 'dayjs';
import {
  getSafeAxiosOptions,
  validateOutboundUrl,
} from '../../../utils/ssrf.js';

interface TeamsWebhookPayload {
  teamsWebhookUrl: string;
}

export const teams: NotificationProvider = {
  send: async (notification, title, message) => {
    const payload = notification.payload as unknown as TeamsWebhookPayload;
    const teamsWebhookUrl = payload.teamsWebhookUrl;

    await validateOutboundUrl(teamsWebhookUrl);

    const text = baseContentTokenizer.parse(message);

    await axios.post(
      teamsWebhookUrl,
      {
        notification,
        title,
        text,
        raw: message,
        time: dayjs().toISOString(),
      },
      getSafeAxiosOptions()
    );
  },
};
