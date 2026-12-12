import { useEffect } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TimeEventChartType } from '../components/chart/TimeEventChart';

export type MonitorChartType = 'area' | 'line' | 'bar';

interface SettingsState {
  colorScheme: 'light' | 'dark' | 'system';
  alphaMode: boolean;
  rememberedResources: Record<string, Record<string, string>>;
  overviewChartType: TimeEventChartType;
  monitorChartType: MonitorChartType;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    () =>
      ({
        colorScheme: 'dark' as const,
        alphaMode: false,
        rememberedResources: {},
        overviewChartType: 'area',
        monitorChartType: 'area',
      }) as SettingsState,
    {
      name: 'settings',
    }
  )
);

export function rememberResource(workspaceId: string, href: string) {
  const path = href.split(/[?#]/)[0];
  const resourceType = `/${path.split('/')[1]}`;
  const { rememberedResources } = useSettingsStore.getState();
  if (rememberedResources[workspaceId]?.[resourceType] === path) {
    return;
  }

  useSettingsStore.setState({
    rememberedResources: {
      ...rememberedResources,
      [workspaceId]: {
        ...rememberedResources[workspaceId],
        [resourceType]: path,
      },
    },
  });
}

export function forgetResource(workspaceId: string, href: string) {
  const path = href.split(/[?#]/)[0];
  const resourceType = `/${path.split('/')[1]}`;
  const { rememberedResources } = useSettingsStore.getState();
  if (rememberedResources[workspaceId]?.[resourceType] !== path) {
    return;
  }

  const resources = { ...rememberedResources[workspaceId] };
  delete resources[resourceType];
  useSettingsStore.setState({
    rememberedResources: { ...rememberedResources, [workspaceId]: resources },
  });
}

export function useThemeInit() {
  const colorScheme = useSettingsStore((state) => state.colorScheme);

  useEffect(() => {
    const root = window.document.documentElement;

    root.classList.remove('light', 'dark');

    if (colorScheme === 'system') {
      const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
        .matches
        ? 'dark'
        : 'light';

      root.classList.add(systemTheme);
      return;
    }

    root.classList.add(colorScheme);
  }, [colorScheme]);

  return colorScheme;
}

export function useTheme(): 'light' | 'dark' {
  const theme = useSettingsStore((state) => {
    if (state.colorScheme === 'system') {
      return typeof window !== 'undefined'
        ? window?.matchMedia('(prefers-color-scheme: dark)')?.matches
          ? 'dark'
          : 'light'
        : 'light';
    } else {
      return state.colorScheme;
    }
  });

  return theme;
}

export function updateColorScheme(colorScheme: 'light' | 'dark' | 'system') {
  useSettingsStore.setState({
    colorScheme,
  });
}

export function updateOverviewChartType(overviewChartType: TimeEventChartType) {
  useSettingsStore.setState({
    overviewChartType,
  });
}

export function updateMonitorChartType(monitorChartType: MonitorChartType) {
  useSettingsStore.setState({
    monitorChartType,
  });
}
