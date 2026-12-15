import { LaunchCommand } from '../../../core/launch-command';
import { flagsFor, inputs } from '../../../core/inputs';
import { renderPagination, renderTable } from '../../../core/render';
import { styled } from '../../../core/style';
import { LaunchApiError } from '../../../transport/errors';
import { pageOfVariables } from '../../../variables/variable.page';
import { listColumns } from '../../../variables/variable.presenter';

const TOLERATED_SECRETS_STATUSES = [403, 404];

const listInputs = inputs({
  org: { required: true },
  project: { required: true },
  env: { required: true },
  limit: {},
  skip: {},
});

export default class VariablesList extends LaunchCommand<typeof listInputs> {
  static description =
    'List the variables and secrets of an environment in one table. ' +
    'Variable values are masked and a secret shows (write-only); a value is never printed';

  static examples = [
    '$ csdx launch:variables:list --org <org-uid> --project <name-or-uid> --env <name-or-uid>',
    '$ csdx launch:variables:list --org <org-uid> --project <name-or-uid> --env <name-or-uid> --limit 20 --skip 20',
  ];

  static inputs = listInputs;

  static flags = flagsFor(listInputs);

  async run(): Promise<void> {
    const scope = {
      org: this.resolved.org,
      project: this.resolved.project,
      environment: this.resolved.env,
    };
    const environment = await this.services.api.environments.get(scope);
    let warning: string | undefined;
    const secrets = await this.services.api.secrets.list(scope).catch((error: unknown) => {
      if (!(error instanceof LaunchApiError) || !TOLERATED_SECRETS_STATUSES.includes(error.status)) {
        throw error;
      }

      warning = error.message;

      return [];
    });
    const page = pageOfVariables(
      environment.environmentVariables ?? [],
      secrets,
      this.resolved.limit,
      this.resolved.skip,
    );

    renderTable(
      this.ux,
      listColumns(environment.updatedAt),
      page.rows,
      process.stdout.columns,
      this.services.outputIsTTY,
    );
    renderPagination(this.ux, page.pagination, page.rows.length);

    if (warning !== undefined) {
      this.ux.print(styled(warning, 'yellow', this.services.outputIsTTY === true));
    }
  }
}
