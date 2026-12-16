import { MALFORMED_CODE } from '../transport/envelope';
import type { ProjectRepository } from './environment.rules';
import { gitScopeOf } from './environment.rules';

const ORG = 'org1';
const PROJECT_UID = 'a'.repeat(24);

describe('gitScopeOf', () => {
  it('scopes a GitHub project to its owner namespace and repository name without a project uid', () => {
    const scope = gitScopeOf(
      ORG,
      { gitProvider: 'GitHub', repositoryName: 'octo-user/site', username: 'octo-user' },
      PROJECT_UID,
    );

    expect(scope).toStrictEqual({
      org: ORG,
      provider: 'GitHub',
      namespace: 'octo-user',
      repoName: 'octo-user/site',
    });
  });

  it('scopes an external Git project to its project uid and the repository name unchanged, with no namespace', () => {
    const scope = gitScopeOf(
      ORG,
      {
        gitProvider: 'ExternalGitProvider',
        providerName: 'Bitbucket',
        repositoryName: 'acme/shop',
        username: 'someone-else',
      },
      PROJECT_UID,
    );

    expect(scope).toStrictEqual({
      org: ORG,
      provider: 'ExternalGitProvider',
      repoName: 'acme/shop',
      projectUid: PROJECT_UID,
    });
  });

  it('scopes an external Git project that carries no owner, since the owner is not part of its scope', () => {
    const scope = gitScopeOf(ORG, { gitProvider: 'ExternalGitProvider', repositoryName: 'acme/shop' }, PROJECT_UID);

    expect(scope).toStrictEqual({
      org: ORG,
      provider: 'ExternalGitProvider',
      repoName: 'acme/shop',
      projectUid: PROJECT_UID,
    });
  });

  it('treats a project that names no provider as GitHub', () => {
    const scope = gitScopeOf(ORG, { repositoryName: 'octo-user/site', username: 'octo-user' }, PROJECT_UID);

    expect(scope).toStrictEqual({
      org: ORG,
      provider: 'GitHub',
      namespace: 'octo-user',
      repoName: 'octo-user/site',
    });
  });

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['whitespace', '  '],
  ])('treats a project whose provider is %s as GitHub', (_label, gitProvider) => {
    const scope = gitScopeOf(
      ORG,
      { gitProvider, repositoryName: 'octo-user/site', username: 'octo-user' } as unknown as ProjectRepository,
      PROJECT_UID,
    );

    expect(scope).toStrictEqual({
      org: ORG,
      provider: 'GitHub',
      namespace: 'octo-user',
      repoName: 'octo-user/site',
    });
  });

  it.each([
    ['no repository', undefined],
    ['a null repository', null],
    ['a null repository name', { gitProvider: 'GitHub', repositoryName: null, username: 'octo-user' }],
    ['a null owner', { gitProvider: 'GitHub', repositoryName: 'octo-user/site', username: null }],
    ['a null repository name on an external project', { gitProvider: 'ExternalGitProvider', repositoryName: null }],
    ['no repository name', { gitProvider: 'GitHub', username: 'octo-user' }],
    ['a blank repository name', { gitProvider: 'GitHub', repositoryName: ' ', username: 'octo-user' }],
    ['no owner', { gitProvider: 'GitHub', repositoryName: 'octo-user/site' }],
    ['a blank owner', { gitProvider: 'GitHub', repositoryName: 'octo-user/site', username: '' }],
    ['no repository name on an external project', { gitProvider: 'ExternalGitProvider', username: 'acme' }],
  ])('refuses a Git project with %s as a malformed response', (_label, repository) => {
    expect(() => gitScopeOf(ORG, repository as ProjectRepository | undefined, PROJECT_UID)).toThrow(
      expect.objectContaining({
        code: MALFORMED_CODE,
        errors: [
          expect.objectContaining({
            message: 'Unexpected response: a Git project without its repository name and owner.',
          }),
        ],
      }),
    );
  });
});
