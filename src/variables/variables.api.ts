import { isRecord } from '../core/values';
import { ENVIRONMENT_ERROR_MESSAGES } from '../environments/environment.errors';
import type { EnvironmentParams } from '../environments/environments.api';
import type { EnvironmentVariableInput } from '../environments/types';
import { malformed } from '../transport/envelope';
import type { ErrorMessages } from '../transport/errors';
import { LaunchApiError } from '../transport/errors';
import type { RestApiClient } from '../transport/rest-client';
import { SecretKeyConflictError, someNotSetError, withoutSecretValues } from './variable.errors';

export interface StackTemplateEntry {
  key: string;
  value: string | undefined;
}

const VARIABLE_ERROR_MESSAGES: ErrorMessages = {};

const KEY_NOT_FOUND_CODE = 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND';

const SECRET_KEY_CONFLICT_CODE = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT';

const SECRET_KEY_CONFLICT_SUFFIX = 'ENVIRONMENT_SECRET_KEY_CONFLICT';

function isSecretKeyConflict(error: unknown): error is LaunchApiError {
  return (
    error instanceof LaunchApiError &&
    error.status === 409 &&
    (error.code === SECRET_KEY_CONFLICT_CODE || error.code.endsWith(SECRET_KEY_CONFLICT_SUFFIX))
  );
}

export interface SecretInput {
  key: string;
  value: string;
}

export interface PatchedSecret {
  key: string;
  updatedAt: string | undefined;
}

export interface PatchVariablesParams extends EnvironmentParams {
  set?: EnvironmentVariableInput[];
  unset?: string[];
  secrets?: SecretInput[];
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function entryOf(value: unknown): StackTemplateEntry[] {
  if (!isRecord(value)) {
    return [];
  }

  const key = textOf(value.key);

  return key === undefined ? [] : [{ key, value: textOf(value.value) }];
}

function patchedSecretOf(value: unknown): PatchedSecret[] {
  if (!isRecord(value)) {
    return [];
  }

  const key = textOf(value.key);

  return key === undefined ? [] : [{ key, updatedAt: textOf(value.updatedAt) }];
}

function patchedSecretsOf(response: unknown): PatchedSecret[] {
  return isRecord(response) && Array.isArray(response.secrets) ? response.secrets.flatMap(patchedSecretOf) : [];
}

export class VariablesApi {
  constructor(private readonly client: RestApiClient) {}

  async stackTemplate(org: string): Promise<StackTemplateEntry[]> {
    const response = await this.client.request<unknown>(
      { method: 'GET', path: '/cms/environment-variables', orgUid: org },
      VARIABLE_ERROR_MESSAGES,
    );

    if (!Array.isArray(response)) {
      throw malformed('Unexpected response: a stack variable list that is not an array.');
    }

    return response.flatMap(entryOf);
  }

  async patch({ org, project, environment, set, unset, secrets }: PatchVariablesParams): Promise<PatchedSecret[]> {
    return this.client
      .request<unknown>(
        {
          method: 'PATCH',
          path: `/projects/${project}/environments/${environment}/variables`,
          orgUid: org,
          projectUid: project,
          body: {
            ...(set === undefined ? {} : { set }),
            ...(unset === undefined ? {} : { unset }),
            ...(secrets === undefined ? {} : { secrets }),
          },
        },
        ENVIRONMENT_ERROR_MESSAGES,
      )
      .catch((failure: unknown) => {
        const error = secrets?.length
          ? withoutSecretValues(
            failure,
            secrets.map(({ value }) => value),
            ENVIRONMENT_ERROR_MESSAGES,
          )
          : failure;

        if (isSecretKeyConflict(error)) {
          throw new SecretKeyConflictError([], error);
        }

        throw error instanceof LaunchApiError && error.code === KEY_NOT_FOUND_CODE && unset?.length
          ? someNotSetError(unset)
          : error;
      })
      .then(patchedSecretsOf);
  }
}
