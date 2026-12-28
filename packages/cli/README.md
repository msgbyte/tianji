# Tianji CLI

Command-line tool for developing Tianji Workers locally.

## Installation

### From Source (Development)

```bash
# In the Tianji monorepo root
pnpm install
cd packages/cli
pnpm build

# Link globally for development
pnpm link --global
```

### From NPM (When Published)

```bash
npm install -g tianji-cli
# or
pnpm add -g tianji-cli
```

## Usage

### Login to Tianji

Sign in before pulling saved worker code. You can initialize and build projects offline once dependencies are installed.

```bash
tianji login
```

You will be prompted for:
- **Server URL**: Your Tianji server URL (e.g., `https://tianji.example.com`)
- **Workspace ID**: Your workspace ID (found in Tianji dashboard)
- **API Key**: Your API key (generate from Tianji settings)

The credentials are saved to `~/.config/tianji/config.json`.

### Create a New Worker Project

```bash
# Create in a new directory
tianji worker init my-worker

# Or initialize in current directory
mkdir my-worker && cd my-worker
tianji worker init
```

This creates a new project with:
- `src/index.ts`: Worker handler function
- `vite.config.ts`: Build configuration
- `package.json`: Dependencies
- `.tianjirc`: Project configuration

### Build and Run Your Worker

Edit `src/index.ts`, then run these commands in the project directory.

```bash
npm install
npm run build
```

Sign in to Tianji and open the Worker editor. Create a worker or select an existing one, then paste the contents of `dist/index.js`. Use the web interface to save, test, and run the worker. Existing cron schedules continue to run automatically.

## Project Structure

```
my-worker/
├── src/
│   └── index.ts          # Worker entry point
├── dist/                 # Built output (generated)
├── package.json          # Project dependencies
├── vite.config.ts        # Vite build configuration
├── tsconfig.json         # TypeScript configuration
├── .tianjirc             # Tianji project config
└── README.md             # Project documentation
```

## Worker API

Export a Module Worker. The handler parameters are inferred from the Tianji
worker types:

```typescript
export default {
  async fetch(payload, context) {
    return { payload, trigger: context.type };
  },
} satisfies TianjiWorker;
```

Legacy `function fetch(payload, context) {}` workers remain supported.

For a scheduled worker, check the trigger before performing the scheduled task.

```typescript
export default {
  async fetch(payload, context) {
    if (context.type !== 'cron') {
      return { error: 'This worker only runs on schedule' };
    }
    console.log('Cron job executed at:', new Date().toISOString());
    return { success: true };
  },
} satisfies TianjiWorker;
```

Your worker callback receives two parameters:

### `payload`

For an active, public Worker, send a request to `/api/worker/<workspace-id>/<worker-id>` without a Tianji API key. Query parameters and JSON body fields become the payload. Body fields take precedence.

### `context`

The context identifies the trigger and provides environment variables.

```typescript
interface RequestContext {
  type: 'http' | 'cron' | 'manual' | 'test';
  request?: {
    method: string;
    url: string;
    headers: Record<string, string>;
  };
  env: Record<string, string>;
}
```

## Configuration Files

### `.tianjirc`

Project-level configuration stored in your worker project:

```json
{
  "name": "my-worker",
  "workerId": "clxxx..."
}
```

### `~/.config/tianji/config.json`

Global configuration for CLI authentication:

```json
{
  "serverUrl": "https://tianji.example.com",
  "workspaceId": "clxxx...",
  "apiKey": "your-api-key"
}
```

## Commands

### `tianji login`

Login to Tianji and save credentials.

### `tianji worker init [project-name]`

Create a new Tianji Worker project.

**Options:**
- `project-name`: Optional. Name of the project directory to create.

### `tianji worker pull [worker-id]`

Download saved code into `src/index.ts`. Use an empty directory or an existing worker project. The CLI saves the ID in `.tianjirc` so you can omit it on subsequent pulls. Pass `--overwrite` only if you want to replace the existing local source.

## Troubleshooting

### "Not logged in" Error

Run `tianji login` to authenticate.

### "Build failed" Error

Ensure all dependencies are installed:
```bash
npm install
```

Check that `src/index.ts` exports a default object with a `fetch` method.

## Learn More

- [Tianji Documentation](https://tianji.dev/docs)
- [Worker Documentation](https://tianji.dev/docs/dev)

## License

MIT
