import { useTranslation } from '@i18next-toolkit/react';
import React from 'react';
import { buttonVariants } from '../ui/button';
import { Badge } from '../ui/badge';
import { LuMap } from 'react-icons/lu';
import { useSettingsStore } from '@/store/settings';

interface ApplicationVisitorMapBtnProps {
  applicationId: string;
}

export const ApplicationVisitorMapBtn: React.FC<ApplicationVisitorMapBtnProps> =
  React.memo((props) => {
    const { t } = useTranslation();
    const alphaMode = useSettingsStore((state) => state.alphaMode);

    if (!alphaMode) {
      return null;
    }

    return (
      <a
        href={`/application/visitor-map/${props.applicationId}`}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonVariants({ variant: 'outline' })}
      >
        <LuMap className="mr-1" />
        {t('Visitor Map')}
        <Badge variant="secondary" className="ml-2 px-1.5 py-0">
          {t('Alpha')}
        </Badge>
      </a>
    );
  });
ApplicationVisitorMapBtn.displayName = 'ApplicationVisitorMapBtn';
