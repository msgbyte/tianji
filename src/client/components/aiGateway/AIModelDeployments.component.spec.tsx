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

test('shows each deployment priority, weight, and circuit status and resets the selected model node with write access', () => {
  const modelKey = { workspaceId: 'workspace', modelId: 'alpha' };
  const primary = {
    gatewayId: 'gateway',
    provider: 'openai',
    upstreamModel: 'model-a',
    fallback: false,
    tier: 0,
    order: 0,
    weight: 70,
  };
  const primarySecond = {
    gatewayId: 'gateway',
    provider: 'openai',
    upstreamModel: 'model-a2',
    fallback: false,
    tier: 0,
    order: 1,
    weight: 30,
  };
  const fallback = {
    ...primary,
    upstreamModel: 'model-b',
    fallback: true,
    tier: 1,
    order: 0,
    weight: 100,
  };
  const node = {
    ...primary,
    nodeId: 'workspace:alpha:gateway/openai/model-a',
    tierOrder: 0,
    nodeOrder: 0,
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
      ...primarySecond,
      nodeId: 'workspace:alpha:gateway/openai/model-a2',
      tierOrder: 0,
      nodeOrder: 1,
      state: 'closed',
      consecutiveFailures: 0,
      remainingCooldownMs: 0,
    },
    {
      ...node,
      ...fallback,
      nodeId: 'workspace:alpha:gateway/openai/model-b',
      tierOrder: 1,
      nodeOrder: 0,
      state: 'closed',
      consecutiveFailures: 0,
      remainingCooldownMs: 0,
    },
  ];
  mocks.query.mockReturnValue({ data });
  const props = { modelKey, targets: [primary, primarySecond, fallback] };
  const { rerender } = render(
    <AIModelDeployments {...props} canWrite={false} />
  );
  expect(mocks.query).toHaveBeenCalledWith(modelKey, expect.any(Object));
  const [primaryRow, primarySecondRow, fallbackRow] =
    screen.getAllByRole('listitem');
  expect(within(primaryRow).getByText('model-a')).toBeInTheDocument();
  expect(primaryRow).toHaveTextContent('Priority 1');
  expect(primaryRow).toHaveTextContent('Weight 70 (70%)');
  expect(primaryRow).toHaveTextContent('Circuit breaker');
  expect(primaryRow).not.toHaveTextContent('Tier 1, node 1');
  expect(primaryRow).toHaveTextContent('Open (5s cooldown)');
  expect(primarySecondRow).toHaveTextContent('Weight 30 (30%)');
  expect(fallbackRow).toHaveTextContent('Priority 2');
  expect(fallbackRow).toHaveTextContent('Weight 100');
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
