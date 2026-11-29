import React from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { ArtifactList } from '@/components/artifact/ArtifactList';

export const Route = createFileRoute('/artifacts/')({
  component: () => <ArtifactList />,
});
