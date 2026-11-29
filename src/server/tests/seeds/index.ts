import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Prisma, PrismaClient } from '@prisma/client';
import { parseSeedArgs, seedDemo } from './demo.js';

const help = `Seed historical demo data into an existing Tianji workspace.

Usage: pnpm seed [all|application|website] --workspace-id <id> [options]

  --workspace-id <id>  Required existing workspace (from Settings > Workspace)
  --website-id <id>    Append to this existing website (website target only)
  --count <num>        Users/sessions per resource, 1–5000 (default: 200)
  --days <num>         History window in days, 1–365 (default: 1, last 24 hours)
  --dry-run           Print the plan without connecting to a database
  -h, --help          Show this help

By default, each run creates new Demo resources. Use --website-id to append.
Existing data is preserved. The selected website must belong to the workspace.
Uses DATABASE_URL from the environment or src/server/.env. Use a development database.
All inserts and the audit log commit together; a failure rolls back the run.
`;

export async function runSeed(args: string[]) {
  let options: ReturnType<typeof parseSeedArgs>;
  try {
    options = parseSeedArgs(args);
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Invalid arguments.'
    );
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(help);
    return;
  }
  console.log(
    JSON.stringify(
      {
        dryRun: options.dryRun,
        workspaceId: options.workspaceId,
        websiteId: options.websiteId,
        resources:
          options.target === 'all'
            ? ['application', 'website']
            : [options.target],
        usersPerResource: options.count,
        days: options.days,
      },
      null,
      2
    )
  );
  if (options.dryRun) return;

  config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
  if (!process.env.DATABASE_URL) {
    console.error(
      'DATABASE_URL is required. Configure src/server/.env or the environment.'
    );
    process.exitCode = 1;
    return;
  }
  const prisma = new PrismaClient();
  try {
    const result = await seedDemo(prisma, options);
    console.log('Demo data created:', JSON.stringify(result, null, 2));
    if (result.applicationId)
      console.log(`Application: /application/${result.applicationId}`);
    if (result.websiteId) console.log(`Website: /website/${result.websiteId}`);
  } catch (error) {
    // Prisma messages can contain connection credentials; expose only the error code.
    const code =
      error instanceof Prisma.PrismaClientKnownRequestError
        ? error.code
        : undefined;
    console.error(
      code === 'P2025'
        ? 'Workspace or active website not found in this workspace. No demo data was created.'
        : `Seeding failed${code ? ` (${code})` : ''}. The transaction was rolled back. Check DATABASE_URL, migrations, and database availability.`
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await runSeed(process.argv.slice(2));
}
