import axios, { type AxiosRequestConfig } from 'axios';
import { Worker } from 'worker_threads';
import { env } from '../env.js';
import {
  FORBIDDEN_AXIOS_CONFIG_KEYS,
  sanitizeAxiosRequestConfig,
} from '../ssrf.js';
import path from 'path';
import fs from 'fs';
import { nanoid } from 'nanoid';
import os from 'os';

// Function to create a temporary worker file
async function createTempWorkerFile(
  code: string,
  memoryLimitMB: number
): Promise<string> {
  const tempDir = os.tmpdir();
  const id = nanoid();
  const filePath = path.join(tempDir, `worker-${id}.js`);

  // The worker script that will use VM2 to execute the code
  const workerScript = `
    const { parentPort } = require('worker_threads');
    const { VM } = require('vm2');

    // Set up memory limit
    const memoryLimitBytes = ${memoryLimitMB} * 1024 * 1024;
    const forbiddenRequestKeys = ${JSON.stringify(FORBIDDEN_AXIOS_CONFIG_KEYS)};

    // Create a sandbox with console logging
    const logger = [];
    const pendingRequests = new Map();
    let nextRequestId = 1;

    const serializeForParent = (value) => {
      if (value === undefined || value === null || typeof value !== 'object') {
        return value;
      }

      return JSON.parse(JSON.stringify(value));
    };

    parentPort.on('message', (message) => {
      if (!message || message.type !== 'requestResult') {
        return;
      }

      const pending = pendingRequests.get(message.requestId);
      if (!pending) {
        return;
      }

      pendingRequests.delete(message.requestId);
      if (message.success) {
        pending.resolve(message.result);
      } else {
        pending.reject(new Error(message.error || 'Request failed'));
      }
    });

    (async () => {
      try {
        const vm = new VM({
          timeout: 5000, // 5 seconds timeout
          bufferAllocLimit: memoryLimitBytes,
          sandbox: {
            console: {
              log: (...args) => {
                logger.push(['log', Date.now(), ...args]);
              },
              warn: (...args) => {
                logger.push(['warn', Date.now(), ...args]);
              },
              error: (...args) => {
                logger.push(['error', Date.now(), ...args]);
              }
            },
            request: async (config) => {
              if (!config || typeof config !== 'object' || Array.isArray(config)) {
                throw new Error('Request config must be an object.');
              }

              for (const key of forbiddenRequestKeys) {
                if (config[key] !== undefined) {
                  throw new Error('Request option "' + key + '" is not allowed.');
                }
              }

              const requestId = nextRequestId++;
              const serializedConfig = serializeForParent(config);

              return new Promise((resolve, reject) => {
                pendingRequests.set(requestId, { resolve, reject });
                parentPort.postMessage({
                  type: 'request',
                  requestId,
                  config: serializedConfig
                });
              });
            }
          },
          compiler: 'javascript',
          eval: false,
          wasm: false
        });

        // Execute the code
        const start = Date.now();
        const result = await vm.run(${JSON.stringify(code)});
        const usage = Date.now() - start;

        // Send the result back to the parent
        parentPort.postMessage({
          type: 'result',
          success: true,
          result: serializeForParent(result),
          logger: serializeForParent(logger),
          usage
        });
      } catch (error) {
        // Send the error back to the parent
        parentPort.postMessage({
          type: 'result',
          success: false,
          error: error.message,
          logger
        });
      } finally {
        parentPort.close();
      }
    })();
  `;

  await fs.promises.writeFile(filePath, workerScript);
  return filePath;
}

// Function to run code in VM2 via worker threads
export async function runCodeInVM2(
  code: string,
  memoryLimitMB = env.sandbox.memoryLimit,
  executionTimeoutMs = 10000
): Promise<{ logger: any[][]; result: any; usage: number }> {
  const start = Date.now();

  // Create a temporary worker file
  const workerFilePath = await createTempWorkerFile(code, memoryLimitMB);

  return new Promise((resolve, reject) => {
    // Create a worker
    const worker = new Worker(workerFilePath);
    let settled = false;

    const cleanup = () => {
      fs.rmSync(workerFilePath, { force: true });
    };

    const finish = (callback: () => void) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      cleanup();
      callback();
    };

    // Set a timeout to kill the worker if it takes too long
    const timeout = setTimeout(() => {
      worker.terminate().catch(() => {});
      finish(() => reject(new Error('Execution timed out')));
    }, executionTimeoutMs);

    // Listen for messages from the worker
    worker.on('message', (message) => {
      if (message?.type === 'request') {
        const requestId = message.requestId;
        (async () => {
          try {
            const safeConfig = await sanitizeAxiosRequestConfig(
              message.config as AxiosRequestConfig
            );
            const result = await axios.request(safeConfig);
            if (!settled) {
              worker.postMessage({
                type: 'requestResult',
                requestId,
                success: true,
                result: {
                  headers: { ...result.headers },
                  data: result.data,
                  status: result.status,
                },
              });
            }
          } catch (error) {
            if (!settled) {
              worker.postMessage({
                type: 'requestResult',
                requestId,
                success: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        })();
        return;
      }

      if (message.success) {
        finish(() => {
          resolve({
            logger: message.logger || [],
            result: message.result,
            usage: message.usage || Date.now() - start,
          });
        });
      } else {
        const error = new Error(message.error || 'Unknown error');
        // error.logger = message.logger || [];
        finish(() => reject(error));
      }
    });

    // Handle worker errors
    worker.on('error', (error) => {
      finish(() => reject(error));
    });

    // Handle worker exit
    worker.on('exit', (code) => {
      if (settled) {
        return;
      }

      if (code !== 0) {
        finish(() =>
          reject(new Error(`Worker stopped with exit code ${code}`))
        );
      } else {
        finish(() =>
          reject(new Error('Worker stopped before sending a result'))
        );
      }
    });
  });
}
