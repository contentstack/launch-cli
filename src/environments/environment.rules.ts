import type { UxLike } from '../core/prompt';
import { styled } from '../core/style';
import { isAbsent } from '../core/values';
import { GIT_PROVIDER_EXTERNAL, GIT_PROVIDER_GITHUB } from '../git/types';
import { malformed } from '../transport/envelope';
import type { ToggleValue } from './environment.inputs';

export const REPOSITORY_ONLY_FLAGS = ['branch', 'auto-deploy'] as const;

export type RepositoryOnlyFlag = (typeof REPOSITORY_ONLY_FLAGS)[number];

export function repositoryOnlyFlagLine(flag: RepositoryOnlyFlag, outputIsTTY: boolean): string {
  return styled(`warn: --${flag} is not supported for FileUpload projects.`, 'yellow', outputIsTTY);
}

interface RepositoryFlags {
  branch?: string;
  autoDeploy?: ToggleValue;
}

const FIELD_OF: Record<RepositoryOnlyFlag, keyof RepositoryFlags> = { branch: 'branch', 'auto-deploy': 'autoDeploy' };

export function withoutRepositoryFlags<T extends RepositoryFlags>(
  request: T,
  projectType: string | undefined,
  ux: UxLike,
  outputIsTTY: boolean,
): T {
  if (projectType !== 'FILEUPLOAD') {
    return request;
  }

  const kept = { ...request };

  for (const flag of REPOSITORY_ONLY_FLAGS) {
    if (kept[FIELD_OF[flag]] !== undefined) {
      ux.print(repositoryOnlyFlagLine(flag, outputIsTTY));
      delete kept[FIELD_OF[flag]];
    }
  }

  return kept;
}

export interface GitScope {
  org: string;
  provider: string;
  repoName: string;
  namespace?: string;
  projectUid?: string;
}

export interface ProjectRepository {
  gitProvider?: string;
  providerName?: string;
  repositoryName?: string;
  username?: string;
}

function malformedRepository(): Error {
  return malformed('Unexpected response: a Git project without its repository name and owner.');
}

export function gitScopeOf(org: string, repository: ProjectRepository | undefined, projectUid: string): GitScope {
  const { repositoryName, username, gitProvider } = repository ?? {};
  const provider = gitProvider === undefined || isAbsent(gitProvider) ? GIT_PROVIDER_GITHUB : gitProvider;

  if (repositoryName === undefined || isAbsent(repositoryName)) {
    throw malformedRepository();
  }

  if (provider === GIT_PROVIDER_EXTERNAL) {
    return { org, provider, repoName: repositoryName, projectUid };
  }

  if (username === undefined || isAbsent(username)) {
    throw malformedRepository();
  }

  return { org, provider, namespace: username, repoName: repositoryName };
}
