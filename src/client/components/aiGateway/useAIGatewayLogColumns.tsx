import { AppRouterOutput } from '@/api/trpc';
import { createColumnHelper } from '@tanstack/react-table';
import { useTranslation } from '@i18next-toolkit/react';
import { useMemo } from 'react';
import dayjs from 'dayjs';
import { AIGatewayStatus } from './AIGatewayStatus';
import { AIGatewayFinishReason } from './AIGatewayFinishReason';
import { Button } from '@/components/ui/button';
import {
  createAIGatewayApiKeyLookup,
  type AIGatewayApiKeyOption,
} from './AIGatewayApiKeyLabel';

type AIGatewayLogItem = AppRouterOutput['aiGateway']['logs']['items'][number];

const columnHelper = createColumnHelper<AIGatewayLogItem>();

// Generic render function for fields that should show "(null)" when value is -1
const renderNullableValue = (value: number) => {
  if (value === -1) {
    return <span className="text-muted-foreground">(null)</span>;
  }
  return value;
};

const getOutputTps = (tpot: number) => {
  if (tpot <= 0) {
    return null;
  }

  return (1000 / tpot).toFixed(2);
};

export function useAIGatewayLogColumns(
  onRowSelect?: (index: number) => void,
  apiKeys: AIGatewayApiKeyOption[] = []
) {
  const { t } = useTranslation();
  const apiKeyLookup = useMemo(
    () => createAIGatewayApiKeyLookup(apiKeys, { revokedLabel: t('Revoked') }),
    [apiKeys, t]
  );

  const columns = useMemo(() => {
    return [
      columnHelper.accessor('id', {
        header: 'ID',
        size: 100,
        cell: (props) => {
          return (
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-left font-normal hover:no-underline"
              onClick={() => {
                if (onRowSelect) {
                  onRowSelect(props.row.index);
                }
              }}
            >
              {props.getValue().substring(0, 8)}
            </Button>
          );
        },
      }),
      columnHelper.accessor('modelProvider', {
        header: t('Provider'),
        size: 100,
        cell: (props) => {
          const val = props.getValue();
          if (!val) {
            return (
              <span className="text-muted-foreground">-</span>
            );
          }
          return val;
        },
      }),
      columnHelper.accessor('modelName', {
        header: t('Model'),
        size: 120,
      }),
      columnHelper.accessor('userId', {
        header: t('User'),
        size: 120,
        cell: (props) => {
          const val = props.getValue();
          if (!val) {
            return (
              <span className="text-muted-foreground">-</span>
            );
          }
          return val.substring(0, 8);
        },
      }),
      columnHelper.accessor('apiKeyId', {
        header: t('API Key'),
        size: 220,
        cell: (props) => {
          const apiKeyId = props.getValue();
          if (!apiKeyId) {
            return <span className="text-muted-foreground">-</span>;
          }
          const label = apiKeyLookup.formatLogValue(
            apiKeyId,
            props.row.original.apiKeyDescription,
            props.row.original.apiKeyPrefix
          );
          const displayPrefix = apiKeyLookup.getDisplayPrefix(
            apiKeyId,
            props.row.original.apiKeyPrefix
          );
          const meta = apiKeyLookup.getMeta(apiKeyId);
          const hasDescription = Boolean(
            meta ? meta.description?.trim() : props.row.original.apiKeyDescription?.trim()
          );
          return (
            <span
              className={
                hasDescription
                  ? 'block truncate'
                  : 'block truncate font-mono text-xs'
              }
              title={
                label === displayPrefix || label.includes(displayPrefix)
                  ? label
                  : `${label} (${displayPrefix})`
              }
            >
              {label}
            </span>
          );
        },
      }),
      columnHelper.accessor('status', {
        header: t('Status'),
        size: 100,
        cell: (props) => {
          const status = props.getValue();
          return <AIGatewayStatus status={status} />;
        },
      }),
      columnHelper.accessor('finishReason', {
        header: t('Finish Reason'),
        size: 130,
        cell: (props) => {
          const val = props.getValue();
          if (!val) {
            return (
              <span className="text-muted-foreground">-</span>
            );
          }
          return <AIGatewayFinishReason finishReason={val} />;
        },
      }),
      columnHelper.accessor('inputToken', {
        header: t('Input Tokens'),
        size: 120,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor('outputToken', {
        header: t('Output Tokens'),
        size: 120,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor('cacheReadInputToken', {
        header: t('Cache Read Tokens'),
        size: 140,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor('cacheWriteInputToken', {
        header: t('Cache Write Tokens'),
        size: 140,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor('price', {
        header: t('Price ($)'),
        size: 120,
      }),
      columnHelper.accessor('duration', {
        header: t('Duration (ms)'),
        size: 120,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor('ttft', {
        header: t('TTFT (ms)'),
        size: 100,
        cell: (props) => renderNullableValue(props.getValue()),
      }),
      columnHelper.accessor((row) => getOutputTps(row.tpot), {
        id: 'outputTps',
        header: t('Output TPS'),
        size: 120,
        cell: (props) => {
          const value = props.getValue();
          if (!value) {
            return (
              <span className="text-muted-foreground">(null)</span>
            );
          }
          return value;
        },
      }),
      columnHelper.accessor('stream', {
        header: t('Stream'),
        size: 80,
        cell: (props) => (props.getValue() ? t('Yes') : t('No')),
      }),
      columnHelper.accessor('createdAt', {
        header: t('Time'),
        size: 180,
        cell: (props) => dayjs(props.getValue()).format('YYYY-MM-DD HH:mm:ss'),
      }),
    ];
  }, [t, onRowSelect, apiKeyLookup]);

  return { columns };
}
