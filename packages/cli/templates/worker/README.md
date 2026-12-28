# Tianji Worker

This is a Tianji Worker project created by the Tianji CLI.

## Getting Started

1. Install dependencies:
```bash
npm install
```

2. Build the worker:
```bash
npm run build
```

3. Sign in to Tianji, open the Worker editor, and paste the contents of `dist/index.js`. Save, test, and run the worker in the web interface.

## Development

The worker code is located in `src/index.ts`. You can modify it to suit your needs.

The main handler function receives two parameters:
- `payload`: Input supplied to the worker
- `context`: Trigger type, environment variables and, for HTTP calls, the request method, URL and filtered headers

Workers are private by default. To receive external requests, turn off **Private Worker** in the dashboard, keep the Worker active, and save. Anyone with the URL can then invoke the saved code.

## Configuration

The `.tianjirc` file contains the project configuration:
- `name`: The worker name
- `workerId`: Optional ID used by `tianji worker pull`

## Learn More

Visit [Tianji Documentation](https://tianji.dev/docs) to learn more about workers.
