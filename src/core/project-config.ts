import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { UsageError } from './errors';
import { styled } from './style';

export interface ProjectConfig {
  uid?: string | null;
  organizationUid?: string | null;
}

export type ProjectConfigKey = keyof ProjectConfig;

export const DEFAULT_BLOCK_KEY = 'project';

type Blocks = Record<string, unknown>;

function isBlock(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identityOf(block: unknown): string | undefined {
  if (!isBlock(block)) {
    return undefined;
  }

  return `${String(block.organizationUid)}/${String(block.uid)}`;
}

export class ConfigFileError extends UsageError {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'ConfigFileError';
  }
}

function disagreement(path: string): ConfigFileError {
  return new ConfigFileError(
    `${path} links to more than one project. Pass --org and --project to choose one.`,
    'it links to more than one project',
  );
}

const SYSTEM_REASON = /^[A-Z0-9_]+: (.+?)(?:, [a-z]+(?: '.*')?)?$/;

function systemReason(error: unknown): string | undefined {
  const message = (error as { message?: unknown } | null)?.message;

  return typeof message === 'string' ? SYSTEM_REASON.exec(message)?.[1] : undefined;
}

function unreadable(path: string, error: unknown): ConfigFileError {
  const reason = systemReason(error);

  return new ConfigFileError(
    reason === undefined ? `Could not read ${path}` : `Could not read ${path}: ${reason}`,
    'it could not be read',
  );
}

function invalidJson(path: string): ConfigFileError {
  return new ConfigFileError(`${path} is not valid JSON.`, 'it is not valid JSON');
}

function notProjectConfig(path: string): ConfigFileError {
  return new ConfigFileError(
    `${path} is not a Launch project config. Expected a "project" block with "uid" and "organizationUid".`,
    'it is not a Launch project config',
  );
}

export function alreadyLinked(uid: string, path: string): ConfigFileError {
  return new ConfigFileError(
    `Already linked to project ${uid} by ${path}. Remove that file to create a new project.`,
    `it is already linked to project ${uid}`,
  );
}

function textOrNull(value: unknown): string | null | undefined {
  return typeof value === 'string' || value === null ? value : undefined;
}

function configFrom(block: Record<string, unknown>): ProjectConfig {
  const config: ProjectConfig = {};

  for (const field of ['uid', 'organizationUid'] as const) {
    const value = textOrNull(block[field]);

    if (value !== undefined) {
      config[field] = value;
    }
  }

  return config;
}

function agreedBlock(entries: [string, unknown][], path: string): ProjectConfig {
  const identities = new Set(entries.map(([, block]) => identityOf(block)));
  const [[, first]] = entries;

  if (identities.size === 1 && !identities.has(undefined) && isBlock(first)) {
    return configFrom(first);
  }

  throw disagreement(path);
}

export class ProjectConfigStore {
  constructor(
    readonly path: string,
    private readonly required = false,
  ) {}

  load(): ProjectConfig {
    const entries = Object.entries(this.blocks());

    if (entries.length > 1) {
      return agreedBlock(entries, this.path);
    }

    const [only] = entries;

    return only !== undefined && isBlock(only[1]) ? configFrom(only[1]) : {};
  }

  save(config: ProjectConfig): void {
    const blocks = this.existingBlocks();
    const entries = Object.entries(blocks);

    if (entries.length > 1) {
      agreedBlock(entries, this.path);
    }

    this.refuseOtherProject(entries, config);

    const next: Blocks = {};

    if (entries.length === 0) {
      next[DEFAULT_BLOCK_KEY] = config;
    } else {
      for (const [branch, block] of entries) {
        next[branch] = { ...(isBlock(block) ? block : {}), ...config };
      }
    }

    writeFileSync(this.path, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  }

  private refuseOtherProject(entries: [string, unknown][], config: ProjectConfig): void {
    if (typeof config.uid !== 'string') {
      return;
    }

    for (const [, block] of entries) {
      const existing = isBlock(block) ? block.uid : undefined;

      if (typeof existing === 'string' && existing !== config.uid) {
        throw alreadyLinked(existing, this.path);
      }
    }
  }

  linkedProject(): ProjectConfig | undefined {
    const read = this.read();

    if (read === undefined || read instanceof ConfigFileError) {
      return undefined;
    }

    for (const block of Object.values(read)) {
      if (isBlock(block)) {
        const config = configFrom(block);

        if (typeof config.uid === 'string' && config.uid.trim() !== '') {
          return config;
        }
      }
    }

    return undefined;
  }

  private existingBlocks(): Blocks {
    const read = this.read();

    if (read instanceof ConfigFileError) {
      throw read;
    }

    return read ?? {};
  }

  private unusable(reason: string): Blocks {
    if (this.required) {
      throw new UsageError(reason);
    }

    return {};
  }

  private blocks(): Blocks {
    const read = this.read();

    if (read === undefined) {
      return this.unusable(`Config file not found: ${this.path}`);
    }

    if (read instanceof ConfigFileError) {
      throw read;
    }

    return read;
  }

  private read(): Blocks | ConfigFileError | undefined {
    if (!existsSync(this.path)) {
      return undefined;
    }

    let contents: string;

    try {
      contents = readFileSync(this.path, 'utf8');
    } catch (error) {
      return unreadable(this.path, error);
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(contents);
    } catch {
      return invalidJson(this.path);
    }

    return isBlock(parsed) ? parsed : notProjectConfig(this.path);
  }
}

export function configSourceNotice(labels: string[], configPath: string, colour: boolean): string | undefined {
  if (labels.length === 0) {
    return undefined;
  }

  const last = labels[labels.length - 1];
  const named = labels.length === 1 ? `${last} UID` : `${labels.slice(0, -1).join(', ')} and ${last} UIDs`;

  return `Using the ${named} from ${styled(configPath, 'cyan', colour)}.`;
}
