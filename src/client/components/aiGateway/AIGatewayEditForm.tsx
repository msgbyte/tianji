import { useTranslation } from '@i18next-toolkit/react';
import { Button } from '@/components/ui/button';
import { useEventWithLoading } from '@/hooks/useEvent';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { z } from 'zod';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SecretInput } from '@/components/ui/secret-input';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import React from 'react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { LuChevronsUpDown, LuCode, LuTriangleAlert } from 'react-icons/lu';
import { AIGatewayStrategyEditor } from './AIGatewayStrategyEditor';
import { isValidAIGatewayStrategyText } from './AIGatewayStrategyEditor.utils';
import { OPENAI_EXAMPLE_MODEL } from '@/components/aiModelExamples';
import {
  UserMultiSelect,
  type UserSelectOption,
} from '@/components/UserSelect';

const addFormSchema = z.object({
  name: z.string().min(1, { message: 'Name is required' }).max(100),
  zeroDataRetention: z.boolean(),
  modelApiKey: z.string().nullish(),
  allowedUserIds: z.array(z.string()).optional(),
  customModelBaseUrl: z.string().url().or(z.literal('')).nullish(),
  customModelName: z.string().nullish(),
  customModelStrategy: z
    .string()
    .nullish()
    .refine(isValidAIGatewayStrategyText, {
      message: 'Strategy must be a valid JSON object',
    }),
  customModelInputPrice: z.number().nullish(),
  customModelOutputPrice: z.number().nullish(),
});

export type AIGatewayEditFormValues = z.infer<typeof addFormSchema>;

interface AIGatewayEditFormProps {
  defaultValues?: AIGatewayEditFormValues;
  hasModelApiKey?: boolean;
  workspaceMembers?: UserSelectOption[];
  isLoadingWorkspaceMembers?: boolean;
  canEditAllowedUsers?: boolean;
  onSubmit: (values: AIGatewayEditFormValues) => Promise<void>;
  onTestConnection?: (values: AIGatewayEditFormValues) => void;
  isTestingConnection?: boolean;
}
export const AIGatewayEditForm: React.FC<AIGatewayEditFormProps> = React.memo(
  (props) => {
    const { t } = useTranslation();

    const form = useForm<AIGatewayEditFormValues>({
      resolver: zodResolver(addFormSchema),
      defaultValues: props.defaultValues ?? {
        name: 'New Gateway',
        zeroDataRetention: false,
        modelApiKey: '',
        allowedUserIds: [],
        customModelBaseUrl: '',
        customModelName: '',
        customModelStrategy: '',
        customModelInputPrice: null,
        customModelOutputPrice: null,
      },
    });

    const allowedUserIds = form.watch('allowedUserIds') ?? [];
    const currentModelApiKey = form.watch('modelApiKey');
    const canEditAllowedUsers = props.canEditAllowedUsers ?? false;
    const workspaceMembers = props.workspaceMembers ?? [];
    const showAllowedUsersField =
      props.workspaceMembers !== undefined ||
      props.canEditAllowedUsers !== undefined ||
      allowedUserIds.length > 0;
    const hasEffectiveModelApiKey =
      Boolean(currentModelApiKey?.trim()) ||
      (Boolean(props.hasModelApiKey) && currentModelApiKey === undefined);
    const memberIdSet = React.useMemo(
      () => new Set(workspaceMembers.map((member) => member.id)),
      [workspaceMembers]
    );
    const hasFormerMembers =
      !props.isLoadingWorkspaceMembers &&
      workspaceMembers.length > 0 &&
      allowedUserIds.some((userId) => !memberIdSet.has(userId));

    const [handleSubmit, isLoading] = useEventWithLoading(
      async (values: AIGatewayEditFormValues) => {
        await props.onSubmit({ ...values });
        form.reset();
      }
    );

    const handleTestConnection = async () => {
      const isValid = await form.trigger();
      if (!isValid) {
        return;
      }

      const values = form.getValues();
      if (
        !values.modelApiKey?.trim() &&
        !(props.hasModelApiKey && values.modelApiKey === undefined)
      ) {
        form.setError('modelApiKey', {
          type: 'manual',
          message: 'Model API Key is required',
        });
        return;
      }

      props.onTestConnection?.({ ...values });
    };

    return (
      <Form {...form}>
        <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-8">
          <Card>
            <CardContent className="space-y-2 pt-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Application Name')}</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormDescription>
                      {t('Application Name to Display')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="modelApiKey"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel optional={true}>{t('Model API Key')}</FormLabel>
                    <FormControl>
                      <SecretInput
                        value={field.value}
                        hasExistingValue={
                          Boolean(field.value) ||
                          (props.hasModelApiKey && field.value === undefined)
                        }
                        onChange={(value) => field.onChange(value || null)}
                        placeholder="sk-..."
                        maskPlaceholder="••••••••••••••••"
                      />
                    </FormControl>
                    <FormDescription>
                      {props.hasModelApiKey && (
                        <span className="block">
                          {t(
                            'A key is configured. Leave unchanged to keep it, enter a new key to replace it, or use Clear to remove it.'
                          )}
                        </span>
                      )}
                      {t(
                        'Model API Key which user can use to request model with their own api key in tianji, if not set, use the api key in the header'
                      )}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {showAllowedUsersField && (
                <FormField
                  control={form.control}
                  name="allowedUserIds"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel optional={true}>
                        {t('Allowed Users')}
                      </FormLabel>
                      <FormControl>
                        <UserMultiSelect
                          users={workspaceMembers}
                          value={field.value ?? []}
                          onValueChange={field.onChange}
                          disabled={!canEditAllowedUsers}
                          loading={props.isLoadingWorkspaceMembers}
                          placeholder={t('All workspace members')}
                        />
                      </FormControl>
                      <FormDescription>
                        {canEditAllowedUsers
                          ? t(
                              'Restrict gateway calls (including via AI Router) to selected workspace members using their Tianji API keys. Leave empty to allow all workspace members.'
                            )
                          : t(
                              'Only workspace admins can configure allowed users for this gateway.'
                            )}
                      </FormDescription>
                      {allowedUserIds.length > 0 && !hasEffectiveModelApiKey && (
                        <Alert variant="destructive">
                          <LuTriangleAlert className="h-4 w-4" />
                          <AlertTitle>
                            {t('Model API Key Required')}
                          </AlertTitle>
                          <AlertDescription>
                            {t(
                              'A Model API Key is required when access is restricted to specific users. Without one, all calls will be denied.'
                            )}
                          </AlertDescription>
                        </Alert>
                      )}
                      {canEditAllowedUsers && hasFormerMembers && (
                        <Alert variant="destructive">
                          <LuTriangleAlert className="h-4 w-4" />
                          <AlertDescription>
                            {t(
                              'Some selected users are no longer workspace members. Remove them before saving.'
                            )}
                          </AlertDescription>
                        </Alert>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}

              <FormField
                control={form.control}
                name="zeroDataRetention"
                render={({ field }) => (
                  <FormItem>
                    <div className="flex items-center justify-between">
                      <FormLabel>{t('Zero Data Retention')}</FormLabel>
                      <FormControl>
                        <Switch
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      </FormControl>
                    </div>
                    <FormDescription>
                      {t(
                        'Skip storing request and response bodies for new requests. Usage, cost, timing, and status are still recorded.'
                      )}
                    </FormDescription>
                  </FormItem>
                )}
              />

              {/* Custom Model Settings - Collapsible Section */}
              <Collapsible className="w-full">
                <CollapsibleTrigger className="flex w-full items-center justify-between">
                  <div className="flex items-center gap-4">
                    <h4 className="text-sm">{t('Custom Model Settings')}</h4>
                    <LuChevronsUpDown className="h-4 w-4" />
                  </div>
                </CollapsibleTrigger>

                <CollapsibleContent className="border-muted space-y-4 border-l-4 p-4">
                  <Alert>
                    <LuCode />
                    <AlertTitle>
                      {t('Custom Model Settings only work in custom route.')}
                    </AlertTitle>
                    <AlertDescription>
                      {t('Check usage tab for detail about how to use it.')}
                    </AlertDescription>
                  </Alert>
                  <FormField
                    control={form.control}
                    name="customModelBaseUrl"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel optional={true}>
                          {t('Custom Model Base URL')}
                        </FormLabel>
                        <FormControl>
                          <Input
                            placeholder="https://api.example.com/v1"
                            {...field}
                            value={field.value ?? ''}
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Custom base URL for the AI model API, e.g. https://api.example.com/v1 for OpenAI or https://relay.example/v1beta for Gemini. For Gemini, an explicit URL version overrides the client version; without one, the client version is used.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="customModelName"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel optional={true}>
                          {t('Custom Model Name')}
                        </FormLabel>
                        <FormControl>
                          <Input
                            placeholder={OPENAI_EXAMPLE_MODEL}
                            {...field}
                            value={field.value ?? ''}
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Custom model name to use when making API requests. If set, this name will be used instead of the default model name.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="customModelStrategy"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel optional={true}>
                          {t('Custom Model Strategy')}
                        </FormLabel>
                        <FormControl>
                          <AIGatewayStrategyEditor
                            value={field.value}
                            onChange={field.onChange}
                          />
                        </FormControl>
                        <FormDescription>
                          {t(
                            'Strategy JSON for custom model behavior. If price is set here, it is used before deprecated SQL price fields.'
                          )}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Collapsible
                    className="border-border bg-muted/10 rounded-md border border-dashed"
                  >
                    <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left">
                      <span className="text-sm font-medium">
                        {t('Deprecated Price Fallback')}
                      </span>
                      <LuChevronsUpDown className="text-muted-foreground h-4 w-4" />
                    </CollapsibleTrigger>

                    <CollapsibleContent className="border-border space-y-4 border-t p-3">
                      <FormField
                        control={form.control}
                        name="customModelInputPrice"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel optional={true}>
                              {t(
                                'Deprecated Custom Model Input Price (USD per 1M tokens)'
                              )}
                            </FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                step="0.01"
                                placeholder="0.01"
                                {...field}
                                value={field.value ?? ''}
                                onChange={(e) => {
                                  const value = e.target.value;
                                  field.onChange(
                                    value === '' ? null : Number(value)
                                  );
                                }}
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Deprecated fallback for input tokens cost calculation. Prefer Custom Model Strategy price.'
                              )}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="customModelOutputPrice"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel optional={true}>
                              {t(
                                'Deprecated Custom Model Output Price (USD per 1M tokens)'
                              )}
                            </FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                step="0.01"
                                placeholder="0.03"
                                {...field}
                                value={field.value ?? ''}
                                onChange={(e) => {
                                  const value = e.target.value;
                                  field.onChange(
                                    value === '' ? null : Number(value)
                                  );
                                }}
                              />
                            </FormControl>
                            <FormDescription>
                              {t(
                                'Deprecated fallback for output tokens cost calculation. Prefer Custom Model Strategy price.'
                              )}
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </CollapsibleContent>
                  </Collapsible>
                </CollapsibleContent>
              </Collapsible>
            </CardContent>

            <CardFooter className="gap-2">
              <Button type="submit" loading={isLoading}>
                {props.defaultValues ? t('Update') : t('Create')}
              </Button>
              {props.onTestConnection && (
                <Button
                  type="button"
                  variant="outline"
                  loading={props.isTestingConnection}
                  onClick={handleTestConnection}
                >
                  {t('Test Connection')}
                </Button>
              )}
            </CardFooter>
          </Card>
        </form>
      </Form>
    );
  }
);
AIGatewayEditForm.displayName = 'AIGatewayEditForm';
