import { createServer, type Server } from 'node:http';

let server: Server | undefined;
let workerReady = false;

export async function startWorkerHealthServer(port: number): Promise<void> {
  if (server) return;

  const healthServer = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/healthz') {
      response.writeHead(404).end();
      return;
    }

    const status = workerReady ? 200 : 503;
    response.writeHead(status, {
      'cache-control': 'no-store',
      'content-type': 'application/json',
    });
    response.end(JSON.stringify({ status: workerReady ? 'ok' : 'starting', service: 'worker' }));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    healthServer.once('error', onError);
    healthServer.listen(port, '127.0.0.1', () => {
      healthServer.off('error', onError);
      server = healthServer;
      resolve();
    });
  });
}

export function markWorkerHealthReady(): void {
  workerReady = true;
}

export async function stopWorkerHealthServer(): Promise<void> {
  workerReady = false;
  const activeServer = server;
  server = undefined;
  if (!activeServer) return;

  await new Promise<void>((resolve, reject) => {
    activeServer.close((error) => (error ? reject(error) : resolve()));
  });
}
