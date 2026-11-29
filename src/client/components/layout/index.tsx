import * as React from 'react';
import './workspace.css';
import { DesktopLayout } from './DesktopLayout';
import { LayoutProps } from './types';
import { useWindowSize } from '@/hooks/useWindowSize';
import { MobileLayout } from './MobileLayout';
import { useRouter } from '@tanstack/react-router';
import { useWatch } from '@/hooks/useWatch';
import { recordEvent } from '@/utils/tracker';

export const Layout: React.FC<LayoutProps> = React.memo((props) => {
  const { width } = useWindowSize();

  const router = useRouter();
  useWatch([router.basepath], () => {
    recordEvent('route', {
      path: router.latestLocation.pathname,
    });
  });

  if (width <= 1024) {
    return <MobileLayout {...props} />;
  }

  return <DesktopLayout {...props} />;
});
Layout.displayName = 'Layout';
