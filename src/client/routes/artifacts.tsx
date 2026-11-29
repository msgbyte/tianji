import React from 'react';
import { createFileRoute, useParams, useSearch } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { Layout } from '@/components/layout';
import { ArtifactList } from '@/components/artifact/ArtifactList';
import { trpc } from '@/api/trpc';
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
  const canViewArtifact = Boolean(
    artifactId &&
      (!targetWorkspaceId || targetWorkspaceId === workspaceId) &&
      user?.workspaces.some(({ workspace }) => workspace.id === workspaceId)
  );
  const { data: artifact, error } = trpc.artifact.get.useQuery(
    { workspaceId, artifactId: artifactId ?? '' },
    { enabled: canViewArtifact }
  );

  return (
    <Layout
      resources={
        canViewArtifact && artifact && !error
          ? [{ title: artifact.title, href: artifact.path }]
          : []
      }
      renderList={() => <ArtifactList inDrawer />}
    />
  );
}
