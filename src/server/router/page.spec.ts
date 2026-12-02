import express from 'express';
import request from 'supertest';
import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  createHtmlEditorAIStream: vi.fn(),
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

vi.mock('../model/page/ai.js', () => ({
  htmlEditorAISystemPrompt: vi.fn(() => 'system prompt'),
  createHtmlEditorAITools: vi.fn(() => ({})),
  createHtmlEditorAIStream: mocks.createHtmlEditorAIStream,
}));

import { pageRouter } from './page.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(pageRouter);
  return app;
}

describe('POST /:workspaceId/chat (page)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pipeUIMessageStreamToResponse.mockImplementation((res: any) => {
      res.status(200).send('ok');
    });
    mocks.createHtmlEditorAIStream.mockReturnValue({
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
      expect(mocks.createHtmlEditorAIStream).not.toHaveBeenCalled();
    }
  );

  test.each([ROLES.write, ROLES.admin, ROLES.owner])(
    'allows %s workspace member',
    async (role) => {
      mocks.getWorkspaceUser.mockResolvedValue({ role });

      const response = await request(createApp())
        .post('/ws_a/chat')
        .send({ messages: [{ role: 'user', parts: [] }] });

      expect(response.status).toBe(200);
      expect(mocks.createHtmlEditorAIStream).toHaveBeenCalledTimes(1);
    }
  );
});
