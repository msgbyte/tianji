export enum SYSTEM_ROLES {
  admin = 'admin',
  user = 'user',
}

export enum ROLES {
  owner = 'owner',
  admin = 'admin',
  write = 'write',
  readOnly = 'readOnly',
}

export const ROLE_LEVEL: Record<ROLES, number> = {
  [ROLES.readOnly]: 0,
  [ROLES.write]: 1,
  [ROLES.admin]: 2,
  [ROLES.owner]: 3,
};

export const ROLE_ORDER: readonly ROLES[] = [
  ROLES.readOnly,
  ROLES.write,
  ROLES.admin,
  ROLES.owner,
];

export interface ApiKeyAuthScope {
  apiKeyRole?: string | null;
  apiKeyWorkspaceId?: string | null;
}

export function isValidWorkspaceRole(role: unknown): role is ROLES {
  return (
    typeof role === 'string' &&
    Object.prototype.hasOwnProperty.call(ROLE_LEVEL, role)
  );
}

export function getRoleLevel(role?: string | null): number {
  if (!isValidWorkspaceRole(role)) {
    return -1;
  }

  return ROLE_LEVEL[role];
}

export function isRoleAtMost(role: ROLES, maxRole: ROLES): boolean {
  return ROLE_LEVEL[role] <= ROLE_LEVEL[maxRole];
}

export function getAssignableRoles(maxRole: ROLES): ROLES[] {
  return ROLE_ORDER.filter((role) => ROLE_LEVEL[role] <= ROLE_LEVEL[maxRole]);
}

export function getMaxWorkspaceRole(
  roles: ReadonlyArray<string | null | undefined>
): ROLES | null {
  let maxRole: ROLES | null = null;
  let maxLevel = -1;

  for (const role of roles) {
    if (isValidWorkspaceRole(role) && ROLE_LEVEL[role] > maxLevel) {
      maxRole = role;
      maxLevel = ROLE_LEVEL[role];
    }
  }

  return maxRole;
}

/**
 * Combine the user's current workspace role with the API key's configured role.
 * - Legacy API keys without a stored role (`null` / `undefined`) inherit `userRole`.
 * - Configured API keys take `min(userRole, apiKeyRole)`.
 * - Invalid configured API key roles fail closed (`null`).
 */
export function resolveEffectiveWorkspaceRole(
  userRole: string | null | undefined,
  apiKeyRole?: string | null
): string | null {
  if (apiKeyRole === undefined || apiKeyRole === null) {
    return userRole ?? null;
  }

  if (!isValidWorkspaceRole(apiKeyRole) || !isValidWorkspaceRole(userRole)) {
    return null;
  }

  return ROLE_LEVEL[userRole] <= ROLE_LEVEL[apiKeyRole] ? userRole : apiKeyRole;
}

export function isApiKeyWorkspaceAuthorized(
  workspaceId: string,
  scope?: ApiKeyAuthScope | null
): boolean {
  if (
    scope?.apiKeyWorkspaceId !== undefined &&
    scope.apiKeyWorkspaceId !== null &&
    scope.apiKeyWorkspaceId !== workspaceId
  ) {
    return false;
  }

  if (
    scope?.apiKeyRole !== undefined &&
    scope.apiKeyRole !== null &&
    !isValidWorkspaceRole(scope.apiKeyRole)
  ) {
    return false;
  }

  return true;
}

export function resolveScopedWorkspaceRole(
  workspaceId: string,
  userRole: string | null | undefined,
  scope?: ApiKeyAuthScope | null
): string | null {
  if (!isApiKeyWorkspaceAuthorized(workspaceId, scope)) {
    return null;
  }

  return resolveEffectiveWorkspaceRole(userRole, scope?.apiKeyRole);
}

/**
 * Resolve effective system-level role when authenticating with an API key.
 * - Legacy unscoped API keys (`apiKeyRole == null && apiKeyWorkspaceId == null`) keep `userSystemRole`.
 * - Workspace-scoped keys or keys below admin level drop to `SYSTEM_ROLES.user`.
 */
export function resolveEffectiveSystemRole(
  userSystemRole: string,
  scope?: ApiKeyAuthScope | null
): string {
  if (!scope) {
    return userSystemRole;
  }

  if (scope.apiKeyWorkspaceId !== undefined && scope.apiKeyWorkspaceId !== null) {
    return SYSTEM_ROLES.user;
  }

  if (scope.apiKeyRole === undefined || scope.apiKeyRole === null) {
    return userSystemRole;
  }

  if (
    scope.apiKeyRole === ROLES.owner ||
    scope.apiKeyRole === ROLES.admin
  ) {
    return userSystemRole;
  }

  return SYSTEM_ROLES.user;
}

export function isScopedApiKey(scope?: ApiKeyAuthScope | null): boolean {
  return Boolean(
    scope &&
      ((scope.apiKeyRole !== undefined && scope.apiKeyRole !== null) ||
        (scope.apiKeyWorkspaceId !== undefined &&
          scope.apiKeyWorkspaceId !== null))
  );
}

export function hasWriteLevelApiKeyRole(
  scope?: ApiKeyAuthScope | null
): boolean {
  if (!scope || scope.apiKeyRole === undefined || scope.apiKeyRole === null) {
    return true;
  }

  return (
    scope.apiKeyRole === ROLES.owner ||
    scope.apiKeyRole === ROLES.admin ||
    scope.apiKeyRole === ROLES.write
  );
}
