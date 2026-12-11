import { existsSync, statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

import { Command } from '@contentstack/cli-command';
import { configHandler, isAuthenticated } from '@contentstack/cli-utilities';

import { EXIT_RUNTIME, PROJECT_CONFIG_FILE, STDIN_MAX_LISTENERS } from './constants';
import type { ProjectConfig } from './project-config';
import { ProjectConfigStore, configSourceNotice } from './project-config';
import type { RegionLike } from './region';
import { resolveLaunchHubUrl } from './region';
import { CancelledError, FlagValueError, LaunchError, UsageError } from './errors';
import type { FlagKey } from '../resources';
import { catalog, resolutionTable } from '../resources';
import type { AnyInputs, Resolved } from './inputs';
import { resolveInputsTraced, sourcesOfFailure } from './resolve';
import { isAbsent } from './values';
import type { InputSources, Rule } from './rules';
import { cancelOnInterrupt } from './interruptible-ux';
import { refusePasswordOnArgv } from './password-argv';
import type { UxLike } from './prompt';
import { registerSearchList } from './search-list';
import { terminalUx } from './terminal-ux';
import type { FailureOutput } from './failure';
import { failWith, failureOutputOf, reportFailure, writeToStderr } from './failure';
import type { ServiceContext } from './service-context';
import { buildServiceContext } from './service-context';

export interface ResolveLaunchContextArgs<S extends AnyInputs> {
  flags: Partial<Record<FlagKey, unknown>>;
  inputs: S;
  rules?: Rule[];
  launchHubUrl: string;
  cma?: string;
  uiHost?: string;
  analyticsInfo: string;
  ux: UxLike;
  isTTY: boolean;
  outputIsTTY?: boolean;
}

export interface ResolveLaunchContextResult<S extends AnyInputs> {
  services: ServiceContext;
  resolved: Resolved<S>;
  dataDir: string;
  configPath: string;
  configNotice?: string;
}

export async function resolveLaunchContext<S extends AnyInputs>(
  args: ResolveLaunchContextArgs<S>,
): Promise<ResolveLaunchContextResult<S>> {
  const namedDataDir = stringFlag(args.flags['data-dir']);
  const dataDir = namedDataDir || process.cwd();

  const namedConfig = stringFlag(args.flags.config);
  const configPath = namedConfig || resolvePath(dataDir, PROJECT_CONFIG_FILE);

  const skipFlags = missingConfigFlags(args.inputs, args.flags);

  const services = buildServiceContext({
    launchHubUrl: args.launchHubUrl,
    cma: args.cma,
    uiHost: args.uiHost,
    analyticsInfo: args.analyticsInfo,
    ux: args.ux,
    isTTY: args.isTTY,
    outputIsTTY: args.outputIsTTY,
  });

  const named = Boolean(namedConfig);
  const { resolved, sources } = await resolveInputsTraced(args.inputs, {
    parsed: args.flags,
    projectConfig:
      !namedConfig && namedDataDir && !isFolder(namedDataDir)
        ? missingDataDir(namedDataDir)
        : projectConfigLoader(new ProjectConfigStore(configPath, named, skipFlags), named),
    services,
    rules: args.rules,
  }).catch((error: unknown) => {
    if (!(error instanceof CancelledError)) {
      const notice = configNoticeOf(sourcesOfFailure(error), configPath, args.outputIsTTY);

      if (notice !== undefined) {
        writeToStderr(notice);
      }
    }

    throw error;
  });

  const configNotice = configNoticeOf(sources, configPath, args.outputIsTTY);

  return { services, resolved, dataDir, configPath, configNotice };
}

function configNoticeOf(
  sources: InputSources,
  configPath: string,
  outputIsTTY: boolean | undefined,
): string | undefined {
  const configLabels = Object.entries(sources)
    .filter(([, source]) => source === 'config')
    .map(([key]) => resolutionTable[key as FlagKey].configLabel)
    .filter((label): label is string => label !== undefined);

  return configSourceNotice(configLabels, resolvePath(configPath), outputIsTTY === true);
}

export function projectConfigLoader(store: ProjectConfigStore, named: boolean): ProjectConfig | (() => ProjectConfig) {
  if (named) {
    return store.load();
  }

  let loaded: ProjectConfig | undefined;

  return () => {
    loaded = loaded ?? store.load();

    return loaded;
  };
}

function isFolder(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function missingDataDir(path: string): () => ProjectConfig {
  return () => {
    throw new UsageError(`--data-dir is not a folder: ${resolvePath(path)}`);
  };
}

function stringFlag(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

const CONFIG_FLAG_ORDER = ['org', 'project'] as const;

function missingConfigFlags(inputs: AnyInputs, flags: Partial<Record<FlagKey, unknown>>): string[] {
  return CONFIG_FLAG_ORDER.filter((key) => key in inputs && isAbsent(flags[key])).map((key) => `--${key}`);
}

export abstract class LaunchCommand<S extends AnyInputs = AnyInputs> extends Command {
  static baseFlags = {
    config: catalog.config,
    'data-dir': catalog['data-dir'],
  };

  static inputs: AnyInputs = {};

  static rules: Rule[] | undefined = undefined;

  protected services!: ServiceContext;
  protected resolved!: Resolved<S>;
  protected dataDir!: string;
  protected configPath!: string;
  protected ux: UxLike = cancelOnInterrupt(terminalUx);

  protected get launchRegion(): RegionLike | undefined {
    return configHandler.get('region') as RegionLike | undefined;
  }

  async init(): Promise<void> {
    await super.init();
    registerSearchList();
    process.stdin.setMaxListeners(STDIN_MAX_LISTENERS);

    if ('password' in this.contract.flags) {
      refusePasswordOnArgv(this.argv);
    }

    const { flags } = await this.parse({
      flags: this.contract.flags,
      baseFlags: LaunchCommand.baseFlags,
      strict: true,
    }).catch((error: unknown) => {
      throw error instanceof FlagValueError ? new UsageError(error.detail) : error;
    });

    this.requireAuth();

    const region = this.launchRegion ?? {};

    const { services, resolved, dataDir, configPath, configNotice } = await resolveLaunchContext<S>({
      flags,
      inputs: this.contract.inputs as S,
      rules: this.contract.rules,
      launchHubUrl: resolveLaunchHubUrl(region),
      cma: region.cma,
      uiHost: region.uiHost,
      analyticsInfo: this.config.userAgent,
      ux: this.ux,
      isTTY: Boolean(process.stdin.isTTY),
      outputIsTTY: Boolean(process.stdout.isTTY),
    });

    this.services = services;
    this.resolved = resolved;
    this.dataDir = dataDir;
    this.configPath = configPath;

    if (configNotice !== undefined) {
      writeToStderr(configNotice);
    }
  }

  protected async confirm(message: string, requirement: string): Promise<boolean> {
    const inputs = this.contract.inputs;

    if (!('yes' in inputs)) {
      throw new Error(`${this.constructor.name} calls confirm() but does not declare yes: {} in its static inputs.`);
    }

    if (this.resolvedValues.yes === true) {
      return true;
    }

    if (!this.services.isTTY) {
      throw new UsageError(`${requirement} Pass --yes to confirm without an interactive terminal.`);
    }

    const confirmed = await this.ux.inquire<boolean>({
      type: 'confirm',
      name: 'confirm',
      message,
      default: false,
    });

    return confirmed === true;
  }

  protected get contract(): typeof LaunchCommand {
    return this.constructor as typeof LaunchCommand;
  }

  protected get resolvedValues(): Partial<Record<FlagKey, unknown>> {
    return this.resolved;
  }

  protected requireAuth(): void {
    if (!isAuthenticated()) {
      this.error('You are not logged in. Run csdx auth:login to continue.', { exit: EXIT_RUNTIME });
    }
  }

  protected async catch(err: Error & { exitCode?: number }): Promise<unknown> {
    if (err instanceof LaunchError && err.reported) {
      return this.exit(err.exitCode);
    }

    if (err instanceof LaunchError) {
      return failWith(err.message, err.exitCode, this.failureOutput());
    }

    return reportFailure(err, this.failureOutput());
  }

  protected failureOutput(): FailureOutput {
    return failureOutputOf((original) => super.catch(original), this.id);
  }
}
