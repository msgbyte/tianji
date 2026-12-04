import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { cn } from '@/utils/style';

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  custom: 'Custom',
};

export function formatAIModelProvider(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export const ModelStatusPill: React.FC<{
  published: boolean;
  className?: string;
}> = React.memo(({ published, className }) => {
  const { t } = useTranslation();

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
        published
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
          : 'border-border bg-muted/60 text-muted-foreground',
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-1.5 w-1.5 shrink-0 rounded-full',
          published
            ? 'bg-emerald-600 dark:bg-emerald-400'
            : 'bg-muted-foreground/70'
        )}
      />
      {published ? t('Published') : t('Draft')}
    </span>
  );
});
ModelStatusPill.displayName = 'ModelStatusPill';

export const RequestStatusPill: React.FC<{
  status: string;
  className?: string;
}> = React.memo(({ status, className }) => {
  const { t } = useTranslation();

  const toneClass =
    status === 'Success'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
      : status === 'Failed'
        ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
        : status === 'Pending'
          ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : 'border-border bg-muted/60 text-muted-foreground';

  const dotClass =
    status === 'Success'
      ? 'bg-emerald-600 dark:bg-emerald-400'
      : status === 'Failed'
        ? 'bg-red-600 dark:bg-red-400'
        : status === 'Pending'
          ? 'bg-amber-600 dark:bg-amber-400'
          : 'bg-muted-foreground/70';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
        toneClass,
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)}
      />
      {t(status)}
    </span>
  );
});
RequestStatusPill.displayName = 'RequestStatusPill';

export const ProviderBadge: React.FC<{
  provider: string;
  className?: string;
}> = React.memo(({ provider, className }) => {
  return (
    <span
      className={cn(
        'border-border bg-muted/50 text-foreground inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-medium',
        className
      )}
    >
      {formatAIModelProvider(provider)}
    </span>
  );
});
ProviderBadge.displayName = 'ProviderBadge';
