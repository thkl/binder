import * as winston from 'winston';
import { format, transports } from 'winston';
import * as fs from 'node:fs';
import * as path from 'node:path';
import 'winston-daily-rotate-file';
import { getHttpLogTransportOptions } from '@binder/common/http-log-transport';
import { secrets } from '@binder/common/secrets';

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

const logTransports: winston.transport[] = [
  new transports.DailyRotateFile({
    filename: path.join(logDirectory, 'worker-%DATE%.log'),
    datePattern: 'YYYY-MM-DD',
    zippedArchive: true,
    maxSize,
    maxFiles,
    format: logFormat,
  }),
  new transports.DailyRotateFile({
    level: 'error',
    filename: path.join(logDirectory, 'worker-error-%DATE%.log'),
    datePattern: 'YYYY-MM-DD',
    zippedArchive: true,
    maxSize,
    maxFiles,
    format: logFormat,
  }),
];

const httpOptions = getHttpLogTransportOptions({
  url: process.env.LOG_HTTP_URL,
  authType: process.env.LOG_HTTP_AUTH_TYPE,
  token: secrets.get('LOG_HTTP_TOKEN'),
  username: process.env.LOG_HTTP_USERNAME,
  password: secrets.get('LOG_HTTP_PASSWORD'),
});
if (httpOptions) {
  logTransports.push(
    new transports.Http({
      ...httpOptions,
      level: logLevel,
      format: format.combine(
        format.errors({ stack: true }),
        format.splat(),
        format((info) => ({ ...info, service: 'worker' }))(),
        format.timestamp(),
        format.json(),
      ),
    }),
  );
}

if (useConsole) {
  logTransports.push(new transports.Console({ level: logLevel, format: logFormat }));
}

export const logger = winston.createLogger({
  level: logLevel,
  transports: logTransports,
});
