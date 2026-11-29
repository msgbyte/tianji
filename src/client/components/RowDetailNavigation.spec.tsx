import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WorkerExecutionsTable } from './worker/WorkerExecutionsTable';
import { VirtualizedInfiniteDataTable } from './VirtualizedInfiniteDataTable';
import { useAIGatewayLogColumns } from './aiGateway/useAIGatewayLogColumns';
import { useSurveyListColumns } from './survey/useSurveyListColumns';
import { TooltipProvider } from './ui/tooltip';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 40,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 40,
      })),
    measureElement: vi.fn(),
  }),
}));
vi.mock('@/store/user', () => ({ useCurrentWorkspaceId: () => 'workspace' }));
vi.mock('@/hooks/useConfig', () => ({
  useGlobalConfig: () => ({ ai: { enable: false } }),
}));
vi.mock('@/api/trpc', () => ({
  trpc: {
    survey: {
      get: {
        useQuery: () => ({
          data: { payload: { items: [{ name: 'answer', label: 'Answer' }] } },
        }),
      },
    },
  },
}));

const executions = [0, 1].map((index) => ({
  id: `execution-${index}`,
  status: 'Success',
  duration: 10 + index,
  memoryUsed: null,
  cpuTime: null,
  createdAt: '2026-11-15T00:00:00Z',
}));

function LogTable({ select }: { select: (index: number) => void }) {
  const { columns } = useAIGatewayLogColumns(select);
  return (
    <VirtualizedInfiniteDataTable
      columns={columns}
      data={
        executions.map((item, index) => ({
          ...item,
          modelName: `Model ${index}`,
        })) as any
      }
      onRowClick={(_, index) => select(index)}
      onFetchNextPage={vi.fn()}
      isFetching={false}
      isLoading={false}
      hasNextPage={false}
    />
  );
}

function SurveyTable() {
  const { columns, selectedIndex, setSelectedIndex } =
    useSurveyListColumns('survey');
  return (
    <>
      <output aria-label="Selected result">{selectedIndex}</output>
      <VirtualizedInfiniteDataTable
        columns={columns}
        data={
          executions.map((item, index) => ({
            ...item,
            payload: { answer: `Answer ${index}` },
          })) as any
        }
        onRowClick={(_, index) => setSelectedIndex(index)}
        onFetchNextPage={vi.fn()}
        isFetching={false}
        isLoading={false}
        hasNextPage={false}
      />
    </>
  );
}

describe('Detail table row navigation', () => {
  it('opens the correct worker execution from another cell and only once from its ID', async () => {
    const select = vi.fn();
    render(
      <WorkerExecutionsTable
        executions={executions}
        onExecutionSelect={select}
      />
    );
    fireEvent.click(screen.getByText('11ms'));
    expect(select).toHaveBeenCalledExactlyOnceWith(executions[1], 1);
    select.mockClear();
    const id = screen.getAllByRole('button', { name: 'executio' })[1];
    id.focus();
    await userEvent.setup().keyboard('{Enter}');
    expect(select).toHaveBeenCalledExactlyOnceWith(executions[1], 1);
  });

  it('opens virtualized logs from any cell without firing twice on the ID button', () => {
    const select = vi.fn();
    render(
      <TooltipProvider>
        <LogTable select={select} />
      </TooltipProvider>
    );
    fireEvent.click(screen.getByText('Model 1'));
    expect(select).toHaveBeenCalledExactlyOnceWith(1);
    select.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: 'executio' })[1]);
    expect(select).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('selects survey results from answer cells and keyboard-accessible IDs', async () => {
    render(<SurveyTable />);
    fireEvent.click(screen.getByText('Answer 1'));
    expect(screen.getByLabelText('Selected result')).toHaveTextContent('1');
    screen.getByRole('button', { name: 'execution-0' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    expect(screen.getByLabelText('Selected result')).toHaveTextContent('0');
  });
});
