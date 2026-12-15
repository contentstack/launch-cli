import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import config from '../config';

export type UploadExclusionRules = {
  exclude?: string[];
  excludeAtRoot?: string[];
  excludePatterns?: string[];
  excludePaths?: string[];
  tokenFiles?: string[];
};

const ROOT_ARCHIVE_MARKER = '.zip';
const ENVIRONMENT_REFERENCE = '${';
const FALLBACK_REFERENCE = /\$\{[^}:-]*:?-[^}]+\}/;
const TRAILING_COMMENT = /\s+#.*$/;
const EMPTY_VALUES = ['', '~', 'null'];
const TOKEN_ASSIGNMENT =
  /^\s*(?:[^\s#;]*:)?["']?(_authToken|_auth|_password|npmAuthToken|npmAuthIdent)["']?\s*[:=]\s*(.*)$/;

const toSegments = (relativePath: string): string[] =>
  relativePath.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');

const toPattern = (glob: string): RegExp =>
  new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

const matchesPathAt = (segments: string[], start: number, path: string[]): boolean =>
  path.every((part, offset) => segments[start + offset] === part);

export function isExcludedFromUpload(
  relativePath: string,
  rules: UploadExclusionRules = config.fileUploadConfig,
): boolean {
  const segments = toSegments(relativePath);
  const names = rules.exclude ?? [];
  const rootNames = rules.excludeAtRoot ?? [];
  const patterns = (rules.excludePatterns ?? []).map(toPattern);
  const paths = (rules.excludePaths ?? []).map(toSegments);

  if (segments.length === 0) {
    return false;
  }

  if (rootNames.includes(segments[0]) || segments[0].includes(ROOT_ARCHIVE_MARKER)) {
    return true;
  }

  return segments.some(
    (segment, index) =>
      names.includes(segment) ||
      patterns.some((pattern) => pattern.test(segment)) ||
      paths.some((path) => matchesPathAt(segments, index, path)),
  );
}

function walk(
  root: string,
  rules: UploadExclusionRules,
  visit: (relativePath: string, isDirectory: boolean) => void,
  prefix = '',
  excluded: string[] = [],
): string[] {
  for (const item of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relativePath = prefix === '' ? item.name : `${prefix}/${item.name}`;

    if (isExcludedFromUpload(relativePath, rules)) {
      excluded.push(relativePath);
      continue;
    }

    visit(relativePath, item.isDirectory());

    if (item.isDirectory()) {
      walk(root, rules, visit, relativePath, excluded);
    }
  }

  return excluded;
}

export function findExcludedPaths(root: string, rules: UploadExclusionRules = config.fileUploadConfig): string[] {
  if (!existsSync(root)) {
    return [];
  }

  return walk(root, rules, () => undefined).sort();
}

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

function readsAsLiteralToken(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) {
      return false;
    }

    return holdsLiteralToken(readFileSync(filePath, 'utf8'));
  } catch {
    return false;
  }
}

export function findLiteralTokenFiles(root: string, rules: UploadExclusionRules = config.fileUploadConfig): string[] {
  const tokenFiles = rules.tokenFiles ?? [];
  const found: string[] = [];

  if (!existsSync(root)) {
    return found;
  }

  walk(root, rules, (relativePath, isDirectory) => {
    const name = relativePath.split('/').pop() as string;

    if (isDirectory || !tokenFiles.includes(name)) {
      return;
    }

    if (readsAsLiteralToken(join(root, relativePath))) {
      found.push(relativePath);
    }
  });

  return found.sort();
}
