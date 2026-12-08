import React, { useId, useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { trpc } from '@/api/trpc';
import { setUserInfo } from '@/store/user';
import { useEventWithLoading } from '@/hooks/useEvent';
import { useKeyboardFocusReturn } from '@/hooks/useKeyboardFocusReturn';
import { showErrorToast } from '@/utils/error';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';

export const CreateWorkspaceDialog: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef: React.RefObject<HTMLButtonElement>;
}> = ({ open, onOpenChange, returnFocusRef }) => {
  const { t } = useTranslation();
  const nameId = useId();
  const [name, setName] = useState('');
  const { contentProps } = useKeyboardFocusReturn(returnFocusRef, {
    defaultRestore: true,
  });
  const createWorkspaceMutation = trpc.workspace.create.useMutation({
    onSuccess: setUserInfo,
  });
  const [handleCreate, isLoading] = useEventWithLoading(async () => {
    try {
      await createWorkspaceMutation.mutateAsync({ name });
      onOpenChange(false);
    } catch (err) {
      showErrorToast(err);
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...contentProps}>
        <DialogHeader>
          <DialogTitle>{t('Create Workspace')}</DialogTitle>
          <DialogDescription>
            {t('Create a new workspace to cooperate with team members.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2 pb-4">
          <Label htmlFor={nameId}>{t('Workspace Name')}</Label>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button loading={isLoading} onClick={handleCreate}>
            {t('Create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
