import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { MonitorStatusPageEditForm } from './EditForm';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../MonitorPicker', () => ({ MonitorPicker: () => null }));
vi.mock('./ServiceList', () => ({ MonitorStatusPageServiceList: () => null }));
vi.mock('@/components/CodeEditor/html', () => ({ HtmlEditor: () => null }));
vi.mock('@/components/MarkdownEditor', () => ({ MarkdownEditor: () => null }));

function renderPage(type: 'static' | 'status', domain: string, empty = false) {
  const onFinish = vi.fn(async () => undefined);
  render(
    <MonitorStatusPageEditForm
      initialValues={{
        type,
        title: 'Original',
        slug: 'example',
        description: '',
        domain,
        body: empty ? {} : { groups: [] },
        monitorList: [],
        payload: empty ? {} : { html: '<p>Original</p>' },
      }}
      onFinish={onFinish}
    />
  );
  return onFinish;
}

test.each([
  ['status', 'intranet', false],
  ['static', 'docs.corp1', false],
  ['status', 'Intranet.', true],
  ['static', 'docs.corp1', true],
] as const)(
  'editing a %s page on %s preserves the binding with empty content %s',
  async (type, domain, empty) => {
    const user = userEvent.setup();
    const onFinish = renderPage(type, domain, empty);
    const title = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'Updated');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onFinish).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Updated',
          domain: undefined,
          body: { groups: [] },
          payload: { html: empty ? '' : '<p>Original</p>' },
        })
      )
    );
  }
);

test.each(['', 'status.example.com'])(
  'submits an explicit domain change to %j',
  async (domain) => {
    const user = userEvent.setup();
    const onFinish = renderPage('status', 'intranet');
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    const input = screen.getByRole('textbox', { name: /Custom Domain/ });
    await user.clear(input);
    if (domain) await user.type(input, domain);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onFinish).toHaveBeenCalledWith(expect.objectContaining({ domain }))
    );
  }
);
