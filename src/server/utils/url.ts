const SENSITIVE_QUERY_KEYS = new Set([
  'password',
  'pass',
  'auth',
  'token',
  'secret',
  'apikey',
  'api_key',
  'access_token',
]);

/**
 * Redacts userinfo passwords (or standalone userinfo tokens) and sensitive
 * query parameter values from connection URLs before writing them to logs.
 */
export function redactUrlCredentials(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);

    if (parsed.password) {
      parsed.password = '***';
    } else if (parsed.username) {
      // Redis URLs such as redis://<token>@host place the auth secret in
      // username when no colon separator is present.
      parsed.username = '***';
    }

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, 'REDACTED');
      }
    }

    return parsed.toString();
  } catch {
    const match = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/]*@([^/?#]*)(.*)$/.exec(
      rawUrl
    );
    if (match) {
      const [, scheme, hostPort, rest] = match;
      const queryIndex = rest.indexOf('?');
      const safeRest =
        queryIndex >= 0 ? `${rest.slice(0, queryIndex)}?[REDACTED]` : rest;
      return `${scheme}***@${hostPort}${safeRest}`;
    }

    return '[REDACTED]';
  }
}
