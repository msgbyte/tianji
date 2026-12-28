export function toErrorResult(summary: string, error: unknown) {
  const { status, statusText, body } = (error ?? {}) as {
    status?: number;
    statusText?: string;
    body?: { message?: unknown };
  };
  const reason = status
    ? `${status} ${
        typeof body?.message === 'string'
          ? body.message
          : statusText || 'request failed'
      }`
    : 'request failed';

  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `Error: ${summary}: ${reason}`,
      },
    ],
  };
}
