import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { LuActivity } from 'react-icons/lu';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { useSettingsStore } from '@/store/settings';

export const AIRouteFlowBtn: React.FC = React.memo(() => {
  const { t } = useTranslation();
  const alphaMode = useSettingsStore((state) => state.alphaMode);

  if (!alphaMode) {
    return null;
  }

  return (
    <a
      href="/ai/flow"
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ variant: 'outline' })}
    >
      <LuActivity className="mr-1" />
      {t('Route Flow')}
      <Badge variant="secondary" className="ml-2 px-1.5 py-0">
        {t('Alpha')}
      </Badge>
    </a>
  );
});
AIRouteFlowBtn.displayName = 'AIRouteFlowBtn';
