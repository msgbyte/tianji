import { describe, expect, test } from 'vitest';
import {
  ROLES,
  SYSTEM_ROLES,
  getAssignableRoles,
  getMaxWorkspaceRole,
  hasWriteLevelApiKeyRole,
  isApiKeyWorkspaceAuthorized,
  isRoleAtMost,
  isScopedApiKey,
  isValidWorkspaceRole,
  resolveEffectiveSystemRole,
  resolveEffectiveWorkspaceRole,
  resolveScopedWorkspaceRole,
} from './role';

describe('role permission helpers', () => {
  test('validates workspace roles', () => {
    expect(isValidWorkspaceRole(ROLES.readOnly)).toBe(true);
    expect(isValidWorkspaceRole(ROLES.write)).toBe(true);
    expect(isValidWorkspaceRole(ROLES.admin)).toBe(true);
    expect(isValidWorkspaceRole(ROLES.owner)).toBe(true);
    expect(isValidWorkspaceRole('unknown')).toBe(false);
    expect(isValidWorkspaceRole(null)).toBe(false);
    expect(isValidWorkspaceRole(undefined)).toBe(false);
  });

  test('computes assignable roles up to self role', () => {
    expect(getAssignableRoles(ROLES.readOnly)).toEqual([ROLES.readOnly]);
    expect(getAssignableRoles(ROLES.write)).toEqual([
      ROLES.readOnly,
      ROLES.write,
    ]);
    expect(getAssignableRoles(ROLES.admin)).toEqual([
      ROLES.readOnly,
      ROLES.write,
      ROLES.admin,
    ]);
    expect(getAssignableRoles(ROLES.owner)).toEqual([
      ROLES.readOnly,
      ROLES.write,
      ROLES.admin,
      ROLES.owner,
    ]);
  });

  test('checks role upper bound and max workspace role', () => {
    expect(isRoleAtMost(ROLES.readOnly, ROLES.readOnly)).toBe(true);
    expect(isRoleAtMost(ROLES.write, ROLES.readOnly)).toBe(false);
    expect(isRoleAtMost(ROLES.admin, ROLES.admin)).toBe(true);
    expect(isRoleAtMost(ROLES.owner, ROLES.admin)).toBe(false);
    expect(isRoleAtMost(ROLES.owner, ROLES.owner)).toBe(true);

    expect(
      getMaxWorkspaceRole([ROLES.readOnly, ROLES.admin, ROLES.write])
    ).toBe(ROLES.admin);
    expect(getMaxWorkspaceRole([null, undefined, 'invalid'])).toBeNull();
  });

  test.each([
    [ROLES.owner, ROLES.owner, ROLES.owner],
    [ROLES.owner, ROLES.admin, ROLES.admin],
    [ROLES.owner, ROLES.write, ROLES.write],
    [ROLES.owner, ROLES.readOnly, ROLES.readOnly],
    [ROLES.admin, ROLES.owner, ROLES.admin],
    [ROLES.admin, ROLES.admin, ROLES.admin],
    [ROLES.admin, ROLES.write, ROLES.write],
    [ROLES.admin, ROLES.readOnly, ROLES.readOnly],
    [ROLES.write, ROLES.owner, ROLES.write],
    [ROLES.write, ROLES.admin, ROLES.write],
    [ROLES.write, ROLES.write, ROLES.write],
    [ROLES.write, ROLES.readOnly, ROLES.readOnly],
    [ROLES.readOnly, ROLES.owner, ROLES.readOnly],
    [ROLES.readOnly, ROLES.admin, ROLES.readOnly],
    [ROLES.readOnly, ROLES.write, ROLES.readOnly],
    [ROLES.readOnly, ROLES.readOnly, ROLES.readOnly],
  ])(
    'combines user role %s and API key role %s to min role %s',
    (userRole, apiKeyRole, expected) => {
      expect(resolveEffectiveWorkspaceRole(userRole, apiKeyRole)).toBe(
        expected
      );
    }
  );

  test('inherits user role when API key role is null or undefined (legacy compatibility)', () => {
    expect(resolveEffectiveWorkspaceRole(ROLES.owner, null)).toBe(ROLES.owner);
    expect(resolveEffectiveWorkspaceRole(ROLES.admin, undefined)).toBe(
      ROLES.admin
    );
    expect(resolveEffectiveWorkspaceRole(ROLES.readOnly, null)).toBe(
      ROLES.readOnly
    );
    expect(resolveEffectiveWorkspaceRole('read', null)).toBe('read');
    expect(resolveEffectiveWorkspaceRole(null, null)).toBeNull();
  });

  test('fails closed on invalid API key role or invalid user role when key role is configured', () => {
    expect(resolveEffectiveWorkspaceRole(ROLES.owner, 'invalid')).toBeNull();
    expect(resolveEffectiveWorkspaceRole('invalid', ROLES.readOnly)).toBeNull();
    expect(resolveEffectiveWorkspaceRole(null, ROLES.readOnly)).toBeNull();
  });

  test('enforces workspace binding alongside role combination', () => {
    expect(
      isApiKeyWorkspaceAuthorized('ws-1', {
        apiKeyRole: ROLES.readOnly,
        apiKeyWorkspaceId: 'ws-1',
      })
    ).toBe(true);
    expect(
      isApiKeyWorkspaceAuthorized('ws-2', {
        apiKeyRole: ROLES.readOnly,
        apiKeyWorkspaceId: 'ws-1',
      })
    ).toBe(false);
    expect(
      isApiKeyWorkspaceAuthorized('ws-1', {
        apiKeyRole: 'invalid',
        apiKeyWorkspaceId: null,
      })
    ).toBe(false);

    expect(
      resolveScopedWorkspaceRole('ws-1', ROLES.owner, {
        apiKeyRole: ROLES.write,
        apiKeyWorkspaceId: 'ws-1',
      })
    ).toBe(ROLES.write);
    expect(
      resolveScopedWorkspaceRole('ws-2', ROLES.owner, {
        apiKeyRole: ROLES.write,
        apiKeyWorkspaceId: 'ws-1',
      })
    ).toBeNull();
  });

  test('downgrades system admin role for scoped or low-privilege API keys', () => {
    expect(resolveEffectiveSystemRole(SYSTEM_ROLES.admin, null)).toBe(
      SYSTEM_ROLES.admin
    );
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: null,
        apiKeyWorkspaceId: null,
      })
    ).toBe(SYSTEM_ROLES.admin);
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: ROLES.admin,
        apiKeyWorkspaceId: null,
      })
    ).toBe(SYSTEM_ROLES.admin);
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: ROLES.owner,
        apiKeyWorkspaceId: null,
      })
    ).toBe(SYSTEM_ROLES.admin);
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: ROLES.write,
        apiKeyWorkspaceId: null,
      })
    ).toBe(SYSTEM_ROLES.user);
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: ROLES.readOnly,
        apiKeyWorkspaceId: null,
      })
    ).toBe(SYSTEM_ROLES.user);
    expect(
      resolveEffectiveSystemRole(SYSTEM_ROLES.admin, {
        apiKeyRole: ROLES.owner,
        apiKeyWorkspaceId: 'ws-1',
      })
    ).toBe(SYSTEM_ROLES.user);
  });

  test('detects scoped API keys and write-level API key role', () => {
    expect(isScopedApiKey(null)).toBe(false);
    expect(isScopedApiKey({ apiKeyRole: null, apiKeyWorkspaceId: null })).toBe(
      false
    );
    expect(
      isScopedApiKey({ apiKeyRole: ROLES.readOnly, apiKeyWorkspaceId: null })
    ).toBe(true);
    expect(
      isScopedApiKey({ apiKeyRole: null, apiKeyWorkspaceId: 'ws-1' })
    ).toBe(true);

    expect(hasWriteLevelApiKeyRole({ apiKeyRole: null })).toBe(true);
    expect(hasWriteLevelApiKeyRole({ apiKeyRole: ROLES.owner })).toBe(true);
    expect(hasWriteLevelApiKeyRole({ apiKeyRole: ROLES.admin })).toBe(true);
    expect(hasWriteLevelApiKeyRole({ apiKeyRole: ROLES.write })).toBe(true);
    expect(hasWriteLevelApiKeyRole({ apiKeyRole: ROLES.readOnly })).toBe(false);
    expect(hasWriteLevelApiKeyRole({ apiKeyRole: 'invalid' })).toBe(false);
  });
});
