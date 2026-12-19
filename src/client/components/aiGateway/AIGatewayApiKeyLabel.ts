export interface AIGatewayApiKeyOption {
  apiKeyId: string;
  apiKeyPrefix?: string | null;
  description: string | null;
  userId: string | null;
  active: boolean;
}

export interface AIGatewayApiKeyLabelOptions {
  revokedLabel?: string;
}

export function formatShortApiKeyId(apiKeyId: string): string {
  if (apiKeyId.includes('...')) {
    return apiKeyId;
  }
  return apiKeyId.length > 12 ? apiKeyId.slice(0, 12) : apiKeyId;
}

export function createAIGatewayApiKeyLookup(
  apiKeys: AIGatewayApiKeyOption[],
  options?: AIGatewayApiKeyLabelOptions
) {
  const revokedLabel = options?.revokedLabel ?? 'Revoked';
  const descriptionCounts = new Map<string, number>();

  for (const key of apiKeys) {
    const desc = key.description?.trim();
    if (desc) {
      descriptionCounts.set(desc, (descriptionCounts.get(desc) ?? 0) + 1);
    }
  }

  const labelMap = new Map<string, string>();
  const metaMap = new Map<string, AIGatewayApiKeyOption>();

  for (const key of apiKeys) {
    metaMap.set(key.apiKeyId, key);
    const desc = key.description?.trim() || null;
    const displayPrefix =
      key.apiKeyPrefix?.trim() || formatShortApiKeyId(key.apiKeyId);
    const hasDuplicateDesc = desc ? (descriptionCounts.get(desc) ?? 0) > 1 : false;

    let label: string;
    if (desc) {
      if (hasDuplicateDesc && !key.active) {
        label = `${desc} (${displayPrefix}, ${revokedLabel})`;
      } else if (hasDuplicateDesc) {
        label = `${desc} (${displayPrefix})`;
      } else if (!key.active) {
        label = `${desc} (${revokedLabel})`;
      } else {
        label = desc;
      }
    } else if (!key.active) {
      label = `${displayPrefix} (${revokedLabel})`;
    } else {
      label = displayPrefix;
    }

    labelMap.set(key.apiKeyId, label);
  }

  return {
    formatGroupValue: (apiKeyId: string): string =>
      labelMap.get(apiKeyId) ?? formatShortApiKeyId(apiKeyId),
    formatLogValue: (
      apiKeyId: string,
      fallbackDescription?: string | null,
      fallbackPrefix?: string | null
    ): string => {
      const known = labelMap.get(apiKeyId);
      if (known) {
        return known;
      }
      const fallback = fallbackDescription?.trim();
      return (
        fallback || fallbackPrefix?.trim() || formatShortApiKeyId(apiKeyId)
      );
    },
    getDisplayPrefix: (
      apiKeyId: string,
      fallbackPrefix?: string | null
    ): string => {
      const meta = metaMap.get(apiKeyId);
      return (
        meta?.apiKeyPrefix?.trim() ||
        fallbackPrefix?.trim() ||
        formatShortApiKeyId(apiKeyId)
      );
    },
    getMeta: (apiKeyId: string) => metaMap.get(apiKeyId),
  };
}
