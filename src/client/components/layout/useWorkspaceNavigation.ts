import { useTranslation } from '@i18next-toolkit/react';
import {
  LuSquareActivity,
  LuChartArea,
  LuCompass,
  LuFileChartPie,
  LuMonitorDot,
  LuServer,
  LuWifi,
  LuTabletSmartphone,
  LuBrainCircuit,
  LuSquareFunction,
  LuLink,
  LuRoute,
  LuPanelsTopLeft,
} from 'react-icons/lu';
import { RiSurveyLine } from 'react-icons/ri';
import { trpc } from '@/api/trpc';
import { useCurrentWorkspaceId } from '@/store/user';
import { useSettingsStore } from '@/store/settings';
import { useGlobalConfig } from '@/hooks/useConfig';
import { isDev } from '@/utils/env';
import { NavLink } from './Nav';

export function useWorkspaceNavigation(): {
  title: string;
  links: NavLink[];
}[] {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const { data: counts } = trpc.workspace.getServiceCount.useQuery(
    { workspaceId },
    { enabled: !!workspaceId }
  );
  const alphaMode = useSettingsStore((state) => state.alphaMode);
  const rememberedResources = useSettingsStore(
    (state) => state.rememberedResources[workspaceId]
  );
  const { alphaMode: serverAlphaMode, enableFunctionWorker } =
    useGlobalConfig();
  const label = (key: keyof NonNullable<typeof counts>) =>
    counts ? String(counts[key]) : undefined;
  const groups: { title: string; links: NavLink[] }[] = [
    {
      title: t('Analytics'),
      links: [
        {
          title: t('Website'),
          to: '/website',
          icon: LuChartArea,
          label: label('website'),
        },
        {
          title: t('Application'),
          to: '/application',
          icon: LuTabletSmartphone,
          label: label('application'),
        },
        ...(isDev
          ? [
              {
                title: t('Insights'),
                to: '/insights' as const,
                icon: LuCompass,
              },
            ]
          : []),
      ],
    },
    {
      title: t('Observability'),
      links: [
        {
          title: t('Monitor'),
          to: '/monitor',
          icon: LuMonitorDot,
          label: label('monitor'),
        },
        {
          title: t('Servers'),
          to: '/server',
          icon: LuServer,
          label: label('server'),
        },
        {
          title: t('Telemetry'),
          to: '/telemetry',
          icon: LuWifi,
          label: label('telemetry'),
        },
      ],
    },
    {
      title: t('Engagement'),
      links: [
        {
          title: t('Pages'),
          to: '/page',
          icon: LuFileChartPie,
          label: label('page'),
        },
        {
          title: t('Survey'),
          to: '/survey',
          icon: RiSurveyLine,
          label: label('survey'),
        },
        {
          title: t('Feed'),
          to: '/feed',
          icon: LuSquareActivity,
          label: label('feed'),
        },
        {
          title: t('Short Link'),
          to: '/shortlink',
          icon: LuLink,
          label: label('shortLink'),
        },
      ],
    },
    {
      title: t('Build'),
      links: [
        {
          title: t('AI Gateway'),
          to: '/aiGateway',
          icon: LuBrainCircuit,
          label: label('aiGateway'),
        },
        {
          title: t('AI Router'),
          to: '/aiRouter',
          icon: LuRoute,
          label: label('aiRouter'),
        },
        ...(serverAlphaMode && enableFunctionWorker
          ? [
              {
                title: t('Function'),
                to: '/worker' as const,
                icon: LuSquareFunction,
                label: label('functionWorker'),
              },
            ]
          : []),
        ...(alphaMode
          ? [
              {
                title: t('Artifacts'),
                to: '/artifacts' as const,
                icon: LuPanelsTopLeft,
              },
            ]
          : []),
      ],
    },
  ];
  return groups.map((group) => ({
    ...group,
    links: group.links.map((link) => {
      const resourceTo = rememberedResources?.[link.to];
      return {
        ...link,
        resourceTo: resourceTo?.startsWith(`${link.to}/`)
          ? resourceTo
          : undefined,
      };
    }),
  }));
}
