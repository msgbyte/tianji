import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  recordServerStatus: vi.fn(),
  getIpAddress: vi.fn(),
  getLocation: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {
    readFileSync: vi.fn(() =>
      readFileSync(
        fileURLToPath(new URL('../../../scripts/install.sh', import.meta.url))
      )
    ),
  },
}));

vi.mock('../utils/detect.js', () => ({
  getIpAddress: mocks.getIpAddress,
  getLocation: mocks.getLocation,
}));

vi.mock('../model/serverStatus.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../model/serverStatus.js')>();
  return {
    ...actual,
    recordServerStatus: mocks.recordServerStatus,
  };
});

import { serverStatusRouter } from './serverStatus.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(serverStatusRouter);
  return app;
}

function buildValidReportBody(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: 'clnzoxcy10001vy2ohi4obbi0',
    name: 'tianji-container',
    hostname: 'tianji-deployment.local',
    timeout: 50,
    payload: {
      uptime: 13491,
      load: 45.44,
      memory_total: 258369668,
      memory_used: 65327552,
      swap_total: 0,
      swap_used: 0,
      hdd_total: 204723,
      hdd_used: 37544,
      cpu: 57.6,
      network_tx: 2379420,
      network_rx: 2523071,
      network_in: 2389329672,
      network_out: 2390345784,
      probe: 'should-be-stripped',
      ip: '198.51.100.1',
    },
    ...overrides,
  };
}

describe('POST /report', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getIpAddress.mockReturnValue('203.0.113.42');
    mocks.getLocation.mockResolvedValue({ country: 'FR' });
    mocks.recordServerStatus.mockResolvedValue(true);
  });

  test('accepts valid reporter payload, strips unknown fields, and forwards requestContext', async () => {
    const response = await request(createApp())
      .post('/report')
      .set('x-tianji-report-version', '1.0.0')
      .send(buildValidReportBody());

    expect(response.status).toBe(200);
    expect(response.text).toBe('success');
    expect(mocks.recordServerStatus).toHaveBeenCalledTimes(1);

    const [sanitizedBody, requestContext] =
      mocks.recordServerStatus.mock.calls[0];
    expect(requestContext).toEqual({
      country: 'FR',
      ip: '203.0.113.42',
    });
    expect(sanitizedBody.payload.probe).toBeUndefined();
    expect(sanitizedBody.payload.ip).toBeUndefined();
    expect(sanitizedBody.payload.uptime).toBe(13491);
  });

  test('returns 422 and rejects pentest probe payload lacking required metrics', async () => {
    const response = await request(createApp())
      .post('/report')
      .set('x-tianji-report-version', '1.0.0')
      .send({
        workspaceId: 'clnzoxcy10001vy2ohi4obbi0',
        name: 'pentest-probe-260',
        hostname: 'probe.local',
        timeout: 1,
        payload: {
          probe: 'pentest-260',
          os: 'probe',
        },
      });

    expect(response.status).toBe(422);
    expect(response.body.message).toBe('Invalid Parameters');
    expect(Array.isArray(response.body.errors)).toBe(true);
    expect(response.body.errors.length).toBeGreaterThan(0);
    expect(mocks.recordServerStatus).not.toHaveBeenCalled();
  });

  test('returns 422 for invalid metric types, negative numbers, or unsafe server keys', async () => {
    const invalidBodies = [
      buildValidReportBody({
        payload: {
          ...buildValidReportBody().payload,
          uptime: '13491',
        },
      }),
      buildValidReportBody({
        payload: {
          ...buildValidReportBody().payload,
          memory_used: -10,
        },
      }),
      buildValidReportBody({
        name: '__proto__',
      }),
    ];

    for (const invalidBody of invalidBodies) {
      const response = await request(createApp())
        .post('/report')
        .set('x-tianji-report-version', '1.0.0')
        .send(invalidBody);

      expect(response.status).toBe(422);
      expect(response.body.message).toBe('Invalid Parameters');
    }

    expect(mocks.recordServerStatus).not.toHaveBeenCalled();
  });
});

describe('GET /:workspaceId/install.sh', () => {
  const validWorkspaceId = 'clnzoxcy10001vy2ohi4obbi0';

  test('renders install script for valid cuid workspaceId and https url', async () => {
    const response = await request(createApp())
      .get(`/${validWorkspaceId}/install.sh`)
      .query({ url: 'https://tianji.example.com:8443' });

    expect(response.status).toBe(200);
    expect(response.text).toContain(
      'defaultServer="https://tianji.example.com:8443"'
    );
    expect(response.text).toContain(`defaultWorkspace="${validWorkspaceId}"`);
    expect(response.text).not.toContain('{{DEFAULT_SERVER}}');
    expect(response.text).not.toContain('{{DEFAULT_WORKSPACE}}');
  });

  test.each(['not-a-cuid', 'abc";id;#', '$(id)', 'a'])(
    'rejects invalid workspaceId %s with 400',
    async (badWorkspaceId) => {
      const response = await request(createApp())
        .get(`/${encodeURIComponent(badWorkspaceId)}/install.sh`)
        .query({ url: 'https://tianji.example.com' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('Invalid workspaceId');
    }
  );

  test.each([
    'https://example.com";id;#',
    'https://example.com/$(whoami)',
    'https://example.com/`id`',
    'https://example.com/a;rm -rf /',
    'https://example.com/a\nid',
    'https://example.com\\test',
    'javascript:alert(1)',
    'file:///etc/passwd',
  ])('rejects unsafe url %s with 400', async (badUrl) => {
    const response = await request(createApp())
      .get(`/${validWorkspaceId}/install.sh`)
      .query({ url: badUrl });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Invalid server url');
  });

  test('renders real install.sh without disabling TLS verification and installs ca-certificates', async () => {
    const response = await request(createApp())
      .get(`/${validWorkspaceId}/install.sh`)
      .query({ url: 'https://tianji.example.com:8443' });

    expect(response.status).toBe(200);
    expect(response.text).not.toContain('--no-check-certificate');
    expect(response.text).toContain('yum install -y wget curl ca-certificates');
    expect(response.text).toContain(
      'apt-get install -y wget curl ca-certificates'
    );
    expect(response.text).toContain(
      'pacman -Syu --noconfirm wget curl ca-certificates'
    );
    expect(response.text).toContain(
      'if ! wget "https://github.com/msgbyte/tianji/releases/latest/download/tianji-reporter-linux-${arch}" -O "tianji-reporter-linux-${arch}"; then'
    );
    expect(response.text).toContain('rm -f "tianji-reporter-linux-${arch}"');
  });
});
