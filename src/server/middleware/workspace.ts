import { Handler } from 'express';
import { getWorkspaceUser } from '../model/workspace.js';
import {
  ROLES,
  isApiKeyWorkspaceAuthorized,
  resolveScopedWorkspaceRole,
} from '@tianji/shared';
import { get } from 'lodash-es';

export function workspacePermission(roles: ROLES[] = []): Handler {
  return async (req, res, next) => {
    const workspaceId =
      req.body.workspaceId ?? req.query.workspaceId ?? req.params.workspaceId;

    if (!workspaceId) {
      throw new Error('Cannot find workspace id');
    }

    const userId = get(req, 'user.id');
    if (!userId) {
      throw new Error('This middleware should be use after auth()');
    }

    if (!isApiKeyWorkspaceAuthorized(workspaceId, req.user)) {
      throw new Error('API key is not authorized for this workspace');
    }

    const info = await getWorkspaceUser(workspaceId, userId);

    if (!info) {
      throw new Error('Is not workspace user');
    }

    if (Array.isArray(roles) && roles.length > 0) {
      const effectiveRole = resolveScopedWorkspaceRole(
        workspaceId,
        info.role,
        req.user
      );
      if (!effectiveRole || !roles.includes(effectiveRole as ROLES)) {
        throw new Error(
          `Workspace roles not has this permission, need ${roles}`
        );
      }
    }

    next();
  };
}
