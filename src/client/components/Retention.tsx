import {
  TimeEventChart,
  type TimeEventChartData,
} from '@/components/chart/TimeEventChart';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { ChartConfig } from '@/components/ui/chart';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useTranslation } from '@i18next-toolkit/react';
import { Empty, Spin } from 'antd';
import dayjs from 'dayjs';
import { useMemo, useState, type ReactNode } from 'react';
import { LuChartLine, LuChevronDown, LuChevronRight } from 'react-icons/lu';

export interface RetentionDialogProps {
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  showTrigger?: boolean;
}

const retentionDays = Array.from({ length: 31 }, (_, day) => day);
// Step around the hue circle by the golden angle to avoid repeating colors.
const goldenAngle = 180 * (3 - Math.sqrt(5));
const defaultVisibility: Record<string, boolean> = { all: true };

export function RetentionDialog(props: RetentionDialogProps) {
  const { t } = useTranslation();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = props.open ?? internalOpen;
  const setOpen = props.onOpenChange ?? setInternalOpen;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {props.showTrigger !== false && (
        <DialogTrigger asChild>
          <Button variant="outline" Icon={LuChartLine}>
            {t('Visitor retention')}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90vh] w-[90vw] max-w-7xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t('Visitor retention')}</DialogTitle>
          <DialogDescription>
            {t('Estimated from anonymous visitor fingerprints')}
          </DialogDescription>
        </DialogHeader>
        {open && props.children}
      </DialogContent>
    </Dialog>
  );
}

export function getRetentionDateRange(startAt: number, endAt: number) {
  const selectedEnd = dayjs(endAt);
  const completeEnd = selectedEnd.isBefore(dayjs(), 'day')
    ? selectedEnd.endOf('day')
    : dayjs().subtract(1, 'day').endOf('day');
  const selectedStart = dayjs(startAt).startOf('day');
  const cohortStart =
    completeEnd.diff(selectedStart, 'day') < 30
      ? completeEnd.subtract(30, 'day').startOf('day')
      : selectedStart;
  return { startAt: cohortStart.valueOf(), endAt: completeEnd.valueOf() };
}

export function RetentionChart({
  data = [],
  isLoading,
}: {
  data?: { date: string; cohortSize: number; retention: (number | null)[] }[];
  isLoading: boolean;
}) {
  const { t } = useTranslation();
  const [showCohorts, setShowCohorts] = useState(false);
  // The first explicit choice replaces the default total. Keep unchecked
  // entries in the legend so they can be restored with the table collapsed.
  const [selection, setSelection] = useState<Record<string, boolean>>();
  const visibility = selection ?? defaultVisibility;
  const toggleSeries = (key: string) => {
    setSelection((current) => {
      const checked = (current ?? defaultVisibility)[key];
      return { ...current, [key]: !checked };
    });
  };

  const rows = useMemo(
    () => [
      {
        key: 'all',
        label: t('All start dates'),
        color: 'hsl(var(--muted-foreground))',
        users: data.reduce((total, row) => total + row.cohortSize, 0),
      },
      ...data.map((row, index) => ({
        key: row.date,
        label: row.date,
        color: `oklch(62% 0.16 ${Math.round(index * goldenAngle) % 360})`,
        users: row.cohortSize,
      })),
    ],
    [data, t]
  );
  const points = useMemo(
    () =>
      retentionDays.map((day) => {
        const point: TimeEventChartData = { date: String(day) };
        let totalUsers = 0;
        let retainedUsers = 0;

        data.forEach((row) => {
          const retained = row.retention[day];
          if (retained === null || row.cohortSize === 0) {
            return;
          }

          point[row.date] = (retained / row.cohortSize) * 100;
          retainedUsers += retained;
          totalUsers += row.cohortSize;
        });

        if (totalUsers > 0) {
          point.all = (retainedUsers / totalUsers) * 100;
        }

        return point;
      }),
    [data]
  );
  const { chartConfig, chartData, legend } = useMemo(() => {
    const legend = rows.filter(({ key }) => key === 'all' || key in visibility);
    const chartConfig: ChartConfig = {};
    for (const { key, label, color } of legend) {
      if (visibility[key]) chartConfig[key] = { label, color };
    }

    // Trim only the unobserved tail. A measured zero is still a data point.
    const keys = Object.keys(chartConfig);
    const lastDay = points.findLastIndex((point) =>
      keys.some((key) => point[key] !== undefined)
    );
    const chartData =
      lastDay === points.length - 1 ? points : points.slice(0, lastDay + 1);
    return { chartConfig, chartData, legend };
  }, [rows, points, visibility]);

  if (isLoading) {
    return (
      <div className="flex h-[420px] items-center justify-center">
        <Spin />
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <div className="flex h-[420px] items-center justify-center">
        <Empty />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto">
      <div className="h-[clamp(150px,36vh,360px)] shrink-0">
        {chartData.length ? (
          <TimeEventChart
            className="aspect-auto h-full w-full"
            data={chartData}
            unit="day"
            chartType="line"
            chartConfig={chartConfig}
            drawGradientArea={false}
            drawDashLine={false}
            hideLegend
            showEndDots
            isAnimationActive={false}
            yAxisDomain={[0, 100]}
            valueFormatter={(value) => `${value.toFixed(1)}%`}
            xAxisLabelFormatter={(value) => `${t('Day')} ${value}`}
            tooltipLabelFormatter={(value) => `${t('Day')} ${value}`}
          />
        ) : (
          <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
            {showCohorts ? (
              <span role="status">{t('Pick a date')}</span>
            ) : (
              <Button variant="outline" onClick={() => setShowCohorts(true)}>
                {t('Pick a date')}
              </Button>
            )}
          </div>
        )}
      </div>

      {(showCohorts || legend.length > 1) && (
        <div className="flex max-h-20 shrink-0 flex-wrap justify-center gap-1 overflow-y-auto">
          {legend.map(({ key, label, color }) => (
            <Button
              key={key}
              variant="ghost"
              size="sm"
              className="gap-2 tabular-nums aria-[pressed=false]:line-through aria-[pressed=false]:opacity-60"
              aria-pressed={!!visibility[key]}
              onClick={() => toggleSeries(key)}
            >
              <span
                className="size-3 rounded-full"
                style={{ backgroundColor: color }}
              />
              {label}
            </Button>
          ))}
        </div>
      )}

      <div className="min-h-24 rounded-md border [&>div]:h-full">
        <Table>
          <TableHeader className="bg-background sticky top-0 z-10">
            <TableRow>
              <TableHead className="bg-background sticky left-0 min-w-52 pl-12">
                {t('Start date')}
              </TableHead>
              <TableHead className="min-w-24 text-right">
                {t('Users')}
              </TableHead>
              {retentionDays.map((day) => (
                <TableHead key={day} className="min-w-20 text-right">
                  {t('Day')} {day}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ key, label, color, users }) => {
              const isTotal = key === 'all';
              if (!isTotal && !showCohorts) return null;

              return (
                <TableRow
                  key={key}
                  className={isTotal ? 'font-medium' : undefined}
                >
                  <TableCell className="bg-background group-hover/tr:bg-muted sticky left-0">
                    <div className="flex items-center gap-2">
                      {isTotal ? (
                        <Button
                          aria-label={
                            showCohorts ? t('Hide cohorts') : t('Show cohorts')
                          }
                          aria-expanded={showCohorts}
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setShowCohorts((shown) => !shown)}
                        >
                          {showCohorts ? <LuChevronDown /> : <LuChevronRight />}
                        </Button>
                      ) : (
                        <span className="w-8 shrink-0" />
                      )}
                      <label className="flex cursor-pointer items-center gap-2 whitespace-nowrap">
                        <Checkbox
                          aria-label={label}
                          checked={!!visibility[key]}
                          onCheckedChange={() => toggleSeries(key)}
                        />
                        <span
                          className="size-3 rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        {label}
                      </label>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {users.toLocaleString()}
                  </TableCell>
                  {points.map((point) => {
                    const value = point[key];
                    return (
                      <TableCell
                        key={point.date}
                        className="text-right tabular-nums"
                      >
                        {typeof value === 'number'
                          ? `${value.toFixed(1)}%`
                          : '-'}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
