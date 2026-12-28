import type { FunctionWorker, FunctionWorkerVisibility } from '@prisma/client';

type WorkerVisibility = Pick<FunctionWorker, 'visibility' | 'httpPublishedAt'>;

// Older versions defaulted to Public even when HTTP was unavailable. Only an
// explicit publication can distinguish an intended endpoint from that default.
export function isPublicWorker(worker: WorkerVisibility) {
  return worker.visibility === 'Public' && worker.httpPublishedAt != null;
}

export function withEffectiveVisibility<T extends WorkerVisibility>(worker: T) {
  return worker.visibility === 'Public' && !isPublicWorker(worker)
    ? { ...worker, visibility: 'Private' as const }
    : worker;
}

export function workerPublication(visibility: FunctionWorkerVisibility) {
  return {
    visibility,
    httpPublishedAt: visibility === 'Public' ? new Date() : null,
  };
}
