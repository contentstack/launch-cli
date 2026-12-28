import { githubAdapter as cliUtilitiesJestMock } from '../test/mocks/cli-utilities';
import GitHub from './github';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe('checkUserGitHubAccess with a real git process', () => {
  let workDir: string;
  let remoteDir: string;
  let logMock: jest.Mock;
  let exitMock: jest.Mock;

  const createInstance = (defaultBranch: string) =>
    new GitHub({
      config: { projectBasePath: workDir, repository: { defaultBranch } },
      log: logMock,
      exit: exitMock,
    } as any);

  const prepareRepo = (branch: string) => {
    git(workDir, 'init', '--quiet', '--initial-branch', branch);
    git(workDir, 'config', 'user.email', 'qa@example.com');
    git(workDir, 'config', 'user.name', 'QA');
    git(workDir, 'config', 'commit.gpgsign', 'false');
    git(workDir, 'commit', '--quiet', '--allow-empty', '--message', 'initial commit');
    git(workDir, 'remote', 'add', 'origin', remoteDir);
    git(workDir, 'push', '--quiet', 'origin', branch);
  };

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'launch-cli-access-work-'));
    remoteDir = mkdtempSync(join(tmpdir(), 'launch-cli-access-remote-'));
    execFileSync('git', ['init', '--bare', '--quiet', remoteDir], { stdio: 'ignore' });
    logMock = jest.fn();
    exitMock = jest.fn();
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(remoteDir, { recursive: true, force: true });
  });

  it('should verify write access for an ordinary branch name', async () => {
    prepareRepo('main');

    const result = await createInstance('main').checkUserGitHubAccess();

    expect(result).toBe(true);
    expect(logMock).toHaveBeenCalledWith('User access verified', 'info');
    expect(exitMock).not.toHaveBeenCalled();
  });

  it('should run nothing but git when the branch name holds shell syntax', async () => {
    const branch = 'main$(touch${IFS}injected-subshell);touch${IFS}injected-semicolon;#';
    prepareRepo(branch);

    const result = await createInstance(branch).checkUserGitHubAccess();

    expect(result).toBe(true);
    expect(existsSync(join(workDir, 'injected-subshell'))).toBe(false);
    expect(existsSync(join(workDir, 'injected-semicolon'))).toBe(false);
    expect(logMock).toHaveBeenCalledWith('User access verified', 'info');
    expect(exitMock).not.toHaveBeenCalled();
  });

  it('should not let git read a branch name starting with a dash as an option', async () => {
    prepareRepo('main');

    const exited = new Promise<void>((resolve) => exitMock.mockImplementation(() => resolve()));

    createInstance('--receive-pack=touch injected-option').checkUserGitHubAccess();
    await exited;

    expect(existsSync(join(workDir, 'injected-option'))).toBe(false);
    expect(logMock).toHaveBeenCalledWith('You do not have write access for the selected repo', 'error');
    expect(logMock).not.toHaveBeenCalledWith('User access verified', 'info');
    expect(exitMock).toHaveBeenCalledWith(0);
  });
});
