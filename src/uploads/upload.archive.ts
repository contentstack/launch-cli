import AdmZip from 'adm-zip';
import type { Stats } from 'node:fs';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path';

import { UsageError } from '../core/errors';
import { NoUploadDirectoryError } from './upload.errors';

export const UPLOAD_EXCLUDED_NAMES: readonly string[] = [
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
  '.*.swp',
  '.DS_Store',
  '.wafpicke-*',
  '.wafpickle-*',
  '.lock-wscript',
  '.env',
  '.env.*',
  '.venv',
  'venv',
  '__pycache__',
  '.yarn/cache',
  'npm-debug.log',
  'config.gypi',
  'node_modules',
  '.pnp.*',
  '.cs-launch.json',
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
  '.pgpass',
  '.netrc',
  '.git-credentials',
  '*.tfstate',
  '*.tfstate.backup',
  '*.tfvars',
  '.terraform',
  'cypress.env.json',
  '.idea',
  '.vscode',
  '.htpasswd',
];

export interface ArchivedDirectory {
  buffer: Buffer;
  entries: string[];
  skippedLinks: SkippedLink[];
  excluded: string[];
  tokenWarnings: string[];
}

export type SkippedLinkReason = 'outside' | 'loop' | 'broken';

export interface SkippedLink {
  path: string;
  reason: SkippedLinkReason;
}

export const ROOT_ONLY_EXCLUDED_NAMES: readonly string[] = ['logs', '*.zip'];

type SegmentMatcher = (segment: string) => boolean;

function segmentMatcher(pattern: string): SegmentMatcher {
  if (!pattern.includes('*')) {
    return (segment) => segment === pattern;
  }

  const expression = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

  return (segment) => expression.test(segment);
}

function pathMatcher(entry: string): SegmentMatcher[] {
  return entry.split('/').map(segmentMatcher);
}

const excludedAnywhere = UPLOAD_EXCLUDED_NAMES.map(pathMatcher);
const excludedAtRoot = ROOT_ONLY_EXCLUDED_NAMES.map(pathMatcher);

function startsWith(segments: readonly string[], start: number, matchers: readonly SegmentMatcher[]): boolean {
  return matchers.every((matches, offset) => matches(segments[start + offset]));
}

export function isExcludedName(relative: string): boolean {
  const segments = relative.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');

  return (
    excludedAtRoot.some((matchers) => startsWith(segments, 0, matchers)) ||
    segments.some((_, start) => excludedAnywhere.some((matchers) => startsWith(segments, start, matchers)))
  );
}

const TOKEN_FILE_NAMES: readonly string[] = ['.npmrc', '.yarnrc.yml'];

const ENVIRONMENT_REFERENCE = '${';
const FALLBACK_REFERENCE = /\$\{[^}:-]*:?-[^}]+\}/;
const TRAILING_COMMENT = /\s+#.*$/;
const EMPTY_VALUES: readonly string[] = ['', '~', 'null'];

const TOKEN_ASSIGNMENT =
  /^\s*(?:[^\s#;]*:)?["']?(_authToken|_auth|_password|npmAuthToken|npmAuthIdent)["']?\s*[:=]\s*(.*)$/;

function holdsLiteralToken(contents: string): boolean {
  return contents.split(/\r?\n/).some((line) => {
    const assignment = TOKEN_ASSIGNMENT.exec(line);

    if (!assignment) {
      return false;
    }

    const raw = assignment[2].replace(TRAILING_COMMENT, '').trim();
    const value = EMPTY_VALUES.includes(raw) ? '' : raw.replace(/^["']|["']$/g, '');

    if (value === '') {
      return false;
    }

    return !value.includes(ENVIRONMENT_REFERENCE) || FALLBACK_REFERENCE.test(value);
  });
}

interface Collected {
  files: Map<string, Stats>;
  links: SkippedLink[];
  excluded: string[];
}

interface Scan {
  root: string;
  realRoot: string;
  excluded: ReadonlySet<string>;
  found: Collected;
}

function directoryStats(root: string) {
  try {
    return statSync(root);
  } catch {
    return undefined;
  }
}

function noFilesToUpload(root: string): string {
  return `No files to upload were found in "${root}". Pass the project folder with --data-dir.`;
}

function unreadable(relative: string): UsageError {
  return new UsageError(
    `"${relative}" cannot be read. Fix its permissions or pass a different folder with --data-dir.`,
  );
}

function readable<T>(relative: string, read: () => T): T {
  try {
    return read();
  } catch {
    throw unreadable(relative);
  }
}

function follow(root: string, relative: string): { real: string; stats: Stats } | SkippedLinkReason {
  const path = join(root, relative);

  try {
    return { real: realpathSync.native(path), stats: statSync(path) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'loop' : 'broken';
  }
}

function isInside(realRoot: string, real: string): boolean {
  const relation = relativePath(realRoot, real);

  return relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

function reachesExcludedName(realRoot: string, real: string): boolean {
  return isExcludedName(relativePath(realRoot, real));
}

function skip(scan: Scan, path: string, reason: SkippedLinkReason): void {
  scan.found.links.push({ path, reason });
}

function collectLink(scan: Scan, relative: string, ancestors: ReadonlySet<string>): void {
  const followed = follow(scan.root, relative);

  if (typeof followed === 'string') {
    skip(scan, relative, followed);
    return;
  }

  if (!isInside(scan.realRoot, followed.real)) {
    skip(scan, relative, 'outside');
    return;
  }

  if (reachesExcludedName(scan.realRoot, followed.real) || scan.excluded.has(followed.real)) {
    scan.found.excluded.push(relative);
    return;
  }

  if (followed.stats.isFile()) {
    scan.found.files.set(relative, followed.stats);
    return;
  }

  if (!followed.stats.isDirectory()) {
    return;
  }

  if (ancestors.has(followed.real)) {
    skip(scan, relative, 'loop');
    return;
  }

  collect(scan, relative, followed.real, new Set([...ancestors, followed.real]));
}

function collect(scan: Scan, prefix: string, realDirectory: string, ancestors: ReadonlySet<string>): void {
  const { root, found } = scan;
  const listing = readable(prefix === '' ? root : prefix, () => readdirSync(join(root, prefix)));

  for (const entry of listing) {
    const relative = prefix === '' ? entry : `${prefix}/${entry}`;
    const realEntry = join(realDirectory, entry);

    if (isExcludedName(relative) || reachesExcludedName(scan.realRoot, realEntry) || scan.excluded.has(realEntry)) {
      found.excluded.push(relative);
      continue;
    }

    const stats = readable(relative, () => lstatSync(join(root, relative)));

    if (stats.isDirectory()) {
      collect(scan, relative, realEntry, new Set([...ancestors, realEntry]));
    } else if (stats.isSymbolicLink()) {
      collectLink(scan, relative, ancestors);
    } else if (stats.isFile()) {
      found.files.set(relative, stats);
    }
  }
}

function excludedLocations(path: string): string[] {
  return [realOrResolved(path), join(realOrResolved(dirname(path)), basename(path))];
}

function realOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export function archiveDirectory(root: string, excludedFiles: readonly string[] = []): ArchivedDirectory {
  const stats = directoryStats(root);

  if (stats === undefined || !stats.isDirectory()) {
    throw new NoUploadDirectoryError(noFilesToUpload(root));
  }

  const found: Collected = { files: new Map(), links: [], excluded: [] };
  const realRoot = realpathSync.native(root);
  collect(
    { root, realRoot, excluded: new Set(excludedFiles.flatMap(excludedLocations)), found },
    '',
    realRoot,
    new Set([realRoot]),
  );
  const entries = [...found.files.keys()].sort();

  if (entries.length === 0) {
    throw new NoUploadDirectoryError(noFilesToUpload(root));
  }

  const zip = new AdmZip();
  const tokenWarnings: string[] = [];

  for (const entry of entries) {
    const contents = readable(entry, () => readFileSync(join(root, entry)));
    zip.addFile(entry, contents, '', found.files.get(entry));

    if (TOKEN_FILE_NAMES.includes(basename(entry)) && holdsLiteralToken(contents.toString('utf8'))) {
      tokenWarnings.push(entry);
    }
  }

  const skippedLinks = found.links.sort((a, b) => Number(a.path > b.path) - Number(a.path < b.path));

  return { buffer: zip.toBuffer(), entries, skippedLinks, excluded: found.excluded.sort(), tokenWarnings };
}
