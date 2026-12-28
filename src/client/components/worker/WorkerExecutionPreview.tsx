import React, { useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import copy from 'copy-to-clipboard';
import { LuCopy, LuFlaskConical, LuPlay } from 'react-icons/lu';
import { toast } from 'sonner';
import { defaultErrorHandler, trpc } from '@/api/trpc';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { WorkerExecutionDetail } from './WorkerExecutionDetail';
import { WorkerPayloadInput, getPayloadFromParams } from './WorkerPayloadInput';

type Execution = React.ComponentProps<
  typeof WorkerExecutionDetail
>['execution'];

interface WorkerExecutionPreviewProps {
  workspaceId: string;
  workerId: string;
  isActive: boolean;
  visibility: 'Public' | 'Private';
  disabled: boolean;
  onExecuted: () => void;
  onTest?: (payload: Record<string, string>) => Promise<Execution>;
  variant?: 'card' | 'split';
}

export const WorkerExecutionPreview: React.FC<WorkerExecutionPreviewProps> = ({
  workspaceId,
  workerId,
  isActive,
  visibility,
  disabled,
  onExecuted,
  onTest,
  variant = 'card',
}) => {
  const { t } = useTranslation();
  const [params, setParams] = useState([{ key: '', value: '' }]);
  const [isTestExecuting, setIsTestExecuting] = useState(false);
  const [testResult, setTestResult] = useState<Execution | null>(null);
  const execute = trpc.worker.execute.useMutation({
    onError: defaultErrorHandler,
    onSuccess: () => onExecuted(),
  });

  const handleTestExecution = async () => {
    if (!onTest) return;

    try {
      setIsTestExecuting(true);
      const result = await onTest(getPayloadFromParams(params));
      setTestResult(result);
      if (result.status === 'Success') {
        toast.success(t('Test execution completed successfully'));
      } else {
        toast.error(t('Test execution failed'));
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t('Test execution failed')
      );
    } finally {
      setIsTestExecuting(false);
    }
  };

  const actions = (
    <div className="flex items-center gap-2">
      {onTest && (
        <SimpleTooltip content={t('Test with Current Code')}>
          <Button
            variant="outline"
            size="icon"
            Icon={LuFlaskConical}
            className="h-8 w-8"
            onClick={handleTestExecution}
            loading={isTestExecuting}
          />
        </SimpleTooltip>
      )}
      <SimpleTooltip content={t('Execute Preview')}>
        <Button
          variant="outline"
          size="icon"
          Icon={LuPlay}
          className="h-8 w-8"
          onClick={() =>
            execute.mutate({
              workspaceId,
              workerId,
              payload: getPayloadFromParams(params),
            })
          }
          loading={execute.isPending}
          disabled={!isActive || disabled || execute.isPending}
        />
      </SimpleTooltip>
    </div>
  );

  const apiUrl =
    isActive && visibility === 'Public'
      ? `${window.location.origin}/api/worker/${workspaceId}/${workerId}`
      : null;
  const input = (
    <>
      {apiUrl && (
        <div className="mb-3 flex items-center gap-2">
          <code className="flex-1 break-all text-xs">{apiUrl}</code>
          <SimpleTooltip content={t('Copy API URL')}>
            <Button
              aria-label={t('Copy API URL')}
              variant="outline"
              size="icon"
              Icon={LuCopy}
              className="h-8 w-8 shrink-0"
              onClick={() => {
                if (copy(apiUrl)) {
                  toast.success(t('API endpoint URL copied to clipboard'));
                } else {
                  toast.error(t('Failed to copy URL'));
                }
              }}
            />
          </SimpleTooltip>
        </div>
      )}
      <WorkerPayloadInput params={params} onChange={setParams} />
    </>
  );
  const preview = execute.data ? (
    <WorkerExecutionDetail execution={execute.data} />
  ) : (
    <div className="text-muted-foreground flex h-full flex-col items-center justify-center space-y-2 text-center text-sm">
      <LuPlay className="h-12 w-12" />
      <p>
        {execute.isPending
          ? t('Loading...')
          : t('Click "Execute Preview" to see the live result')}
      </p>
      {!isActive && (
        <p className="text-xs text-orange-500">
          {t('Worker must be active to preview')}
        </p>
      )}
    </div>
  );

  return (
    <>
      {variant === 'split' ? (
        <div className="bg-muted/40 flex h-full flex-col border-t px-4 py-3">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <span className="text-sm font-medium">
              {t('Execution Preview')}
            </span>
            {actions}
          </div>
          <div className="mt-3 grid min-h-0 flex-1 gap-3 overflow-auto xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <div className="bg-background rounded-md border p-3">{input}</div>
            <div className="bg-background min-h-[200px] overflow-auto rounded-md border">
              {preview}
            </div>
          </div>
        </div>
      ) : (
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <CardTitle>{t('Preview')}</CardTitle>
            {actions}
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            {input}
            <div className="h-[400px] overflow-auto">{preview}</div>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!testResult} onOpenChange={() => setTestResult(null)}>
        <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col">
          <DialogHeader>
            <DialogTitle>{t('Test Execution Result')}</DialogTitle>
          </DialogHeader>
          {testResult && (
            <WorkerExecutionDetail vertical={false} execution={testResult} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};
