import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { LuGlobe, LuLock } from 'react-icons/lu';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/utils/style';

export type WorkerVisibility = 'Public' | 'Private';

interface WorkerVisibilityBadgeProps {
  visibility: WorkerVisibility;
  className?: string;
}

export const WorkerVisibilityBadge: React.FC<WorkerVisibilityBadgeProps> =
  React.memo(({ visibility, className }) => {
    const { t } = useTranslation();
    const isPublic = visibility === 'Public';

    return (
      <Badge
        variant="outline"
        className={cn(
          'inline-flex items-center gap-1 whitespace-nowrap font-medium',
          isPublic
            ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400'
            : 'border-border bg-muted/40 text-muted-foreground',
          className
        )}
      >
        {isPublic ? (
          <LuGlobe className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <LuLock className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span>{isPublic ? t('Public') : t('Private')}</span>
      </Badge>
    );
  });

WorkerVisibilityBadge.displayName = 'WorkerVisibilityBadge';
