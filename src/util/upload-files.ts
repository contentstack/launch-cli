import { existsSync, lstatSync, readdirSync, realpathSync, Stats, statSync } from 'fs';
import { isAbsolute, join, relative, sep } from 'path';

import { isExcludedFromUpload, UploadExclusionRules } from './upload-exclusions';

export type SkippedLinkReason = 'outside' | 'loop' | 'broken';

export type SkippedLink = { path: string; reason: SkippedLinkReason };

export type UploadFiles = { files: string[]; skippedLinks: SkippedLink[] };

const SKIPPED_LINK_WORDING: Record<SkippedLinkReason, string> = {
  outside: 'symbolic link(s) that point outside the project folder',
  loop: 'symbolic link(s) that point to a folder containing them',
  broken: 'broken symbolic link(s)',
};

type Scan = { root: string; realRoot: string; rules: UploadExclusionRules; found: UploadFiles };

function isInside(realRoot: string, real: string): boolean {
  const relation = relative(realRoot, real);

  return relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

function follow(path: string): { real: string; stats: Stats } | SkippedLinkReason {
  try {
    return { real: realpathSync.native(path), stats: statSync(path) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'loop' : 'broken';
  }
}

function collectLink(scan: Scan, relativePath: string, ancestors: ReadonlySet<string>): void {
  const followed = follow(join(scan.root, relativePath));

  if (typeof followed === 'string') {
    scan.found.skippedLinks.push({ path: relativePath, reason: followed });
    return;
  }

  if (!isInside(scan.realRoot, followed.real)) {
    scan.found.skippedLinks.push({ path: relativePath, reason: 'outside' });
    return;
  }

  if (isExcludedFromUpload(relative(scan.realRoot, followed.real), scan.rules)) {
    return;
  }

  if (!followed.stats.isDirectory()) {
    scan.found.files.push(relativePath);
    return;
  }

  if (ancestors.has(followed.real)) {
    scan.found.skippedLinks.push({ path: relativePath, reason: 'loop' });
    return;
  }

  collect(scan, relativePath, followed.real, new Set([...ancestors, followed.real]));
}

function collect(scan: Scan, prefix: string, realDirectory: string, ancestors: ReadonlySet<string>): void {
  for (const entry of readdirSync(join(scan.root, prefix))) {
    const relativePath = prefix === '' ? entry : `${prefix}/${entry}`;

    if (isExcludedFromUpload(relativePath, scan.rules)) {
      continue;
    }

    const stats = lstatSync(join(scan.root, relativePath));

    if (stats.isDirectory()) {
      const realEntry = join(realDirectory, entry);

      collect(scan, relativePath, realEntry, new Set([...ancestors, realEntry]));
    } else if (stats.isSymbolicLink()) {
      collectLink(scan, relativePath, ancestors);
    } else if (stats.isFile()) {
      scan.found.files.push(relativePath);
    }
  }
}

export function findUploadFiles(root: string, rules: UploadExclusionRules): UploadFiles {
  const found: UploadFiles = { files: [], skippedLinks: [] };

  if (!existsSync(root)) {
    return found;
  }

  const realRoot = realpathSync.native(root);

  collect({ root, realRoot, rules, found }, '', realRoot, new Set([realRoot]));
  found.files.sort();
  found.skippedLinks.sort((a, b) => Number(a.path > b.path) - Number(a.path < b.path));

  return found;
}

export function skippedLinkLines(skippedLinks: SkippedLink[]): string[] {
  return (Object.keys(SKIPPED_LINK_WORDING) as SkippedLinkReason[]).flatMap((reason) => {
    const paths = skippedLinks.filter((skipped) => skipped.reason === reason).map((skipped) => skipped.path);

    return paths.length === 0 ? [] : [`Skipping ${paths.length} ${SKIPPED_LINK_WORDING[reason]}: ${paths.join(', ')}`];
  });
}
