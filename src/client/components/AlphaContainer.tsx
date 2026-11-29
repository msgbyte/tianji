import { useSettingsStore } from '@/store/settings';
import React, { PropsWithChildren } from 'react';

export const AlphaContainer: React.FC<PropsWithChildren> = React.memo(
  (props) => {
    const alphaMode = useSettingsStore((state) => state.alphaMode);

    return alphaMode ? <>{props.children}</> : null;
  }
);
AlphaContainer.displayName = 'AlphaContainer';
