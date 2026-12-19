const API_KEY_VENDOR_PREFIX_RE =
  /^(?:sk-ant-api\d+-|sk-ant-|sk-proj-|sk-svcacct-|sk-or-v\d+-|sk_(?:live|test)_|sk[_-]|AIzaSy)/i;

/**
 * Return a masked non-secret display identifier for an API key, preserving
 * both the leading vendor prefix + distinguishing characters and trailing 4
 * characters (e.g. "sk_a1b2c3d4...9f2a", "sk-proj-a1b2c3d4...o5p6").
 */
export function getUserApiKeyPrefix(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length < 6) {
    return '***';
  }
  if (trimmed.length < 12) {
    return `${trimmed.slice(0, 3)}...`;
  }
  if (trimmed.length < 20) {
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-2)}`;
  }

  const suffixLen = 4;
  const vendorPrefix = API_KEY_VENDOR_PREFIX_RE.exec(trimmed)?.[0] ?? '';
  const targetLen = vendorPrefix ? vendorPrefix.length + 8 : 11;
  // Cap total length at 32 chars (prefixLen + "..." + suffixLen) and never expose >50% of the key.
  const maxSafePrefixLen = Math.min(
    25,
    Math.floor(trimmed.length / 2) - suffixLen
  );
  const prefixLen = Math.max(6, Math.min(targetLen, maxSafePrefixLen));
  return `${trimmed.slice(0, prefixLen)}...${trimmed.slice(-suffixLen)}`;
}

/**
 * Normalize an API key search query before sending it over HTTP GET.
 * If the user pastes a full key matching a known vendor prefix format,
 * redact it client-side to its masked prefix/suffix so raw secrets are
 * never transmitted in URL query strings or recorded in access logs.
 */
export function normalizeApiKeySearchQuery(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) {
    return '';
  }

  if (!trimmed.includes('...') && !/\s/.test(trimmed)) {
    const vendorPrefix = API_KEY_VENDOR_PREFIX_RE.exec(trimmed)?.[0];
    if (
      vendorPrefix &&
      trimmed.length >= Math.max(28, vendorPrefix.length + 16)
    ) {
      return getUserApiKeyPrefix(trimmed);
    }
  }

  return trimmed;
}
