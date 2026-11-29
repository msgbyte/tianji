import { parseLiveArgs, runLive } from './live.js';

const help = `Tianji development testing CLI

Usage: pnpm test:cli <command> [options]

  seed [all|application|website]  Create historical demo data (seed --help for options)
  server                        Keep a synthetic server online with HTTP heartbeats
  application                   Continuously report application users and events
  website                       Continuously report website users and events

Live commands:
  --url <url>              Required Tianji base URL (e.g. http://localhost:12345)
  --interval <seconds>     Time between ticks (server: 5, events: 1; minimum: 0.01)
  --duration <seconds>     Stop after this duration (default: 0, until Ctrl+C)
  --request-timeout <sec>  Timeout per HTTP request (default: 10)

Server options:
  --workspace-id <id>      Required existing workspace (Settings > Workspace)
  --name <name>            Stable server name (default: test-cli-server)
  --offline-after <sec>    Offline threshold after last heartbeat (default: interval × 10)

Event options:
  --application-id <id>    Required for application; use an existing or seeded ID
  --website-id <id>        Required for website; use an existing or seeded ID
  --users <num>            Simulated users, 1–1000 (default: 5), one user per tick

Live modes write through real HTTP ingestion routes. Use development resources.
Failures are counted and the next tick continues; exit code is 1 if any failed.
HTTP acceptance does not verify dashboard rendering or website batch persistence.
`;

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'seed') {
    const { runSeed } = await import('../seeds/index.js');
    await runSeed(args.slice(1));
    return;
  }
  if (!args.length || args[0] === '--help' || args[0] === '-h') {
    console.log(help);
    return;
  }
  let options;
  try {
    options = parseLiveArgs(args);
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

  const stop = new AbortController();
  const onStop = () => stop.abort();
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);
  console.log(
    `Starting ${options.mode} at ${options.url}; interval=${options.interval}s, duration=${options.duration || 'unlimited'}. Ctrl+C to stop.`
  );
  if (options.mode === 'server')
    console.log(
      `Server ${options.name} becomes offline ${options.offlineAfter}s after its last heartbeat.`
    );
  try {
    const stats = await runLive(options, stop.signal);
    console.log('Summary:', JSON.stringify(stats));
    if (stats.failed) process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', onStop);
    process.removeListener('SIGTERM', onStop);
  }
}

await main().catch(() => {
  console.error(
    'Testing CLI failed. Check the command options and target service.'
  );
  process.exitCode = 1;
});
