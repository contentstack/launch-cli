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

const DEFAULT_SKIP_FLAGS = ['--org', '--project'] as const;

function flagHint(flags: readonly string[], ending: string): string {
  return flags.length === 0 ? '' : ` Pass ${flags.join(' and ')} ${ending}.`;
}

function disagreement(path: string, entries: [string, unknown][], flags: readonly string[]): ConfigFileError {
  const blocks = entries.map(([branch]) => branch).join(', ');

  return new ConfigFileError(
    `Config file ${path} does not agree on one project (blocks: ${blocks}).${flagHint(flags, 'to choose one')}`,
    'its blocks do not agree on one project',
  );
}

const SYSTEM_REASON = /^[A-Z0-9_]+: (.+?)(?:, [a-z]+(?: '.*')?)?$/;

export function systemReason(error: unknown): string | undefined {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };

  if (code === 'EISDIR') {
    return 'it is a folder, not a file';
  }

  return typeof message === 'string' ? SYSTEM_REASON.exec(message)?.[1] : undefined;
}

function unreadable(path: string, error: unknown, skipFlags: readonly string[]): ConfigFileError {
  const reason = systemReason(error);
  const problem =
    reason === undefined ? `Could not read config file ${path}.` : `Could not read config file ${path}: ${reason}.`;

  return new ConfigFileError(`${problem}${flagHint(skipFlags, 'to skip it')}`, 'it could not be read');
}

function invalidJson(path: string, skipFlags: readonly string[]): ConfigFileError {
  return new ConfigFileError(
    `Config file ${path} is not valid JSON.${flagHint(skipFlags, 'to skip it')}`,
    'it is not valid JSON',
  );
}

function notProjectConfig(path: string): ConfigFileError {
  return new ConfigFileError(
    `Config file ${path} is not a Launch project config. ` +
      'Expected an object such as { "project": { "uid": "<project-uid>", "organizationUid": "<org-uid>" } }.',
    'it is not a Launch project config',
  );
}

export function alreadyLinked(uid: string, path: string): ConfigFileError {
  return new ConfigFileError(
    `Config file ${path} already links this folder to project ${uid}. Remove that file to create a new project.`,
    `it already links this folder to project ${uid}`,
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

function agreedBlock(entries: [string, unknown][], path: string, flags: readonly string[]): ProjectConfig {
  const identities = new Set(entries.map(([, block]) => identityOf(block)));
  const [[, first]] = entries;

  if (identities.size === 1 && !identities.has(undefined) && isBlock(first)) {
    return configFrom(first);
  }

  throw disagreement(path, entries, flags);
}

export class ProjectConfigStore {
  constructor(
    readonly path: string,
    private readonly required = false,
    private readonly skipFlags: readonly string[] = DEFAULT_SKIP_FLAGS,
  ) {}

  private get hintFlags(): readonly string[] {
    return this.required ? [] : this.skipFlags;
  }

  load(): ProjectConfig {
    const entries = Object.entries(this.blocks());

    if (entries.length > 1) {
      return agreedBlock(entries, this.path, this.hintFlags);
    }

    const [only] = entries;

    return only !== undefined && isBlock(only[1]) ? configFrom(only[1]) : {};
  }

  save(config: ProjectConfig): void {
    const blocks = this.existingBlocks();
    const entries = Object.entries(blocks);

    if (entries.length > 1) {
      agreedBlock(entries, this.path, this.hintFlags);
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
      return this.unusable(`--config file not found: ${this.path}`);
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
      return unreadable(this.path, error, this.hintFlags);
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(contents);
    } catch {
      return invalidJson(this.path, this.hintFlags);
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
