import { useSettingsStore } from '@/store/settings';
import { useCurrentWorkspaceId } from '@/store/user';
import { createFileRoute, Navigate, Outlet } from '@tanstack/react-router';

export const Route = createFileRoute('/aiGateway/models')({
  component: ModelsLayout,
});

function ModelsLayout() {
  const alpha = useSettingsStore((state) => state.alphaMode);
  const workspaceId = useCurrentWorkspaceId();
  return alpha ? (
    <Outlet key={workspaceId} />
  ) : (
    <Navigate to="/aiGateway" replace />
  );
}
