import Open from '../../../src/commands/launch/open';
import { openUrl } from '../../../src/util/open-url';
import { cma, fixtures, prompts, runCommand, Session, startSession } from '../harness';

const openMock = openUrl as unknown as jest.Mock;

describe('launch:open', () => {
  let session: Session;

  beforeEach(async () => {
    openMock.mockClear();
    session = await startSession();
    cma.withOrganizations([fixtures.ORG]);
  });

  afterEach(async () => {
    await session.stop();
  });

  it('opens the deployment recorded in .cs-launch.json without calling the API', async () => {
    await session.stop();
    session = await startSession({ launchConfigFile: fixtures.existingProjectConfigFile() });

    prompts.script([]);

    const result = await runCommand(Open, session.baseArgs);

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    expect(session.api.calls()).toHaveLength(0);
    expect(openMock).toHaveBeenCalledWith(`https://${fixtures.DEPLOYMENT_URL}`);
    expect(result.output).toContain(`https://${fixtures.DEPLOYMENT_URL}`);
  });

  it.each([
    ['https-handler://my-site.contentstackapps.com'],
    ['vscode://extension/install'],
    ['file:///etc/hosts'],
    ['javascript:alert(1)'],
  ])('opens nothing and prints no deployment URL when .cs-launch.json holds %p', async (deploymentUrl) => {
    await session.stop();
    session = await startSession({
      launchConfigFile: fixtures.existingProjectConfigFile({
        deployments: [{ ...fixtures.deploymentNode(), deploymentUrl }],
      }),
    });

    prompts.script([]);

    const result = await runCommand(Open, session.baseArgs);

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('Website URL not found');
    expect(result.output).not.toContain('Deployment URL');
    expect(session.api.calls()).toHaveLength(0);
    expect(openMock).not.toHaveBeenCalled();
  });

  it('opens an http deployment URL recorded in .cs-launch.json as it is', async () => {
    await session.stop();
    session = await startSession({
      launchConfigFile: fixtures.existingProjectConfigFile({
        deployments: [{ ...fixtures.deploymentNode(), deploymentUrl: 'http://plain.example.test' }],
      }),
    });

    prompts.script([]);

    const result = await runCommand(Open, session.baseArgs);

    expect(result.exitCode).toBe(0);
    expect(session.api.calls()).toHaveLength(0);
    expect(openMock).toHaveBeenCalledWith('http://plain.example.test');
    expect(result.output).toContain('http://plain.example.test');
  });

  it('resolves the environment through the API when --environment is given', async () => {
    session.api.on('Projects', fixtures.projectsResponse()).on('Environments', fixtures.environmentsResponse());

    prompts.script([]);

    const result = await runCommand(Open, [
      ...session.baseArgs,
      '--org',
      fixtures.ORG.uid,
      '--project',
      fixtures.PROJECT_UID,
      '--environment',
      fixtures.ENVIRONMENT_NAME,
    ]);

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    expect(session.api.operationSequence()).toEqual(['Projects', 'Environments']);
    expect(openMock).toHaveBeenCalledWith(`https://${fixtures.DEPLOYMENT_URL}`);
  });

  it('exits non-zero when the environment has no deployment to open', async () => {
    session.api.on('Projects', fixtures.projectsResponse()).on(
      'Environments',
      fixtures.environmentsResponse([
        fixtures.environmentNode({
          deployments: { __typename: 'DeploymentConnection', edges: [] },
        }),
      ]),
    );

    prompts.script([]);

    const result = await runCommand(Open, [
      ...session.baseArgs,
      '--org',
      fixtures.ORG.uid,
      '--project',
      fixtures.PROJECT_UID,
      '--environment',
      fixtures.ENVIRONMENT_NAME,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('Website URL not found');
    expect(openMock).not.toHaveBeenCalled();
  });
});
