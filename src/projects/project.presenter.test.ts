import {
  PROJECT_COLUMNS,
  PROJECT_DELETE_QUESTION,
  deploymentFailureMessage,
  projectDeletedLine,
  projectNotDeletedLine,
  projectNotUpdatedLine,
  projectUpdatedLine,
} from './project.presenter';
import type { Project } from './types';

describe('PROJECT_COLUMNS', () => {
  it('labels the uid column as the project uid', () => {
    expect(PROJECT_COLUMNS.map((column) => column.header)).toEqual(['NAME', 'TYPE', 'PROJECT UID']);
  });

  it.each([
    ['GITPROVIDER', 'GitProvider'],
    ['FILEUPLOAD', 'FileUpload'],
    [undefined, '-'],
  ] as const)('shows a %s project as %s, as the readable project type', (projectType, shown) => {
    const type = PROJECT_COLUMNS.find((column) => column.header === 'TYPE');

    expect(type?.value({ uid: 'p1', name: 'site', projectType })).toBe(shown);
  });

  it.each([
    ['GITPROVIDER', { gitProvider: 'GitHub' }, 'GitHub'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider', providerName: 'Bitbucket' }, 'Bitbucket'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider', providerName: 'Gitea' }, 'Gitea'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider' }, 'External Git'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider', providerName: '' }, 'External Git'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider', providerName: '  ' }, 'External Git'],
    ['GITPROVIDER', { gitProvider: 'ExternalGitProvider', providerName: null }, 'External Git'],
    ['GITPROVIDER', { gitProvider: null, repositoryName: 'acme/shop' }, 'GitProvider'],
    ['GITPROVIDER', { repositoryName: 'acme/shop' }, 'GitProvider'],
    ['FILEUPLOAD', { gitProvider: 'GitHub' }, 'FileUpload'],
  ] as const)('shows a %s project with repository %j as %s', (projectType, repository, shown) => {
    const type = PROJECT_COLUMNS.find((column) => column.header === 'TYPE');

    expect(type?.value({ uid: 'p1', name: 'site', projectType, repository } as Project)).toBe(shown);
  });
});

describe('PROJECT_DELETE_QUESTION', () => {
  it('asks for confirmation without naming the project', () => {
    expect(PROJECT_DELETE_QUESTION).toBe('Are you sure you want to delete this project?');
  });
});

describe('projectDeletedLine', () => {
  it('says the project was deleted, in green when output is a terminal', () => {
    expect(projectDeletedLine(true)).toBe('\u001b[32m✔ Project deleted successfully.\u001b[39m');
  });

  it('prints plain text when output is not a terminal', () => {
    expect(projectDeletedLine(false)).toBe('✔ Project deleted successfully.');
  });
});

describe('projectNotDeletedLine', () => {
  it('shows the notice in yellow when output is a terminal and leaves it plain otherwise', () => {
    expect(projectNotDeletedLine(true)).toBe('\u001b[33mProject not deleted.\u001b[39m');
    expect(projectNotDeletedLine(false)).toBe('Project not deleted.');
  });
});

describe('projectUpdatedLine', () => {
  it('says the project was updated, in green when output is a terminal', () => {
    expect(projectUpdatedLine(true)).toBe('\u001b[32m\u2714 Project updated successfully.\u001b[39m');
  });

  it('prints plain text when output is not a terminal', () => {
    expect(projectUpdatedLine(false)).toBe('\u2714 Project updated successfully.');
  });
});

describe('projectNotUpdatedLine', () => {
  it('shows the notice in yellow when output is a terminal and leaves it plain otherwise', () => {
    expect(projectNotUpdatedLine(true)).toBe('\u001b[33mProject not updated. No changes were entered.\u001b[39m');
    expect(projectNotUpdatedLine(false)).toBe('Project not updated. No changes were entered.');
  });
});

describe('project create presentation', () => {
  it('says the project and environment survived a failed deployment and what the cause command is', () => {
    const message = deploymentFailureMessage({
      org: 'org1',
      projectName: 'My Site',
      projectUid: 'p1',
      environmentName: 'Default',
      environmentUid: 'e1',
      deploymentUid: 'd1',
      status: 'FAILED',
    });

    expect(message).toBe(
      'Deployment "d1" failed. Project "My Site" and environment "Default" were created.\n' +
        'To see the cause, run:\n  csdx launch:logs:get --org org1 --project p1 --env e1 --deployment d1',
    );
  });

  it('tells a user whose wait ran out the deployment status and how to check it', () => {
    const message = deploymentFailureMessage({
      org: 'org1',
      projectName: 'My Site',
      projectUid: 'p1',
      environmentName: 'Default',
      environmentUid: 'e1',
      deploymentUid: 'd1',
      status: 'DEPLOYING',
      timedOut: true,
    });

    expect(message).toBe(
      'Deployment "d1" is still DEPLOYING after 20 minutes. ' +
        'Project "My Site" and environment "Default" were created.\n' +
        'To check its status, run:\n  csdx launch:deployments:get --org org1 --project p1 --env e1 --deployment d1',
    );
    expect(message).not.toContain('deployments:create');
  });

  it('leaves out the scope it does not have rather than naming an undefined one', () => {
    const message = deploymentFailureMessage({
      org: 'org1',
      projectName: 'My Site',
      projectUid: 'p1',
      environmentName: 'Default',
      status: 'NONE',
    });

    expect(message).not.toContain('undefined');
    expect(message).toContain('To check, run:\n  csdx launch:deployments:list --org org1 --project p1');
  });
});
