import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localMigrationsDir = path.join(__dirname, 'migrations');
const cwdMigrationsDir = path.resolve(process.cwd(), 'clickhouse/migrations');

export const MIGRATIONS_DIR = fs.existsSync(localMigrationsDir)
  ? localMigrationsDir
  : cwdMigrationsDir;
export const MIGRATIONS_TABLE = '_clickhouse_migrations';
