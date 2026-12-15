import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import config from '../config';
import { findUploadFiles, skippedLinkLines } from './upload-files';

describe('upload-files', () => {
  let sandbox: string;
  let projectRoot: string;

  const writeFile = (path: string, contents = 'placeholder'): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const writeProjectFile = (relativePath: string): void => writeFile(join(projectRoot, relativePath));
  const linkInProject = (relativePath: string, target: string): void => {
    mkdirSync(dirname(join(projectRoot, relativePath)), { recursive: true });
    symlinkSync(target, join(projectRoot, relativePath));
  };
  const find = () => findUploadFiles(projectRoot, config.fileUploadConfig);

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'upload-files-'));
    projectRoot = join(sandbox, 'project');
    mkdirSync(projectRoot);
  });

  afterEach(() => {
    rmSync(sandbox, { recursive: true, force: true });
  });

  it('should list every kept file by its path inside the project, sorted', () => {
    writeProjectFile('package.json');
    writeProjectFile('src/pages/index.ts');
    writeProjectFile('src/.env');
    writeProjectFile('node_modules/pkg/index.js');

    expect(find()).toEqual({ files: ['package.json', 'src/pages/index.ts'], skippedLinks: [] });
  });

  it('should skip links that point outside the project and list nothing from behind them', () => {
    writeProjectFile('package.json');
    writeFile(join(sandbox, 'home/.aws/credentials'));
    writeFile(join(sandbox, 'project-sibling/secret.txt'));
    linkInProject('credentials', '../home/.aws/credentials');
    linkInProject('src/home', join(sandbox, 'home'));
    linkInProject('sibling.txt', '../project-sibling/secret.txt');

    expect(find()).toEqual({
      files: ['package.json'],
      skippedLinks: [
        { path: 'credentials', reason: 'outside' },
        { path: 'sibling.txt', reason: 'outside' },
        { path: 'src/home', reason: 'outside' },
      ],
    });
  });

  it('should list a link that points inside the project under the link path, file or folder', () => {
    writeProjectFile('shared/theme.css');
    linkInProject('apps/web/theme.css', '../../shared/theme.css');
    linkInProject('apps/web/shared', join(projectRoot, 'shared'));

    expect(find()).toEqual({
      files: ['apps/web/shared/theme.css', 'apps/web/theme.css', 'shared/theme.css'],
      skippedLinks: [],
    });
  });

  it('should skip a link whose target is missing as broken, without throwing', () => {
    writeProjectFile('package.json');
    linkInProject('gone.txt', './missing.txt');

    expect(find()).toEqual({ files: ['package.json'], skippedLinks: [{ path: 'gone.txt', reason: 'broken' }] });
  });

  it('should skip links that lead back into a folder containing them, or to each other, as loops', () => {
    writeProjectFile('src/index.ts');
    linkInProject('src/up', '..');
    linkInProject('src/self', '.');
    linkInProject('ping', './pong');
    linkInProject('pong', './ping');

    expect(find()).toEqual({
      files: ['src/index.ts'],
      skippedLinks: [
        { path: 'ping', reason: 'loop' },
        { path: 'pong', reason: 'loop' },
        { path: 'src/self', reason: 'loop' },
        { path: 'src/up', reason: 'loop' },
      ],
    });
  });

  it('should leave out, without reporting, a link whose target the exclusion rules leave out', () => {
    writeProjectFile('package.json');
    writeProjectFile('.env');
    writeProjectFile('node_modules/pkg/index.js');
    writeProjectFile('logs/build.log');
    writeProjectFile('src/logs/app.log');
    linkInProject('cfg', './.env');
    linkInProject('vendor', './node_modules');
    linkInProject('src/pkg.js', '../node_modules/pkg/index.js');
    linkInProject('src/build.log', '../logs/build.log');
    linkInProject('app.log', './src/logs/app.log');

    expect(find()).toEqual({ files: ['app.log', 'package.json', 'src/logs/app.log'], skippedLinks: [] });
  });

  it('should list the files of a project folder that is itself given as a link', () => {
    writeProjectFile('src/index.ts');
    linkInProject('src/copy.ts', './index.ts');
    linkInProject('src/root', projectRoot);
    symlinkSync(projectRoot, join(sandbox, 'alias'));

    expect(findUploadFiles(join(sandbox, 'alias'), config.fileUploadConfig)).toEqual({
      files: ['src/copy.ts', 'src/index.ts'],
      skippedLinks: [{ path: 'src/root', reason: 'loop' }],
    });
  });

  it('should list nothing when the project folder does not exist', () => {
    expect(findUploadFiles(join(sandbox, 'missing'), config.fileUploadConfig)).toEqual({
      files: [],
      skippedLinks: [],
    });
  });

  it('should word the skipped links one line per reason, and nothing when none were skipped', () => {
    const lines = skippedLinkLines([
      { path: 'gone.txt', reason: 'broken' },
      { path: 'credentials', reason: 'outside' },
      { path: 'src/up', reason: 'loop' },
      { path: 'src/home', reason: 'outside' },
    ]);

    expect(lines).toEqual([
      'Skipping 2 symbolic link(s) that point outside the project folder: credentials, src/home',
      'Skipping 1 symbolic link(s) that point to a folder containing them: src/up',
      'Skipping 1 broken symbolic link(s): gone.txt',
    ]);
    expect(skippedLinkLines([])).toEqual([]);
  });
});
