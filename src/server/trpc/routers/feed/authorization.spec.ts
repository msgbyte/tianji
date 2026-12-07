import { describe, expect, test, vi } from 'vitest';

vi.mock('../../../middleware/auth.js', () => ({
  jwtVerify: vi.fn(),
}));

vi.mock('../../../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../../../model/user.js', () => ({
  verifyUserApiKey: vi.fn(),
}));

vi.mock('../../../model/workspace.js', () => ({
  getWorkspaceUser: vi.fn(),
}));

vi.mock('../../../utils/prometheus/client.js', () => ({
  promTrpcRequest: {
    startTimer: vi.fn(() => vi.fn()),
  },
}));

vi.mock('../../../model/_client.js', () => ({
  prisma: {},
}));

vi.mock('../../../utils/prisma.js', () => ({
  fetchDataByCursor: vi.fn(),
}));

vi.mock('../../../model/feed/shared.js', () => ({
  delFeedEventNotifyCache: vi.fn(),
}));

vi.mock('../../../model/billing/limit.js', () => ({
  getWorkspaceTierLimit: vi.fn(),
}));

vi.mock('../../../model/billing/workspace.js', () => ({
  isWorkspacePaused: vi.fn(async () => false),
}));

vi.mock('../../../model/feed/state.js', () => ({
  feedStateResolve: vi.fn(),
  feedStateUpsert: vi.fn(),
}));

describe('feed openapi protection metadata', () => {
  test('marks protected feed archive mutations with protect: true in OpenAPI metadata', async () => {
    const { feedRouter } = await import('./index.js');
    const procedures = feedRouter._def.procedures as Record<string, any>;

    for (const [name, expectedPath] of [
      [
        'archiveEvent',
        '/workspace/{workspaceId}/feed/{channelId}/{eventId}/archive',
      ],
      [
        'unarchiveEvent',
        '/workspace/{workspaceId}/feed/{channelId}/{eventId}/unarchive',
      ],
      [
        'clearAllArchivedEvents',
        '/workspace/{workspaceId}/feed/{channelId}/clearAllArchivedEvents',
      ],
    ] as const) {
      expect(procedures[name]?._def?.meta?.openapi).toMatchObject({
        protect: true,
        path: expectedPath,
      });
    }
  });
});
