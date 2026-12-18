import { UsageError } from '../core/errors';
import type { ServiceContext } from '../core/service-context';
import { styled } from '../core/style';
import type { EnvironmentParams } from '../environments/environments.api';
import { LaunchApiError, isForbiddenOrMissing } from '../transport/errors';
import { RemovalFailedError, SecretsNotRemovedError, SecretsRemovalStoppedError, notSetError } from './variable.errors';
import { kindsOf, unsetVariables } from './variable.writer';

export interface RemoveVariablesRequest extends EnvironmentParams {
  keys: string[];
}

function answered(error: unknown): error is Error {
  return error instanceof LaunchApiError || error instanceof UsageError;
}

export type Confirm = (question: string, requirement: string) => Promise<boolean>;

function described(noun: string, keys: string[]): string[] {
  return keys.length === 0 ? [] : [`the ${keys.length === 1 ? noun : `${noun}s`} ${keys.join(', ')}`];
}

function declinedLine(variables: string[], secrets: string[]): string {
  const subject = [
    ...(variables.length === 0 ? [] : [`${variables.length === 1 ? 'variable' : 'variables'} ${variables.join(', ')}`]),
    ...(secrets.length === 0 ? [] : [`${secrets.length === 1 ? 'secret' : 'secrets'} ${secrets.join(', ')}`]),
  ].join(' and ');

  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} not removed.`;
}

export class VariableRemover {
  constructor(
    private readonly services: ServiceContext,
    private readonly confirm: Confirm,
  ) {}

  private readSecrets(scope: EnvironmentParams): Promise<{ key?: string }[]> {
    return this.services.api.secrets.list(scope).catch((error: unknown) => {
      if (isForbiddenOrMissing(error)) {
        return [];
      }

      throw error;
    });
  }

  async remove(request: RemoveVariablesRequest): Promise<boolean> {
    const { org, project, environment } = request;
    const scope = { org, project, environment };
    const { api, ux } = this.services;
    const held = await api.environments.get(scope);
    const heldVariables = new Set((held.environmentVariables ?? []).map(({ key }) => key));
    const heldSecrets = request.keys.every((key) => heldVariables.has(key)) ? [] : await this.readSecrets(scope);
    const { variables, secrets, missing } = kindsOf(held, heldSecrets, request.keys);

    if (missing.length > 0) {
      throw notSetError(missing);
    }

    const name = held.name ?? environment;
    const subject = [...described('variable', variables), ...described('secret', secrets)].join(' and ');
    const question = `Are you sure you want to remove ${subject} from the "${name}" environment?`;

    const requirement = `Removing ${subject} from the "${name}" environment needs confirmation.`;

    const colour = this.services.outputIsTTY === true;

    if (!(await this.confirm(question, requirement))) {
      ux.print(styled(declinedLine(variables, secrets), 'yellow', colour));

      return false;
    }

    const removed: string[] = [];
    const failed: string[] = [];

    const patchFailure = await unsetVariables(api.variables, scope, variables).then(
      () => undefined,
      (error: unknown) => ({ error }),
    );
    const patched = patchFailure === undefined;

    if (patched) {
      removed.push(...variables);
      variables.forEach((key) =>
        ux.print(styled(`✔ Variable ${key} removed from the "${name}" environment.`, 'green', colour)),
      );
    } else {
      failed.push(...variables);

      const { error } = patchFailure;

      if (answered(error)) {
        variables.forEach((key) => ux.print(styled(`Variable ${key} was not removed.`, 'red', colour)));
      } else if (secrets.length > 0) {
        throw new SecretsRemovalStoppedError({
          removed,
          failed,
          notAttempted: secrets,
          cause: error,
          at: 'variables',
        });
      }
    }

    const stayed: string[] = [];

    for (const [index, key] of secrets.entries()) {
      try {
        await api.secrets.remove({ org, project, environment, key });
      } catch (error) {
        stayed.push(key);

        if (!(error instanceof LaunchApiError)) {
          if (!patched && answered(patchFailure.error)) {
            ux.print(styled(`Variables were not removed: ${patchFailure.error.message}`, 'red', colour));
          }

          throw new SecretsRemovalStoppedError({
            removed,
            failed: [...failed, ...stayed],
            notAttempted: secrets.slice(index + 1),
            cause: error,
          });
        }

        ux.print(styled(`Secret ${key} was not removed: ${error.message}`, 'red', colour));
        continue;
      }

      removed.push(key);
      ux.print(styled(`✔ Secret ${key} removed from the "${name}" environment.`, 'green', colour));
    }

    if (!patched) {
      throw stayed.length > 0 ? new RemovalFailedError(variables, stayed, patchFailure.error) : patchFailure.error;
    }

    if (stayed.length > 0) {
      throw new SecretsNotRemovedError(stayed, secrets.length);
    }

    return true;
  }
}
