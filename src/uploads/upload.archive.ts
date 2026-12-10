import AdmZip from 'adm-zip';
import type { Stats } from 'node:fs';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path';

import { UsageError } from '../core/errors';
import { NoUploadDirectoryError } from './upload.errors';

export const UPLOAD_EXCLUDED_NAMES: readonly string[] = [
  'node_modules',
  '.git',
  '.env',
  '.env.local',
  '.next',
  'logs',
  '.vscode',
  '.cs-launch.json',
];

export interface ArchivedDirectory {
  buffer: Buffer;
  entries: string[];
  skippedLinks: SkippedLink[];
}

export type SkippedLinkReason = 'outside' | 'loop' | 'broken';

export interface SkippedLink {
  path: string;
  reason: SkippedLinkReason;
}

export const ROOT_ONLY_EXCLUDED_NAMES: readonly string[] = ['logs'];

export function isExcludedName(name: string, atRoot: boolean): boolean {
  if (ROOT_ONLY_EXCLUDED_NAMES.includes(name) || name.endsWith('.zip')) {
    return atRoot;
  }

  return UPLOAD_EXCLUDED_NAMES.includes(name);
}

interface Collected {
  files: Map<string, Stats>;
  links: SkippedLink[];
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
  return `No files to upload were found in "${root}". Pass your project folder with --data-dir.`;
}

function unreadable(relative: string): UsageError {
  return new UsageError(
    `The file "${relative}" cannot be read. Fix its permissions or pass a different folder with --data-dir.`,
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
  return relativePath(realRoot, real)
    .split(sep)
    .some((segment, index) => isExcludedName(segment, index === 0));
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
  const listing = readable(prefix === '' ? '.' : prefix, () => readdirSync(join(root, prefix)));

  for (const entry of listing) {
    if (isExcludedName(entry, prefix === '')) {
      continue;
    }

    const relative = prefix === '' ? entry : `${prefix}/${entry}`;
    const realEntry = join(realDirectory, entry);

    if (scan.excluded.has(realEntry)) {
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

  const found: Collected = { files: new Map(), links: [] };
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

  for (const entry of entries) {
    zip.addFile(entry, readable(entry, () => readFileSync(join(root, entry))), '', found.files.get(entry));
  }

  const skippedLinks = found.links.sort((a, b) => Number(a.path > b.path) - Number(a.path < b.path));

  return { buffer: zip.toBuffer(), entries, skippedLinks };
}
