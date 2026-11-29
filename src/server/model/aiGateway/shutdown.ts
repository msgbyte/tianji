import type { Request, RequestHandler, Response } from 'express';

const pending = new Set<Promise<unknown>>();
let draining = false;

export function trackAIGatewayWork<T>(work: Promise<T>): Promise<T> {
  pending.add(work);
  return work.finally(() => pending.delete(work));
}

export function trackAIGatewayHandler(
  handler: (req: Request, res: Response) => Promise<void>
): RequestHandler {
  return (req, res) => trackAIGatewayWork(handler(req, res));
}

export const admitAIGatewayRequest: RequestHandler = (_req, res, next) => {
  if (draining) {
    res.set('Connection', 'close').status(503).json({
      message: 'AI Gateway is shutting down.',
    });
    return;
  }

  // A piped response can outlive its route handler, or the client can disconnect.
  void trackAIGatewayWork(new Promise<void>((done) => res.once('close', done)));
  next();
};

export async function drainAIGatewayRequests() {
  draining = true;
  // An admitted handler can still start its final log write during shutdown.
  while (pending.size > 0) await Promise.allSettled(pending);
}
