import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CommonHeader } from '@/components/CommonHeader';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { AppRouterOutput, defaultErrorHandler, trpc } from '@/api/trpc';
import { createColumnHelper, DataTable } from '@/components/DataTable';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useEvent } from '@/hooks/useEvent';
import dayjs from 'dayjs';
import { LuPlus, LuPencil, LuTrash } from 'react-icons/lu';
import copy from 'copy-to-clipboard';
import { toast } from 'sonner';
import { CopyableText } from '@/components/CopyableText';
import { AlertConfirm } from '@/components/AlertConfirm';
import { formatNumber } from '@/utils/common';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { TipIcon } from '@/components/TipIcon';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/utils/style';
import { useUserInfo } from '@/store/user';
import {
  ROLES,
  getAssignableRoles,
  getMaxWorkspaceRole,
  isRoleAtMost,
  isValidWorkspaceRole,
} from '@tianji/shared';

export const Route = createFileRoute('/settings/apiKey')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

type ApiKeyInfo = AppRouterOutput['user']['allApiKeys'][number];
const columnHelper = createColumnHelper<ApiKeyInfo>();

const ALL_WORKSPACES_VALUE = '__all__';
const LEGACY_ROLE_VALUE = '__legacy__';

function getMaxRoleForScope(
  scope: string,
  maxUserRole: ROLES,
  workspaceMap: Map<string, { name: string; role: ROLES }>
): ROLES {
  if (scope === ALL_WORKSPACES_VALUE) {
    return maxUserRole;
  }

  return workspaceMap.get(scope)?.role ?? ROLES.readOnly;
}

const roleBadgeStyles: Record<ROLES, string> = {
  [ROLES.owner]:
    'border-zinc-300 bg-zinc-100 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100',
  [ROLES.admin]:
    'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300',
  [ROLES.write]:
    'border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-900 dark:bg-teal-950/60 dark:text-teal-300',
  [ROLES.readOnly]:
    'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
};

function PageComponent() {
  const { t } = useTranslation();
  const userInfo = useUserInfo();
  const workspaces = userInfo?.workspaces ?? [];

  const { data: apiKeys = [], refetch: refetchApiKeys } =
    trpc.user.allApiKeys.useQuery();
  const generateApiKeyMutation = trpc.user.generateApiKey.useMutation({
    onError: defaultErrorHandler,
  });
  const deleteApiKeyMutation = trpc.user.deleteApiKey.useMutation({
    onError: defaultErrorHandler,
  });
  const updateApiKeyMutation = trpc.user.updateApiKey.useMutation({
    onError: defaultErrorHandler,
  });

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createRole, setCreateRole] = useState<ROLES>(ROLES.readOnly);
  const [createWorkspaceScope, setCreateWorkspaceScope] =
    useState<string>(ALL_WORKSPACES_VALUE);
  const [createDescription, setCreateDescription] = useState('');

  const [editingApiKey, setEditingApiKey] = useState<ApiKeyInfo | null>(null);
  const [editRole, setEditRole] = useState<string>(ROLES.readOnly);
  const [editWorkspaceScope, setEditWorkspaceScope] =
    useState<string>(ALL_WORKSPACES_VALUE);
  const [editDescription, setEditDescription] = useState('');

  const roleLabels = useMemo<Record<ROLES, string>>(
    () => ({
      [ROLES.owner]: t('Owner'),
      [ROLES.admin]: t('Admin'),
      [ROLES.write]: t('Write'),
      [ROLES.readOnly]: t('Read Only'),
    }),
    [t]
  );

  const roleDescriptions = useMemo<Record<ROLES, string>>(
    () => ({
      [ROLES.readOnly]: t('Read-only access to workspace data'),
      [ROLES.write]: t('Can view and edit workspace resources'),
      [ROLES.admin]: t('Can manage workspace settings and resources'),
      [ROLES.owner]: t('Full access up to workspace owner permissions'),
    }),
    [t]
  );

  const workspaceMap = useMemo(() => {
    const map = new Map<string, { name: string; role: ROLES }>();
    for (const item of workspaces) {
      map.set(item.workspace.id, {
        name: item.workspace.name,
        role: isValidWorkspaceRole(item.role) ? item.role : ROLES.readOnly,
      });
    }
    return map;
  }, [workspaces]);

  const maxUserRole = useMemo(
    () => getMaxWorkspaceRole(workspaces.map((item) => item.role)) ?? ROLES.readOnly,
    [workspaces]
  );

  const createMaxRole = getMaxRoleForScope(
    createWorkspaceScope,
    maxUserRole,
    workspaceMap
  );
  const createAssignableRoles = useMemo(
    () => getAssignableRoles(createMaxRole),
    [createMaxRole]
  );

  const editMaxRole = getMaxRoleForScope(
    editWorkspaceScope,
    maxUserRole,
    workspaceMap
  );
  const editAssignableRoles = useMemo(
    () => getAssignableRoles(editMaxRole),
    [editMaxRole]
  );

  const missingEditWorkspaceId =
    editingApiKey?.workspaceId && !workspaceMap.has(editingApiKey.workspaceId)
      ? editingApiKey.workspaceId
      : null;
  const hasMissingEditWorkspace =
    editWorkspaceScope !== ALL_WORKSPACES_VALUE &&
    !workspaceMap.has(editWorkspaceScope);
  const editRoleClampedFrom =
    !hasMissingEditWorkspace &&
    editingApiKey?.role &&
    isValidWorkspaceRole(editingApiKey.role) &&
    !isRoleAtMost(editingApiKey.role, editMaxRole)
      ? editingApiKey.role
      : null;

  const handleOpenCreateDialog = useEvent(() => {
    setCreateRole(ROLES.readOnly);
    setCreateWorkspaceScope(ALL_WORKSPACES_VALUE);
    setCreateDescription('');
    setCreateDialogOpen(true);
  });

  const handleCreateWorkspaceChange = useEvent((value: string) => {
    setCreateWorkspaceScope(value);
    const nextMaxRole = getMaxRoleForScope(value, maxUserRole, workspaceMap);
    if (!isRoleAtMost(createRole, nextMaxRole)) {
      setCreateRole(nextMaxRole);
    }
  });

  const handleGenerateApiKey = useEvent(async () => {
    const workspaceId =
      createWorkspaceScope === ALL_WORKSPACES_VALUE
        ? null
        : createWorkspaceScope;
    const apiKey = await generateApiKeyMutation.mutateAsync({
      role: createRole,
      workspaceId,
      description: createDescription.trim() || null,
    });

    copy(apiKey);
    toast.success(t('New api key has been copied into your clipboard!'));
    setCreateDialogOpen(false);
    refetchApiKeys();
  });

  const handleOpenEditDialog = useEvent((item: ApiKeyInfo) => {
    const scope = item.workspaceId ?? ALL_WORKSPACES_VALUE;
    const maxRole = getMaxRoleForScope(scope, maxUserRole, workspaceMap);

    setEditingApiKey(item);
    setEditWorkspaceScope(scope);
    setEditDescription(item.description || '');

    if (item.role == null) {
      setEditRole(LEGACY_ROLE_VALUE);
    } else if (isValidWorkspaceRole(item.role)) {
      setEditRole(isRoleAtMost(item.role, maxRole) ? item.role : maxRole);
    } else {
      setEditRole(ROLES.readOnly);
    }
  });

  const handleEditWorkspaceChange = useEvent((value: string) => {
    setEditWorkspaceScope(value);
    if (editRole !== LEGACY_ROLE_VALUE && isValidWorkspaceRole(editRole)) {
      const nextMaxRole = getMaxRoleForScope(value, maxUserRole, workspaceMap);
      if (!isRoleAtMost(editRole, nextMaxRole)) {
        setEditRole(nextMaxRole);
      }
    }
  });

  const handleSaveApiKey = useEvent(async () => {
    if (!editingApiKey || hasMissingEditWorkspace) return;

    const workspaceId =
      editWorkspaceScope === ALL_WORKSPACES_VALUE ? null : editWorkspaceScope;

    await updateApiKeyMutation.mutateAsync({
      apiKey: editingApiKey.apiKey,
      description: editDescription.trim() || null,
      workspaceId,
      ...(editRole !== LEGACY_ROLE_VALUE ? { role: editRole as ROLES } : {}),
    });

    setEditingApiKey(null);
    refetchApiKeys();
    toast.success(t('API key updated'));
  });

  const columns = useMemo(() => {
    return [
      columnHelper.accessor('apiKey', {
        header: t('Key'),
        size: 260,
        cell: (props) => {
          return (
            <CopyableText text={props.getValue()}>
              {props.getValue().slice(0, 20)}...
            </CopyableText>
          );
        },
      }),
      columnHelper.accessor('role', {
        header: t('Permission'),
        size: 150,
        cell: (props) => {
          const role = props.getValue();
          if (role == null) {
            return (
              <Badge variant="outline" className="font-normal">
                {t('Same as account')}
              </Badge>
            );
          }

          if (isValidWorkspaceRole(role)) {
            return (
              <Badge
                variant="outline"
                className={cn('font-medium', roleBadgeStyles[role])}
              >
                {roleLabels[role]}
              </Badge>
            );
          }

          return <Badge variant="destructive">{role}</Badge>;
        },
      }),
      columnHelper.accessor('workspaceId', {
        header: t('Workspace'),
        size: 160,
        cell: (props) => {
          const workspaceId = props.getValue();
          if (!workspaceId) {
            return (
              <span className="text-muted-foreground">
                {t('All Workspaces')}
              </span>
            );
          }

          return workspaceMap.get(workspaceId)?.name ?? workspaceId;
        },
      }),
      columnHelper.accessor('usage', {
        header: t('Usage'),
        size: 80,
        cell: (props) => {
          return (
            <div className="text-right">
              {formatNumber(Number(props.getValue()))}
            </div>
          );
        },
      }),
      columnHelper.accessor('description', {
        header: t('Description'),
        size: 200,
        cell: (props) => {
          return props.getValue() || '-';
        },
      }),
      columnHelper.accessor('createdAt', {
        header: t('Created At'),
        size: 130,
        cell: (props) => {
          const date = props.getValue();
          return (
            <span>
              {date ? dayjs(date).format('YYYY-MM-DD HH:mm:ss') : '-'}
            </span>
          );
        },
      }),
      columnHelper.accessor('updatedAt', {
        header: t('Last Use At'),
        size: 130,
        cell: (props) => {
          const date = props.getValue();
          return (
            <span>
              {date ? dayjs(date).format('YYYY-MM-DD HH:mm:ss') : '-'}
            </span>
          );
        },
      }),
      columnHelper.accessor('expiredAt', {
        header: t('Expired At'),
        size: 130,
        cell: (props) => {
          const date = props.getValue();
          return (
            <span>
              {date ? dayjs(date).format('YYYY-MM-DD HH:mm:ss') : '-'}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: 'action',
        header: t('Action'),
        size: 130,
        cell: (props) => {
          return (
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="icon"
                Icon={LuPencil}
                aria-label={t('Edit API key')}
                onClick={() => handleOpenEditDialog(props.row.original)}
              />
              <AlertConfirm
                onConfirm={async () => {
                  await deleteApiKeyMutation.mutateAsync({
                    apiKey: props.row.original.apiKey,
                  });
                  refetchApiKeys();
                }}
              >
                <Button
                  variant="outline"
                  size="icon"
                  Icon={LuTrash}
                  aria-label={t('Delete API key')}
                />
              </AlertConfirm>
            </div>
          );
        },
      }),
    ];
  }, [
    t,
    roleLabels,
    workspaceMap,
    handleOpenEditDialog,
    deleteApiKeyMutation,
    refetchApiKeys,
  ]);

  return (
    <>
      <CommonWrapper header={<CommonHeader title={t('Api Keys')} />}>
        <ScrollArea className="h-full overflow-hidden p-4">
          <div className="flex flex-col gap-4">
            <Card>
              <CardHeader className="text-lg font-bold">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span>{t('Api Keys')}</span>
                    <TipIcon
                      content={t(
                        'API keys are used to authenticate requests to the Tianji API. Click to check the usage of your API keys.'
                      )}
                      onClick={() => {
                        window.open(
                          'https://tianji.dev/docs/api/authentication',
                          '_blank'
                        );
                      }}
                    />
                  </div>

                  <Button
                    Icon={LuPlus}
                    aria-label={t('Generate API key')}
                    size="icon"
                    variant="outline"
                    onClick={handleOpenCreateDialog}
                  />
                </div>
              </CardHeader>
              <CardContent>
                <DataTable columns={columns} data={apiKeys} />
              </CardContent>
            </Card>
          </div>
        </ScrollArea>
      </CommonWrapper>

      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Generate API Key')}</DialogTitle>
            <DialogDescription>
              {t(
                'Choose the permission level and optional workspace scope for this API key. Effective permission is the lower of your workspace role and the API key permission.'
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="create-api-key-workspace">{t('Workspace')}</Label>
              <Select
                value={createWorkspaceScope}
                onValueChange={handleCreateWorkspaceChange}
              >
                <SelectTrigger id="create-api-key-workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_WORKSPACES_VALUE}>
                    {t('All Workspaces')}
                  </SelectItem>
                  {workspaces.map((item) => {
                    const role = isValidWorkspaceRole(item.role)
                      ? item.role
                      : ROLES.readOnly;
                    return (
                      <SelectItem
                        key={item.workspace.id}
                        value={item.workspace.id}
                      >
                        {item.workspace.name} ({roleLabels[role]})
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="create-api-key-role">{t('Permission')}</Label>
              <Select
                value={createRole}
                onValueChange={(value) => setCreateRole(value as ROLES)}
              >
                <SelectTrigger id="create-api-key-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {createAssignableRoles.map((role) => (
                    <SelectItem key={role} value={role}>
                      {roleLabels[role]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                {roleDescriptions[createRole]}
              </p>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="create-api-key-description">
                {t('Description')}
              </Label>
              <Textarea
                id="create-api-key-description"
                aria-label={t('Description')}
                placeholder={t('Optional description for this API key')}
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              onClick={() => setCreateDialogOpen(false)}
              variant="outline"
            >
              {t('Cancel')}
            </Button>
            <Button
              onClick={handleGenerateApiKey}
              loading={generateApiKeyMutation.isPending}
            >
              {t('Generate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!editingApiKey}
        onOpenChange={(open) => !open && setEditingApiKey(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('Edit API Key')}</DialogTitle>
            <DialogDescription>
              {t(
                'Update the permission level, workspace scope, or description for this API key.'
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="edit-api-key-workspace">{t('Workspace')}</Label>
              <Select
                value={editWorkspaceScope}
                onValueChange={handleEditWorkspaceChange}
              >
                <SelectTrigger id="edit-api-key-workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_WORKSPACES_VALUE}>
                    {t('All Workspaces')}
                  </SelectItem>
                  {missingEditWorkspaceId && (
                    <SelectItem value={missingEditWorkspaceId} disabled>
                      {missingEditWorkspaceId} ({t('No access')})
                    </SelectItem>
                  )}
                  {workspaces.map((item) => {
                    const role = isValidWorkspaceRole(item.role)
                      ? item.role
                      : ROLES.readOnly;
                    return (
                      <SelectItem
                        key={item.workspace.id}
                        value={item.workspace.id}
                      >
                        {item.workspace.name} ({roleLabels[role]})
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {hasMissingEditWorkspace && (
                <p className="text-destructive text-xs">
                  {t(
                    'You no longer have access to this workspace. Select All Workspaces or another workspace to save changes.'
                  )}
                </p>
              )}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="edit-api-key-role">{t('Permission')}</Label>
              <Select value={editRole} onValueChange={setEditRole}>
                <SelectTrigger id="edit-api-key-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {editingApiKey?.role == null && (
                    <SelectItem value={LEGACY_ROLE_VALUE}>
                      {t('Same as account (Legacy)')}
                    </SelectItem>
                  )}
                  {editAssignableRoles.map((role) => (
                    <SelectItem key={role} value={role}>
                      {roleLabels[role]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                {editRole === LEGACY_ROLE_VALUE
                  ? t(
                      'Legacy key without an explicit permission limit inherits your current role.'
                    )
                  : isValidWorkspaceRole(editRole)
                    ? roleDescriptions[editRole]
                    : null}
              </p>
              {editRoleClampedFrom && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t(
                    'Previous permission ({{prevRole}}) exceeds your current role in this scope and will be adjusted to {{nextRole}} on save.',
                    {
                      prevRole: roleLabels[editRoleClampedFrom],
                      nextRole: roleLabels[editMaxRole],
                    }
                  )}
                </p>
              )}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="edit-api-key-description">
                {t('Description')}
              </Label>
              <Textarea
                id="edit-api-key-description"
                aria-label={t('Description')}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button onClick={() => setEditingApiKey(null)} variant="outline">
              {t('Cancel')}
            </Button>
            <Button
              onClick={handleSaveApiKey}
              disabled={hasMissingEditWorkspace}
              loading={updateApiKeyMutation.isPending}
            >
              {t('Save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
