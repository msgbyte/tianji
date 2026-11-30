import React, { useState } from 'react';
import { createFileRoute, useParams, useSearch } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { Layout } from '@/components/layout';
import { ArtifactList } from '@/components/artifact/ArtifactList';
import { ArtifactSkillDialog } from '@/components/artifact/ArtifactSkillDialog';
import { trpc } from '@/api/trpc';
import { useEvent } from '@/hooks/useEvent';
import { useCurrentWorkspaceId, useUserInfo } from '@/store/user';

export const Route = createFileRoute('/artifacts')({
  beforeLoad: routeAuthBeforeLoad,
  component: ArtifactsLayout,
});

function ArtifactsLayout() {
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const artifactId = 'artifactId' in params ? params.artifactId : undefined;
  const targetWorkspaceId =
    'workspaceId' in search ? search.workspaceId : undefined;
  const workspaceId = useCurrentWorkspaceId();
  const user = useUserInfo();
  const [skillDialogOpen, setSkillDialogOpen] = useState(false);
  const canViewArtifact = Boolean(
    artifactId &&
      (!targetWorkspaceId || targetWorkspaceId === workspaceId) &&
      user?.workspaces.some(({ workspace }) => workspace.id === workspaceId)
  );
  const { data: artifact, error } = trpc.artifact.get.useQuery(
    { workspaceId, artifactId: artifactId ?? '' },
    { enabled: canViewArtifact }
  );

  const handleOpenSkillDialog = useEvent(() => {
    setSkillDialogOpen(true);
  });

  return (
    <>
      <Layout
        resources={
          canViewArtifact && artifact && !error
            ? [{ title: artifact.title, href: artifact.path }]
            : []
        }
        renderList={(inDrawer) => (
          <ArtifactList
            inDrawer={inDrawer}
            onOpenSkillDialog={handleOpenSkillDialog}
          />
        )}
      />

      <ArtifactSkillDialog
        open={skillDialogOpen}
        onOpenChange={setSkillDialogOpen}
        showTrigger={false}
      />
    </>
  );
}
