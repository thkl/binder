import * as winston from 'winston';
import { format, transports } from 'winston';
import * as fs from 'node:fs';
import * as path from 'node:path';
import 'winston-daily-rotate-file';
import {
  getHttpLogTransportOptions,
  type HttpLogTransportSettings,
} from '@binder/common/http-log-transport';

const FILE_TRANSPORT_RETRY_MS = 30_000;

type RotatingFileTransport = winston.transport & { logStream: NodeJS.WritableStream };

function monitorFileTransport(
  logger: winston.Logger,
  name: string,
  createTransport: () => RotatingFileTransport,
  initialTransport: RotatingFileTransport,
  onFailure: () => void,
): void {
  let activeTransport = initialTransport;
  let recoveryTransport: RotatingFileTransport | undefined;
  let retryTimer: NodeJS.Timeout | undefined;

  const scheduleRetry = (): void => {
    if (retryTimer || recoveryTransport) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      try {
        const nextTransport = createTransport();
        recoveryTransport = nextTransport;
        monitor(nextTransport);
        logger.add(nextTransport);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `${new Date().toISOString()} | error | [worker logging] ${name} file transport retry failed: ${message}\n`,
        );
        onFailure();
        scheduleRetry();
      }
    }, FILE_TRANSPORT_RETRY_MS);
    retryTimer.unref();
  };

  const monitor = (transport: RotatingFileTransport): void => {
    let errorReported = false;
    const onFileError = (error: Error): void => {
      transport.silent = true;
      if (!errorReported) {
        errorReported = true;
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(
          `${new Date().toISOString()} | error | [worker logging] ${name} file transport failed: ${message}\n`,
        );
        onFailure();
      }

      if (transport === recoveryTransport) {
        recoveryTransport = undefined;
        logger.remove(transport);
      }
      if (transport === activeTransport || activeTransport.silent) scheduleRetry();
    };

    transport.on('error', onFileError);
    transport.logStream.on('error', onFileError);
    transport.logStream.on('open', () => {
      if (transport !== recoveryTransport) return;
      const previousTransport = activeTransport;
      activeTransport = transport;
      recoveryTransport = undefined;
      previousTransport.silent = true;
      logger.remove(previousTransport);
      process.stderr.write(
        `${new Date().toISOString()} | info | [worker logging] ${name} file transport recovered\n`,
      );
    });
  };

  monitor(initialTransport);
}

const logDirectory = path.resolve(process.cwd(), process.env.LOG_DIR ?? 'logs');
const logLevel = process.env.LOG_LEVEL ?? 'info';
const maxSize = process.env.LOG_FILE_MAX_SIZE ?? '20m';
const maxFiles = process.env.LOG_FILE_MAX_FILES ?? '14d';
const useConsole = process.env.LOG_CONSOLE !== 'false';
const logFormat =
  process.env.LOG_JSON === 'true'
    ? format.combine(format.errors({ stack: true }), format.timestamp(), format.json())
    : format.combine(
        format.errors({ stack: true }),
        format.timestamp(),
        format.printf((info) => {
          const metadata = Object.fromEntries(
            Object.entries(info).filter(
              ([key]) => !['level', 'message', 'timestamp'].includes(key),
            ),
          );
          const suffix = Object.keys(metadata).length ? ` ${JSON.stringify(metadata)}` : '';
          return `${info.timestamp} | ${info.level} | ${info.message}${suffix}`;
        }),
      );

fs.mkdirSync(logDirectory, { recursive: true });

const fileTransportDefinitions = [
  {
    name: 'worker',
    create: () =>
      new transports.DailyRotateFile({
        filename: path.join(logDirectory, 'worker-%DATE%.log'),
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize,
        maxFiles,
        format: logFormat,
      }),
  },
  {
    name: 'worker-error',
    create: () =>
      new transports.DailyRotateFile({
        level: 'error',
        filename: path.join(logDirectory, 'worker-error-%DATE%.log'),
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize,
        maxFiles,
        format: logFormat,
      }),
  },
];
const fileTransports = fileTransportDefinitions.map(({ name, create }) => ({
  name,
  create,
  transport: create(),
}));
const logTransports: winston.transport[] = fileTransports.map(({ transport }) => transport);
let consoleTransport: winston.transport | undefined;

if (useConsole) {
  consoleTransport = new transports.Console({ level: logLevel, format: logFormat });
  logTransports.push(consoleTransport);
}

export const logger = winston.createLogger({
  level: logLevel,
  transports: logTransports,
});

for (const { name, create, transport } of fileTransports) {
  monitorFileTransport(logger, name, create, transport, () => {
    if (!consoleTransport) {
      consoleTransport = new transports.Console({ level: logLevel, format: logFormat });
      logger.add(consoleTransport);
    }
  });
}

let httpTransport: winston.transport | undefined;

/** Applies the shared HTTP log sink settings loaded from the configuration database. */
export function configureHttpLogTransport(settings: HttpLogTransportSettings): void {
  const options = getHttpLogTransportOptions(settings);
  const nextTransport = options
    ? new transports.Http({
        ...options,
        // Forward every Winston level even when local console/file output is filtered.
        level: 'silly',
        format: format.combine(
          format.errors({ stack: true }),
          format.splat(),
          format((info) => ({ ...info, service: 'worker' }))(),
          format.timestamp(),
          format.json(),
        ),
      })
    : undefined;

  if (httpTransport) {
    logger.remove(httpTransport);
    httpTransport.close?.();
  }
  if (nextTransport) logger.add(nextTransport);
  httpTransport = nextTransport;
}
