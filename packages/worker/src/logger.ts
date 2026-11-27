import * as winston from 'winston';
import { format, transports } from 'winston';
import * as fs from 'node:fs';
import * as path from 'node:path';
import 'winston-daily-rotate-file';
import {
  getHttpLogTransportOptions,
  type HttpLogTransportSettings,
} from '@binder/common/http-log-transport';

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

const fileTransports = [
  {
    name: 'worker',
    transport: new transports.DailyRotateFile({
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
    transport: new transports.DailyRotateFile({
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

for (const { name, transport } of fileTransports) {
  let errorReported = false;
  const onFileError = (error: Error): void => {
    transport.silent = true;
    if (errorReported) return;
    errorReported = true;
    process.stderr.write(
      `${new Date().toISOString()} | error | [worker logging] ${name} file transport failed: ${error.message}\n`,
    );
    if (!consoleTransport) {
      consoleTransport = new transports.Console({ level: logLevel, format: logFormat });
      logger.add(consoleTransport);
    }
  };
  transport.on('error', onFileError);
  transport.logStream.on('error', onFileError);
}

let httpTransport: winston.transport | undefined;

/** Applies the shared HTTP log sink settings loaded from the configuration database. */
export function configureHttpLogTransport(settings: HttpLogTransportSettings): void {
  const options = getHttpLogTransportOptions(settings);
  const nextTransport = options
    ? new transports.Http({
        ...options,
        level: logLevel,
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
