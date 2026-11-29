import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { Button } from '@/components/ui/button';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { trpc } from '@/api/trpc';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Empty } from 'antd';
import { LuGlobe, LuPlus } from 'react-icons/lu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CommonHeader } from '@/components/CommonHeader';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Spinner } from '@/components/ui/spinner';
import { WebsiteOnlineCount } from '@/components/website/WebsiteOnlineCount';
import { MonitorHealthBar } from '@/components/monitor/MonitorHealthBar';
import { formatNumber } from '@/utils/common';
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { WebsiteOverview } from '@/components/website/WebsiteOverview';

export const Route = createFileRoute('/website/overview')({
  beforeLoad: routeAuthBeforeLoad,
  component: WebsiteOverviewComponent,
});

function WebsiteOverviewComponent() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const { data: websites = [], isLoading } = trpc.website.all.useQuery({
    workspaceId,
  });
  const { data: overviewData } = trpc.website.allOverview.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const selectedWebsite =
    websites.find((website) => website.id === selectedId) ?? websites[0];
  const filteredWebsites = websites.filter((website) =>
    `${website.name} ${website.domain ?? ''}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <CommonWrapper
      header={
        <CommonHeader
          title={t('Website')}
          desc={t('Understand traffic across your websites.')}
          actions={
            hasWritePermission && (
              <Button
                size="sm"
                Icon={LuPlus}
                onClick={() => navigate({ to: '/website/add' })}
              >
                {t('Add Website')}
              </Button>
            )
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        {websites.length === 0 && isLoading === false && (
          <Empty
            className="pt-8"
            description={
              <div className="py-2">
                <div className="mb-1">
                  {t('Not any website has been exist')}
                </div>
                {hasWritePermission && (
                  <Button
                    Icon={LuPlus}
                    onClick={() =>
                      navigate({
                        to: '/website/add',
                      })
                    }
                  >
                    {t('Add Website Now')}
                  </Button>
                )}
              </div>
            }
          />
        )}

        {isLoading && (
          <div className="flex justify-center py-12">
            <Spinner size={24} />
          </div>
        )}
        {websites.length > 0 && (
          <div className="website-collection">
            {selectedWebsite && (
              <WebsiteOverview
                website={selectedWebsite}
                showDateFilter
                actions={
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">
                      {t('Analytics for')}
                    </span>
                    <Select
                      value={selectedWebsite.id}
                      onValueChange={setSelectedId}
                    >
                      <SelectTrigger
                        aria-label={t('Analytics website')}
                        className="h-8 w-44"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {websites.map((website) => (
                          <SelectItem key={website.id} value={website.id}>
                            {website.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                }
              />
            )}
            <div className="resource-section-heading">
              <h2>
                {t('All websites')}{' '}
                <span className="text-muted-foreground ml-2 font-normal">
                  {websites.length}
                </span>
              </h2>
              <Input
                aria-label={t('Search websites')}
                placeholder={t('Search websites...')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('Website')}</TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      {t('Visitors in 24h')}
                    </TableHead>
                    <TableHead className="min-w-36">{t('Monitor')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredWebsites.map((website) => (
                    <TableRow
                      key={website.id}
                      onClick={() =>
                        navigate({
                          to: '/website/$websiteId',
                          params: { websiteId: website.id },
                        })
                      }
                    >
                      <TableCell className="py-4">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          <Link
                            to="/website/$websiteId"
                            params={{ websiteId: website.id }}
                            className="focus-visible:ring-ring inline-block max-w-64 truncate align-middle font-medium focus-visible:outline-none focus-visible:ring-2"
                          >
                            {website.name}
                          </Link>
                          <span className="text-muted-foreground text-xs">
                            <WebsiteOnlineCount
                              workspaceId={website.workspaceId}
                              websiteId={website.id}
                            />
                          </span>
                        </div>
                        {website.domain && (
                          <div className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
                            <LuGlobe className="shrink-0" />
                            <span className="max-w-64 truncate">
                              {website.domain}
                            </span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {overviewData
                          ? formatNumber(overviewData[website.id] ?? 0)
                          : '—'}
                      </TableCell>
                      <TableCell>
                        {website.monitorId ? (
                          <MonitorHealthBar
                            workspaceId={website.workspaceId}
                            monitorId={website.monitorId}
                            size="small"
                          />
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {filteredWebsites.length === 0 && (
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
