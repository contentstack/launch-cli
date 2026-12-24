import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { readPipedInput } from '../core/piped-input';
import type { VariableContext } from './variable.sources';

export type VariableIo = Pick<VariableContext, 'readFile' | 'exists' | 'readStdin'> & {
  isFolder?: (path: string) => boolean;
};

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export const DEFAULT_VARIABLE_IO: VariableIo = {
  readFile: (path) => readFile(path, 'utf8'),
  exists: existsSync,
  isFolder,
  readStdin: (onFirstChunk) => readPipedInput(process.stdin, onFirstChunk),
};

export function given(values: string[] | undefined): boolean {
  return (values ?? []).length > 0;
}
