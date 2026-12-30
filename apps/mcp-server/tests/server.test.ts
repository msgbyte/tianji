import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';

it('lists tools and validates a survey request through the MCP SDK', async () => {
  vi.stubEnv('TIANJI_BASE_URL', 'https://tianji.test');
  vi.stubEnv('TIANJI_API_KEY', 'test');
  vi.stubEnv('TIANJI_WORKSPACE_ID', 'team');
  const fetch = vi.fn(async () => Response.json({ id: 'survey' }));
  vi.stubGlobal('fetch', fetch);

  const client = new Client({ name: 'test', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await createServer().connect(remote);
    await client.connect(local);

    const { tools } = await client.listTools();
    const survey = tools.find((tool) => tool.name === 'tianji_get_survey_info');
    expect(survey?.inputSchema.properties?.surveyId).toMatchObject({
      type: 'string',
    });

    const result = await client.callTool({
      name: 'tianji_get_survey_info',
      arguments: { surveyId: 'survey' },
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify({ id: 'survey' }) },
    ]);
  } finally {
    await client.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
