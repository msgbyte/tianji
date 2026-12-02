import { Router } from 'express';
import { auth } from '../middleware/authjs.js';
import { param, validate } from '../middleware/validate.js';
import { prisma } from '../model/_client.js';
import { getWorkspaceUser } from '../model/workspace.js';
import { getLighthouseReport } from '../utils/screenshot/lighthouse.js';

export const lighthouseRouter = Router();

async function getAuthorizedLighthouseReport(
  lighthouseId: string,
  userId?: string
): Promise<
  { status: 200; result: string } | { status: 401 | 403 | 404; message: string }
> {
  if (!userId) {
    return { status: 401, message: 'Unauthorized' };
  }

  const report = await prisma.websiteLighthouseReport.findUnique({
    where: {
      id: lighthouseId,
    },
    select: {
      websiteId: true,
      result: true,
    },
  });

  if (!report?.websiteId) {
    return { status: 404, message: 'Lighthouse report not found' };
  }

  const website = await prisma.website.findUnique({
    where: {
      id: report.websiteId,
    },
    select: {
      workspaceId: true,
    },
  });

  if (!website) {
    return { status: 404, message: 'Lighthouse report not found' };
  }

  const workspaceUser = await getWorkspaceUser(website.workspaceId, userId);
  if (!workspaceUser) {
    return { status: 403, message: 'Forbidden' };
  }

  return { status: 200, result: report.result };
}

lighthouseRouter.get(
  '/:lighthouseId',
  auth(),
  validate(param('lighthouseId').isString()),
  async (req, res) => {
    const { lighthouseId } = req.params;
    const access = await getAuthorizedLighthouseReport(
      lighthouseId,
      req.user?.id
    );

    if (access.status !== 200) {
      return res.status(access.status).json({ message: access.message });
    }

    res
      .setHeader('Content-Type', 'application/json')
      .send(JSON.parse(access.result));
  }
);

lighthouseRouter.get(
  '/:lighthouseId/html',
  auth(),
  validate(param('lighthouseId').isString()),
  async (req, res) => {
    const { lighthouseId } = req.params;
    const access = await getAuthorizedLighthouseReport(
      lighthouseId,
      req.user?.id
    );

    if (access.status !== 200) {
      return res.status(access.status).json({ message: access.message });
    }

    res
      .setHeader('Content-Type', 'text/html')
      .send(getLighthouseReport(JSON.parse(access.result)));
  }
);
