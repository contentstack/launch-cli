import { UsageError } from '../core/errors';
import { askSecret, askText } from '../core/prompt';
import { readPipedInput } from '../core/piped-input';
import { requireValueOf } from '../core/rules';
import type { ServiceContext } from '../core/service-context';
import type { ResponseMode, ToggleValue } from './environment.inputs';
import { responseModeOf, toggleOf, usernameOf } from './environment.inputs';
import { withoutRepositoryFlags } from './environment.rules';
import {
  disableQuestion,
  disableRequirement,
  environmentAlreadyMatchesLine,
  environmentNoChangesLine,
  environmentNotUpdatedLine,
  environmentUpdatedLine,
} from './environment.presenter';
import type { EnvironmentChanges } from './environment.update.prompt';
import { promptForEnvironmentUpdate } from './environment.update.prompt';
import type { FrameworkPreset } from './frameworks';
import { SERVER_COMMAND_FRAMEWORKS, displayFramework } from './frameworks';
import type { Environment, EnvironmentUpdate, PasswordProtectionUpdate } from './types';

export interface EnvironmentUpdateRequest {
  org: string;
  project: string;
  environment: string;
  name?: string;
  branch?: string;
  framework?: FrameworkPreset;
  buildCmd?: string;
  serverCmd?: string;
  outputDir?: string;
  resMode?: ResponseMode;
  autoDeploy?: ToggleValue;
  csAuth?: ToggleValue;
  cachePriming?: ToggleValue;
  passwordProtection?: ToggleValue;
  username?: string;
  password: boolean;
}

export type Confirm = (question: string, requirement: string) => Promise<boolean>;

const PIPE_THE_PASSWORD =
  '--password-protection enable needs a password.\nTo pipe it in, run:\n' +
  '  printf \'%s\' "$PASSWORD" | csdx launch:env:update <flags> -u <username> -p';

const USERNAME_WITHOUT_A_TERMINAL = '--username is required with --password-protection enable.';

const EMPTY_PIPED_PASSWORD = 'No password was read from standard input; pipe a non-empty password into -p.';

export type ReadSecret = () => Promise<string>;

function pipedPassword(text: string): string {
  const password = text.replace(/\r?\n$/, '');

  if (password.trim() === '') {
    throw new UsageError(EMPTY_PIPED_PASSWORD);
  }

  return password;
}

const UPDATABLE_FLAGS: [keyof EnvironmentUpdateRequest, string][] = [
  ['name', 'name'],
  ['branch', 'branch'],
  ['framework', 'framework'],
  ['buildCmd', 'build-cmd'],
  ['serverCmd', 'server-cmd'],
  ['outputDir', 'output-dir'],
  ['resMode', 'res-mode'],
  ['autoDeploy', 'auto-deploy'],
  ['csAuth', 'cs-auth'],
  ['cachePriming', 'cache-priming'],
  ['passwordProtection', 'password-protection'],
];

export type UpdateOutcome = 'updated' | 'cancelled' | 'unchanged';

function hasChanges(request: EnvironmentUpdateRequest): boolean {
  return UPDATABLE_FLAGS.some(([field]) => request[field] !== undefined);
}

function currentValuesOf(existing: Environment): EnvironmentChanges {
  return {
    name: existing.name,
    branch: existing.gitBranch,
    framework: existing.frameworkPreset as FrameworkPreset | undefined,
    buildCmd: existing.buildCommand,
    serverCmd: existing.serverCommand ?? undefined,
    outputDir: existing.outputDirectory,
    resMode: responseModeOf(existing.isStreamingEnabled),
    autoDeploy: toggleOf(existing.autoDeployOnPush),
    cachePriming: toggleOf(existing.isCachePrimingEnabled),
    passwordProtection: existing.passwordProtection?.isEnabled === false ? 'disable' : undefined,
  };
}

function withoutCurrentValues(request: EnvironmentUpdateRequest, existing: Environment): EnvironmentUpdateRequest {
  const current = currentValuesOf(existing);
  const kept = { ...request };

  for (const field of Object.keys(current) as (keyof EnvironmentChanges)[]) {
    if (current[field] !== undefined && kept[field] === current[field]) {
      delete kept[field];
    }
  }

  return kept;
}

function flagsMatchingCurrent(before: EnvironmentUpdateRequest, after: EnvironmentUpdateRequest): string[] {
  return UPDATABLE_FLAGS.filter(([field]) => before[field] !== undefined && after[field] === undefined).map(
    ([, flag]) => flag,
  );
}

function emptyUpdateMessage(): string {
  const flags = UPDATABLE_FLAGS.map(([, flag]) => `--${flag}`).join(', ');

  return `Pass at least one of ${flags}; none was supplied.`;
}

function enabled(toggle: ToggleValue | undefined): boolean | undefined {
  return toggle === undefined ? undefined : toggle === 'enable';
}

function bodyOf(
  request: EnvironmentUpdateRequest,
  passwordProtection: PasswordProtectionUpdate | undefined,
): EnvironmentUpdate {
  const fields: EnvironmentUpdate = {
    name: request.name,
    gitBranch: request.branch,
    frameworkPreset: request.framework,
    buildCommand: request.buildCmd,
    serverCommand: request.serverCmd,
    outputDirectory: request.outputDir,
    isStreamingEnabled: request.resMode === undefined ? undefined : request.resMode === 'streaming',
    autoDeployOnPush: enabled(request.autoDeploy),
    isContentstackAuthenticationEnabled: enabled(request.csAuth),
    isCachePrimingEnabled: enabled(request.cachePriming),
    passwordProtection,
  };

  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as EnvironmentUpdate;
}

function refuseCredentialsWithoutEnabling(request: EnvironmentUpdateRequest): void {
  if (request.passwordProtection === 'enable') {
    return;
  }

  if (request.username !== undefined) {
    throw new UsageError('--username is only supported with --password-protection enable.');
  }

  if (request.password) {
    throw new UsageError('--password is only supported with --password-protection enable.');
  }
}

export class EnvironmentUpdater {
  constructor(
    private readonly services: ServiceContext,
    private readonly confirm: Confirm,
    private readonly readSecret: ReadSecret = readPipedInput,
  ) {}

  async update(given: EnvironmentUpdateRequest): Promise<UpdateOutcome> {
    const { org, project, environment } = given;
    const asking = !hasChanges(given);

    refuseCredentialsWithoutEnabling(given);

    if (asking && !this.services.isTTY) {
      throw new UsageError(emptyUpdateMessage());
    }

    if (given.passwordProtection === 'enable' && !this.services.isTTY && !given.password) {
      throw new UsageError(PIPE_THE_PASSWORD);
    }

    if (given.passwordProtection === 'enable' && !this.services.isTTY && given.username === undefined) {
      throw new UsageError(USERNAME_WITHOUT_A_TERMINAL);
    }

    const [current, existing] = await Promise.all([
      this.services.api.projects.get({ org, project }),
      this.services.api.environments.get({ org, project, environment }),
    ]);
    const answered = asking
      ? {
        ...given,
        ...(await promptForEnvironmentUpdate(this.services, {
          org,
          project,
          projectType: current.projectType,
          repository: current.repository,
          current: existing,
        })),
      }
      : given;
    const supported = withoutRepositoryFlags(
      answered,
      current.projectType,
      this.services.ux,
      this.services.outputIsTTY === true,
    );
    if (supported.serverCmd !== undefined) {
      requireValueOf(
        'server-cmd',
        'framework',
        SERVER_COMMAND_FRAMEWORKS,
        supported.framework ?? existing.frameworkPreset,
        displayFramework,
      );
    }

    const request = withoutCurrentValues(supported, existing);

    if (!hasChanges(request)) {
      const matching = asking ? [] : flagsMatchingCurrent(supported, request);
      this.services.ux.print(
        matching.length > 0
          ? environmentAlreadyMatchesLine(matching, this.services.outputIsTTY === true)
          : environmentNoChangesLine(this.services.outputIsTTY === true),
      );
      return 'unchanged';
    }

    if (!(await this.confirmDisabling(request))) {
      this.services.ux.print(environmentNotUpdatedLine(this.services.outputIsTTY === true));
      return 'cancelled';
    }

    const passwordProtection = await this.passwordProtectionOf(request);

    await this.services.api.environments.update({
      org,
      project,
      environment,
      update: bodyOf(request, passwordProtection),
    });

    this.services.ux.print(environmentUpdatedLine(this.services.outputIsTTY === true));

    return 'updated';
  }

  private async passwordProtectionOf(request: EnvironmentUpdateRequest): Promise<PasswordProtectionUpdate | undefined> {
    if (request.passwordProtection === 'disable') {
      return { isEnabled: false };
    }

    if (request.passwordProtection !== 'enable') {
      return undefined;
    }

    const username = request.username ?? (await usernameOf(await askText(this.services.ux, 'Username')));
    const password = this.services.isTTY
      ? await askSecret(this.services.ux, 'Password')
      : pipedPassword(await this.readSecret());

    return { isEnabled: true, username, password };
  }

  private async confirmDisabling(request: EnvironmentUpdateRequest): Promise<boolean> {
    const disabling = [
      request.cachePriming === 'disable' ? 'cache priming' : undefined,
      request.passwordProtection === 'disable' ? 'password protection' : undefined,
    ].filter((feature): feature is string => feature !== undefined);

    for (const feature of disabling) {
      if (!(await this.confirm(disableQuestion(feature), disableRequirement(feature)))) {
        return false;
      }
    }

    return true;
  }
}
