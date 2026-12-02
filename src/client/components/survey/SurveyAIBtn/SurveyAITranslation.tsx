import { useCurrentWorkspaceId } from '@/store/user';
import { useTranslation } from '@i18next-toolkit/react';
import React, { useState } from 'react';
import dayjs from 'dayjs';
import { trpc } from '@/api/trpc';
import { useEventWithLoading } from '@/hooks/useEvent';
import { Button } from '../../ui/button';
import { LuBot } from 'react-icons/lu';
import { DatePicker, DatePickerRange } from '../../DatePicker';
import { Checkbox } from 'antd';
import { toast } from 'sonner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/select';
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert';

type RunStrategy = 'skipExist' | 'rebuildAll';
type LanguageStrategy = 'default' | 'user';

interface SurveyAITranslationProps {
  surveyId: string;
  onCompleted: () => void;
}
export const SurveyAITranslation: React.FC<SurveyAITranslationProps> =
  React.memo((props) => {
    const { surveyId, onCompleted } = props;
    const workspaceId = useCurrentWorkspaceId();
    const [date, setDate] = useState<DatePickerRange | undefined>({
      from: dayjs().subtract(1, 'week').toDate(),
      to: dayjs().toDate(),
    });
    const { t } = useTranslation();
    const [resultText, setResultText] = useState<string[]>([]);
    const [contentField, setContentField] = useState<string>();
    const [runStrategy, setRunStrategy] = useState<RunStrategy>('skipExist');
    const [languageStrategy, setLanguageStrategy] =
      useState<LanguageStrategy>('user');

    const { data: info } = trpc.survey.get.useQuery({
      workspaceId,
      surveyId,
    });

    const translateSurveyMutation = trpc.ai.translateSurvey.useMutation();

    const [handleStart, loading] = useEventWithLoading(async () => {
      const startAt = date?.from?.valueOf();
      const endAt = date?.to?.valueOf();

      if (!contentField) {
        toast(t('Content Field required'));
        return;
      }

      if (!startAt || !endAt) {
        toast(t('Date range is required'));
        return;
      }

      setResultText([]);

      try {
        await translateSurveyMutation.mutateAsync({
          workspaceId,
          surveyId,
          startAt,
          endAt,
          runStrategy,
          languageStrategy,
          payloadContentField: contentField,
        });

        toast(t('Task has been queued'));
        onCompleted();
      } catch (err) {
        toast(String(err));
      }
    });

    return (
      <div className="grid gap-2 py-3">
        <div className="text-muted-foreground text-xs">
          {t('Step 1: Please select content field')}
        </div>

        <Select value={contentField} onValueChange={setContentField}>
          <SelectTrigger>
            <SelectValue placeholder={t('Please Select Content Field')} />
          </SelectTrigger>
          <SelectContent>
            {info?.payload.items.map((item) => (
              <SelectItem key={item.name} value={item.name}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="text-muted-foreground text-xs">
          {t('Step 2: Please select analysis range')}
        </div>
        <DatePicker className="w-full" value={date} onChange={setDate} />

        <div className="text-muted-foreground text-xs">
          {t('Step 3: Select run strategy')}
        </div>
        <div className="flex flex-col items-start space-x-2">
          <Select
            value={runStrategy}
            onValueChange={(val) => setRunStrategy(val as RunStrategy)}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder={t('please select some strategy')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="skipExist">
                {t('Skip Exist Record')}
              </SelectItem>
              <SelectItem value="rebuildAll">{t('Retranslate All')}</SelectItem>
            </SelectContent>
          </Select>

          <div>
            <Checkbox
              checked={languageStrategy === 'user'}
              onChange={(e) =>
                setLanguageStrategy(e.target.checked ? 'user' : 'default')
              }
            >
              {t('Use User Language')}
            </Checkbox>
          </div>
        </div>

        <div className="text-muted-foreground text-xs">{t('Step 5: Run!')}</div>
        <Button loading={loading} onClick={handleStart}>
          {t('Run')}
        </Button>

        {resultText.length > 0 && (
          <Alert>
            <LuBot className="h-4 w-4" />
            <AlertTitle>{t('AI Classify completed!')}</AlertTitle>
            <AlertDescription className="text-xs">
              {resultText.map((t, i) => (
                <div key={i}>{t}</div>
              ))}
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  });
SurveyAITranslation.displayName = 'SurveyAITranslation';
