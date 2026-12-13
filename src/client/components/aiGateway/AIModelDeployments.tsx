import { Link } from '@tanstack/react-router';
import { t, useTranslation } from '@i18next-toolkit/react';
import { LuArrowUpRight, LuRefreshCcw, LuShieldAlert } from 'react-icons/lu';
import { type AppRouterOutput, defaultErrorHandler, trpc } from '@/api/trpc';
import { ErrorTip } from '@/components/ErrorTip';
import { ProviderBadge } from '@/components/aiGateway/AIModelBadges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/utils/style';

export function AIModelDeployments({
  modelKey,
  targets,
  connections,
  canWrite,
  borderless = false,
}: {
  modelKey: { workspaceId: string; modelId: string };
  targets: NonNullable<AppRouterOutput['aiModel']['info']>['targets'];
  connections?: AppRouterOutput['aiModel']['connections'];
  canWrite: boolean;
  borderless?: boolean;
}) {
  const { t } = useTranslation();
  const circuits = trpc.aiModel.circuitStatus.useQuery(modelKey, {
    refetchInterval: 5000,
  });
  const utils = trpc.useUtils();
  const reset = trpc.aiModel.resetCircuit.useMutation({
    onError: defaultErrorHandler,
    onSuccess: (_, { workspaceId, modelId }) =>
      utils.aiModel.circuitStatus.invalidate({ workspaceId, modelId }),
  });

  if (targets.length === 0) {
    return (
      <div
        className={cn(
          'text-muted-foreground px-4 py-8 text-center text-sm',
          !borderless && 'rounded-lg border border-dashed'
        )}
      >
        {t('No deployments configured.')}
      </div>
    );
  }

  const groupTotals = new Map<string, { num: number; totalWeight: number }>();
  for (const target of targets) {
    const groupKey = `${target.fallback}:${target.tier}`;
    const existing = groupTotals.get(groupKey);
    if (existing) {
      existing.num += 1;
      existing.totalWeight += target.weight;
    } else {
      groupTotals.set(groupKey, { num: 1, totalWeight: target.weight });
    }
  }

  return (
    <div className="space-y-3">
      <ul
        className={cn(
          'divide-y',
          !borderless && 'bg-card overflow-hidden rounded-lg border'
        )}
      >
        {targets.map((target) => {
          const nodes = circuits.data?.filter(
            (c) =>
              c.gatewayId === target.gatewayId &&
              c.provider === target.provider &&
              c.upstreamModel === target.upstreamModel
          );
          const gatewayName =
            connections?.items.find((g) => g.id === target.gatewayId)?.name ??
            target.gatewayId;
          const group = groupTotals.get(`${target.fallback}:${target.tier}`);
          const sharePct =
            group && group.num > 1 && group.totalWeight > 0
              ? Math.round((target.weight / group.totalWeight) * 100)
              : null;

          return (
            <li
              className="space-y-3 p-4"
              key={JSON.stringify([
                target.gatewayId,
                target.provider,
                target.upstreamModel,
              ])}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <code className="text-foreground truncate font-mono text-sm font-semibold">
                    {target.upstreamModel}
                  </code>
                  <Badge
                    variant={target.fallback ? 'secondary' : 'outline'}
                    className="font-normal"
                  >
                    {target.fallback ? t('Fallback model') : t('Primary model')}
                  </Badge>
                  <Badge variant="outline" className="font-normal tabular-nums">
                    {t('Priority {{num}}', { num: target.tier + 1 })}
                  </Badge>
                  <Badge variant="outline" className="font-normal tabular-nums">
                    {sharePct != null
                      ? t('Weight {{num}} ({{pct}}%)', {
                          num: target.weight,
                          pct: sharePct,
                        })
                      : t('Weight {{num}}', { num: target.weight })}
                  </Badge>
                  <ProviderBadge provider={target.provider} />
                </div>

                <Link
                  className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition-colors"
                  to="/aiGateway/$gatewayId"
                  params={{ gatewayId: target.gatewayId }}
                >
                  <span className="max-w-52 truncate">{gatewayName}</span>
                  <LuArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </Link>
              </div>

              {nodes && nodes.length > 0 && (
                <div className="space-y-2">
                  {nodes.map((node) => {
                    const needsReset =
                      node.state !== 'closed' || node.consecutiveFailures > 0;
                    return (
                      <div
                        key={node.nodeId}
                        className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted-foreground">
                            {t('Circuit breaker')}
                          </span>
                          <CircuitStatePill node={node} />
                          {node.consecutiveFailures > 0 && (
                            <span className="text-muted-foreground inline-flex items-center gap-1 tabular-nums">
                              <LuShieldAlert
                                className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
                                aria-hidden="true"
                              />
                              {t('Consecutive failures: {{num}}', {
                                num: node.consecutiveFailures,
                              })}
                            </span>
                          )}
                        </div>

                        {canWrite && needsReset && (
                          <Button
                            size="sm"
                            variant="outline"
                            Icon={LuRefreshCcw}
                            disabled={reset.isPending}
                            onClick={() =>
                              reset.mutate({ ...modelKey, nodeId: node.nodeId })
                            }
                          >
                            {t('Reset circuit breaker')}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {nodes?.length === 0 && (
                <p className="text-muted-foreground text-xs">
                  {t('No eligible circuit node.')}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {circuits.isLoading && (
        <div className="flex items-center justify-center py-4">
          <Spinner size={18} />
        </div>
      )}
      {circuits.isError && <ErrorTip />}
    </div>
  );
}

function CircuitStatePill({
  node,
}: {
  node: AppRouterOutput['aiModel']['circuitStatus'][number];
}) {
  const toneClass = !node.enabled
    ? 'border-border bg-muted/60 text-muted-foreground'
    : node.state === 'open'
      ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
      : node.state === 'half-open'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';

  const dotClass = !node.enabled
    ? 'bg-muted-foreground/70'
    : node.state === 'open'
      ? 'bg-red-600 dark:bg-red-400'
      : node.state === 'half-open'
        ? 'bg-amber-600 dark:bg-amber-400'
        : 'bg-emerald-600 dark:bg-emerald-400';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums',
        toneClass
      )}
    >
      <span
        aria-hidden="true"
        className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)}
      />
      {getCircuitStateLabel(node)}
    </span>
  );
}

function getCircuitStateLabel(
  node: AppRouterOutput['aiModel']['circuitStatus'][number]
) {
  if (!node.enabled) return t('Disabled');
  if (node.state === 'open') {
    return t('Open ({{num}}s cooldown)', {
      num: Math.ceil(node.remainingCooldownMs / 1000),
    });
  }
  if (node.state === 'half-open')
    return node.probeInFlight ? t('Probing') : t('Half-Open');
  return t('Closed');
}
