import express from 'express';
import request from 'supertest';
import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  warehouseDatabaseFindFirst: vi.fn(),
  getWarehouseScopes: vi.fn(),
  createWarehouseAITools: vi.fn(() => ({})),
  createWarehouseAIStream: vi.fn(),
  pipeUIMessageStreamToResponse: vi.fn(),
}));

vi.mock('../utils/env.js', () => ({
  env: {
    isDev: true,
    openai: {
      enable: true,
      baseUrl: undefined,
      apiKey: 'test-key',
      modelName: 'gpt-4o',
    },
  },
}));

vi.mock('../middleware/authjs.js', () => ({
  auth: () => (req: any, _res: any, next: any) => {
    req.user = { id: 'user-1', username: 'member', role: 'user' };
    next();
  },
}));

vi.mock('../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../model/_client.js', () => ({
  prisma: {
    warehouseDatabase: {
      findFirst: mocks.warehouseDatabaseFindFirst,
    },
  },
}));

vi.mock('../model/insights/warehouse/utils.js', () => ({
  getWarehouseScopes: mocks.getWarehouseScopes,
}));

vi.mock('../model/insights/warehouse/ai.js', () => ({
  warehouseAISystemPrompt: vi.fn(() => 'system prompt'),
  createWarehouseAITools: mocks.createWarehouseAITools,
  createWarehouseAIStream: mocks.createWarehouseAIStream,
}));

import { insightsRouter } from './insights.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(insightsRouter);
  return app;
}

const browserHeaders = {
  host: 'localhost',
  origin: 'http://localhost',
  referer: 'http://localhost/insights/warehouse/',
  'sec-fetch-site': 'same-origin',
};

describe('POST /:workspaceId/chat (insights)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWarehouseScopes.mockResolvedValue([]);
    mocks.pipeUIMessageStreamToResponse.mockImplementation((res: any) => {
      res.status(200).send('ok');
    });
    mocks.createWarehouseAIStream.mockReturnValue({
      pipeUIMessageStreamToResponse: mocks.pipeUIMessageStreamToResponse,
      totalUsage: Promise.resolve({}),
    });
  });

  test.each([null, { role: ROLES.readOnly }])(
    'returns 403 for unauthorized workspace membership %o',
    async (membership) => {
      mocks.getWorkspaceUser.mockResolvedValue(membership);

      const response = await request(createApp())
        .post('/ws_a/chat')
        .send({ messages: [{ role: 'user', parts: [] }] });

      expect(response.status).toBe(403);
      expect(mocks.getWorkspaceUser).toHaveBeenCalledWith('ws_a', 'user-1');
      expect(mocks.warehouseDatabaseFindFirst).not.toHaveBeenCalled();
      expect(mocks.createWarehouseAIStream).not.toHaveBeenCalled();
    }
  );

  test('blocks programmatic chart requests before any SQL tool is available', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
    for (const headers of [
      {},
      { ...browserHeaders, authorization: 'Bearer sk_owner' },
    ]) {
      await request(createApp())
        .post('/ws_a/chat')
        .set(headers)
        .send({ messages: [{ role: 'user', parts: [] }] })
        .expect(403);
    }
    expect(mocks.createWarehouseAITools).not.toHaveBeenCalled();
  });

  test('scopes warehouseDatabase lookup to workspaceId and rejects foreign database', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.write });
    mocks.warehouseDatabaseFindFirst.mockResolvedValue(null);

    const response = await request(createApp())
      .post('/ws_a/chat')
      .set(browserHeaders)
      .send({
        messages: [
          {
            role: 'user',
            parts: [],
            metadata: {
              scopes: [{ type: 'database', id: 'db_in_ws_b', name: 'Other' }],
            },
          },
        ],
      });

    expect(response.status).toBe(400);
    expect(mocks.warehouseDatabaseFindFirst).toHaveBeenCalledWith({
      where: {
        id: 'db_in_ws_b',
        workspaceId: 'ws_a',
      },
      select: { connectionUri: true },
    });
    expect(mocks.createWarehouseAIStream).not.toHaveBeenCalled();
  });

  test('allows write member with database belonging to workspace', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.write });
    mocks.warehouseDatabaseFindFirst.mockResolvedValue({
      connectionUri: 'postgres://localhost/db',
    });

    const response = await request(createApp())
      .post('/ws_a/chat')
      .set(browserHeaders)
      .send({
        messages: [
          {
            role: 'user',
            parts: [],
            metadata: {
              scopes: [{ type: 'database', id: 'db_in_ws_a', name: 'Main' }],
            },
          },
        ],
      });

    expect(response.status).toBe(200);
    expect(mocks.createWarehouseAITools).toHaveBeenCalledWith(
      'chart',
      'postgres://localhost/db'
    );
  });
});
