import 'dotenv/config';
import { logger } from './logger.js';
import {
  config,
  loadRuntimeConfiguration,
  startRuntimeConfigurationReload,
  stopRuntimeConfigurationReload,
} from './config.js';
import { sequelize } from './database.js';
import { requestShutdown, startPipelineWorker } from './pipeline-worker.js';
import { maintenanceScheduler } from './maintenance.js';
import { startWorkerHeartbeat, stopWorkerHeartbeat } from './worker-heartbeat.js';
import { startWorkerHealthServer, stopWorkerHealthServer } from './health-server.js';

/**
 * Authenticates dependencies, starts worker services, and runs the processing loop.
 *
 * @returns {Promise<void>} - Resolves when the operation completes.
 */
async function main(): Promise<void> {
  const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65_535) {
    throw new Error('WORKER_HEALTH_PORT must be an integer between 1 and 65535');
  }
  await startWorkerHealthServer(healthPort);
  await sequelize.authenticate();
  await loadRuntimeConfiguration();
  await startWorkerHeartbeat();
  await maintenanceScheduler.start();
  logger.info('Pipeline worker runtime configuration loaded', {
    storageRoot: config.storageRoot,
    ocrLanguages: config.ocrLanguages,
    ocrJobs: config.ocrJobs,
    ocrRotatePages: config.ocrRotatePages,
    ocrDeskew: config.ocrDeskew,
    pollIntervalMs: config.pollIntervalMs,
    lockTimeoutMs: config.lockTimeoutMs,
    reconcileIntervalMs: config.reconcileIntervalMs,
    maxUploadBytes: config.maxUploadBytes,
    inbox: config.inbox,
    embeddingsEnabled: config.embeddings.enabled,
    pdfaEnabled: config.pdfa.enabled,
    malwareScan: {
      required: config.malwareScan.required,
      command: config.malwareScan.command,
      timeoutMs: config.malwareScan.timeoutMs,
    },
  });
  startRuntimeConfigurationReload();
  await startPipelineWorker();
}

/**
 * Stops background work in order and closes the database after the active job finishes.
 *
 * @param {string} signal - Operating-system signal requesting worker shutdown.
 * @returns {Promise<void>} - Resolves when the operation completes.
 */
async function shutdown(signal: string): Promise<void> {
  requestShutdown();
  logger.info('Pipeline worker stopping', { signal });
  stopRuntimeConfigurationReload();
  await stopWorkerHealthServer().catch(() => undefined);
  await stopWorkerHeartbeat();
  await maintenanceScheduler.stop();
  await sequelize.close();
  process.exit(0);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
void main().catch((error) => {
  logger.error('Pipeline worker stopped unexpectedly', { error });
  stopRuntimeConfigurationReload();
  void stopWorkerHealthServer()
    .catch(() => undefined)
    .then(() => stopWorkerHeartbeat())
    .finally(() => maintenanceScheduler.stop())
    .finally(() => {
      void sequelize.close().finally(() => process.exit(1));
    });
});
