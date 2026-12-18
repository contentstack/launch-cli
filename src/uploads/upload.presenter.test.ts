import { PREPARING_ARCHIVE, excludedPathLines, skippedLinkLines, tokenWarningLines } from './upload.presenter';

describe('PREPARING_ARCHIVE', () => {
  it('announces the step in the present tense, because it is printed before the zip is built', () => {
    expect(PREPARING_ARCHIVE).toBe('Preparing zip file...');
  });
});

describe('skippedLinkLines', () => {
  it('words one line per reason, counting and naming the links, in the order outside, loop, broken', () => {
    const lines = skippedLinkLines([
      { path: 'shared', reason: 'outside' },
      { path: 'vendor/ui', reason: 'outside' },
      { path: 'self', reason: 'loop' },
      { path: 'old.html', reason: 'broken' },
    ]);

    expect(lines).toEqual([
      'Skipping 2 symbolic link(s) that point outside the project folder: shared, vendor/ui',
      'Skipping 1 symbolic link(s) that point to a folder containing them: self',
      'Skipping 1 broken symbolic link(s): old.html',
    ]);
  });

  it('words no line when nothing was skipped', () => {
    expect(skippedLinkLines([])).toEqual([]);
  });

  it('words a line only for a reason that has links', () => {
    expect(skippedLinkLines([{ path: 'old.html', reason: 'broken' }])).toEqual([
      'Skipping 1 broken symbolic link(s): old.html',
    ]);
  });

  it('keeps the order of the links given within a reason, whatever order the reasons arrive in', () => {
    const lines = skippedLinkLines([
      { path: 'old.html', reason: 'broken' },
      { path: 'b', reason: 'loop' },
      { path: 'a', reason: 'loop' },
      { path: 'shared', reason: 'outside' },
    ]);

    expect(lines).toEqual([
      'Skipping 1 symbolic link(s) that point outside the project folder: shared',
      'Skipping 2 symbolic link(s) that point to a folder containing them: b, a',
      'Skipping 1 broken symbolic link(s): old.html',
    ]);
  });
});

describe('excludedPathLines', () => {
  it('counts every left-out path and names each top-level path once, sorted by plain string comparison', () => {
    const lines = excludedPathLines(['.env.production', '.git', 'Library/.DS_Store', 'apps/api/.env', 'apps/web/node_modules']);

    expect(lines).toEqual(['Leaving out 5 blocked path(s): .env.production, .git, Library, apps']);
  });

  it('words no line when nothing was left out', () => {
    expect(excludedPathLines([])).toEqual([]);
  });

  it('words a line for a single left-out path', () => {
    expect(excludedPathLines(['.env'])).toEqual(['Leaving out 1 blocked path(s): .env']);
  });
});

describe('tokenWarningLines', () => {
  it('words one warning per file, naming the file and pointing to Launch environment variables', () => {
    const lines = tokenWarningLines(['.npmrc', 'apps/web/.yarnrc.yml']);

    expect(lines).toEqual([
      'Warning: .npmrc holds a literal token and will be uploaded. Remove it and set the value as a Launch environment variable, then reference it as ${VAR} in the file.',
      'Warning: apps/web/.yarnrc.yml holds a literal token and will be uploaded. Remove it and set the value as a Launch environment variable, then reference it as ${VAR} in the file.',
    ]);
  });

  it('words no line when no file holds a literal token', () => {
    expect(tokenWarningLines([])).toEqual([]);
  });
});
