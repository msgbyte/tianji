import type { FunctionWorker, FunctionWorkerVisibility } from '@prisma/client';

type WorkerVisibility = Pick<FunctionWorker, 'visibility'>;

// Honor stored Public visibility, including legacy rows created before
// httpPublishedAt was added, so upgrades preserve existing endpoints.
export function isPublicWorker(worker: WorkerVisibility) {
  return worker.visibility === 'Public';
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
