import { useTranslation } from '@i18next-toolkit/react';
import React from 'react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '../ui/sheet';
import { Button, buttonVariants } from '../ui/button';
import { WebsiteVisitorMap } from './WebsiteVisitorMap';
import { Badge } from '../ui/badge';
import { LuMap } from 'react-icons/lu';
import { useSettingsStore } from '@/store/settings';

interface WebsiteVisitorMapBtnProps {
  websiteId: string;
}
export const WebsiteVisitorMapBtn: React.FC<WebsiteVisitorMapBtnProps> =
  React.memo((props) => {
    const { t } = useTranslation();
    const alphaMode = useSettingsStore((state) => state.alphaMode);

    if (alphaMode) {
      return (
        <a
          href={`/website/visitor-map/${props.websiteId}`}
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
    }

    return (
      <Sheet>
        <SheetTrigger asChild>
          <Button variant="outline" Icon={LuMap}>
            {t('Visitor Map')}
          </Button>
        </SheetTrigger>

        <SheetContent side="top">
          <SheetHeader>
            <SheetTitle>{t('Visitor Map')}</SheetTitle>
          </SheetHeader>

          <WebsiteVisitorMap websiteId={props.websiteId} />
        </SheetContent>
      </Sheet>
    );
  });
WebsiteVisitorMapBtn.displayName = 'WebsiteVisitorMapBtn';
