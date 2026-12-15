import AdmZip from 'adm-zip';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UsageError } from '../core/errors';
import { UPLOAD_EXCLUDED_NAMES, archiveDirectory, isExcludedName } from './upload.archive';
import { NoUploadDirectoryError } from './upload.errors';

let root: string;
let outside: string;

function file(relative: string, contents = 'x'): void {
  const target = join(root, relative);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, contents);
}

function link(target: string, path: string, type: 'file' | 'dir'): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  symlinkSync(target, join(root, path), type);
}

function modeOf(zip: AdmZip, name: string): number {
  return ((zip.getEntry(name)?.header.attr ?? 0) >>> 16) & 0o777;
}

function namesIn(buffer: Buffer): string[] {
  return new AdmZip(buffer)
    .getEntries()
    .map((entry) => entry.entryName)
    .sort();
}

function permissionDenied(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: 'EACCES', errno: -13, path });
}

function denyAccessTo(method: 'readFileSync' | 'readdirSync', denied: string): jest.SpyInstance {
  const real = fs[method] as (...args: unknown[]) => unknown;
  return jest.spyOn(fs, method).mockImplementation(((path: unknown, ...rest: unknown[]) => {
    if (path === denied) {
      throw permissionDenied(denied);
    }
    return real(path, ...rest);
  }) as never);
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe('project archive', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'launch-archive-'));
    outside = mkdtempSync(join(tmpdir(), 'launch-archive-outside-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('zips the files in the directory, keeping their relative paths', () => {
    file('index.html', '<h1>site</h1>');
    file('src/app.js', 'console.log(1);');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html', 'src/app.js']);
    expect(namesIn(archived.buffer)).toEqual(['index.html', 'src/app.js']);
    expect(new AdmZip(archived.buffer).readAsText('index.html')).toBe('<h1>site</h1>');
  });

  it('excludes every named path at the top level', () => {
    file('index.html');
    for (const excluded of UPLOAD_EXCLUDED_NAMES) {
      file(`${excluded}/nested.txt`);
    }

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
  });

  it('excludes a named path nested deep in the tree, not only at the root', () => {
    file('index.html');
    file('packages/site/node_modules/left-pad/index.js');
    file('packages/site/.env');
    file('packages/site/.git/HEAD');
    file('packages/site/.next/build.js');
    file('packages/site/src/main.ts');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html', 'packages/site/src/main.ts']);
  });

  it('keeps a nested logs folder, because below the root it is source such as a route, and drops only the root one', () => {
    file('index.html');
    file('logs/run.log');
    file('app/logs/page.tsx');
    file('packages/site/logs/index.ts');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['app/logs/page.tsx', 'index.html', 'packages/site/logs/index.ts']);
  });

  it('leaves out a zip file at the root, as V1 did, and keeps one nested in the tree', () => {
    file('index.html');
    file('previous-upload.zip');
    file('assets/fonts.zip');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['assets/fonts.zip', 'index.html']);
  });

  it('keeps each file\'s permissions, so an executable script stays executable after the upload', () => {
    file('index.html');
    file('bin/build.sh', '#!/bin/sh');
    chmodSync(join(root, 'bin/build.sh'), 0o755);
    chmodSync(join(root, 'index.html'), 0o644);

    const zip = new AdmZip(archiveDirectory(root).buffer);

    expect(modeOf(zip, 'bin/build.sh')).toBe(0o755);
    expect(modeOf(zip, 'index.html')).toBe(0o644);
  });

  it('applies the exclusions across a large tree rather than only a small one', () => {
    for (let index = 0; index < 250; index += 1) {
      file(`pages/page-${index}.html`);
      file(`node_modules/pkg-${index}/index.js`);
      file(`logs/run-${index}.log`);
    }

    const archived = archiveDirectory(root);

    expect(archived.entries).toHaveLength(250);
    expect(archived.entries.every((entry) => entry.startsWith('pages/'))).toBe(true);
    expect(namesIn(archived.buffer)).toHaveLength(250);
  });

  it('leaves out a file it was told to exclude, however its path was spelled, and nothing else of that name', () => {
    file('launch.json', '{"uid":"p1"}');
    file('nested/launch.json');
    file('index.html');

    const archive = archiveDirectory(root, [join(root, 'nested', '..', 'launch.json')]);

    expect(archive.entries).toEqual(['index.html', 'nested/launch.json']);
    expect(namesIn(archive.buffer)).toEqual(['index.html', 'nested/launch.json']);
  });

  it('follows a link given as an absolute path to a file in the project and skips one given as an absolute path to the project as a loop', () => {
    file('index.html', '<h1>site</h1>');
    link(root, 'self', 'dir');
    link(join(root, 'index.html'), 'nested-link.html', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html', 'nested-link.html']);
    expect(new AdmZip(archived.buffer).readAsText('nested-link.html')).toBe('<h1>site</h1>');
    expect(archived.skippedLinks).toEqual([{ path: 'self', reason: 'loop' }]);
  });

  it('uploads a file link that points inside the project under the link path, with the content of its target', () => {
    file('assets/logo.png', 'PNG-BYTES');
    link('assets/logo.png', 'logo.png', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['assets/logo.png', 'logo.png']);
    expect(namesIn(archived.buffer)).toEqual(['assets/logo.png', 'logo.png']);
    expect(new AdmZip(archived.buffer).readAsText('logo.png')).toBe('PNG-BYTES');
    expect(archived.skippedLinks).toEqual([]);
  });

  it('uploads the files behind a folder link under the link path as well as under their real path', () => {
    file('content/docs/a.md', 'A');
    file('content/docs/guide/b.md', 'B');
    link('content/docs', 'docs', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['content/docs/a.md', 'content/docs/guide/b.md', 'docs/a.md', 'docs/guide/b.md']);
    expect(new AdmZip(archived.buffer).readAsText('docs/guide/b.md')).toBe('B');
    expect(archived.skippedLinks).toEqual([]);
  });

  it('skips a folder link that points outside the project and uploads nothing from behind it', () => {
    file('index.html');
    writeFileSync(join(outside, 'ui.js'), 'shared');
    link(outside, 'shared', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(namesIn(archived.buffer)).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'shared', reason: 'outside' }]);
  });

  it('skips a file link into a sibling folder whose name starts with the project folder name', () => {
    rmSync(root, { recursive: true });
    root = join(outside, 'site');
    file('index.html');
    mkdirSync(join(outside, 'site2'));
    writeFileSync(join(outside, 'site2', 'page.html'), 'other');
    link('../site2/page.html', 'page.html', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'page.html', reason: 'outside' }]);
  });

  it('skips a link whose target is missing as broken, without throwing', () => {
    file('index.html');
    link('missing.html', 'old.html', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'old.html', reason: 'broken' }]);
  });

  it('leaves out a link that points at an excluded file, so a link cannot carry a secret into the upload', () => {
    file('index.html');
    file('.env', 'KEY=value');
    file('.env.local', 'KEY=value');
    link('.env', 'secret.txt', 'file');
    link('.env.local', 'config.txt', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(namesIn(archived.buffer)).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('leaves out links into the git folder and the dependency folder, whether they name a file or the folder', () => {
    file('index.html');
    file('.git/config', '[core]');
    file('node_modules/pkg/index.js');
    link('.git/config', 'cfg', 'file');
    link('node_modules/pkg/index.js', 'dep', 'file');
    link('node_modules/pkg', 'deps', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('leaves out a link into an excluded folder nested below the root, judging every segment of the target', () => {
    file('index.html');
    file('packages/site/src/main.ts');
    file('packages/site/.git/config', '[core]');
    file('packages/site/node_modules/x/index.js');
    link('packages/site/.git/config', 'cfg', 'file');
    link('packages/site/node_modules/x', 'deps', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html', 'packages/site/src/main.ts']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('applies the root-only exclusions to a link target only when the target is at the root', () => {
    file('index.html');
    file('logs/run.log');
    file('previous-upload.zip');
    file('app/logs/page.tsx');
    file('assets/fonts.zip');
    link('logs/run.log', 'run.txt', 'file');
    link('previous-upload.zip', 'prev', 'file');
    link('app/logs/page.tsx', 'page.tsx', 'file');
    link('assets/fonts.zip', 'fonts', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['app/logs/page.tsx', 'assets/fonts.zip', 'fonts', 'index.html', 'page.tsx']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('leaves out a link whose own name is excluded, at the root and nested, even when its target is not', () => {
    file('public/env.txt', 'x');
    link('public/env.txt', '.env', 'file');
    link('../public/env.txt', 'src/.env', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['public/env.txt']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('uploads two folder links to the same folder under both link paths', () => {
    file('content/page.html', 'P');
    link('content', 'docs-a', 'dir');
    link('content', 'docs-b', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['content/page.html', 'docs-a/page.html', 'docs-b/page.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('skips a folder link that points up to a folder containing it, as a loop', () => {
    file('index.html');
    file('sub/page.html');
    link('..', 'sub/up', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html', 'sub/page.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'sub/up', reason: 'loop' }]);
  });

  it('follows two folder links that point at each other until each would re-enter a folder on its path', () => {
    file('a/x.html');
    file('b/y.html');
    link('../b', 'a/to-b', 'dir');
    link('../a', 'b/to-a', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['a/to-b/y.html', 'a/x.html', 'b/to-a/x.html', 'b/y.html']);
    expect(archived.skippedLinks).toEqual([
      { path: 'a/to-b/to-a', reason: 'loop' },
      { path: 'b/to-a/to-b', reason: 'loop' },
    ]);
  });

  it('skips two links that point at each other, which the operating system cannot resolve, as loops without throwing', () => {
    file('index.html');
    symlinkSync('b', join(root, 'a'));
    symlinkSync('a', join(root, 'b'));

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([
      { path: 'a', reason: 'loop' },
      { path: 'b', reason: 'loop' },
    ]);
  });

  it('skips a folder link that points at the project folder itself, as a loop', () => {
    file('index.html');
    link('.', 'self', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'self', reason: 'loop' }]);
  });

  it('gives a followed link the permissions of its target, not those of the link', () => {
    file('index.html');
    file('bin/build.sh', '#!/bin/sh');
    chmodSync(join(root, 'bin/build.sh'), 0o755);
    chmodSync(join(root, 'index.html'), 0o644);
    link('bin/build.sh', 'run.sh', 'file');
    link('index.html', 'home.html', 'file');

    const zip = new AdmZip(archiveDirectory(root).buffer);

    expect(modeOf(zip, 'run.sh')).toBe(0o755);
    expect(modeOf(zip, 'home.html')).toBe(0o644);
  });

  it('archives a project folder that is given as a symbolic link to a folder', () => {
    const realDir = join(outside, 'project');
    mkdirSync(join(realDir, 'src'), { recursive: true });
    writeFileSync(join(realDir, 'index.html'), 'I');
    writeFileSync(join(realDir, 'src', 'app.js'), 'A');
    link(realDir, 'project-link', 'dir');

    const archived = archiveDirectory(join(root, 'project-link'));

    expect(archived.entries).toEqual(['index.html', 'src/app.js']);
    expect(namesIn(archived.buffer)).toEqual(['index.html', 'src/app.js']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('leaves out an excluded file whether it is named by the real path or the link path of the project folder', () => {
    const realDir = join(outside, 'project');
    mkdirSync(join(realDir, 'src'), { recursive: true });
    writeFileSync(join(realDir, 'index.html'), 'I');
    writeFileSync(join(realDir, 'src', 'app.js'), 'A');
    writeFileSync(join(realDir, 'launch.json'), '{}');
    link(realDir, 'project-link', 'dir');
    const linkDir = join(root, 'project-link');

    const viaRealPath = archiveDirectory(linkDir, [join(realDir, 'launch.json')]);
    const viaLinkPath = archiveDirectory(realDir, [join(linkDir, 'launch.json')]);

    expect(viaRealPath.entries).toEqual(['index.html', 'src/app.js']);
    expect(viaLinkPath.entries).toEqual(['index.html', 'src/app.js']);
  });

  it('refuses a project folder given as a link to a file, and one given as a broken link, naming the path passed', () => {
    file('index.html');
    link('index.html', 'file-link', 'file');
    link('no-such-folder', 'gone-link', 'dir');

    const fileLink = join(root, 'file-link');
    const goneLink = join(root, 'gone-link');

    const viaFileLink = thrownBy(() => archiveDirectory(fileLink));
    const viaGoneLink = thrownBy(() => archiveDirectory(goneLink));

    expect(viaFileLink).toBeInstanceOf(NoUploadDirectoryError);
    expect((viaFileLink as Error).message).toBe(
      `No files to upload were found in "${fileLink}". Pass the project folder with --data-dir.`,
    );
    expect(viaGoneLink).toBeInstanceOf(NoUploadDirectoryError);
    expect((viaGoneLink as Error).message).toBe(
      `No files to upload were found in "${goneLink}". Pass the project folder with --data-dir.`,
    );
  });

  it('leaves out a --config file that is itself a link to a file elsewhere, without reporting it as a skipped link', () => {
    file('index.html');
    writeFileSync(join(outside, 'launch.json'), '{}');
    link(join(outside, 'launch.json'), 'launch.json', 'file');

    const archived = archiveDirectory(root, [join(root, 'launch.json')]);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('leaves out an excluded file that does not exist without failing, however its path was spelled', () => {
    file('index.html');

    const archived = archiveDirectory(root, [join(root, 'nested', '..', '.cs-launch.json')]);

    expect(archived.entries).toEqual(['index.html']);
  });

  it('leaves out a link to a file it was told to exclude', () => {
    file('index.html');
    file('launch.json', '{}');
    link('launch.json', 'cfg.json', 'file');

    const archived = archiveDirectory(root, [join(root, 'launch.json')]);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('follows links in a project folder reached through a link to its parent, whichever way the links spell the path', () => {
    rmSync(root, { recursive: true });
    root = join(outside, 'site');
    file('assets/logo.png', 'L');
    file('content/a.md', 'A');
    const alias = join(outside, 'alias');
    symlinkSync(outside, alias, 'dir');
    link(join(alias, 'site', 'assets', 'logo.png'), 'logo.png', 'file');
    link(join(realpathSync(outside), 'site', 'content'), 'docs', 'dir');

    const archived = archiveDirectory(join(alias, 'site'));

    expect(archived.entries).toEqual(['assets/logo.png', 'content/a.md', 'docs/a.md', 'logo.png']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('skips the links behind a folder link that lead outside, under each path the folder is reached by', () => {
    file('content/page.html');
    link(outside, 'content/ext', 'dir');
    link('content', 'docs', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['content/page.html', 'docs/page.html']);
    expect(archived.skippedLinks).toEqual([
      { path: 'content/ext', reason: 'outside' },
      { path: 'docs/ext', reason: 'outside' },
    ]);
  });

  it('lists skipped links sorted by path, whatever the reason', () => {
    file('index.html');
    link('missing.html', 'z-old.html', 'file');
    link(outside, 'a-shared', 'dir');
    link('..', 'm/self', 'dir');

    const archived = archiveDirectory(root);

    expect(archived.skippedLinks).toEqual([
      { path: 'a-shared', reason: 'outside' },
      { path: 'm/self', reason: 'loop' },
      { path: 'z-old.html', reason: 'broken' },
    ]);
  });

  it('orders skipped links by code unit, so an upper-case name comes before a lower-case one in every locale', () => {
    file('index.html');
    link('missing.html', 'a.html', 'file');
    link('missing.html', 'B.html', 'file');

    const archived = archiveDirectory(root);

    expect(archived.skippedLinks.map((skipped) => skipped.path)).toEqual(['B.html', 'a.html']);
  });

  it('leaves out a link to something that is neither a file nor a folder, as it does the thing itself', () => {
    file('index.html');
    execFileSync('mkfifo', [join(root, 'pipe')]);
    link('pipe', 'pipe-link', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([]);
  });

  it('skips as broken a link whose target cannot be resolved for a reason other than a missing target, without throwing', () => {
    file('index.html');
    link('index.html', 'home.html', 'file');
    const denied = join(root, 'home.html');
    const real = fs.realpathSync.native;
    const resolveLink = jest.spyOn(fs.realpathSync, 'native').mockImplementation(((path: unknown, ...rest: unknown[]) => {
      if (path === denied) {
        throw permissionDenied(denied);
      }
      return (real as (...args: unknown[]) => unknown)(path, ...rest);
    }) as never);

    const archived = archiveDirectory(root);

    expect(resolveLink).toHaveBeenCalledWith(denied);
    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'home.html', reason: 'broken' }]);
  });

  it('skips as broken a link that goes through a file as if it were a folder', () => {
    file('index.html');
    link('index.html/foo', 'x', 'file');

    const archived = archiveDirectory(root);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'x', reason: 'broken' }]);
  });

  const itWithoutRoot = process.getuid?.() === 0 ? it.skip : it;

  itWithoutRoot('skips as broken a link into a folder the process may not search, without throwing', () => {
    file('index.html');
    mkdirSync(join(outside, 'locked'));
    writeFileSync(join(outside, 'locked', 'secret.txt'), 'x');
    link(join(outside, 'locked', 'secret.txt'), 'peek.txt', 'file');
    chmodSync(join(outside, 'locked'), 0o000);

    const archived = archiveDirectory(root);
    chmodSync(join(outside, 'locked'), 0o755);

    expect(archived.entries).toEqual(['index.html']);
    expect(archived.skippedLinks).toEqual([{ path: 'peek.txt', reason: 'broken' }]);
  });

  it('refuses a path that is not a directory with a usage error naming --data-dir', () => {
    file('index.html');

    expect(() => archiveDirectory(join(root, 'index.html'))).toThrow(UsageError);
    expect(() => archiveDirectory(join(root, 'index.html'))).toThrow('--data-dir');
  });

  it('refuses a path that does not exist with a usage error naming it and --data-dir', () => {
    const missing = join(root, 'no-such-folder');

    expect(() => archiveDirectory(missing)).toThrow(UsageError);
    expect(() => archiveDirectory(missing)).toThrow(
      `No files to upload were found in "${missing}". Pass the project folder with --data-dir.`,
    );
  });

  it('marks a missing path, a file in place of a folder and an empty folder as having no uploadable directory', () => {
    file('index.html');

    expect(() => archiveDirectory(join(root, 'no-such-folder'))).toThrow(NoUploadDirectoryError);
    expect(() => archiveDirectory(join(root, 'index.html'))).toThrow(NoUploadDirectoryError);
    rmSync(join(root, 'index.html'));
    expect(() => archiveDirectory(root)).toThrow(NoUploadDirectoryError);
  });

  it('words a missing path, a file in place of a folder and an empty folder the same way', () => {
    file('index.html');
    const message = (folder: string): string => {
      try {
        archiveDirectory(folder);
        return 'no error';
      } catch (error) {
        return (error as Error).message.replace(folder, '<dir>');
      }
    };
    const empty = join(root, 'empty');
    mkdirSync(empty);

    expect(message(join(root, 'no-such-folder'))).toBe(
      'No files to upload were found in "<dir>". Pass the project folder with --data-dir.',
    );
    expect(message(join(root, 'index.html'))).toBe(
      'No files to upload were found in "<dir>". Pass the project folder with --data-dir.',
    );
    expect(message(empty)).toBe(
      'No files to upload were found in "<dir>". Pass the project folder with --data-dir.',
    );
  });

  it('refuses an empty directory rather than uploading an empty archive', () => {
    expect(() => archiveDirectory(root)).toThrow(UsageError);
    expect(() => archiveDirectory(root)).toThrow(`No files to upload were found in "${root}".`);
  });

  it('refuses a directory that holds nothing but excluded paths', () => {
    file('node_modules/left-pad/index.js');
    file('.git/HEAD');
    file('.cs-launch.json', '{}');

    expect(() => archiveDirectory(root)).toThrow(
      `No files to upload were found in "${root}". Pass the project folder with --data-dir.`,
    );
  });

  it('refuses with a usage error naming a file it could not read', () => {
    file('index.html');
    file('secret.txt');
    const secret = join(root, 'secret.txt');
    const readFile = denyAccessTo('readFileSync', secret);

    const failure = thrownBy(() => archiveDirectory(root));

    expect(readFile).toHaveBeenCalledWith(secret);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as UsageError).message).toBe(
      '"secret.txt" cannot be read. Fix its permissions or pass a different folder with --data-dir.',
    );
  });

  it('refuses with a usage error naming a directory it could not list', () => {
    file('index.html');
    file('locked/a.txt');
    const locked = join(root, 'locked');
    const readDirectory = denyAccessTo('readdirSync', locked);

    const failure = thrownBy(() => archiveDirectory(root));

    expect(readDirectory).toHaveBeenCalledWith(locked);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as UsageError).message).toBe(
      '"locked" cannot be read. Fix its permissions or pass a different folder with --data-dir.',
    );
  });

  it('names the folder as it was given when the folder itself could not be listed', () => {
    file('index.html');
    const readDirectory = denyAccessTo('readdirSync', root);

    const failure = thrownBy(() => archiveDirectory(root));

    expect(readDirectory).toHaveBeenCalledWith(root);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe(
      `"${root}" cannot be read. Fix its permissions or pass a different folder with --data-dir.`,
    );
  });

  it('names every path the story requires it to exclude', () => {
    expect(UPLOAD_EXCLUDED_NAMES).toEqual([
      'node_modules',
      '.git',
      '.env',
      '.env.local',
      '.next',
      'logs',
      '.vscode',
      '.cs-launch.json',
    ]);
    expect(isExcludedName('node_modules', true)).toBe(true);
    expect(isExcludedName('node_modules', false)).toBe(true);
    expect(isExcludedName('logs', true)).toBe(true);
    expect(isExcludedName('logs', false)).toBe(false);
    expect(isExcludedName('site.zip', true)).toBe(true);
    expect(isExcludedName('site.zip', false)).toBe(false);
    expect(isExcludedName('src', true)).toBe(false);
  });
});
