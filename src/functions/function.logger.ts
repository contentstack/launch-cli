import type { PrintOptions } from '@contentstack/cli-utilities';
import { cliux as ux } from '@contentstack/cli-utilities';
import { existsSync } from 'node:fs';
import { normalize, resolve } from 'node:path';
import winston from 'winston';

export type LoggerType = 'info' | 'warn' | 'error' | 'debug';

export interface LoggerConfig {
  projectBasePath: string;
}

const ansiRegexPattern = [
  '[\\u001B\\u009B][[\\]()#;?]*' +
    '(?:(?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?\\u0007)',
  '(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-ntqry=><~]))',
].join('|');

const customLevels = {
  levels: {
    warn: 1,
    info: 2,
    debug: 3,
  },
};

function isObject(value: unknown): value is object {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function toText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  return Object.is(value, -0) ? '-0' : String(value);
}

export class Logger {
  private loggers: Partial<Record<'info' | 'error', winston.Logger>> = {};
  private config!: LoggerConfig;

  get loggerOptions(): winston.transports.FileTransportOptions {
    return {
      filename: '',
      maxFiles: 20,
      tailable: true,
      maxsize: 1000000,
    };
  }

  constructor(config: LoggerConfig) {
    this.config = config;
    if (!existsSync(config.projectBasePath)) {
      winston
        .createLogger({ transports: [new winston.transports.Console({ format: this.consoleFormat, level: 'error' })] })
        .error(`--data-dir "${config.projectBasePath}" does not exist.`);
      process.exit(1);
    }
  }

  private get consoleFormat(): winston.Logform.Format {
    return winston.format.combine(winston.format.simple(), winston.format.colorize({ all: true }));
  }

  private get infoLogger(): winston.Logger {
    this.loggers.info ??= this.getLoggerInstance('info');
    return this.loggers.info;
  }

  private get errorLogger(): winston.Logger {
    this.loggers.error ??= this.getLoggerInstance('error');
    return this.loggers.error;
  }

  getLoggerInstance(logType: LoggerType): winston.Logger {
    const filename = normalize(resolve(this.config.projectBasePath, 'logs', `${logType}.log`)).replace(
      /^(\.\.(\/|\\|$))+/,
      '',
    );
    const fileTransport = new winston.transports.File({
      ...this.loggerOptions,
      level: logType,
      filename,
    });

    if (logType === 'error') {
      return winston.createLogger({ transports: [fileTransport], levels: { error: 0 } });
    }

    return winston.createLogger({
      transports: [fileTransport, new winston.transports.Console({ format: this.consoleFormat })],
      levels: customLevels.levels,
    });
  }

  async flush(): Promise<void> {
    const fileTransports = Object.values(this.loggers).flatMap((logger) => {
      const transports = logger.transports.filter((transport) => transport instanceof winston.transports.File);
      logger.end();
      return transports;
    });

    await Promise.all(
      fileTransports.map((transport) => new Promise<void>((resolve) => transport.once('finish', () => resolve()))),
    );
  }

  log(message: unknown, logType?: LoggerType | PrintOptions | undefined): void {
    const logString = this.returnString(message);

    switch (logType) {
    case 'info':
    case 'debug':
    case 'warn':
      this.infoLogger.log(logType, logString);
      break;
    case 'error':
      this.errorLogger.error(logString);
      break;
    default:
      ux.print(String(logString), logType || {});
      break;
    }
  }

  returnString(message: unknown): string | object {
    let text: unknown;

    const replaceCredentials = (item: object): string | object => {
      try {
        return JSON.stringify(item).replace(/authtoken":"blt................/g, 'authtoken":"blt....');
      } catch {
        return item;
      }
    };

    if (Array.isArray(message) && message.length) {
      text = message
        .map((item: unknown) => {
          if (item && typeof item === 'object') {
            return replaceCredentials(item);
          }

          return item;
        })
        .join('  ')
        .trim();
    } else if (isObject(message)) {
      return replaceCredentials(message);
    } else {
      text = message;
    }

    return toText(text).replace(new RegExp(ansiRegexPattern, 'g'), '').trim();
  }
}
