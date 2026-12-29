import React from 'react';
import '@testing-library/jest-dom/vitest';
import dayjs from 'dayjs';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { describe, expect, test, vi } from 'vitest';
import { Form } from '@/components/ui/form';
import type { WorkerEditFormValues } from './WorkerEditForm';
import {
  parseWorkerEnvironmentVariablesText,
  WorkerEnvironmentVariablesField,
  type WorkerEnvironmentVariableFormValue,
} from './WorkerEnvironmentVariablesField';

vi.mock('@i18next-toolkit/react', () => {
  const translate = (key: string, params?: Record<string, string>) =>
    params
      ? key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => params[name] ?? '')
      : key;

  return {
    t: translate,
    useTranslation: () => ({ t: translate }),
  };
});

vi.mock('@/components/ui/select', () => {
  const SelectValueChangeContext = React.createContext<{
    value: string;
    onValueChange?: (value: string) => void;
  }>({ value: '' });

  return {
    Select: ({
      children,
      onValueChange,
      value,
    }: React.PropsWithChildren<{
      onValueChange?: (value: string) => void;
      value?: string;
    }>) => (
      <SelectValueChangeContext.Provider
        value={{ value: value ?? '', onValueChange }}
      >
        <div>{children}</div>
      </SelectValueChangeContext.Provider>
    ),
    SelectContent: ({ children }: React.PropsWithChildren) => (
      <div>{children}</div>
    ),
    SelectItem: ({
      children,
      value,
    }: React.PropsWithChildren<{ value: string }>) => {
      const context = React.useContext(SelectValueChangeContext);

      return (
        <button
          aria-selected={context.value === value}
          role="option"
          type="button"
          onClick={() => context.onValueChange?.(value)}
        >
          {children}
        </button>
      );
    },
    SelectTrigger: React.forwardRef<
      HTMLButtonElement,
      React.ButtonHTMLAttributes<HTMLButtonElement>
    >(({ children, ...props }, ref) => (
      <button ref={ref} type="button" {...props}>
        {children}
      </button>
    )),
    SelectValue: () => {
      const context = React.useContext(SelectValueChangeContext);
      return <span>{context.value}</span>;
    },
  };
});

function EnvironmentFieldsTestForm({
  defaultValues,
  onSubmit = vi.fn(),
}: {
  defaultValues: WorkerEnvironmentVariableFormValue[];
  onSubmit?: (values: WorkerEnvironmentVariableFormValue[]) => void;
}) {
  const form = useForm<WorkerEditFormValues>({
    defaultValues: { environmentVariables: defaultValues },
  });

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit((values) =>
          onSubmit(values.environmentVariables)
        )}
      >
        <WorkerEnvironmentVariablesField />
        <button type="submit">Save</button>
      </form>
    </Form>
  );
}

function renderEnvironmentFields(
  defaultValues: WorkerEnvironmentVariableFormValue[],
  onSubmit?: (values: WorkerEnvironmentVariableFormValue[]) => void
) {
  return render(
    <EnvironmentFieldsTestForm
      defaultValues={defaultValues}
      onSubmit={onSubmit}
    />
  );
}

describe('WorkerEnvironmentVariablesField', () => {
  test('parses KEY=VALUE text and lets the last duplicate win', () => {
    expect(
      parseWorkerEnvironmentVariablesText(
        '# comment\nAPI_URL=https://old.example.com\nEMPTY=\nAPI_URL=https://new.example.com'
      )
    ).toEqual([
      { key: 'API_URL', value: 'https://new.example.com' },
      { key: 'EMPTY', value: '' },
    ]);
  });

  test('shows a Text value but never populates an existing Secret input', () => {
    renderEnvironmentFields([
      {
        id: 'text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
      },
      { id: 'secret', key: 'TOKEN', type: 'Secret', hasValue: true },
    ]);

    expect(screen.getByDisplayValue('https://example.com')).toBeVisible();
    expect(screen.getByLabelText('TOKEN value')).toHaveValue('');
    expect(screen.getByLabelText('TOKEN value')).toHaveAttribute(
      'type',
      'password'
    );
    expect(screen.queryByDisplayValue('never-return')).not.toBeInTheDocument();
    expect(screen.getByText('A secret value is configured')).toBeVisible();
  });

  test('submits only an explicitly entered Secret replacement', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderEnvironmentFields(
      [{ id: 'secret', key: 'TOKEN', type: 'Secret', hasValue: true }],
      onSubmit
    );

    await user.type(screen.getByLabelText('TOKEN value'), 'replacement');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith([
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        hasValue: true,
        value: 'replacement',
      },
    ]);
  });

  test('omits the value when an existing Secret is left blank', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderEnvironmentFields(
      [{ id: 'secret', key: 'TOKEN', type: 'Secret', hasValue: true }],
      onSubmit
    );

    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith([
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        hasValue: true,
      },
    ]);
  });

  test('submits an empty string when an existing Secret is explicitly cleared', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderEnvironmentFields(
      [{ id: 'secret', key: 'TOKEN', type: 'Secret', hasValue: true }],
      onSubmit
    );
    const valueInput = screen.getByLabelText('TOKEN value');

    await user.type(valueInput, 'replacement');
    await user.clear(valueInput);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith([
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        hasValue: true,
        value: '',
      },
    ]);
  });

  test('adds and removes environment variable rows', async () => {
    const user = userEvent.setup();
    renderEnvironmentFields([]);

    await user.click(
      screen.getByRole('button', { name: 'Add Environment Variable' })
    );
    expect(
      screen.getByLabelText('Environment variable 1 key')
    ).toBeVisible();

    await user.click(
      screen.getByRole('button', { name: 'Remove environment variable 1' })
    );
    expect(
      screen.queryByLabelText('Environment variable 1 key')
    ).not.toBeInTheDocument();
  });

  test('imports text and overwrites existing values, including Secrets', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    renderEnvironmentFields(
      [
        { id: 'secret', key: 'TOKEN', type: 'Secret', hasValue: true },
        { id: 'keep', key: 'KEEP', type: 'Text', value: 'unchanged' },
      ],
      onSubmit
    );

    await user.click(screen.getByRole('button', { name: 'Import Text' }));
    await user.type(
      screen.getByLabelText('Environment variables text'),
      'TOKEN=plain-text{enter}NEW_KEY=new-value'
    );
    await user.click(screen.getByRole('button', { name: 'Import' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSubmit).toHaveBeenCalledWith([
      { id: 'secret', key: 'TOKEN', type: 'Text', value: 'plain-text' },
      { id: 'keep', key: 'KEEP', type: 'Text', value: 'unchanged' },
      { key: 'NEW_KEY', type: 'Text', value: 'new-value' },
    ]);
  });

  test('clears the old value when type changes', async () => {
    const user = userEvent.setup();
    renderEnvironmentFields([
      { id: 'text', key: 'TOKEN', type: 'Text', value: 'old-text' },
    ]);

    await user.click(screen.getByRole('option', { name: 'Secret' }));

    expect(screen.getByLabelText('TOKEN value')).toHaveValue('');
    expect(screen.getByLabelText('TOKEN value')).not.toBeRequired();
    expect(
      screen.queryByText('A secret value is configured')
    ).not.toBeInTheDocument();
  });

  test('displays last updated time for all saved variables and hides it for unsaved ones', async () => {
    const user = userEvent.setup();
    const textUpdatedAt = '2026-12-20T08:15:30.000Z';
    const secretUpdatedAt = '2026-12-21T14:45:00.000Z';

    renderEnvironmentFields([
      {
        id: 'text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
        updatedAt: textUpdatedAt,
      },
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        hasValue: true,
        updatedAt: secretUpdatedAt,
      },
    ]);

    expect(
      screen.getByText(
        `Last updated at ${dayjs(textUpdatedAt).format('YYYY-MM-DD HH:mm:ss')}`
      )
    ).toBeVisible();
    expect(
      screen.getByText(
        `Last updated at ${dayjs(secretUpdatedAt).format('YYYY-MM-DD HH:mm:ss')}`
      )
    ).toBeVisible();

    await user.click(
      screen.getByRole('button', { name: 'Add Environment Variable' })
    );
    expect(screen.getAllByText(/^Last updated at /)).toHaveLength(2);
  });

  test('preserves updatedAt when switching variable type or overwriting via text import', async () => {
    const user = userEvent.setup();
    const updatedAt = '2026-12-22T12:00:00.000Z';
    const expectedText = `Last updated at ${dayjs(updatedAt).format('YYYY-MM-DD HH:mm:ss')}`;

    renderEnvironmentFields([
      {
        id: 'text',
        key: 'TOKEN',
        type: 'Text',
        value: 'old-text',
        updatedAt,
      },
    ]);

    await user.click(screen.getByRole('option', { name: 'Secret' }));
    expect(screen.getByText(expectedText)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Import Text' }));
    await user.type(
      screen.getByLabelText('Environment variables text'),
      'TOKEN=imported-value'
    );
    await user.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByText(expectedText)).toBeVisible();
  });
});
