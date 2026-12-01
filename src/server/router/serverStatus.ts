import { Router } from 'express';
import { body, header, param, validate } from '../middleware/validate.js';
import {
  recordServerStatus,
  serverStatusReportSchema,
} from '../model/serverStatus.js';
import fs from 'fs-extra';
import { libraryPath } from '../utils/lib.js';
import { getIpAddress, getLocation } from '../utils/detect.js';

export const serverStatusRouter = Router();

const installScript = fs.readFileSync(libraryPath.installScript);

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

    res.send('success');
  }
);

serverStatusRouter.get(
  '/:workspaceId/install.sh',
  validate(param('workspaceId').isString()),
  async (req, res) => {
    const { workspaceId } = req.params;
    const queryUrl = req.query.url ? String(req.query.url) : undefined;

    const server = queryUrl || `${req.protocol}://${req.get('Host')}`;

    res
      .setHeader('Content-Type', 'text/plain')
      .send(
        String(installScript)
          .replace('{{DEFAULT_SERVER}}', server)
          .replace('{{DEFAULT_WORKSPACE}}', workspaceId)
      );
  }
);
