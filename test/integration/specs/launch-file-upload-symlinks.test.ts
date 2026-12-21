import { randomUUID } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import Launch from '../../../src/commands/launch/index';
import { cma, fixtures, prompts, runCommand, Session, startSession } from '../harness';

const PROJECT_FILES = {
  'package.json': JSON.stringify({ name: 'integration-project', version: '1.0.0' }, null, 2),
  'public/index.html': '<!doctype html><title>integration</title>',
  'shared/theme.css': 'body { color: red; }',
  'shared/nested/deep.txt': 'deep',
  '.env': 'A=1',
};

describe('launch (FileUpload provider) symbolic links in the project', () => {
  let session: Session;
  let outsideDir: string;
  let marker: string;

  beforeEach(async () => {
    session = await startSession({
      files: PROJECT_FILES,
      launchConfigFile: fixtures.existingProjectConfigFile({ projectType: 'FILEUPLOAD' }),
    });
    cma.withOrganizations([fixtures.ORG]);
    outsideDir = mkdtempSync(join(tmpdir(), 'launch-cli-itest-outside-'));
    marker = randomUUID();
    mkdirSync(join(outsideDir, 'home/.aws'), { recursive: true });
    writeFileSync(join(outsideDir, 'home/.aws/credentials'), marker, 'utf8');
    writeFileSync(join(outsideDir, 'outside-note.txt'), marker, 'utf8');
    session.api
      .on('Environments', fixtures.environmentsResponse())
      .on('CreateSignedUploadUrl', fixtures.signedUploadUrlResponse(`${session.api.baseUrl}/upload/bundle.zip`))
      .on('CreateDeployment', fixtures.createDeploymentResponse())
      .on('getDeploymentsById', fixtures.deploymentStatusResponse('LIVE'))
      .on('GetDeploymentLogsV2', fixtures.deploymentLogsV2Response(['Redeploy finished']));
    prompts.script([]);
  });

  afterEach(async () => {
    await session.stop();
    rmSync(outsideDir, { recursive: true, force: true });
  });

  const redeploy = (dataDir = session.projectDir) => runCommand(Launch, ['--data-dir', dataDir, '--redeploy-latest']);

  const zippedFiles = () => session.api.uploadedZipEntries().filter((entry) => !entry.endsWith('/'));

  it('adds nothing for file and folder links that point outside the project and reports them as skipped', async () => {
    symlinkSync(join(outsideDir, 'outside-note.txt'), join(session.projectDir, 'credentials'));
    symlinkSync(join(outsideDir, 'home'), join(session.projectDir, 'home-link'));

    const result = await redeploy();

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    session.api.assertNoUnhandledOperations();
    prompts.assertScriptFullyConsumed();
    expect(zippedFiles()).toEqual([
      'package.json',
      'public/index.html',
      'shared/nested/deep.txt',
      'shared/theme.css',
    ]);
    expect(zippedFiles().join('\n')).not.toContain('credentials');
    expect(zippedFiles().join('\n')).not.toContain('.aws');
    expect(result.output).toContain(
      'Skipping 2 symbolic link(s) that point outside the project folder: credentials, home-link',
    );
    expect(result.output).not.toContain(marker);
  });

  it('uploads links to files and folders inside the project under the link path', async () => {
    symlinkSync(join(session.projectDir, 'shared/theme.css'), join(session.projectDir, 'theme.css'));
    symlinkSync('shared', join(session.projectDir, 'assets'));

    const result = await redeploy();

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    session.api.assertNoUnhandledOperations();
    prompts.assertScriptFullyConsumed();
    expect(zippedFiles()).toEqual([
      'assets/nested/deep.txt',
      'assets/theme.css',
      'package.json',
      'public/index.html',
      'shared/nested/deep.txt',
      'shared/theme.css',
      'theme.css',
    ]);
    expect(result.output).not.toContain('Skipping');
  });

  it('skips broken and looping links without an error or a hang and still uploads the rest', async () => {
    symlinkSync(join(session.projectDir, 'missing-target'), join(session.projectDir, 'dangling'));
    symlinkSync(join(session.projectDir, 'shared'), join(session.projectDir, 'shared/again'));
    symlinkSync('self-a', join(session.projectDir, 'self-b'));
    symlinkSync('self-b', join(session.projectDir, 'self-a'));

    const result = await redeploy();

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    session.api.assertNoUnhandledOperations();
    prompts.assertScriptFullyConsumed();
    expect(zippedFiles()).toEqual([
      'package.json',
      'public/index.html',
      'shared/nested/deep.txt',
      'shared/theme.css',
    ]);
    expect(result.output).toContain('Skipping 1 broken symbolic link(s): dangling');
    expect(result.output).toContain('shared/again');
    expect(result.output).toContain('self-a');
  });

  it('leaves out a link whose target the exclusion rules leave out', async () => {
    symlinkSync(join(session.projectDir, '.env'), join(session.projectDir, 'config.env'));

    const result = await redeploy();

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    session.api.assertNoUnhandledOperations();
    prompts.assertScriptFullyConsumed();
    expect(zippedFiles()).not.toContain('config.env');
    expect(zippedFiles()).not.toContain('.env');
    expect(result.output).not.toContain('Skipping');
  });

  it('still uploads a project folder that is itself given as a link', async () => {
    const linkedProject = join(outsideDir, 'project-link');
    symlinkSync(session.projectDir, linkedProject);
    symlinkSync(join(outsideDir, 'outside-note.txt'), join(session.projectDir, 'credentials'));

    const result = await redeploy(linkedProject);

    expect(result.error).toBeUndefined();
    expect(result.exitCode).toBe(0);
    session.api.assertNoUnhandledOperations();
    prompts.assertScriptFullyConsumed();
    expect(resolve(linkedProject)).not.toBe(session.projectDir);
    expect(zippedFiles()).toEqual([
      'package.json',
      'public/index.html',
      'shared/nested/deep.txt',
      'shared/theme.css',
    ]);
    expect(result.output).toContain('Skipping 1 symbolic link(s) that point outside the project folder: credentials');
  });
});
