import type { UxLike } from '../core/prompt';
import type { ApiSurface } from '../resources';
import { findRepository, repositorySearchTerm } from './git.prompt';
import { askBranch } from './git.prompt';

const GIT = { org: 'org1', provider: 'GitHub', namespace: 'my-org' };

function deps(answers: unknown[], branches?: unknown) {
  const asked: unknown[] = [];
  const printed: string[] = [];
  const requested: unknown[] = [];
  let index = 0;

  const ux: UxLike = {
    print: (message: string) => {
      printed.push(message);
    },
    inquire: async (payload: unknown) => {
      asked.push(payload);
      const answer = answers[index];
      index += 1;
      return answer as never;
    },
  };

  const api = {
    git: {
      branches: async (params: unknown) => {
        requested.push(params);
        return branches;
      },
    },
  } as unknown as ApiSurface;

  return { deps: { api, ux }, asked, printed, requested };
}

describe('askBranch', () => {
  it('offers the branches the API returned with the default branch pre-selected', async () => {
    const { deps: d, asked, requested } = deps(['develop'], {
      pagination: { count: 2, limit: 100 },
      branches: [{ name: 'main' }, { name: 'develop' }],
    });

    await expect(askBranch(d, { ...GIT, repoName: 'my-org/my-repo' }, 'main')).resolves.toBe('develop');
    expect(requested[0]).toEqual({ ...GIT, repoName: 'my-org/my-repo', limit: 100, skip: 0 });
    expect(asked[0]).toEqual({
      type: 'list',
      name: 'value',
      message: 'Choose a branch',
      choices: [
        { name: 'main', value: 'main' },
        { name: 'develop', value: 'develop' },
      ],
      default: 'main',
      loop: false,
      pageSize: 2,
    });
  });

  it('lists the pre-selected branch first when the first page does not include it, so Enter keeps it', async () => {
    const { deps: d, asked } = deps(['release/x'], {
      pagination: { count: 340, limit: 100 },
      branches: [{ name: 'main' }, { name: 'develop' }],
    });

    await expect(askBranch(d, { ...GIT, repoName: 'my-org/my-repo' }, 'release/x')).resolves.toBe('release/x');
    expect((asked[0] as { choices: unknown; default: unknown }).choices).toEqual([
      { name: 'release/x', value: 'release/x' },
      { name: 'main', value: 'main' },
      { name: 'develop', value: 'develop' },
    ]);
    expect((asked[0] as { default: unknown }).default).toBe('release/x');
  });

  it.each([[''], ['  ']])('adds no blank choice when the pre-selected branch is %p', async (initial) => {
    const { deps: d, asked } = deps(['main'], { pagination: { count: 1, limit: 100 }, branches: [{ name: 'main' }] });

    await askBranch(d, { ...GIT, repoName: 'my-org/my-repo' }, initial);

    expect((asked[0] as { choices: unknown }).choices).toEqual([{ name: 'main', value: 'main' }]);
  });

  it('refuses when the repository has no usable branch', async () => {
    const { deps: d } = deps([], { pagination: { count: 0, limit: 100 }, branches: [{ name: '' }] });

    await expect(askBranch(d, { ...GIT, repoName: 'my-org/my-repo' })).rejects.toThrow(
      'No branches are available in "my-org/my-repo".',
    );
  });

  it('says how to reach a branch the first page did not show', async () => {
    const { deps: d, printed } = deps(['main'], { pagination: { count: 120, limit: 100 }, branches: [{ name: 'main' }] });

    await askBranch(d, { ...GIT, repoName: 'my-org/my-repo' });

    expect(printed).toEqual(['Showing the first 1 of 120 branches. To reach any other branch, use --branch <name>.']);
  });
});

describe('findRepository', () => {
  const repositories = [{ name: 'my-repo', fullName: 'My-Org/My-Repo' }];

  it('matches a full name however the clone url spelled it, since GitHub names ignore case', () => {
    expect(findRepository(repositories, 'my-org/my-repo')).toBe(repositories[0]);
    expect(findRepository(repositories, 'MY-ORG/MY-REPO')).toBe(repositories[0]);
  });

  it('falls back to the bare name, and still ignores case', () => {
    expect(findRepository([{ name: 'My-Repo' }], 'my-repo')).toEqual({ name: 'My-Repo' });
  });

  it('finds nothing when the name belongs to another repository', () => {
    expect(findRepository(repositories, 'my-org/other')).toBeUndefined();
    expect(findRepository([{}], 'my-repo')).toBeUndefined();
  });
});

describe('repositorySearchTerm', () => {
  it('searches on the repository name alone, which is what the API matches', () => {
    expect(repositorySearchTerm('my-org/my-repo')).toBe('my-repo');
    expect(repositorySearchTerm('my-repo')).toBe('my-repo');
  });
});
