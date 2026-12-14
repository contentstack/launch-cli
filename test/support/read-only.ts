import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const itWithoutRoot = process.getuid?.() === 0 ? it.skip : it;

function expectWriteRefused(folder: string): void {
  let code: string | undefined;
  try {
    writeFileSync(join(folder, 'probe'), 'x');
  } catch (error) {
    code = (error as NodeJS.ErrnoException).code;
  }

  expect(code).toBe('EACCES');
}

export function makeReadOnly(folder: string): void {
  chmodSync(folder, 0o555);
  expectWriteRefused(folder);
}

export function makeTreeReadOnly(root: string): void {
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (!entry.isSymbolicLink()) {
        chmodSync(path, 0o444);
      }
    }

    chmodSync(folder, 0o555);
  };

  walk(root);
  expectWriteRefused(root);
}

export function restoreWritable(root: string): void {
  if (!existsSync(root)) {
    return;
  }

  chmodSync(root, 0o755);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      restoreWritable(path);
    } else if (!entry.isSymbolicLink()) {
      chmodSync(path, 0o644);
    }
  }
}
