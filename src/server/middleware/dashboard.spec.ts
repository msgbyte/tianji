import express from 'express';
import request from 'supertest';
import { afterEach, expect, test } from 'vitest';
import { env } from '../utils/env.js';
import { isDashboardRequest } from './dashboard.js';

const originalPublicUrl = env.publicUrl;
const app = express();
app.set('trust proxy', true);
for (const section of ['monitor', 'worker', 'insights'] as const) {
  app.post(`/${section}`, (req, res) => {
    res.sendStatus(isDashboardRequest(req, section) ? 200 : 403);
  });
}

afterEach(() => {
  env.publicUrl = originalPublicUrl;
});

const origin = 'https://dashboard.example:8443';
const headers = {
  host: 'upstream:12345',
  'x-forwarded-host': 'dashboard.example:8443',
  'x-forwarded-proto': 'https',
  'sec-fetch-site': 'same-origin',
  origin,
  referer: `${origin}/monitor/add`,
};

test.each(['monitor', 'worker', 'insights'])(
  'accepts a proxied %s request from the configured public origin',
  async (section) => {
    env.publicUrl = `${origin}/`;
    await request(app)
      .post(`/${section}`)
      .set({ ...headers, referer: `${origin}/${section}/edit` })
      .expect(200);
  }
);

test('forwarded host alone cannot establish a trusted dashboard origin', async () => {
  for (const url of [undefined, 'invalid', 'https://dashboard.example']) {
    env.publicUrl = url;
    await request(app).post('/monitor').set(headers).expect(403);
  }
});

test('a configured dashboard still requires matching browser provenance and no API credentials', async () => {
  env.publicUrl = origin;
  for (const change of [
    { 'x-forwarded-proto': 'http' },
    { 'sec-fetch-site': 'same-site' },
    { referer: `${origin}/worker/add` },
    { referer: 'https://other.example/monitor/add' },
    { authorization: 'Bearer api-key' },
    { 'x-api-key': 'api-key' },
    {
      'x-forwarded-host': 'other.example',
      origin: 'https://other.example',
      referer: 'https://other.example/monitor/add',
    },
  ]) {
    await request(app)
      .post('/monitor')
      .set({ ...headers, ...change })
      .expect(403);
  }
});
