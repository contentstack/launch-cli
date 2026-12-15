import { randomUUID } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import config from '../config';
import { findExcludedPaths, findLiteralTokenFiles, isExcludedFromUpload } from './upload-exclusions';

const writeProjectFile = (root: string, relativePath: string, contents = 'placeholder'): void => {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
};

describe('upload-exclusions', () => {
  let projectRoot: string;

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'upload-exclusions-'));
  });

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true });
  });

  it('should exclude exact names at any depth', () => {
    const paths = [
      'node_modules/react/index.js',
      'apps/web/node_modules/a.js',
      '.git/HEAD',
      'packages/a/.next/cache.json',
      'apps/web/.env',
      '.dev.vars',
      '.ssh/id_rsa',
      'deploy/id_ed25519',
      'apps/api/__pycache__/m.pyc',
      'src/.DS_Store',
      '.idea/workspace.xml',
      '.vscode/settings.json',
      'apps/web/.cs-launch.json',
      'svc/config.gypi',
      'npm-debug.log',
    ];

    const results = paths.map((path) => isExcludedFromUpload(path));

    expect(results).toEqual(paths.map(() => true));
  });

  it('should exclude the pgpass file at any depth and list it in the config', () => {
    const name = '.pg' + 'pass';
    const paths = [name, `apps/api/${name}`];

    const results = paths.map((path) => isExcludedFromUpload(path));

    expect(results).toEqual([true, true]);
    expect(config.fileUploadConfig.exclude).toContain(name);
  });

  it('should exclude glob matches and keep non matching names', () => {
    const excluded = [
      '.env.production',
      '.env.example',
      'apps/web/.env.development',
      'apps/web/.env.staging.local',
      'src/.index.ts.swp',
      '.pnp.cjs',
      '.pnp.loader.mjs',
      '.wafpickle-7',
      '.wafpicke-3',
      'infra/prod.tfstate',
      'infra/prod.tfstate.backup',
      'infra/prod.tfvars',
    ];
    const kept = ['infra/main.tf', 'src/xenv.local'];

    const excludedResults = excluded.map((path) => isExcludedFromUpload(path));
    const keptResults = kept.map((path) => isExcludedFromUpload(path));

    expect(excludedResults).toEqual(excluded.map(() => true));
    expect(keptResults).toEqual(kept.map(() => false));
  });

  it('should match multi segment paths only as consecutive segments', () => {
    const excluded = [
      '.yarn/cache/pkg.zip',
      'packages/a/.yarn/cache/x.zip',
      '.config/gcloud/credentials.db',
      'apps/web/.docker/config.json',
    ];
    const kept = [
      '.yarn/releases/yarn-4.cjs',
      '.yarn/plugins/p.cjs',
      '.config/other.json',
      '.docker/daemon.json',
      'docker/config.json',
      'config.json',
      'cache/.yarn',
    ];

    const excludedResults = excluded.map((path) => isExcludedFromUpload(path));
    const keptResults = kept.map((path) => isExcludedFromUpload(path));

    expect(excludedResults).toEqual(excluded.map(() => true));
    expect(keptResults).toEqual(kept.map(() => false));
  });

  it('should normalise Windows separators and treat empty paths as kept', () => {
    const excluded = ['apps\\web\\.env', 'apps\\web\\node_modules\\a.js', '.yarn\\cache\\x.zip'];
    const kept = ['', '.', './'];

    const excludedResults = excluded.map((path) => isExcludedFromUpload(path));
    const keptResults = kept.map((path) => isExcludedFromUpload(path));

    expect(excludedResults).toEqual(excluded.map(() => true));
    expect(keptResults).toEqual(kept.map(() => false));
  });

  it('should keep package manager configuration and git ignore files', () => {
    const kept = [
      '.npmrc',
      '.yarnrc',
      '.yarnrc.yml',
      'bunfig.toml',
      '.gitignore',
      '.pnpmfile.cjs',
      'apps/web/.npmrc',
      'apps/web/.gitignore',
    ];

    const results = kept.map((path) => isExcludedFromUpload(path));

    expect(results).toEqual(kept.map(() => false));
  });

  it('should exclude logs and zip entries only at the project root', () => {
    const excluded = ['logs', 'logs/server.log', '1734000000000_site.zip', 'my.zip-tools/a.js'];
    const kept = ['apps/web/logs/app.log', 'src/logs.ts', 'assets/bundle.zip', 'public/downloads/guide.zip'];

    const excludedResults = excluded.map((path) => isExcludedFromUpload(path));
    const keptResults = kept.map((path) => isExcludedFromUpload(path));

    expect(excludedResults).toEqual(excluded.map(() => true));
    expect(keptResults).toEqual(kept.map(() => false));
    expect(config.fileUploadConfig.exclude).not.toContain('logs');
    expect(config.fileUploadConfig.excludeAtRoot).toEqual(['logs']);
  });

  it('should keep root launch.json and functions', () => {
    const kept = ['launch.json', 'functions/hello.js', 'functions/api/[id].js'];

    const results = kept.map((path) => isExcludedFromUpload(path));

    expect(results).toEqual(kept.map(() => false));
  });

  it('should keep look alike names and exclude real matches', () => {
    const kept = [
      'venv-setup/README.md',
      'docs/node_modules-explained.html',
      'environment.html',
      'src/env.ts',
      'my-venv/a.py',
      'git-hooks/pre-push',
      '.envrc',
    ];
    const excluded = ['venv/bin/python', 'apps/api/.venv/lib/x.py'];

    const keptResults = kept.map((path) => isExcludedFromUpload(path));
    const excludedResults = excluded.map((path) => isExcludedFromUpload(path));

    expect(keptResults).toEqual(kept.map(() => false));
    expect(excludedResults).toEqual(excluded.map(() => true));
  });

  it('should not throw on missing rule lists and still apply the root zip rule', () => {
    const emptyRules = {};
    const emptyExclude = { exclude: [] };

    const results = [
      isExcludedFromUpload('node_modules/a.js', emptyRules),
      isExcludedFromUpload('.env', emptyRules),
      isExcludedFromUpload('node_modules/a.js', emptyExclude),
      isExcludedFromUpload('.env', emptyExclude),
      isExcludedFromUpload('old.zip', emptyRules),
      isExcludedFromUpload('old.zip', emptyExclude),
    ];

    expect(results).toEqual([false, false, false, false, true, true]);
  });

  it('should list each excluded path once at its topmost match, sorted', () => {
    const files = [
      'node_modules/a/.env',
      'node_modules/b/index.js',
      'apps/web/.env',
      'apps/web/src/index.ts',
      '.yarn/cache/x.zip',
      '.yarn/releases/yarn.cjs',
      'logs/server.log',
      'apps/web/logs/app.log',
      'old.zip',
      '.env.production',
      'package.json',
    ];
    files.forEach((file) => writeProjectFile(projectRoot, file));

    const excluded = findExcludedPaths(projectRoot);

    expect(excluded).toEqual(['.env.production', '.yarn/cache', 'apps/web/.env', 'logs', 'node_modules', 'old.zip']);
  });

  it('should return empty lists when the project root does not exist', () => {
    const missingRoot = join(projectRoot, 'does-not-exist');

    const excluded = findExcludedPaths(missingRoot);
    const tokenFiles = findLiteralTokenFiles(missingRoot);

    expect(excluded).toEqual([]);
    expect(tokenFiles).toEqual([]);
  });

  it('should detect literal tokens in npmrc and yarnrc.yml without exposing them', () => {
    const npmToken = randomUUID();
    const yarnToken = randomUUID();
    writeProjectFile(
      projectRoot,
      '.npmrc',
      `registry=https://registry.npmjs.org/\r\n//registry.npmjs.org/:_authToken=${npmToken}\r\n`,
    );
    writeProjectFile(projectRoot, 'apps/web/.yarnrc.yml', `npmAuthToken: "${yarnToken}"\n`);

    const found = findLiteralTokenFiles(projectRoot);

    expect(found).toEqual(['.npmrc', 'apps/web/.yarnrc.yml']);
    expect(JSON.stringify(found)).not.toContain(npmToken);
    expect(JSON.stringify(found)).not.toContain(yarnToken);
  });

  it('should not warn on environment references, comments or empty values', () => {
    const commentedToken = randomUUID();
    const commentedPassword = randomUUID();
    const cases: [string, string][] = [
      ['.npmrc', '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n'],
      ['.npmrc', `# _authToken=${commentedToken}\n`],
      ['.npmrc', `; _password=${commentedPassword}\n`],
      ['.npmrc', '_auth=\n'],
      ['.npmrc', '//registry.npmjs.org/:_authToken=${NPM_TOKEN-}\n'],
      ['.npmrc', '//registry.npmjs.org/:_authToken=${NPM_TOKEN:-}\n'],
      ['.yarnrc.yml', 'npmAuthToken: "${NPM_TOKEN-}"\n'],
      ['.yarnrc.yml', 'npmAuthToken: "${NPM_TOKEN:-}"\n'],
    ];
    const caseRoots = cases.map((_, index) => join(projectRoot, `case-${index}`));
    cases.forEach(([file, contents], index) => writeProjectFile(caseRoots[index], file, contents));

    const results = caseRoots.map((caseRoot) => findLiteralTokenFiles(caseRoot));

    expect(results).toEqual(cases.map(() => []));
  });

  it('should warn on a literal npmrc password', () => {
    writeProjectFile(projectRoot, '.npmrc', `_password=${randomUUID()}\n`);

    const found = findLiteralTokenFiles(projectRoot);

    expect(found).toEqual(['.npmrc']);
  });

  it('should warn on quoted keys and on environment references with a non-empty fallback', () => {
    const cases: [string, string][] = [
      ['.yarnrc.yml', `"npmAuthToken": "${randomUUID()}"\n`],
      ['.yarnrc.yml', `'npmAuthToken': '${randomUUID()}'\n`],
      ['.npmrc', `//registry.npmjs.org/:_authToken=\${NPM_TOKEN:-${randomUUID()}}\n`],
      ['.npmrc', `//registry.npmjs.org/:_authToken=\${NPM_TOKEN-${randomUUID()}}\n`],
      ['.yarnrc.yml', `npmAuthToken: "\${NPM_TOKEN:-${randomUUID()}}"\n`],
    ];
    const caseRoots = cases.map((_, index) => join(projectRoot, `case-${index}`));
    cases.forEach(([file, contents], index) => writeProjectFile(caseRoots[index], file, contents));

    const results = caseRoots.map((caseRoot) => findLiteralTokenFiles(caseRoot));

    expect(results).toEqual(cases.map(([file]) => [file]));
  });

  it('should not warn on trailing comments after empty values or on tilde and null values', () => {
    const cases: [string, string][] = [
      ['.yarnrc.yml', 'npmAuthToken: "" # set in CI\n'],
      ['.yarnrc.yml', 'npmAuthToken: ~\n'],
      ['.yarnrc.yml', 'npmAuthToken: null\n'],
    ];
    const caseRoots = cases.map((_, index) => join(projectRoot, `case-${index}`));
    cases.forEach(([file, contents], index) => writeProjectFile(caseRoots[index], file, contents));

    const results = caseRoots.map((caseRoot) => findLiteralTokenFiles(caseRoot));

    expect(results).toEqual(cases.map(() => []));
  });

  it('should warn on a literal token that is followed by a trailing comment', () => {
    writeProjectFile(projectRoot, '.yarnrc.yml', `npmAuthToken: "${randomUUID()}" # local only\n`);

    const found = findLiteralTokenFiles(projectRoot);

    expect(found).toEqual(['.yarnrc.yml']);
  });

  it('should skip token files that are dangling symlinks or symlinks to folders', () => {
    const token = randomUUID();
    writeProjectFile(projectRoot, 'target-folder/readme.txt');
    symlinkSync(join(projectRoot, 'missing-target'), join(projectRoot, '.npmrc'));
    symlinkSync(join(projectRoot, 'target-folder'), join(projectRoot, '.yarnrc.yml'));
    writeProjectFile(projectRoot, 'apps/web/.npmrc', `_authToken=${token}\n`);

    const found = findLiteralTokenFiles(projectRoot);

    expect(found).toEqual(['apps/web/.npmrc']);
  });

  it('should not walk left out folders or inspect other config files for tokens', () => {
    writeProjectFile(projectRoot, 'node_modules/pkg/.npmrc', `_authToken=${randomUUID()}\n`);
    writeProjectFile(projectRoot, '.yarn/cache/.yarnrc.yml', `npmAuthToken: "${randomUUID()}"\n`);
    writeProjectFile(projectRoot, 'bunfig.toml', `token = "${randomUUID()}"\n`);
    writeProjectFile(projectRoot, '.yarnrc', `npmAuthToken "${randomUUID()}"\n`);

    const found = findLiteralTokenFiles(projectRoot);

    expect(found).toEqual([]);
  });
});
