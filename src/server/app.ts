import express, { type ErrorRequestHandler } from 'express';
import 'express-async-errors';
import compression from 'compression';
import swaggerUI from 'swagger-ui-express';
import morgan from 'morgan';
import { websiteRouter } from './router/website.js';
import { workerRouter } from './router/worker.js';
import { applicationRouter } from './router/application.js';
import { telemetryRouter } from './router/telemetry.js';
import {
  trpcExpressMiddleware,
  trpcOpenapiDocument,
  trpcOpenapiHttpHandler,
  trpcMetricsRoute,
} from './trpc/index.js';
import { env } from './utils/env.js';
import cors from 'cors';
import { serverStatusRouter } from './router/serverStatus.js';
import { logger } from './utils/logger.js';
import { isDatabaseUnavailableError } from './utils/dbUrl.js';
import { monitorRouter } from './router/monitor.js';
import { healthRouter } from './router/health.js';
import path from 'path';
import { customDomainManager } from './model/page/manager.js';
import { getRequestPageDomain } from './model/page/domain.js';
import { ExpressAuth } from '@auth/express';
import { authConfig } from './model/auth.js';
import { prometheusApiVersion } from './middleware/prometheus/index.js';
import { billingRouter } from './router/billing.js';
import { aiModelRouter } from './router/aiModel.js';
import { aiGatewayImageRouter, aiGatewayRouter } from './router/aiGateway.js';
import { aiRouterRouter } from './router/aiRouter.js';
import { admitAIGatewayRequest } from './model/aiGateway/shutdown.js';
import { pushRouter } from './router/push.js';
import { insightsRouter } from './router/insights.js';
import { shortlinkRouter } from './router/shortlink.js';
import { sendStaticPageHtml, staticPageRouter } from './router/staticPage.js';
import { pageRouter } from './router/page.js';
import { geminiError } from './model/aiGateway/gemini.js';
import { authRateLimit } from './middleware/authRateLimit.js';

const app = express();

app.set('trust proxy', true);
app.use((_req, res, next) => {
  res.locals.requestStartedAt = performance.now();
  next();
});
app.use(
  prometheusApiVersion({
    metricsPath: env.observability.prometheus.metricsPath,
    resolveRoute: trpcMetricsRoute,
  })
);
app.use(compression());
if (!env.disableAccessLogs && process.env.NODE_ENV !== 'test') {
  app.use(
    morgan<express.Request, express.Response>('tiny', {
      skip: (_req, res) =>
        !env.verboseAccessLogs &&
        res.locals.verboseAccessLog === true &&
        res.statusCode === 200 &&
        res.writableFinished,
    })
  );
}
app.use(cors());

// http://expressjs.com/en/advanced/best-practice-security.html#at-a-minimum-disable-x-powered-by-header
app.disable('x-powered-by');

app.use(['/api/ai', '/api/ai-router'], admitAIGatewayRequest);
// Stream image uploads before JSON parsing consumes the request body.
app.use('/api/ai', aiGatewayImageRouter);
// Parse public Worker JSON bodies before the global parser to measure byte size.
app.use('/api/worker', workerRouter);
export function shouldKeepRawBody(req: Pick<express.Request, 'originalUrl' | 'url'>): boolean {
  const requestPath = (req.originalUrl || req.url).split('?', 1)[0].toLowerCase();
  return (
    requestPath === '/api/billing' ||
    requestPath.startsWith('/api/billing/') ||
    requestPath === '/api/ai' ||
    requestPath.startsWith('/api/ai/')
  );
}

app.use(
  express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      const expressReq = req as express.Request;
      if (shouldKeepRawBody(expressReq)) {
        expressReq.rawBody = buf;
      }
    },
  })
);

app.use(
  '/tracker.js',
  express.static('./public/tracker.js', {
    maxAge: '7d',
  })
);

app.use('/health', healthRouter);
app.use('/s', shortlinkRouter);
app.use('/api/auth', authRateLimit);
app.use('/api/auth/*', ExpressAuth(authConfig));
app.use('/api/website', websiteRouter);
app.use('/api/application', applicationRouter);
app.use('/api/ai', aiGatewayRouter);
app.use('/api/ai', aiModelRouter);
app.use('/api/ai-router', aiRouterRouter);
app.use('/api/insights', insightsRouter);
app.use('/api/page', pageRouter);
app.use('/api/billing', billingRouter);
app.use('/api/push', pushRouter);
app.use('/monitor', monitorRouter);
app.use('/telemetry', telemetryRouter);
app.use('/serverStatus', serverStatusRouter);

app.use('/trpc', trpcExpressMiddleware);

if (env.customTrackerScriptName) {
  app.get(`/${env.customTrackerScriptName}`, (req, res) =>
    res.sendFile(path.resolve(process.cwd(), './public/tracker.js'))
  );
}

if (env.allowOpenapi) {
  app.use(
    '/open/_swagger',
    swaggerUI.serve,
    swaggerUI.setup(trpcOpenapiDocument)
  );
  app.use('/open/_document', (req, res) => res.send(trpcOpenapiDocument));
  app.use('/open/_ui', (req, res) =>
    res.send(`
      <html>
        <head>
          <title>Tianji OpenAPI</title>
          <script src="https://unpkg.com/@stoplight/elements/web-components.min.js"></script>
          <link rel="stylesheet" href="https://unpkg.com/@stoplight/elements/styles.min.css">
        </head>
        <body>
          <elements-api
            apiDescriptionUrl="/open/_document"
            router="hash"
            layout="responsive"
            logo="https://tianji.dev/img/logo.svg"
          />
          <style>
            a[href^='https://stoplight.io'] {
              display: none !important;
            }
          </style>
        </body>
      </html>`)
  );
  app.use('/open', trpcOpenapiHttpHandler);
}

// API misses must never fall through to the frontend or custom-domain page.
app.use('/api', (_req, res) => {
  res.status(404).json({ message: 'API endpoint not found.' });
});

// Vite modules and public files share the status iframe's origin. A wildcard
// Accept header alone cannot distinguish these requests from page visits.
const frontendAssetPath =
  /^\/(?:(?:assets|locales)\/.+\.[^/.]+|favicon\.ico|(?:icon|vite)\.svg|datamaps\.world\.json|tracker\.js)$/;

// Only serve saved custom domains, never the primary dashboard host.
app.use(async (req, res, next) => {
  if (req.method !== 'GET') return next();
  res.vary('Accept');
  if (frontendAssetPath.test(req.path) || !req.accepts('html')) return next();

  res.vary('X-Forwarded-Host');
  const hostname = getRequestPageDomain(req);
  if (!hostname) return next();
  const page = await customDomainManager.findPageDomain(hostname);
  if (!page) return next();

  if (page.type === 'static') {
    return sendStaticPageHtml(res, page.html, 'no-store');
  }

  // The status iframe must reach the frontend on this same host.
  const statusPath = `/status/${encodeURIComponent(page.slug)}`;
  res.set('Cache-Control', 'no-store');
  if (req.path === statusPath) return next();
  res
    .status(200)
    .send(
      `<body style="padding: 0; margin: 0;"><iframe style="border:none; width: 100%; height: 100%;" title="" src="${statusPath}" /></body>`
    );
});

// Static
app.use(express.static('public'));

app.use('/p', staticPageRouter);

// fallback
const webEntry = path.join(process.cwd(), 'public', 'index.html');
app.use('/*', (req, res) => {
  if (req.method === 'GET' && req.accepts('html')) {
    res.sendFile(webEntry);
  } else res.status(404).json({ message: 'Not found.' });
});

app.use(((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status =
    Number.isInteger(err.status) && err.status >= 400 && err.status <= 599
      ? err.status
      : isDatabaseUnavailableError(err)
        ? 503
        : 500;
  // JSON parse messages can contain body excerpts; push tokens are credentials.
  logger.error(
    `[express] ${JSON.stringify({
      message:
        err.type === 'entity.parse.failed' ? 'Invalid JSON body.' : err.message,
      method: req.method,
      path: req.originalUrl
        .split('?')[0]
        .replace(/^\/api\/push\/[^/]+/i, '/api/push/:pushToken'),
      status,
      durationMs: Math.round(performance.now() - res.locals.requestStartedAt),
      type: err.type,
      code: err.code,
      received: err.received,
      expected: err.expected,
    })}`
  );
  if (/^\/api\/ai\/[^/]+\/[^/]+\/custom\/[^/]+\/models\//.test(req.path)) {
    res
      .status(status)
      .json(
        geminiError(
          status,
          status < 500 ? 'Invalid Gemini request.' : 'Internal server error.'
        )
      );
    return;
  }
  res.status(status).json({ message: err.message });
}) as ErrorRequestHandler);

export { app };
