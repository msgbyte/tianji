import { Router } from 'express';
import { body, header, param, validate } from '../middleware/validate.js';
import {
  recordServerStatus,
  serverStatusReportSchema,
} from '../model/serverStatus.js';
import fs from 'fs-extra';
import { libraryPath } from '../utils/lib.js';
import { getIpAddress, getLocation } from '../utils/detect.js';
import { isCuid } from '../utils/common.js';

export const serverStatusRouter = Router();

const installScript = fs.readFileSync(libraryPath.installScript);
const SHELL_UNSAFE_URL_PATTERN = /["'`$\\;|&<>(){}\s\x00-\x1f\x7f]/;

function isValidInstallServerUrl(rawUrl: string): boolean {
  if (!rawUrl || SHELL_UNSAFE_URL_PATTERN.test(rawUrl)) {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return false;
    }
    if (SHELL_UNSAFE_URL_PATTERN.test(parsed.href)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

serverStatusRouter.post(
  '/report',
  validate(
    header('x-tianji-report-version').isSemVer(),
    body('workspaceId').isString(),
    body('name').isString(),
    body('hostname').isString(),
    body('timeout').optional().isInt(),
    body('payload').isObject()
  ),
  async (req, res) => {
    const parsed = serverStatusReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        errors: parsed.error.issues,
        message: 'Invalid Parameters',
      });
      return;
    }

    const ip = getIpAddress(req);
    const location = await getLocation(ip);
    const requestContext = {
      country: location?.country,
      ip,
    };

    await recordServerStatus(parsed.data, requestContext);

    res.locals.verboseAccessLog = true;
    res.send('success');
  }
);

serverStatusRouter.get(
  '/:workspaceId/install.sh',
  validate(param('workspaceId').isString()),
  async (req, res) => {
    const { workspaceId } = req.params;
    if (!isCuid(workspaceId)) {
      res.status(400).json({ message: 'Invalid workspaceId' });
      return;
    }

    if (req.query.url !== undefined && typeof req.query.url !== 'string') {
      res.status(400).json({ message: 'Invalid server url' });
      return;
    }

    const queryUrl = req.query.url ? String(req.query.url) : undefined;
    const host = req.get('Host');
    const server = queryUrl || (host ? `${req.protocol}://${host}` : '');

    if (!isValidInstallServerUrl(server)) {
      res.status(400).json({ message: 'Invalid server url' });
      return;
    }

    res
      .setHeader('Content-Type', 'text/plain')
      .send(
        String(installScript)
          .replace('{{DEFAULT_SERVER}}', server)
          .replace('{{DEFAULT_WORKSPACE}}', workspaceId)
      );
  }
);
