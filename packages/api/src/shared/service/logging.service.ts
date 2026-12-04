import { ConfigService } from '@nestjs/config';
import { Injectable, LoggerService } from '@nestjs/common';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import 'winston-daily-rotate-file';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BinderConfig, ConfigKeys } from '../config/config.keys';
import { getHttpLogTransportOptions } from '@binder/common/http-log-transport';
import { ApplicationSetting } from '../../features/settings/models/settings.model';
import { EncryptionService } from '../util/encryption.service';

export interface LogFileDescriptor {
  name: string;
  source: 'application' | 'worker';
  isError: boolean;
  compressed: boolean;
  sizeBytes: number;
  modifiedAt: Date;
  path: string;
}

const LOG_FILE_PATTERN = /^(application|worker)(-error)?-\d{4}-\d{2}-\d{2}\.log(?:\.gz)?$/;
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
          `${new Date().toISOString()} | error | [api logging] ${name} file transport retry failed: ${message}\n`,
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
          `${new Date().toISOString()} | error | [api logging] ${name} file transport failed: ${message}\n`,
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
        `${new Date().toISOString()} | info | [api logging] ${name} file transport recovered\n`,
      );
    });
  };

  monitor(initialTransport);
}

@Injectable()
export class LoggingService {
  private loggerInstance?: winston.Logger;
  private httpTransport?: winston.transport;

  constructor(
    private readonly config: ConfigService<BinderConfig>,
    private readonly encryption: EncryptionService,
  ) {}

  initializeLogging(): LoggerService {
    const logDir = this.getLogDirectory();
    const logLevel = this.config.get<string>(ConfigKeys.LOG_LEVEL) ?? 'info';
    const maxSize = this.config.get<string>(ConfigKeys.LOG_FILE_MAX_SIZE) ?? '20m';
    const maxFiles = this.config.get<string>(ConfigKeys.LOG_FILE_MAX_FILES) ?? '14d';
    const useConsole = this.config.get<string>(ConfigKeys.LOG_CONSOLE) !== 'false';
    const useJson = this.config.get<string>(ConfigKeys.LOG_JSON) === 'true';

    fs.mkdirSync(logDir, { recursive: true });

    const textFormat = winston.format.combine(
      winston.format.timestamp(),
      winston.format.splat(),
      winston.format.printf((info) => {
        const context = typeof info.context === 'string' ? info.context : 'Nest';
        return `${info.timestamp} | ${info.level} | [${context}]: ${info.message}`;
      }),
    );
    const logFormat = useJson
      ? winston.format.combine(winston.format.timestamp(), winston.format.json())
      : textFormat;

    const fileTransportDefinitions = [
      {
        name: 'application',
        create: () =>
          new winston.transports.DailyRotateFile({
            filename: path.join(logDir, 'application-%DATE%.log'),
            datePattern: 'YYYY-MM-DD',
            zippedArchive: true,
            maxSize,
            maxFiles,
            format: logFormat,
          }),
      },
      {
        name: 'application-error',
        create: () =>
          new winston.transports.DailyRotateFile({
            level: 'error',
            filename: path.join(logDir, 'application-error-%DATE%.log'),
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
    const transports: winston.transport[] = fileTransports.map(({ transport }) => transport);
    let consoleTransport: winston.transport | undefined;

    if (useConsole) {
      consoleTransport = new winston.transports.Console({
        level: logLevel,
        format: logFormat,
      });
      transports.push(consoleTransport);
    }

    const loggerInstance = winston.createLogger({
      level: logLevel,
      transports,
    });
    for (const { name, create, transport } of fileTransports) {
      monitorFileTransport(loggerInstance, name, create, transport, () => {
        if (!consoleTransport) {
          consoleTransport = new winston.transports.Console({
            level: logLevel,
            format: logFormat,
          });
          loggerInstance.add(consoleTransport);
        }
      });
    }
    this.loggerInstance = loggerInstance;
    return WinstonModule.createLogger({ instance: loggerInstance });
  }

  /** Loads the shared HTTP log sink settings from the configuration database. */
  async refreshHttpTransport(): Promise<void> {
    if (!this.loggerInstance) return;

    const keys = [
      'logging.http.enabled',
      'logging.http.url',
      'logging.http.authType',
      'logging.http.token',
      'logging.http.username',
      'logging.http.password',
      'logging.http.mode',
      'logging.http.api.enabled',
      'logging.http.api.url',
      'logging.http.api.authType',
      'logging.http.api.token',
      'logging.http.api.username',
      'logging.http.api.password',
    ];
    const settings = await ApplicationSetting.findAll({ where: { key: keys } });
    const values = new Map(settings.map((setting) => [setting.key, setting]));
    const read = (key: string): string => {
      const setting = values.get(key);
      if (setting?.isEncrypted) {
        if (!setting.valueIv) {
          throw new Error(`Encrypted setting ${key} has no initialization vector`);
        }
        return this.encryption.decrypt(setting.value, setting.valueIv);
      }
      return setting?.value ?? '';
    };
    const mode = read('logging.http.mode') || 'shared';
    if (mode !== 'shared' && mode !== 'separate') {
      throw new Error('HTTP log routing must be shared or separate');
    }
    const isShared = mode === 'shared';
    const prefix = isShared ? 'logging.http' : 'logging.http.api';
    const enabledKey = isShared ? 'logging.http.enabled' : `${prefix}.enabled`;
    const enabled = read(enabledKey).toLowerCase() === 'true';
    const authType = read(`${prefix}.authType`) || 'none';
    const url = enabled ? read(`${prefix}.url`) : undefined;
    if (enabled && !url?.trim()) {
      throw new Error('HTTP log collector URL is required when log forwarding is enabled');
    }
    const options = getHttpLogTransportOptions({
      url,
      authType,
      token: enabled && authType === 'token' ? read(`${prefix}.token`) : undefined,
      username: enabled && authType === 'basic' ? read(`${prefix}.username`) : undefined,
      password: enabled && authType === 'basic' ? read(`${prefix}.password`) : undefined,
    });

    const nextTransport = options
      ? new winston.transports.Http({
          ...options,
          // Forward every Winston level even when local console/file output is filtered.
          level: 'silly',
          format: winston.format.combine(
            winston.format.errors({ stack: true }),
            winston.format.splat(),
            winston.format((info) => ({ ...info, service: 'api' }))(),
            winston.format.timestamp(),
            winston.format.json(),
          ),
        })
      : undefined;

    if (this.httpTransport) {
      this.loggerInstance.remove(this.httpTransport);
      this.httpTransport.close?.();
    }
    if (nextTransport) this.loggerInstance.add(nextTransport);
    this.httpTransport = nextTransport;
  }

  getLogs(): string[] {
    return this.listLogFiles().map((file) => file.name);
  }

  listLogFiles(): LogFileDescriptor[] {
    const logDir = this.getLogDirectory();
    if (!fs.existsSync(logDir)) return [];

    return fs
      .readdirSync(logDir, { withFileTypes: true })
      .filter((item) => item.isFile() && LOG_FILE_PATTERN.test(item.name))
      .flatMap((item) => {
        try {
          const filePath = path.join(logDir, item.name);
          const stats = fs.statSync(filePath);
          const match = LOG_FILE_PATTERN.exec(item.name);
          if (!match) return [];
          return [
            {
              name: item.name,
              source: match[1] as 'application' | 'worker',
              isError: Boolean(match[2]),
              compressed: item.name.endsWith('.gz'),
              sizeBytes: stats.size,
              modifiedAt: stats.mtime,
              path: filePath,
            },
          ];
        } catch {
          return [];
        }
      })
      .sort((left, right) => right.modifiedAt.getTime() - left.modifiedAt.getTime());
  }

  getLogFile(filename: string): LogFileDescriptor | null {
    if (path.basename(filename) !== filename || !LOG_FILE_PATTERN.test(filename)) return null;
    return this.listLogFiles().find((file) => file.name === filename) ?? null;
  }

  getLogFileForDate(date: Date, filePrefix: string): string {
    const datePart = date.toISOString().slice(0, 10);
    return path.join(this.getLogDirectory(), `${filePrefix}-${datePart}.log`);
  }

  private getLogDirectory(): string {
    return path.resolve(process.cwd(), this.config.get<string>(ConfigKeys.LOG_DIR) ?? 'logs');
  }
}
