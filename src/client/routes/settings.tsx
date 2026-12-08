import { CommonHeader } from '@/components/CommonHeader';
import { CommonList } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Layout } from '@/components/layout';
import { useGlobalConfig } from '@/hooks/useConfig';
import { isDev } from '@/utils/env';
import { routeAuthBeforeLoad } from '@/utils/route';
import { useTranslation } from '@i18next-toolkit/react';
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { compact } from 'lodash-es';
import { useEffect } from 'react';

export const Route = createFileRoute('/settings')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { enableBilling } = useGlobalConfig();

  const items = compact([
    {
      id: 'profile',
      title: t('Profile'),
      group: t('Personal'),
      href: '/settings/profile',
    },
    {
      id: 'apiKey',
      title: t('Api Key'),
      group: t('Personal'),
      href: '/settings/apiKey',
    },
    {
      id: 'general',
      title: t('Settings'),
      group: t('Personal'),
      href: '/settings/general',
    },
    {
      id: 'workspace',
      title: t('Workspace'),
      group: t('Workspace'),
      href: '/settings/workspace',
    },
    {
      id: 'notifications',
      title: t('Notifications'),
      group: t('Workspace'),
      href: '/settings/notifications',
    },
    isDev && {
      id: 'warehouse',
      title: t('Warehouse'),
      group: t('Workspace'),
      href: '/settings/warehouse',
    },
    {
      id: 'auditLog',
      title: t('Audit Log'),
      group: t('Workspace'),
      href: '/settings/auditLog',
    },
    {
      id: 'usage',
      title: t('Usage'),
      group: t('Workspace'),
      href: '/settings/usage',
    },
    enableBilling && {
      id: 'billing',
      title: t('Billing'),
      group: t('Workspace'),
      href: '/settings/billing',
    },
  ]);

  useEffect(() => {
    if (pathname === Route.fullPath || pathname === `${Route.fullPath}/`) {
      navigate({
        to: '/settings/profile',
        replace: true,
      });
    }
  }, [pathname, navigate]);

  return (
    <Layout
      persistentSidebar
      resources={items}
      renderList={() => (
        <CommonWrapper header={<CommonHeader title={t('Settings')} />}>
          <CommonList items={items} />
        </CommonWrapper>
      )}
    />
  );
}
