import config from '../config';
import { isExcludedFromUpload } from './upload-exclusions';

const GROUP_A = [
  '.hg',
  '.git',
  '.gitmodules',
  '.svn',
  'CVS',
  '.cache',
  '.next',
  '.now',
  '.vercel',
  '.npmignore',
  '.dockerignore',
  '.index.ts.swp',
  '.DS_Store',
  '.wafpicke-1',
  '.wafpickle-1',
  '.lock-wscript',
  '.env.local',
  '.env.production.local',
  '.venv',
  'venv',
  '__pycache__',
  '.yarn/cache',
  'npm-debug.log',
  'config.gypi',
  'node_modules',
  '.pnp.cjs',
  '.pnp.loader.mjs',
];

const GROUP_C = [
  '.env',
  '.env.production',
  '.env.development',
  '.env.example',
  '.dev.vars',
  '.wrangler',
  '.netlify',
  '.firebase',
  '.firebaserc',
  '.amplify',
  '.serverless',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.docker/config.json',
  '.ssh',
  'id_rsa',
  'id_ecdsa',
  'id_ed25519',
  '.netrc',
  '.git-credentials',
  '.htpasswd',
  'terraform.tfstate',
  'terraform.tfstate.backup',
  'prod.tfvars',
  '.terraform',
  'cypress.env.json',
  '.idea',
  '.vscode',
];

const KEPT = [
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  'bunfig.toml',
  '.gitignore',
  '.pnpmfile.cjs',
  'launch.json',
  'functions/hello.js',
  'venv-setup/README.md',
  'node_modules-explained.html',
  'environment.html',
  'docs/environment.html',
];

describe('upload-exclusions coverage of the CL-9562 leave-out list', () => {
  it('should exclude every Group A and Group C entry at the project root and at depth', () => {
    const entries = [...GROUP_A, ...GROUP_C];

    const atRoot = entries.map((entry) => isExcludedFromUpload(`${entry}/inner/file.txt`, config.fileUploadConfig));
    const rootEntries = entries.map((entry) => isExcludedFromUpload(entry, config.fileUploadConfig));
    const nested = entries.map((entry) => isExcludedFromUpload(`apps/web/${entry}`, config.fileUploadConfig));
    const deepInside = entries.map((entry) =>
      isExcludedFromUpload(`packages/a/${entry}/inner/file.txt`, config.fileUploadConfig),
    );

    expect(atRoot).toEqual(entries.map(() => true));
    expect(rootEntries).toEqual(entries.map(() => true));
    expect(nested).toEqual(entries.map(() => true));
    expect(deepInside).toEqual(entries.map(() => true));
  });

  it('should keep the package manager files, launch files and look alike names at the root and at depth', () => {
    const atRoot = KEPT.map((path) => isExcludedFromUpload(path, config.fileUploadConfig));
    const nested = KEPT.map((path) => isExcludedFromUpload(`apps/web/${path}`, config.fileUploadConfig));

    expect(atRoot).toEqual(KEPT.map(() => false));
    expect(nested).toEqual(KEPT.map(() => false));
  });

  it('should exclude logs and zip files only at the project root', () => {
    const excluded = ['logs', 'logs/app.log', 'bundle.zip', 'old.zip/x'];
    const kept = ['apps/logs/app.log', 'assets/bundle.zip', 'apps/web/archive.zip', 'logs-archive/a.txt'];

    const excludedResults = excluded.map((path) => isExcludedFromUpload(path, config.fileUploadConfig));
    const keptResults = kept.map((path) => isExcludedFromUpload(path, config.fileUploadConfig));

    expect(excludedResults).toEqual(excluded.map(() => true));
    expect(keptResults).toEqual(kept.map(() => false));
  });

  it('should keep .cs-launch.json out and list the token files the warning inspects', () => {
    const excluded = isExcludedFromUpload('.cs-launch.json', config.fileUploadConfig);

    expect(excluded).toBe(true);
    expect(config.fileUploadConfig.tokenFiles).toEqual(['.npmrc', '.yarnrc.yml']);
  });
});
