import express from 'express';
import { createServer, Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  jwtVerify: vi.fn(),
  verifyUserApiKey: vi.fn(),
  getSession: vi.fn(async () => null),
  getWorkspaceUser: vi.fn(),
  getLighthouseReport: vi.fn((data: any) => `<html>${data.score}</html>`),
  prisma: {
    websiteLighthouseReport: {
      findUnique: vi.fn(),
    },
    website: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
}));

vi.mock('../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));

vi.mock('../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../model/_client.js', () => ({
  prisma: mocks.prisma,
}));

vi.mock('../utils/screenshot/lighthouse.js', () => ({
  getLighthouseReport: mocks.getLighthouseReport,
}));

async function startTestServer() {
  const { lighthouseRouter } = await import('./lighthouse.js');
  const app = express();
  app.use('/lh', lighthouseRouter);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

let server: Server | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue(null);
  mocks.jwtVerify.mockReturnValue({
    id: 'user-1',
    username: 'tester',
    role: 'user',
  });
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

describe('lighthouseRouter authentication and workspace authorization', () => {
  test('rejects unauthenticated requests to JSON and HTML routes', async () => {
    const started = await startTestServer();
    server = started.server;

    const jsonRes = await fetch(`${started.baseUrl}/lh/report-1`);
    const htmlRes = await fetch(`${started.baseUrl}/lh/report-1/html`);

    expect(jsonRes.status).toBe(401);
    expect(htmlRes.status).toBe(401);
    expect(mocks.prisma.websiteLighthouseReport.findUnique).not.toHaveBeenCalled();
  });

  test('rejects authenticated users who are not members of the report workspace', async () => {
    const started = await startTestServer();
    server = started.server;

    mocks.prisma.websiteLighthouseReport.findUnique.mockResolvedValue({
      websiteId: 'website-1',
      result: JSON.stringify({ score: 95 }),
    });
    mocks.prisma.website.findUnique.mockResolvedValue({
      workspaceId: 'workspace-victim',
    });
    mocks.getWorkspaceUser.mockResolvedValue(null);

    const jsonRes = await fetch(`${started.baseUrl}/lh/report-1`, {
      headers: { Authorization: 'Bearer valid-jwt' },
    });
    const htmlRes = await fetch(`${started.baseUrl}/lh/report-1/html`, {
      headers: { Authorization: 'Bearer valid-jwt' },
    });

    expect(jsonRes.status).toBe(403);
    expect(htmlRes.status).toBe(403);
    expect(mocks.getWorkspaceUser).toHaveBeenCalledWith(
      'workspace-victim',
      'user-1'
    );
  });

  test('returns JSON and HTML reports for authorized workspace members', async () => {
    const started = await startTestServer();
    server = started.server;

    mocks.prisma.websiteLighthouseReport.findUnique.mockResolvedValue({
      websiteId: 'website-1',
      result: JSON.stringify({ score: 98 }),
    });
    mocks.prisma.website.findUnique.mockResolvedValue({
      workspaceId: 'workspace-1',
    });
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });

    const jsonRes = await fetch(`${started.baseUrl}/lh/report-1`, {
      headers: { Authorization: 'Bearer valid-jwt' },
    });
    const htmlRes = await fetch(`${started.baseUrl}/lh/report-1/html`, {
      headers: { Authorization: 'Bearer valid-jwt' },
    });

    expect(jsonRes.status).toBe(200);
    expect(await jsonRes.json()).toEqual({ score: 98 });
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toBe('<html>98</html>');
  });
});
