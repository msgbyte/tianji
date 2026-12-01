import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ServerStatusInfo } from '../../../types';
import { ServerList } from './ServerList';
import { ServerCard } from './ServerCard';
import { ServerRowExpendView } from './ServerRowExpendView';

dayjs.extend(relativeTime);

const mocks = vi.hoisted(() => ({
  useServerMap: vi.fn(),
  historyQuery: vi.fn(),
  renderTimeChart: vi.fn(),
}));

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) {
        return key;
      }
      return Object.entries(params).reduce(
        (acc, [paramKey, val]) => acc.replace(`{{${paramKey}}}`, String(val)),
        key
      );
    },
  }),
}));

vi.mock('./useServerMap', () => ({
  useServerMap: mocks.useServerMap,
}));

vi.mock('@/hooks/useIntervalUpdate', () => ({
  useIntervalUpdate: () => 0,
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace-1',
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    serverStatus: {
      history: {
        useQuery: mocks.historyQuery,
      },
    },
  },
}));

vi.mock('../chart/TimeEventChart', () => ({
  useTimeEventChartConfig: () => ({}),
  TimeEventChart: (props: {
    data: Array<{ date: string; cpu: number; memory: number }>;
    valueFormatter?: (value: number) => string;
  }) => {
    mocks.renderTimeChart(props);
    return (
      <div data-testid="server-history-chart">
        {props.data.map((d) => (
          <div key={d.date}>
            {props.valueFormatter ? props.valueFormatter(d.cpu) : d.cpu}
          </div>
        ))}
      </div>
    );
  },
}));

function buildHealthyServer(
  overrides: Partial<ServerStatusInfo> = {}
): ServerStatusInfo {
  return {
    workspaceId: 'workspace-1',
    name: 'healthy-node',
    hostname: 'healthy.example.com',
    timeout: 50,
    updatedAt: Date.now(),
    payload: {
      ip: '203.0.113.10',
      uptime: 3600,
      load: 1.5,
      memory_total: 8192,
      memory_used: 2048,
      swap_total: 0,
      swap_used: 0,
      hdd_total: 102400,
      hdd_used: 40960,
      cpu: 25.5,
      network_tx: 1024,
      network_rx: 2048,
      network_in: 4096,
      network_out: 8192,
    },
    ...overrides,
  };
}

describe('Server status components defensive rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.historyQuery.mockReturnValue({ data: [] });
  });

  test('ServerList renders healthy nodes alongside malformed probe and missing-payload rows', () => {
    const malformedProbe = {
      workspaceId: 'workspace-1',
      name: 'pentest-probe-260',
      hostname: 'probe.local',
      timeout: 1,
      updatedAt: Date.now() - 60_000,
      payload: {
        country: 'FR',
        ip: '2a02:c207:2369:8268::1',
        probe: 'pentest-260',
        os: 'probe',
      },
    } as unknown as ServerStatusInfo;

    const missingPayload = {
      workspaceId: 'workspace-1',
      name: 'broken-node',
      hostname: 'broken.local',
      timeout: 10,
      updatedAt: Date.now() - 60_000,
    } as unknown as ServerStatusInfo;

    mocks.useServerMap.mockReturnValue({
      'healthy-node': buildHealthyServer(),
      'pentest-probe-260': malformedProbe,
      'broken-node': missingPayload,
    });

    render(
      <TooltipProvider delayDuration={0}>
        <ServerList hideOfflineServer={false} />
      </TooltipProvider>
    );

    expect(screen.getByText('healthy-node')).toBeInTheDocument();
    expect(screen.getByText('pentest-probe-260')).toBeInTheDocument();
    expect(screen.getByText('broken-node')).toBeInTheDocument();
    expect(screen.getByText('1h')).toBeInTheDocument();
    expect(screen.getByText('25.5%')).toBeInTheDocument();
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(4);
    expect(document.body.textContent).not.toContain('NaN');
  });

  test('ServerCard renders both malformed/missing payload and healthy server safely', () => {
    const malformedServer = {
      workspaceId: 'workspace-1',
      name: 'pentest-i341-probe',
      hostname: 'probe341.local',
      timeout: 10,
      updatedAt: Date.now() - 60_000,
      payload: {
        country: 'FR',
        ip: '2a02:c207:2369:8268::1',
        probe: 'i341',
        os: 'probe',
      },
    } as unknown as ServerStatusInfo;

    const missingPayloadServer = {
      workspaceId: 'workspace-1',
      name: 'empty-payload-node',
      hostname: 'empty.local',
      timeout: 10,
      updatedAt: Date.now() - 60_000,
    } as unknown as ServerStatusInfo;

    const healthyServer = buildHealthyServer();

    render(
      <TooltipProvider delayDuration={0}>
        <ServerCard server={malformedServer} />
        <ServerCard server={missingPayloadServer} />
        <ServerCard server={healthyServer} />
      </TooltipProvider>
    );

    expect(screen.getByText('pentest-i341-probe')).toBeInTheDocument();
    expect(screen.getByText('empty-payload-node')).toBeInTheDocument();
    expect(screen.getByText('healthy-node')).toBeInTheDocument();
    expect(screen.getByText('1h')).toBeInTheDocument();
    expect(screen.getByText('25.5%')).toBeInTheDocument();
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(4);
    expect(document.body.textContent).not.toContain('NaN');
  });

  test('ServerRowExpendView renders docker, process, and history tabs safely when stats are null or missing', async () => {
    const user = userEvent.setup();
    mocks.historyQuery.mockReturnValue({
      data: [
        {
          workspaceId: 'workspace-1',
          name: 'docker-node',
          hostname: 'docker.local',
          timeout: 50,
          updatedAt: 1700000000000,
          payload: {},
        },
        {
          workspaceId: 'workspace-1',
          name: 'docker-node',
          hostname: 'docker.local',
          timeout: 50,
          updatedAt: 1700000060000,
          payload: {
            cpu: 12.345,
            memory_used: 512,
            memory_total: 1024,
          },
        },
      ],
    });

    const serverWithPartialDetails = buildHealthyServer({
      name: 'docker-node',
      payload: {
        ...buildHealthyServer().payload,
        docker: [
          {
            id: 'container-1',
            image: 'nginx:alpine',
            imageId: 'sha256:abc',
            ports: null as unknown as [],
            createdAt: 1700000000,
            state: 'running',
            status: 'Up',
            cpuPercent: undefined as unknown as number,
            memory: undefined as unknown as number,
            memLimit: NaN,
            memPercent: 0,
            storageWriteSize: 0,
            storageReadSize: 0,
            networkRx: undefined as unknown as number,
            networkTx: undefined as unknown as number,
            ioRead: undefined as unknown as number,
            ioWrite: undefined as unknown as number,
          },
        ],
        top_cpu_processes: [
          {
            pid: 101,
            name: 'worker',
            cpu: undefined as unknown as number,
            memory: 1024,
          },
        ],
        top_memory_processes: [
          {
            pid: 102,
            name: 'cache',
            cpu: 1.2,
            memory: undefined as unknown as number,
          },
        ],
      },
    });

    render(
      <TooltipProvider delayDuration={0}>
        <ServerRowExpendView row={serverWithPartialDetails} />
      </TooltipProvider>
    );

    expect(screen.getByText('nginx:alpine')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('NaN');

    await user.click(screen.getByRole('tab', { name: 'Process' }));
    expect(screen.getByText('worker')).toBeInTheDocument();
    expect(screen.getByText('cache')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('NaN');

    await user.click(screen.getByRole('tab', { name: 'History' }));
    expect(screen.getByTestId('server-history-chart')).toBeInTheDocument();
    expect(mocks.renderTimeChart).toHaveBeenCalled();
    const chartProps = mocks.renderTimeChart.mock.calls.at(-1)?.[0];
    expect(chartProps.data).toEqual([
      expect.objectContaining({ cpu: 0, memory: 0 }),
      expect.objectContaining({ cpu: 12.345, memory: 50 }),
    ]);
    expect(chartProps.valueFormatter(12.345)).toBe('12.35%');
  });
});
