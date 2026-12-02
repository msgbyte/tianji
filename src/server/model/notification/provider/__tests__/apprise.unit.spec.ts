import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execa: vi.fn(),
}));

vi.mock('execa', () => ({
  execa: mocks.execa,
}));

const { apprise } = await import('../apprise.js');
const { token } = await import('../../token/index.js');

describe('apprise provider security', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test.each([
    '--config=/etc/passwd',
    '-vv',
    ' --plugin-path=/tmp/evil',
    'slack://token\n--config=/etc/passwd',
    'slack://token --config=/etc/passwd',
    'not-a-valid-scheme',
    '',
  ])('rejects unsafe appriseUrl: %j', async (appriseUrl) => {
    await expect(
      apprise.send(
        { payload: { appriseUrl } } as any,
        'Alert',
        [token.text('hello')]
      )
    ).rejects.toThrow('Invalid Apprise URL');

    expect(mocks.execa).not.toHaveBeenCalled();
  });

  test('passes -- option terminator before appriseUrl', async () => {
    mocks.execa.mockResolvedValue({ stdout: 'INFO - Sent notification' });

    await apprise.send(
      { payload: { appriseUrl: 'slack://TokenA/TokenB/TokenC/' } } as any,
      'Alert Title',
      [token.text('Body text')]
    );

    expect(mocks.execa).toHaveBeenCalledWith('apprise', [
      '-vv',
      '-b',
      'Body text',
      '-t',
      'Alert Title',
      '--',
      'slack://TokenA/TokenB/TokenC/',
    ]);
  });

  test('does not reflect raw verbose stdout back to the caller on ERROR', async () => {
    mocks.execa.mockResolvedValue({
      stdout: '2026-01-01 ERROR - /etc/secret-path failed with token=topsecret',
    });

    const caught = await apprise
      .send(
        { payload: { appriseUrl: 'slack://TokenA/TokenB/TokenC/' } } as any,
        '',
        [token.text('Body text')]
      )
      .catch((err) => err);

    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toBe('Apprise notification failed');
    expect(caught.message).not.toContain('/etc/secret-path');
    expect(caught.message).not.toContain('topsecret');
  });
});
