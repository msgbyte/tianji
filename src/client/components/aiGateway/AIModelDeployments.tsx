import { Link } from '@tanstack/react-router';
import { t, useTranslation } from '@i18next-toolkit/react';
import { type AppRouterOutput, defaultErrorHandler, trpc } from '@/api/trpc';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { Button } from '@/components/ui/button';

export function AIModelDeployments({
  modelKey,
  targets,
  connections,
  canWrite,
}: {
  modelKey: { workspaceId: string; modelId: string };
  targets: NonNullable<AppRouterOutput['aiModel']['info']>['targets'];
  connections?: AppRouterOutput['aiModel']['connections'];
  canWrite: boolean;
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
  return (
    <>
      <ul className="divide-y rounded-md border">
        {targets.map((target) => {
          const nodes = circuits.data?.filter(
            (c) =>
              c.gatewayId === target.gatewayId &&
              c.provider === target.provider &&
              c.upstreamModel === target.upstreamModel
          );
          return (
            <li
              className="space-y-1 p-3"
              key={JSON.stringify([
                target.gatewayId,
                target.provider,
                target.upstreamModel,
              ])}
            >
              <strong>{target.upstreamModel}</strong> ·{' '}
              {target.fallback ? t('Fallback model') : t('Primary model')}
              <div className="text-sm">
                {target.provider} /{' '}
                <Link
                  className="underline"
                  to="/aiGateway/$gatewayId"
                  params={{ gatewayId: target.gatewayId }}
                >
                  {connections?.items.find((g) => g.id === target.gatewayId)
                    ?.name ?? target.gatewayId}
                </Link>
              </div>
              {nodes?.map((node) => (
                <div
                  key={node.nodeId}
                  className="flex flex-wrap items-center gap-2 text-sm"
                >
                  <span>
                    {node.tierOrder !== null &&
                      t('Tier {{tier}}, node {{num}}', {
                        tier: node.tierOrder + 1,
                        num: node.nodeOrder + 1,
                      }) + ' · '}
                    {t('Circuit breaker')} · {getCircuitStateLabel(node)}
                    {node.consecutiveFailures > 0 &&
                      ' · ' +
                        t('Consecutive failures: {{num}}', {
                          num: node.consecutiveFailures,
                        })}
                  </span>
                  {canWrite &&
                    (node.state !== 'closed' ||
                      node.consecutiveFailures > 0) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reset.isPending}
                        onClick={() =>
                          reset.mutate({ ...modelKey, nodeId: node.nodeId })
                        }
                      >
                        {t('Reset circuit breaker')}
                      </Button>
                    )}
                </div>
              ))}
              {nodes?.length === 0 && (
                <p className="text-muted-foreground text-sm">
                  {t('No eligible circuit node.')}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {circuits.isLoading && <Loading />}
      {circuits.isError && <ErrorTip />}
    </>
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
