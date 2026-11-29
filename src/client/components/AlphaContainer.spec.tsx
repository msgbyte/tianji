import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/settings';
import { AlphaContainer } from './AlphaContainer';

const environment = vi.hoisted(() => ({ isDev: false }));
vi.mock('@/utils/env', () => ({
  get isDev() {
    return environment.isDev;
  },
}));

beforeEach(() => {
  useSettingsStore.setState({ alphaMode: false });
});

describe('AlphaContainer', () => {
  it.each([false, true])(
    'updates visibility when Alpha Mode changes with isDev=%s',
    (isDev) => {
      environment.isDev = isDev;
      render(
        <AlphaContainer>
          <button>Insights</button>
        </AlphaContainer>
      );

      expect(
        screen.queryByRole('button', { name: 'Insights' })
      ).not.toBeInTheDocument();

      act(() => useSettingsStore.setState({ alphaMode: true }));
      expect(
        screen.getByRole('button', { name: 'Insights' })
      ).toBeInTheDocument();

      act(() => useSettingsStore.setState({ alphaMode: false }));
      expect(
        screen.queryByRole('button', { name: 'Insights' })
      ).not.toBeInTheDocument();
    }
  );
});
