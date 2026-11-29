import React from 'react';
import { Button } from '../ui/button';
import { LuCodeXml } from 'react-icons/lu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';
import { useTranslation } from '@i18next-toolkit/react';
import { useGlobalConfig } from '@/hooks/useConfig';
import { CodeExample } from '@/components/CodeExample';

interface WebsiteCodeBtnProps {
  websiteId: string;
}
export const WebsiteCodeBtn: React.FC<WebsiteCodeBtnProps> = React.memo(
  (props) => {
    const { t } = useTranslation();
    const { customTrackerScriptName = 'tracker.js' } = useGlobalConfig();

    const trackScript = `<script async defer src="${location.origin}/${customTrackerScriptName}" data-website-id="${props.websiteId}"></script>`;
    const prompt = `${t(`Integrate Tianji website analytics into this project.

- Detect the framework and add the script once in the shared head or root layout
  using the framework's supported script-loading mechanism.
- Preserve the script URL, async/defer behavior, and data-website-id below.
- If Tianji is already installed, update that integration without duplicating it.
- Keep automatic page-view tracking enabled; do not add duplicate reporting.
- Run the relevant checks and explain how to verify visits in the Tianji dashboard.

Tracking code:`)}
${trackScript}`;

    return (
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline" Icon={LuCodeXml}>
            {t('Usage')}
          </Button>
        </DialogTrigger>
        <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('Usage')}</DialogTitle>
            <DialogDescription>
              {t(
                'Copy the prompt into your coding agent to integrate website tracking, or add the code to your website head manually.'
              )}
            </DialogDescription>
          </DialogHeader>

          <CodeExample
            className="min-w-0 shrink-0"
            example={{
              prompt: { label: t('Agent'), code: prompt },
              code: { label: t('Code'), code: trackScript },
            }}
          />
        </DialogContent>
      </Dialog>
    );
  }
);
WebsiteCodeBtn.displayName = 'WebsiteCodeBtn';
