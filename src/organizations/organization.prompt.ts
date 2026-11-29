import { UsageError } from '../core/errors';
import type { PromptDeps } from '../core/prompt';
import { answered } from '../core/prompt';
import type { Organization } from './organizations.api';

function labelOf(organization: Organization): string {
  return organization.name ?? organization.uid;
}

export async function promptForOrganization(deps: PromptDeps): Promise<string> {
  const { organizations, scoped } = await deps.api.organizations.available();

  if (scoped) {
    const [organization] = organizations;
    deps.ux.print(
      `Using the organization your OAuth session is scoped to: ${labelOf(organization)} (${organization.uid}).`,
    );

    return organization.uid;
  }

  if (organizations.length === 0) {
    throw new UsageError('This account does not belong to any organization.');
  }

  const chosen = answered(
    await deps.ux.inquire<string | null | undefined>({
      type: 'search-list',
      name: 'organization',
      message: 'Choose an organization',
      choices: organizations.map((organization) => ({ name: labelOf(organization), value: organization.uid })),
    }),
  );

  const match = organizations.find((organization) => organization.uid === chosen || organization.name === chosen);

  if (match === undefined) {
    throw new UsageError(
      `No organization named "${chosen}" was found. Choose one from the list, or pass --org.`,
    );
  }

  return match.uid;
}
