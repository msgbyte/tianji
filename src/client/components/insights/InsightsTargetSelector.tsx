import { useTranslation } from '@i18next-toolkit/react';
import { trpc } from '@/api/trpc';
import { useCurrentWorkspaceId } from '@/store/user';
import { useInsightsStore } from '@/store/insights';
import { useEvent } from '@/hooks/useEvent';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export function InsightsTargetSelector() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const insightId = useInsightsStore((state) => state.insightId);
  const setInsightTarget = useInsightsStore((state) => state.setInsightTarget);
  const { data: websites = [] } = trpc.website.all.useQuery({ workspaceId });
  const { data: applications = [] } = trpc.application.all.useQuery({
    workspaceId,
  });
  const { data: surveys = [] } = trpc.survey.all.useQuery({ workspaceId });
  const { data: warehouseApplicationIds = [] } =
    trpc.insights.warehouseApplications.useQuery({ workspaceId });

  const handleValueChange = useEvent((insightId: string) => {
    const insightType = applications.some((item) => item.id === insightId)
      ? 'application'
      : surveys.some((item) => item.id === insightId)
        ? 'survey'
        : warehouseApplicationIds.some((item) => item === insightId)
          ? 'warehouse'
          : 'website';

    setInsightTarget(insightId, insightType);
  });

  return (
    <Select value={insightId} onValueChange={handleValueChange}>
      <SelectTrigger
        className="h-8 w-[240px] max-w-full border-0 px-2"
        aria-label={t('Please select target')}
      >
        <SelectValue placeholder={t('Please select target')} />
      </SelectTrigger>
      <SelectContent>
        {websites.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('Websites')}</SelectLabel>

            {websites.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectGroup>
        )}

        {applications.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('Applications')}</SelectLabel>
            {applications.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectGroup>
        )}

        {surveys.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('Surveys')}</SelectLabel>
            {surveys.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectGroup>
        )}

        {warehouseApplicationIds.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('Warehouse')}</SelectLabel>
            {warehouseApplicationIds.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}
