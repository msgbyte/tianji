import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { Button } from '@/components/ui/button';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { trpc } from '@/api/trpc';
import { CommonWrapper } from '@/components/CommonWrapper';
import { CommonHeader } from '@/components/CommonHeader';
import { Empty } from 'antd';
import { LuPlus } from 'react-icons/lu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumber } from '@/utils/common';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { MetricCard } from '@/components/MetricCard';

export const Route = createFileRoute('/application/overview')({
  beforeLoad: routeAuthBeforeLoad,
  component: ApplicationOverviewComponent,
});

function ApplicationOverviewComponent() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const { data: applications = [], isLoading } = trpc.application.all.useQuery({
    workspaceId,
  });
  const { data: overviewData } = trpc.application.allOverview.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const filteredApplications = applications.filter((application) =>
    `${application.name} ${application.id}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <CommonWrapper
      header={
        <CommonHeader
          title={t('Application')}
          desc={t(
            'Track sessions, events, and releases across your applications.'
          )}
          actions={
            hasWritePermission && (
              <Button
                size="sm"
                Icon={LuPlus}
                onClick={() => navigate({ to: '/application/add' })}
              >
                {t('Add Application')}
              </Button>
            )
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        {isLoading && (
          <div className="flex justify-center py-12">
            <Spinner size={24} />
          </div>
        )}
        {!isLoading && applications.length === 0 && (
          <Empty className="pt-8" description={t('No applications yet')} />
        )}
        {applications.length > 0 && (
          <div>
            <div className="dashboard-metrics">
              <MetricCard
                label={t('Applications')}
                value={applications.length}
                hideComparison
              />
              <MetricCard
                label={t('Sessions in 24h')}
                value={applications.reduce(
                  (total, application) =>
                    total + (overviewData?.[application.id] ?? 0),
                  0
                )}
                format={(value) => (overviewData ? formatNumber(value) : '—')}
                hideComparison
              />
            </div>
            <div className="resource-section-heading">
              <h2>
                {t('All applications')}{' '}
                <span className="text-muted-foreground ml-2 font-normal">
                  {applications.length}
                </span>
              </h2>
              <Input
                aria-label={t('Search applications')}
                placeholder={t('Search applications...')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('Application')}</TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      {t('Sessions in 24h')}
                    </TableHead>
                    <TableHead className="whitespace-nowrap">
                      {t('Created at')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredApplications.map((application) => (
                    <TableRow
                      key={application.id}
                      onClick={() =>
                        navigate({
                          to: '/application/$applicationId',
                          params: { applicationId: application.id },
                        })
                      }
                    >
                      <TableCell className="py-4">
                        <Link
                          to="/application/$applicationId"
                          params={{ applicationId: application.id }}
                          className="focus-visible:ring-ring inline-block max-w-64 truncate align-middle font-medium focus-visible:outline-none focus-visible:ring-2"
                        >
                          {application.name}
                        </Link>
                        <div className="text-muted-foreground mt-1 max-w-64 truncate font-mono text-xs">
                          {application.id}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {overviewData
                          ? formatNumber(overviewData[application.id] ?? 0)
                          : '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap">
                        {new Date(application.createdAt).toLocaleDateString()}
                      </TableCell>
                    </TableRow>
                  ))}
                  {filteredApplications.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={3}
                        className="text-muted-foreground h-28 text-center"
                      >
                        {t('No results found.')}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
      </ScrollArea>
    </CommonWrapper>
  );
}
