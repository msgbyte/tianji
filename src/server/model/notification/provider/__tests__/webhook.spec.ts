import dns from 'node:dns/promises';
import axios from 'axios';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SsrfBlockedError } from '../../../../utils/ssrf.js';
import { webhook } from '../webhook.js';
import { teams } from '../teams.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const baseNotification = {
  id: 'notif-1',
  workspaceId: 'ws-1',
  name: 'Test Notification',
  type: 'webhook',
  createdAt: new Date(),
  updatedAt: new Date(),
} as any;

describe('webhook and teams notification SSRF protection', () => {
  test('webhook blocks private, metadata, and non-HTTP URLs', async () => {
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({} as any);

    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:12345/_prom/metrics',
      'file:///etc/passwd',
    ]) {
      await expect(
        webhook.send(
          { ...baseNotification, payload: { webhookUrl: url } },
          'Alert',
          []
        )
      ).rejects.toThrow(SsrfBlockedError);
    }

    expect(postSpy).not.toHaveBeenCalled();
  });

  test('webhook sends to validated public URLs with safe axios options', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ] as any);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({} as any);

    await webhook.send(
      {
        ...baseNotification,
        payload: { webhookUrl: 'https://hooks.example.com/notify' },
      },
      'Alert',
      []
    );

    expect(postSpy).toHaveBeenCalledWith(
      'https://hooks.example.com/notify',
      expect.objectContaining({ title: 'Alert' }),
      expect.objectContaining({
        maxRedirects: 0,
        proxy: false,
      })
    );
  });

  test('teams blocks private, metadata, and non-HTTP URLs', async () => {
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({} as any);

    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/hook',
      'gopher://127.0.0.1:6379/',
    ]) {
      await expect(
        teams.send(
          {
            ...baseNotification,
            type: 'teams',
            payload: { teamsWebhookUrl: url },
          },
          'Alert',
          []
        )
      ).rejects.toThrow(SsrfBlockedError);
    }

    expect(postSpy).not.toHaveBeenCalled();
  });

  test('teams sends to validated public URLs with safe axios options', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ] as any);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValueOnce({} as any);

    await teams.send(
      {
        ...baseNotification,
        type: 'teams',
        payload: { teamsWebhookUrl: 'https://teams.example.com/webhook' },
      },
      'Alert',
      []
    );

    expect(postSpy).toHaveBeenCalledWith(
      'https://teams.example.com/webhook',
      expect.objectContaining({ title: 'Alert' }),
      expect.objectContaining({
        maxRedirects: 0,
        proxy: false,
      })
    );
  });
});
