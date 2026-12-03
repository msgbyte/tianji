import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { AppRouterOutput } from '@/api/trpc';
import { AIModelDeployments } from './AIModelDeployments';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  trpc: {
    aiModel: {
      circuitStatus: { useQuery: mocks.query },
      resetCircuit: { useMutation: () => ({ mutate: mocks.mutate }) },
    },
    useUtils: () => ({}),
  },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('@i18next-toolkit/react', () => {
  const t = (label: string, values: Record<string, string> = {}) =>
    label.replace(/{{(\w+)}}/g, (_, key: string) => values[key]);
  return { t, useTranslation: () => ({ t }) };
});

test('shows each circuit at its deployment and resets the selected model node with write access', () => {
  const modelKey = { workspaceId: 'workspace', modelId: 'alpha' };
  const primary = {
    gatewayId: 'gateway',
    provider: 'openai',
    upstreamModel: 'model-a',
    fallback: false,
  };
  const fallback = { ...primary, upstreamModel: 'model-b', fallback: true };
  const node = {
    ...primary,
    nodeId: 'workspace:alpha:node-a',
    tierOrder: 0,
    nodeOrder: 1,
    enabled: true,
    state: 'open' as const,
    consecutiveFailures: 3,
    remainingCooldownMs: 4300,
    probeInFlight: false,
  };
  const data: AppRouterOutput['aiModel']['circuitStatus'] = [
    node,
    {
      ...node,
      ...fallback,
      nodeId: 'workspace:alpha:node-b',
      tierOrder: 1,
      state: 'closed',
      consecutiveFailures: 0,
      remainingCooldownMs: 0,
    },
  ];
  mocks.query.mockReturnValue({ data });
  const props = { modelKey, targets: [primary, fallback] };
  const { rerender } = render(
    <AIModelDeployments {...props} canWrite={false} />
  );
  expect(mocks.query).toHaveBeenCalledWith(modelKey, expect.any(Object));
  const [primaryRow, fallbackRow] = screen.getAllByRole('listitem');
  expect(within(primaryRow).getByText('model-a')).toBeInTheDocument();
  expect(primaryRow).toHaveTextContent('Tier 1, node 2');
  expect(primaryRow).toHaveTextContent('Open (5s cooldown)');
  expect(fallbackRow).toHaveTextContent('Closed');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  rerender(<AIModelDeployments {...props} canWrite />);
  fireEvent.click(
    within(primaryRow).getByRole('button', { name: 'Reset circuit breaker' })
  );
  expect(mocks.mutate).toHaveBeenCalledWith({
    ...modelKey,
    nodeId: node.nodeId,
  });
  expect(within(fallbackRow).queryByRole('button')).not.toBeInTheDocument();
});
