import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  loadWorkerEnvironment,
  loadWorkerEnvironmentForExecution,
  resolveWorkerTestEnvironment,
  syncWorkerEnvironmentVariables,
  toSafeWorkerEnvironmentVariable,
  workerEnvironmentVariablesInputSchema,
} from './environment.js';

const prismaMocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock('../_client.js', () => ({
  prisma: {
    functionWorkerEnvironmentVariable: {
      findMany: prismaMocks.findMany,
    },
  },
}));

const tx = {
  functionWorkerEnvironmentVariable: {
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  prismaMocks.findMany.mockResolvedValue([]);
  tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([]);
  tx.functionWorkerEnvironmentVariable.create.mockResolvedValue({});
  tx.functionWorkerEnvironmentVariable.update.mockResolvedValue({});
  tx.functionWorkerEnvironmentVariable.deleteMany.mockResolvedValue({ count: 0 });
});

describe('worker environment runtime resolution', () => {
  test('loads Text and Secret values as a plain runtime map', async () => {
    prismaMocks.findMany.mockResolvedValue([
      { key: 'API_URL', value: 'https://example.com' },
      { key: 'TOKEN', value: 'runtime-secret' },
    ]);

    await expect(loadWorkerEnvironment('worker-a')).resolves.toEqual({
      API_URL: 'https://example.com',
      TOKEN: 'runtime-secret',
    });
    expect(prismaMocks.findMany).toHaveBeenCalledWith({
      where: { workerId: 'worker-a' },
      select: { key: true, value: true },
    });
  });

  test('separates non-empty Secret values for execution log redaction', async () => {
    prismaMocks.findMany.mockResolvedValue([
      { key: 'API_URL', type: 'Text', value: 'https://example.com' },
      { key: 'TOKEN', type: 'Secret', value: 'runtime-secret' },
      { key: 'EMPTY_TOKEN', type: 'Secret', value: '' },
    ]);

    await expect(
      loadWorkerEnvironmentForExecution('worker-a')
    ).resolves.toEqual({
      environment: {
        API_URL: 'https://example.com',
        TOKEN: 'runtime-secret',
        EMPTY_TOKEN: '',
      },
      secretValues: ['runtime-secret'],
    });
  });

  test('loads only saved Text variables for a test without draft inputs', async () => {
    prismaMocks.findMany.mockResolvedValue([
      { key: 'LABEL', value: 'visible' },
    ]);
    await expect(resolveWorkerTestEnvironment('worker-a')).resolves.toEqual({
      environment: { LABEL: 'visible' },
      secretValues: [],
    });
    expect(prismaMocks.findMany).toHaveBeenCalledWith({
      where: { workerId: 'worker-a', type: 'Text' },
      select: { key: true, value: true },
    });
  });

  test('omits a saved Secret even when a draft renames it', async () => {
    prismaMocks.findMany.mockResolvedValue([
      {
        id: 'env_secret',
        key: 'TOKEN',
        type: 'Secret',
        value: 'saved-secret',
      },
    ]);

    await expect(
      resolveWorkerTestEnvironment('worker-a', [
        { id: 'env_secret', key: 'RENAMED_TOKEN', type: 'Secret' },
        { key: 'LABEL', type: 'Text', value: 'draft' },
      ])
    ).resolves.toEqual({ environment: { LABEL: 'draft' }, secretValues: [] });
    expect(prismaMocks.findMany).toHaveBeenCalledWith({
      where: { workerId: 'worker-a' },
      select: { id: true, type: true },
    });
  });

  test('resolves draft Secret replacements for execution log redaction', async () => {
    prismaMocks.findMany.mockResolvedValue([
      {
        id: 'env_secret',
        key: 'TOKEN',
        type: 'Secret',
        value: 'saved-secret',
      },
    ]);

    await expect(
      resolveWorkerTestEnvironment('worker-a', [
        {
          id: 'env_secret',
          key: 'TOKEN',
          type: 'Secret',
          value: 'draft-secret',
        },
      ])
    ).resolves.toEqual({
      environment: { TOKEN: 'draft-secret' },
      secretValues: ['draft-secret'],
    });
  });

  test('rejects a new Secret draft without a value', async () => {
    await expect(
      resolveWorkerTestEnvironment(undefined, [
        { key: 'TOKEN', type: 'Secret' },
      ])
    ).rejects.toThrow('A value is required for a new Secret');
  });
});

describe('worker environment variable contract', () => {
  test('returns a Text value and updatedAt timestamp', () => {
    const updatedAt = new Date('2026-12-20T08:30:00.000Z');

    expect(
      toSafeWorkerEnvironmentVariable({
        id: 'env_text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
        updatedAt,
      })
    ).toEqual({
      id: 'env_text',
      key: 'API_URL',
      type: 'Text',
      value: 'https://example.com',
      updatedAt,
    });
  });

  test('omits a Secret value from the response object while returning updatedAt', () => {
    const updatedAt = new Date('2026-12-21T09:15:00.000Z');
    const result = toSafeWorkerEnvironmentVariable({
      id: 'env_secret',
      key: 'API_TOKEN',
      type: 'Secret',
      value: 'do-not-return',
      updatedAt,
    });

    expect(result).toEqual({
      id: 'env_secret',
      key: 'API_TOKEN',
      type: 'Secret',
      hasValue: true,
      updatedAt,
    });
    expect(JSON.stringify(result)).not.toContain('do-not-return');
    expect(result).not.toHaveProperty('value');
  });

  test('reports an empty stored Secret as having a value', () => {
    const updatedAt = new Date('2026-12-22T10:00:00.000Z');

    expect(
      toSafeWorkerEnvironmentVariable({
        id: 'env_empty_secret',
        key: 'EMPTY_TOKEN',
        type: 'Secret',
        value: '',
        updatedAt,
      })
    ).toEqual({
      id: 'env_empty_secret',
      key: 'EMPTY_TOKEN',
      type: 'Secret',
      hasValue: true,
      updatedAt,
    });
  });

  test.each(['1TOKEN', 'API-TOKEN', 'API TOKEN'])('rejects invalid key %s', (key) => {
    expect(() =>
      workerEnvironmentVariablesInputSchema.parse([
        { key, type: 'Text', value: 'value' },
      ])
    ).toThrow();
  });

  test('rejects duplicate keys', () => {
    expect(() =>
      workerEnvironmentVariablesInputSchema.parse([
        { key: 'API_URL', type: 'Text', value: 'one' },
        { key: 'API_URL', type: 'Secret', value: 'two' },
      ])
    ).toThrow('Environment variable keys must be unique');
  });

  test('rejects duplicate submitted ids', () => {
    const duplicateId = 'tz4a98xxat96iws9zmbrgj3a';

    expect(() =>
      workerEnvironmentVariablesInputSchema.parse([
        {
          id: duplicateId,
          key: 'FIRST_KEY',
          type: 'Text',
          value: 'one',
        },
        {
          id: duplicateId,
          key: 'SECOND_KEY',
          type: 'Text',
          value: 'two',
        },
      ])
    ).toThrow('Environment variable IDs must be unique');
  });
});

describe('syncWorkerEnvironmentVariables', () => {
  test('skips updating an unchanged Secret so its value and updatedAt are preserved', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_secret', workerId: 'worker-a', key: 'TOKEN', type: 'Secret', value: 'old' },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      { id: 'env_secret', key: 'TOKEN', type: 'Secret' },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).not.toHaveBeenCalled();
  });

  test('skips updating an unchanged Text variable so its updatedAt is preserved', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      {
        id: 'env_text',
        workerId: 'worker-a',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
      },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      {
        id: 'env_text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
      },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).not.toHaveBeenCalled();
  });

  test('updates a Text variable when its value changes', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      {
        id: 'env_text',
        workerId: 'worker-a',
        key: 'API_URL',
        type: 'Text',
        value: 'https://old.example.com',
      },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      {
        id: 'env_text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://new.example.com',
      },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).toHaveBeenCalledWith({
      where: { id: 'env_text', workerId: 'worker-a' },
      data: {
        key: 'API_URL',
        type: 'Text',
        value: 'https://new.example.com',
      },
    });
  });

  test('preserves an existing Secret value when renaming with value omitted', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_secret', workerId: 'worker-a', key: 'TOKEN', type: 'Secret', value: 'old' },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      { id: 'env_secret', key: 'RENAMED_TOKEN', type: 'Secret' },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).toHaveBeenLastCalledWith({
      where: { id: 'env_secret', workerId: 'worker-a' },
      data: { key: 'RENAMED_TOKEN', type: 'Secret' },
    });
  });

  test('replaces an existing Secret without returning it', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_secret', workerId: 'worker-a', key: 'TOKEN', type: 'Secret', value: 'old' },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      { id: 'env_secret', key: 'TOKEN', type: 'Secret', value: 'new' },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).toHaveBeenCalledWith({
      where: { id: 'env_secret', workerId: 'worker-a' },
      data: { key: 'TOKEN', type: 'Secret', value: 'new' },
    });
  });

  test('still updates when an existing Secret is explicitly resubmitted with the same value', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_secret', workerId: 'worker-a', key: 'TOKEN', type: 'Secret', value: 'same' },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      { id: 'env_secret', key: 'TOKEN', type: 'Secret', value: 'same' },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.update).toHaveBeenCalledWith({
      where: { id: 'env_secret', workerId: 'worker-a' },
      data: { key: 'TOKEN', type: 'Secret', value: 'same' },
    });
  });

  test('rejects a new Secret without a value', async () => {
    await expect(
      syncWorkerEnvironmentVariables(tx, 'worker-a', [
        { key: 'TOKEN', type: 'Secret' },
      ])
    ).rejects.toThrow('A value is required for a new Secret');
  });

  test('rejects a type change without a replacement value', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_text', workerId: 'worker-a', key: 'TOKEN', type: 'Text', value: 'old' },
    ]);

    await expect(
      syncWorkerEnvironmentVariables(tx, 'worker-a', [
        { id: 'env_text', key: 'TOKEN', type: 'Secret' },
      ])
    ).rejects.toThrow('A value is required when changing variable type');
  });

  test('rejects an id that does not belong to the worker', async () => {
    await expect(
      syncWorkerEnvironmentVariables(tx, 'worker-a', [
        { id: 'env_other', key: 'TOKEN', type: 'Text', value: 'value' },
      ])
    ).rejects.toThrow('Environment variable not found');
  });

  test('rejects duplicate submitted ids before writing', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      {
        id: 'env_text',
        key: 'FIRST_KEY',
        type: 'Text',
        value: 'old',
      },
    ]);

    await expect(
      syncWorkerEnvironmentVariables(tx, 'worker-a', [
        {
          id: 'env_text',
          key: 'FIRST_KEY',
          type: 'Text',
          value: 'one',
        },
        {
          id: 'env_text',
          key: 'SECOND_KEY',
          type: 'Text',
          value: 'two',
        },
      ])
    ).rejects.toThrow('Environment variable IDs must be unique');
    expect(tx.functionWorkerEnvironmentVariable.update).not.toHaveBeenCalled();
  });

  test('deletes stored rows omitted from the submitted collection', async () => {
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue([
      { id: 'env_omit', workerId: 'worker-a', key: 'TOKEN', type: 'Text', value: 'old' },
    ]);

    await syncWorkerEnvironmentVariables(tx, 'worker-a', []);

    expect(tx.functionWorkerEnvironmentVariable.deleteMany).toHaveBeenCalledWith({
      where: { workerId: 'worker-a', id: { in: ['env_omit'] } },
    });
  });

  test('creates submitted variables without ids', async () => {
    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      { key: 'API_URL', type: 'Text', value: 'https://example.com' },
    ]);

    expect(tx.functionWorkerEnvironmentVariable.create).toHaveBeenCalledWith({
      data: {
        workerId: 'worker-a',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
      },
    });
  });

  test('stages changed keys before applying a two-row swap', async () => {
    const existingRows = [
      {
        id: 'env_first',
        key: 'FIRST_KEY',
        type: 'Text' as const,
        value: 'one',
      },
      {
        id: 'env_second',
        key: 'SECOND_KEY',
        type: 'Text' as const,
        value: 'two',
      },
    ];
    const keysById = new Map(
      existingRows.map((row) => [row.id, row.key] as const)
    );
    tx.functionWorkerEnvironmentVariable.findMany.mockResolvedValue(
      existingRows
    );
    tx.functionWorkerEnvironmentVariable.update.mockImplementation(
      async ({ where, data }) => {
        const conflictingRow = [...keysById.entries()].find(
          ([id, key]) => id !== where.id && key === data.key
        );
        if (conflictingRow) {
          throw new Error('Unique constraint failed on workerId and key');
        }

        keysById.set(where.id, data.key);
        return {};
      }
    );

    await syncWorkerEnvironmentVariables(tx, 'worker-a', [
      {
        id: 'env_first',
        key: 'SECOND_KEY',
        type: 'Text',
        value: 'one',
      },
      {
        id: 'env_second',
        key: 'FIRST_KEY',
        type: 'Text',
        value: 'two',
      },
    ]);

    expect(Object.fromEntries(keysById)).toEqual({
      env_first: 'SECOND_KEY',
      env_second: 'FIRST_KEY',
    });
    const updateKeys =
      tx.functionWorkerEnvironmentVariable.update.mock.calls.map(
        ([{ data }]) => data.key
      );
    expect(updateKeys.slice(0, 2)).not.toContain('FIRST_KEY');
    expect(updateKeys.slice(0, 2)).not.toContain('SECOND_KEY');
    expect(updateKeys.slice(-2)).toEqual(['SECOND_KEY', 'FIRST_KEY']);
  });
});
