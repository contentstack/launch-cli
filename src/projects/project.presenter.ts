import type { LaunchError } from '../core/errors';
import type { TableColumn } from '../core/render';
import { UID_WIDTH } from '../core/render';
import { styled } from '../core/style';
import { isAbsent } from '../core/values';
import { firstDeploymentFailureMessage } from '../deployments/deployment.presenter';
import { LaunchApiError } from '../transport/errors';
import { GIT_PROVIDER_EXTERNAL, GIT_PROVIDER_GITHUB } from '../git/types';
import type { Project, ProjectType } from './types';

const PROJECT_TYPE_NAMES: Record<ProjectType, string> = {
  GITPROVIDER: 'GitProvider',
  FILEUPLOAD: 'FileUpload',
};

const EXTERNAL_GIT_NAME = 'External Git';

function gitProviderName(project: Project): string {
  const { gitProvider, providerName } = project.repository ?? {};

  if (gitProvider === GIT_PROVIDER_GITHUB) {
    return GIT_PROVIDER_GITHUB;
  }

  if (gitProvider === GIT_PROVIDER_EXTERNAL) {
    return providerName === undefined || isAbsent(providerName) ? EXTERNAL_GIT_NAME : providerName;
  }

  return PROJECT_TYPE_NAMES.GITPROVIDER;
}

function projectTypeName(project: Project): string {
  if (project.projectType === 'GITPROVIDER') {
    return gitProviderName(project);
  }

  return project.projectType === undefined ? '-' : (PROJECT_TYPE_NAMES[project.projectType] ?? '-');
}

export const PROJECT_COLUMNS: TableColumn<Project>[] = [
  { header: 'NAME', value: (project) => project.name ?? '-' },
  { header: 'TYPE', value: projectTypeName },
  { header: 'PROJECT UID', value: (project) => project.uid ?? '-', minWidth: UID_WIDTH },
];

export const PROJECT_DETAIL_COLUMNS: TableColumn<Project>[] = [
  ...PROJECT_COLUMNS,
  { header: 'DESCRIPTION', value: (project) => project.description ?? '-' },
];

export const PROJECT_DELETE_QUESTION = 'Are you sure you want to delete this project?';
export const PROJECT_DELETE_REQUIREMENT = 'Deleting this project needs confirmation.';

export const PROJECT_DELETED = '\u2714 Project deleted successfully.';

export function projectDeletedLine(outputIsTTY: boolean): string {
  return styled(PROJECT_DELETED, 'green', outputIsTTY);
}

export const PROJECT_NOT_DELETED = 'Project not deleted.';

export function projectNotDeletedLine(outputIsTTY: boolean): string {
  return styled(PROJECT_NOT_DELETED, 'yellow', outputIsTTY);
}

export const RENAME_PROJECT_QUESTION = 'Change the project name and try again?';

const V1_PROJECT_LIMIT_CAUSE = 'Launch project limit reached.';
const FILE_SIZE_CAUSE = 'The file must be between 1 KB and 100 MB.';
const FILE_SIZE_CODES: readonly string[] = [
  'launch.DEPLOYMENT.INVALID_FILE_SIZE',
  'launch.DEPLOYMENT.FILE_UPLOAD_FAILED',
];

export function projectCreatedLine(outputIsTTY: boolean): string {
  return styled('\u2714 Project created successfully.', 'green', outputIsTTY);
}

/**
 * V1 opened every create failure with this line, then named the cause on the next - in its own words for
 * the limit and file-size cases, by the error's message otherwise. A duplicate name goes on to the rename
 * question, the retry-limit warning in yellow, or - with no terminal to rename in - the way out in green.
 */
export function projectCreationFailedLine(outputIsTTY: boolean): string {
  return styled('error: New project creation failed.', 'red', outputIsTTY);
}

export function duplicateProjectNameLine(outputIsTTY: boolean): string {
  return styled('error: A project with this name already exists.', 'red', outputIsTTY);
}

export function createFailureCauseLine(failure: LaunchError, outputIsTTY: boolean): string {
  return styled(`error: ${createFailureCause(failure)}`, 'red', outputIsTTY);
}

function createFailureCause(failure: LaunchError): string {
  const code = failure instanceof LaunchApiError ? failure.code : undefined;

  if (code === 'launch.PROJECT.LIMIT_REACHED') {
    return V1_PROJECT_LIMIT_CAUSE;
  }

  if (code !== undefined && FILE_SIZE_CODES.includes(code)) {
    return FILE_SIZE_CAUSE;
  }

  return failure.message;
}

export function renameRetryLimitLine(attempts: number, outputIsTTY: boolean): string {
  return styled(`warn: Project not created. The name was already taken ${attempts} times.`, 'yellow', outputIsTTY);
}

export function renameAndRerunLine(outputIsTTY: boolean): string {
  return styled('info: Change the project name and re-run the command.', 'green', outputIsTTY);
}

export interface PartialCreateFailure {
  projectName: string;
  projectUid: string;
  environmentName: string;
  status: string;
  org: string;
  environmentUid?: string;
  deploymentUid?: string;
  reason?: string;
  timedOut?: boolean;
}

export function deploymentFailureMessage(failure: PartialCreateFailure): string {
  return firstDeploymentFailureMessage({
    created:
      `The project "${failure.projectName}" (${failure.projectUid}) ` +
      `and its environment "${failure.environmentName}"`,
    createdBrief: `Project "${failure.projectName}" and environment "${failure.environmentName}"`,
    plural: true,
    org: failure.org,
    project: failure.projectUid,
    environmentUid: failure.environmentUid,
    environmentName: failure.environmentName,
    deploymentUid: failure.deploymentUid,
    status: failure.status,
    reason: failure.reason,
    timedOut: failure.timedOut,
  });
}

export const PROJECT_UPDATED = '\u2714 Project updated successfully.';

export function projectUpdatedLine(outputIsTTY: boolean): string {
  return styled(PROJECT_UPDATED, 'green', outputIsTTY);
}

export const PROJECT_NOT_UPDATED = 'Project not updated. No changes were entered.';

export function projectNotUpdatedLine(outputIsTTY: boolean): string {
  return styled(PROJECT_NOT_UPDATED, 'yellow', outputIsTTY);
}
