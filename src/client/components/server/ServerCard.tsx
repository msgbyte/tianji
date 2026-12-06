import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { isServerOnline } from '@tianji/shared';
import { ServerStatusInfo } from '../../../types';
import { Badge } from 'antd';
import {
  SimpleTooltip,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../ui/tooltip';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Progress } from '../ui/progress';
import dayjs from 'dayjs';
import {
  calcUsageRatio,
  formatServerFileSize,
  formatServerPercent,
  formatServerUptime,
  toFiniteNumber,
} from './utils';
import { UpDownCounter } from '../UpDownCounter';
import { ColorizedText } from './ColorizedText';
import {
  FaDocker,
  FaServer,
  FaClock,
  FaMemory,
  FaHdd,
  FaEye,
} from 'react-icons/fa';
import { LuCpu, LuNetwork } from 'react-icons/lu';
import { Button } from '../ui/button';
import { cn } from '@/utils/style';
import { CountryName } from '../CountryName';

interface ServerCardProps {
  server: ServerStatusInfo;
  showDetailButton?: boolean;
  onDetailClick?: (server: ServerStatusInfo) => void;
}

export const ServerCard: React.FC<ServerCardProps> = React.memo(
  ({ server, showDetailButton, onDetailClick }) => {
    const { t } = useTranslation();
    const isOnline = isServerOnline(server);
    const cpuPercent = toFiniteNumber(server.payload?.cpu);
    const cpuProgress =
      cpuPercent !== null ? Math.min(100, Math.max(0, cpuPercent)) : 0;
    const memoryRatio = calcUsageRatio(
      server.payload?.memory_used,
      server.payload?.memory_total
    );
    const memoryPercent = Math.min(100, memoryRatio * 100);
    const hddRatio = calcUsageRatio(
      server.payload?.hdd_used,
      server.payload?.hdd_total
    );
    const hddPercent = Math.min(100, hddRatio * 100);

    return (
      <Card
        className={cn(
          'w-full transition-all duration-200 hover:shadow-md',
          !isOnline && 'opacity-75'
        )}
      >
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center justify-between">
            <div className="flex min-w-0 items-center gap-2">
              <FaServer
                className={cn(
                  'h-4 w-4 flex-shrink-0',
                  isOnline ? 'text-green-600' : 'text-gray-400'
                )}
              />
              <span className="truncate">{server.name}</span>
              {server.payload?.docker && (
                <Tooltip>
                  <TooltipTrigger>
                    <FaDocker className="h-4 w-4 flex-shrink-0 text-blue-500" />
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('Docker in running in this server')}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
            <div className="flex flex-shrink-0 gap-2">
              {isOnline ? (
                <Badge status="success" text={t('online')} />
              ) : (
                <Tooltip>
                  <TooltipTrigger>
                    <Badge status="error" text="offline" />
                  </TooltipTrigger>
                  <TooltipContent>
                    {t('Last online: {{time}}', {
                      time: dayjs(server.updatedAt).format(
                        'YYYY-MM-DD HH:mm:ss'
                      ),
                    })}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </CardTitle>
          {(server.hostname || server.payload?.country) && (
            <div className="text-muted-foreground truncate text-sm">
              {server.hostname}
              {server.payload?.country &&
                (server.payload?.ip ? (
                  <SimpleTooltip content={server.payload.ip}>
                    <div className="text-muted-foreground ml-1 inline-block">
                      (
                      <CountryName country={server.payload.country} />)
                    </div>
                  </SimpleTooltip>
                ) : (
                  <div className="text-muted-foreground ml-1 inline-block">
                    (
                    <CountryName country={server.payload.country} />)
                  </div>
                ))}
            </div>
          )}
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Basic Info */}
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2">
              <FaClock className="text-muted-foreground h-4 w-4" />
              <span className="text-muted-foreground">{t('Uptime')}:</span>
              <span>{formatServerUptime(server.payload?.uptime)}</span>
            </div>
            <div className="flex items-center gap-2">
              <LuCpu className="text-muted-foreground h-4 w-4" />
              <span className="text-muted-foreground">{t('CPU Load')}:</span>
              <span>{toFiniteNumber(server.payload?.load) ?? '-'}</span>
            </div>
          </div>

          {/* Network */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <LuNetwork className="text-muted-foreground h-4 w-4" />
              <span className="text-sm font-medium">{t('Network')}</span>
            </div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-muted-foreground">{t('Total')}</div>
                <UpDownCounter
                  up={formatServerFileSize(server.payload?.network_out)}
                  down={formatServerFileSize(server.payload?.network_in)}
                />
              </div>
              <div>
                <div className="text-muted-foreground">{t('Traffic')}</div>
                <UpDownCounter
                  up={formatServerFileSize(server.payload?.network_tx, {
                    suffix: '/s',
                  })}
                  down={formatServerFileSize(server.payload?.network_rx, {
                    suffix: '/s',
                  })}
                />
              </div>
            </div>
          </div>

          {/* System Resources */}
          <div className="space-y-3">
            {/* CPU */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <LuCpu className="text-muted-foreground h-4 w-4" />
                  <span className="text-sm font-medium">CPU</span>
                </div>
                <ColorizedText
                  percent={cpuPercent !== null ? cpuPercent / 100 : 0}
                >
                  {formatServerPercent(cpuPercent)}
                </ColorizedText>
              </div>
              <Progress value={cpuProgress} className="h-2" />
            </div>

            {/* Memory */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FaMemory className="text-muted-foreground h-4 w-4" />
                  <span className="text-sm font-medium">RAM</span>
                </div>
                <div className="text-sm">
                  <ColorizedText percent={memoryRatio}>
                    {formatServerFileSize(server.payload?.memory_used, {
                      multiplier: 1024,
                      base: 2,
                    })}
                  </ColorizedText>{' '}
                  /{' '}
                  {formatServerFileSize(server.payload?.memory_total, {
                    multiplier: 1024,
                    base: 2,
                  })}
                </div>
              </div>
              <Progress value={memoryPercent} className="h-2" />
            </div>

            {/* Storage */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FaHdd className="text-muted-foreground h-4 w-4" />
                  <span className="text-sm font-medium">HDD</span>
                </div>
                <div className="text-sm">
                  <ColorizedText percent={hddRatio}>
                    {formatServerFileSize(server.payload?.hdd_used, {
                      multiplier: 1024 * 1024,
                      base: 2,
                    })}
                  </ColorizedText>{' '}
                  /{' '}
                  {formatServerFileSize(server.payload?.hdd_total, {
                    multiplier: 1024 * 1024,
                    base: 2,
                  })}
                </div>
              </div>
              <Progress value={hddPercent} className="h-2" />
            </div>
          </div>

          {/* Updated Time */}
          <div className="text-muted-foreground flex items-center justify-between border-t pt-2 text-xs">
            <span>
              {t('Last updated')}: {dayjs(server.updatedAt).fromNow()}
            </span>
            <Tooltip>
              <TooltipTrigger>
                <span className="cursor-help">
                  {dayjs(server.updatedAt).format('MM-DD HH:mm')}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {dayjs(server.updatedAt).format('YYYY-MM-DD HH:mm:ss')}
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Detail Button */}
          {showDetailButton && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-start"
              onClick={() => onDetailClick?.(server)}
            >
              <span className="flex items-center gap-2">
                <FaEye className="h-4 w-4" />
                {t('View Detail')}
              </span>
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }
);

ServerCard.displayName = 'ServerCard';
