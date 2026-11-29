import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

export function parseLiveArgs(args: string[]) {
  const mode = args[0];
  if (mode !== 'server' && mode !== 'application' && mode !== 'website') {
    throw new Error(
      'Expected server, application, website, or seed. Use --help.'
    );
  }
  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      url: { type: 'string' },
      'workspace-id': { type: 'string' },
      'application-id': { type: 'string' },
      'website-id': { type: 'string' },
      interval: { type: 'string' },
      duration: { type: 'string' },
      'request-timeout': { type: 'string' },
      'offline-after': { type: 'string' },
      users: { type: 'string' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const number = (
    key:
      | 'interval'
      | 'duration'
      | 'users'
      | 'request-timeout'
      | 'offline-after',
    fallback: number,
    min: number,
    max: number
  ) => {
    const value = values[key] === undefined ? fallback : Number(values[key]);
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      values[key]?.trim() === ''
    ) {
      throw new Error(`--${key} must be between ${min} and ${max}.`);
    }
    return value;
  };
  const interval = number('interval', mode === 'server' ? 5 : 1, 0.01, 3600);
  const options = {
    help: values.help ?? false,
    mode,
    url: values.url ?? '',
    id:
      (mode === 'server'
        ? values['workspace-id']
        : mode === 'application'
          ? values['application-id']
          : values['website-id']) ?? '',
    interval,
    duration: number('duration', 0, 0, 604800),
    requestTimeout: number('request-timeout', 10, 0.01, 3600),
    offlineAfter: number('offline-after', Math.ceil(interval * 10), 1, 86400),
    users: number('users', 5, 1, 1000),
    name: values.name ?? 'test-cli-server',
  };
  if (options.help) return options;

  const common = ['url', 'interval', 'duration', 'request-timeout', 'help'];
  const allowed = [
    ...common,
    ...(mode === 'server'
      ? ['workspace-id', 'name', 'offline-after']
      : [`${mode}-id`, 'users']),
  ];
  if (Object.keys(values).some((key) => !allowed.includes(key))) {
    throw new Error(`Unsupported option for ${mode}. Use ${mode} --help.`);
  }
  if (!/^[\w-]{1,36}$/.test(options.id)) {
    throw new Error(
      `Provide an existing --${mode === 'server' ? 'workspace' : mode}-id.`
    );
  }
  let url: URL;
  try {
    url = new URL(options.url);
  } catch {
    throw new Error('--url must be an explicit HTTP(S) Tianji base URL.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      '--url must use HTTP(S) without credentials, query, or fragment.'
    );
  }
  options.url = url.toString().replace(/\/+$/, '');
  if (!Number.isInteger(options.users))
    throw new Error('--users must be an integer.');
  if (
    mode === 'server' &&
    (!Number.isInteger(options.offlineAfter) ||
      options.offlineAfter <= interval)
  ) {
    throw new Error(
      '--offline-after must be an integer greater than --interval.'
    );
  }
  if (!/^[\w.-]{1,60}$/.test(options.name))
    throw new Error(
      '--name must contain 1–60 letters, digits, underscores, dots, or hyphens.'
    );
  return options;
}

type LiveOptions = ReturnType<typeof parseLiveArgs>;

export async function runLive(
  options: LiveOptions,
  signal: AbortSignal,
  log: (line: string) => void = console.log
) {
  const deadline = new AbortController();
  const timer = options.duration
    ? setTimeout(() => deadline.abort(), options.duration * 1000)
    : undefined;
  const stopped = AbortSignal.any([signal, deadline.signal]);
  const stats = {
    requests: 0,
    accepted: 0,
    failed: 0,
    cancelled: 0,
    heartbeats: 0,
    events: 0,
  };
  const users = Array.from({ length: options.users }, () => ({
    token: '',
    identified: false,
    events: 0,
  }));
  const startedAt = Date.now();
  const path =
    options.mode === 'server'
      ? '/serverStatus/report'
      : `/api/${options.mode}/send`;

  async function send(
    body: object,
    headers: Record<string, string>,
    kind: 'heartbeat' | 'event' | 'identify'
  ) {
    stats.requests++;
    try {
      const response = await fetch(`${options.url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any([
          stopped,
          AbortSignal.timeout(Math.ceil(options.requestTimeout * 1000)),
        ]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      const token = await response.text();
      if (
        options.mode === 'server'
          ? token !== 'success'
          : !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
      ) {
        throw new Error('Unexpected response; check the Tianji base URL.');
      }
      stats.accepted++;
      if (kind === 'heartbeat') stats.heartbeats++;
      if (kind === 'event') stats.events++;
      log(
        `${kind} accepted | accepted=${stats.accepted} failed=${stats.failed}`
      );
      return token;
    } catch (error) {
      if (stopped.aborted) {
        stats.cancelled++;
        return undefined;
      }
      stats.failed++;
      const reason =
        error instanceof Error &&
        (/^HTTP \d+$/.test(error.message) ||
          error.message.startsWith('Unexpected response;'))
          ? error.message
          : error instanceof Error && error.name === 'TimeoutError'
            ? 'Request timed out'
            : 'Network request failed';
      log(
        `${kind} failed: ${reason} | accepted=${stats.accepted} failed=${stats.failed}`
      );
      return undefined;
    }
  }

  try {
    for (let sequence = 0; !stopped.aborted; sequence++) {
      const tick = Date.now();
      if (options.mode === 'server') {
        const cpu = Math.round(40 + Math.sin(sequence / 3) * 25);
        await send(
          {
            workspaceId: options.id,
            name: options.name,
            hostname: `${options.name}.example.com`,
            timeout: options.offlineAfter,
            payload: {
              uptime: 3600 + Math.floor((tick - startedAt) / 1000),
              load: cpu / 25,
              cpu,
              memory_total: 8192,
              memory_used: 2048 + cpu * 40,
              swap_total: 2048,
              swap_used: 128,
              hdd_total: 102400,
              hdd_used: 40960,
              network_tx: sequence * 102400,
              network_rx: sequence * 204800,
              network_in: 204800,
              network_out: 102400,
            },
          },
          { 'x-tianji-report-version': '1.0.0' },
          'heartbeat'
        );
      } else {
        const userIndex = sequence % users.length;
        const user = users[userIndex];
        const userId = `test-cli-user-${userIndex + 1}`;
        const headers: Record<string, string> = {
          // Distinct user agents keep local users from sharing the server's IP-based session hash.
          'user-agent': `Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 TianjiTest/${userIndex + 1}`,
        };
        if (user.token) headers['x-tianji-cache'] = user.token;
        const payload = {
          [options.mode]: options.id,
          language: userIndex % 2 ? 'es-ES' : 'en-US',
          ...(options.mode === 'application'
            ? {
                os: 'macOS',
                osVersion: '14.0',
                version: '1.0.0',
                sdkVersion: 'test-cli',
                screen: ['Home', 'Reports', 'Settings'][user.events % 3],
              }
            : {
                hostname: 'test.example.com',
                screen: '1440x900',
                url: ['/', '/reports', '/settings'][user.events % 3],
                title: 'Test CLI',
                distinctId: userId,
              }),
        };
        if (!user.identified) {
          const token = await send(
            {
              type: 'identify',
              payload: {
                ...payload,
                data: {
                  id: userId,
                  name: `Test User ${userIndex + 1}`,
                  email: `${userId}@example.com`,
                  plan: userIndex % 2 ? 'pro' : 'free',
                },
              },
            },
            headers,
            'identify'
          );
          if (token) {
            user.token = token;
            user.identified = true;
            headers['x-tianji-cache'] = token;
          }
        }
        if (user.identified && !stopped.aborted) {
          const token = await send(
            {
              type: 'event',
              payload: {
                ...payload,
                ...(user.events % 3 === 2 ? { name: 'test_action' } : {}),
                data: { source: 'test-cli', sequence: sequence + 1 },
              },
            },
            headers,
            'event'
          );
          if (token) {
            user.token = token;
            user.events++;
          }
        }
      }
      if (!stopped.aborted) {
        await delay(
          Math.max(0, options.interval * 1000 - (Date.now() - tick)),
          undefined,
          { signal: stopped }
        ).catch((error) => {
          if (!stopped.aborted) throw error;
        });
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return stats;
}
