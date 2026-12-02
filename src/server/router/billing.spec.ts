import crypto from 'node:crypto';
import express from 'express';
import 'express-async-errors';
import request from 'supertest';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: {
    billing: {
      enable: false,
      lemonSqueezy: {
        signatureSecret: '',
        apiKey: '',
        storeId: '',
        tierVariantId: {
          free: '',
          pro: '',
          team: '',
        },
        credit: {
          packs: undefined,
          currency: 'USD',
        },
      },
    },
  },
  webhookEventCreate: vi.fn(),
  subscriptionUpsert: vi.fn(),
  addCredit: vi.fn(),
  checkIsValidProduct: vi.fn(),
  getTierEnumByVariantId: vi.fn(),
  listCreditPacks: vi.fn(),
  updateWorkspaceSubscription: vi.fn(),
}));

vi.mock('../utils/env.js', () => ({
  env: mocks.env,
}));

vi.mock('../model/_client.js', () => ({
  prisma: {
    lemonSqueezyWebhookEvent: {
      create: mocks.webhookEventCreate,
    },
    lemonSqueezySubscription: {
      upsert: mocks.subscriptionUpsert,
    },
  },
}));

vi.mock('../model/billing/index.js', () => ({
  addCredit: mocks.addCredit,
  checkIsValidProduct: mocks.checkIsValidProduct,
  getTierEnumByVariantId: mocks.getTierEnumByVariantId,
  listCreditPacks: mocks.listCreditPacks,
  updateWorkspaceSubscription: mocks.updateWorkspaceSubscription,
}));

import { billingRouter } from './billing.js';

function createApp() {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    })
  );
  app.use(billingRouter);
  app.use(
    (
      err: any,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(500).json({ message: err.message });
    }
  );
  return app;
}

function sign(rawBody: string, secret: string) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('POST /lemonsqueezy/webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.billing.enable = false;
    mocks.env.billing.lemonSqueezy.signatureSecret = '';
    mocks.env.billing.lemonSqueezy.storeId = '';
    mocks.env.billing.lemonSqueezy.tierVariantId = {
      free: '',
      pro: '',
      team: '',
    };
    mocks.webhookEventCreate.mockResolvedValue({});
    mocks.subscriptionUpsert.mockResolvedValue({});
    mocks.updateWorkspaceSubscription.mockResolvedValue({});
    mocks.getTierEnumByVariantId.mockReturnValue('PRO');
    mocks.checkIsValidProduct.mockReturnValue(true);
  });

  test('rejects webhook requests when billing is disabled', async () => {
    const payload = JSON.stringify({
      meta: {
        event_name: 'subscription_updated',
        custom_data: { workspace_id: 'ws_1' },
      },
    });

    const response = await request(createApp())
      .post('/lemonsqueezy/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sign(payload, ''))
      .send(payload);

    expect(response.status).toBe(404);
    expect(mocks.webhookEventCreate).not.toHaveBeenCalled();
  });

  test('rejects webhook requests when signature secret is empty', async () => {
    mocks.env.billing.enable = true;
    mocks.env.billing.lemonSqueezy.signatureSecret = '';

    const payload = JSON.stringify({
      meta: {
        event_name: 'subscription_updated',
        custom_data: { workspace_id: 'ws_1' },
      },
    });

    const response = await request(createApp())
      .post('/lemonsqueezy/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sign(payload, ''))
      .send(payload);

    expect(response.status).toBe(500);
    expect(response.body.message).toBe('Invalid signature.');
    expect(mocks.webhookEventCreate).not.toHaveBeenCalled();
  });

  test('rejects subscription_updated when configured storeId or variantId is empty', async () => {
    mocks.env.billing.enable = true;
    mocks.env.billing.lemonSqueezy.signatureSecret = 'test-secret';
    mocks.env.billing.lemonSqueezy.storeId = '';
    mocks.env.billing.lemonSqueezy.tierVariantId = {
      free: '',
      pro: '',
      team: '',
    };

    const payload = JSON.stringify({
      meta: {
        event_name: 'subscription_updated',
        custom_data: { workspace_id: 'ws_1' },
      },
      data: {
        id: 'sub_1',
        attributes: {
          store_id: '',
          product_id: 'prod_1',
          variant_id: '',
          status: 'active',
        },
      },
    });

    const response = await request(createApp())
      .post('/lemonsqueezy/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sign(payload, 'test-secret'))
      .send(payload);

    expect(response.status).toBe(500);
    expect(response.body.message).toContain('Invalid product');
    expect(mocks.subscriptionUpsert).not.toHaveBeenCalled();
    expect(mocks.updateWorkspaceSubscription).not.toHaveBeenCalled();
  });

  test('accepts validly signed subscription_updated with configured store and variant', async () => {
    mocks.env.billing.enable = true;
    mocks.env.billing.lemonSqueezy.signatureSecret = 'test-secret';
    mocks.env.billing.lemonSqueezy.storeId = 'store_123';
    mocks.env.billing.lemonSqueezy.tierVariantId = {
      free: 'var_free',
      pro: 'var_pro',
      team: 'var_team',
    };

    const payload = JSON.stringify({
      meta: {
        event_name: 'subscription_updated',
        custom_data: { workspace_id: 'ws_1' },
      },
      data: {
        id: 'sub_1',
        attributes: {
          store_id: 'store_123',
          product_id: 'prod_1',
          variant_id: 'var_pro',
          status: 'active',
          renews_at: '2026-12-31T00:00:00.000Z',
        },
      },
    });

    const response = await request(createApp())
      .post('/lemonsqueezy/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sign(payload, 'test-secret'))
      .send(payload);

    expect(response.status).toBe(200);
    expect(response.text).toBe('OK');
    expect(mocks.subscriptionUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.updateWorkspaceSubscription).toHaveBeenCalledWith(
      'ws_1',
      'PRO'
    );
  });
});
