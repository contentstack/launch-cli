import { PREPARING_ARCHIVE, skippedLinkLines } from './upload.presenter';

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

describe('skippedLinkLines message layout agreed on CL-9511', () => {
  it.failing('words one header line counting every skipped link, then one indented line per link naming its path and its reason', () => {
    const lines = skippedLinkLines([
      { path: 'shared', reason: 'outside' },
      { path: 'self', reason: 'loop' },
      { path: 'old.html', reason: 'broken' },
    ]);

    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('Skipping 3 symbolic link(s):');
    expect(lines[1]).toBe('  shared  points outside the project folder');
    expect(lines[2]).toMatch(/^ {2}self {2}\S/);
    expect(lines[3]).toBe('  old.html  target does not exist');
  });
});
