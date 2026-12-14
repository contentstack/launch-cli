import { EXIT_USAGE } from '../../../core/constants';
import { UsageError } from '../../../core/errors';
import { writeToStderr } from '../../../core/failure';
import { flagsFor, inputs } from '../../../core/inputs';
import { LaunchCommand } from '../../../core/launch-command';
import { domainChoices, askForDomain } from '../../../site/site.prompt';
import { browserOpenFailedLine, siteOpeningLine, siteUrlNotFoundLine } from '../../../site/site.presenter';
import type { SiteDomain } from '../../../site/site.url';
import { siteUrlOf } from '../../../site/site.url';
import { LaunchApiError } from '../../../transport/errors';

const openInputs = inputs({
  org: { required: true },
  project: { required: true },
  env: { required: true },
});

function notFoundAsUsage(error: unknown): never {
  if (error instanceof LaunchApiError && error.status === 404) {
    throw new UsageError(error.message);
  }

  throw error;
}

export default class SiteOpen extends LaunchCommand<typeof openInputs> {
  static summary = 'Open the live site of an environment';

  static description =
    "Open an environment's live site in the browser, or print its URL when there is no terminal. " +
    'On a terminal, when the environment has more than one domain, a picker lists them.';

  static examples = [
    '$ csdx launch:site:open --org <org-uid> --project <name-or-uid> --env <name-or-uid>',
    '$ url=$(csdx launch:site:open --org <org-uid> --project <name-or-uid> --env <name-or-uid>)',
  ];

  static inputs = openInputs;

  static flags = flagsFor(openInputs);

  async run(): Promise<void> {
    const { org, project, env } = this.resolved;
    const scope = { org, project, environment: env };
    const outputIsTTY = this.services.outputIsTTY === true;

    const environment = await this.services.api.environments.get(scope).catch(notFoundAsUsage);
    const defaultUrl = siteUrlOf(await this.services.api.deployments.latest(scope), environment.domains);

    if (defaultUrl === undefined) {
      this.reportMissingUrl(outputIsTTY);
      this.exit(EXIT_USAGE);
    }

    const url = await this.chosenUrl(defaultUrl, environment.domains, outputIsTTY);

    if (!outputIsTTY) {
      this.ux.print(url);
      return;
    }

    const opened = this.services.openUrl === undefined || (await this.services.openUrl(url));

    this.ux.print(opened ? siteOpeningLine(url, outputIsTTY) : browserOpenFailedLine(url, outputIsTTY));
  }

  private async chosenUrl(
    url: string,
    domains: readonly SiteDomain[] | undefined,
    outputIsTTY: boolean,
  ): Promise<string> {
    const choices = this.services.isTTY && outputIsTTY ? domainChoices(url, domains) : [];

    return choices.length > 1 ? askForDomain(this.ux, choices) : url;
  }

  private reportMissingUrl(outputIsTTY: boolean): void {
    const line = siteUrlNotFoundLine(outputIsTTY);

    if (outputIsTTY) {
      this.ux.print(line);
      return;
    }

    writeToStderr(line);
  }
}
