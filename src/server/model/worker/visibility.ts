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

// FunctionWorker.updatedAt is PostgreSQL TIMESTAMPTZ(6) (microseconds), while
// JavaScript Date and JSON only preserve milliseconds. Match the whole
// millisecond bucket so sub-millisecond DB timestamps still match the reviewed
// version, while any update in a later millisecond is rejected.
export function expectedUpdatedAtWhere(expectedUpdatedAt: Date) {
  return {
    gte: expectedUpdatedAt,
    lt: new Date(expectedUpdatedAt.getTime() + 1),
  };
}

export function workerPublication(
  visibility: FunctionWorkerVisibility,
  expectedUpdatedAt?: Date
) {
  // Advance the edit token even for two changes in the same millisecond.
  const updatedAt = new Date(
    Math.max(Date.now(), (expectedUpdatedAt?.getTime() ?? 0) + 1)
  );
  return {
    visibility,
    httpPublishedAt: visibility === 'Public' ? updatedAt : null,
    updatedAt,
  };
}
