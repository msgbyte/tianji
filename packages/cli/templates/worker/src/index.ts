/**
 * Tianji Worker Example
 *
 * This worker echoes the payload from the dashboard or a public HTTP request.
 * You can modify this to suit your needs.
 *
 * Export a Module Worker as the default entry point.
 */

interface RequestPayload {
  [key: string]: any;
}

interface RequestContext {
  type: 'http' | 'cron' | 'manual' | 'test';
  request?: {
    method: string;
    url: string;
    headers: Record<string, string>;
  };
  env: Record<string, string>;
}

type WorkerResult = unknown;
type WorkerFunction = (
  payload: RequestPayload,
  context: RequestContext
) => WorkerResult | Promise<WorkerResult>;

interface TianjiWorker {
  fetch: WorkerFunction;
}

/**
 * Main Tianji worker handler function
 * This function will be called when the worker is triggered
 *
 * @param payload - Input supplied to the worker
 * @param context - The request context
 * @returns Response data
 */
export default {
  async fetch(payload, context) {
    console.log('Worker triggered:', {
      type: context.type,
      payload,
    });

    // Example: Echo the payload back
    return {
      success: true,
      message: 'Hello from Tianji Worker!',
      receivedPayload: payload,
      timestamp: new Date().toISOString(),
    };
  },
} satisfies TianjiWorker;
