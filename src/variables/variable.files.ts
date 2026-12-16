import { join } from 'node:path';

import { UsageError } from '../core/errors';
import { DotenvLineError, parseDotenv } from './variable.dotenv';
import type { ParsedDotenv } from './variable.dotenv';

export const MULTIPLE_DOTENV_PATHS = 'Multiple paths were passed to --dotenv. Pass a single path.';

export const AUTO_DETECTED_FILES = ['.env.local', '.env'] as const;

export interface EnvFileReader {
  readFile(path: string): Promise<string>;
}

export interface EnvFileSource extends ParsedDotenv {
  label: string;
}

function parseSource(label: string, text: string): EnvFileSource {
  try {
    return { label, ...parseDotenv(text) };
  } catch (error) {
    if (!(error instanceof DotenvLineError)) {
      throw error;
    }

    throw new UsageError(`The dotenv file ${label} has an invalid format. Check that each line is KEY=value.`);
  }
}

async function readText(path: string, reader: EnvFileReader): Promise<string> {
  try {
    return await reader.readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new UsageError(`--dotenv ${path} was not found.`);
    }

    throw error;
  }
}

async function readOne(path: string, reader: EnvFileReader): Promise<EnvFileSource> {
  return parseSource(path, await readText(path, reader));
}

export async function readEnvFiles(paths: string[], reader: EnvFileReader): Promise<EnvFileSource[]> {
  if (paths.length > 1) {
    throw new UsageError(MULTIPLE_DOTENV_PATHS);
  }

  const sources: EnvFileSource[] = [];

  for (const path of paths) {
    sources.push(await readOne(path, reader));
  }

  return sources;
}

export function detectEnvFile(dataDir: string, exists: (path: string) => boolean): string | undefined {
  return AUTO_DETECTED_FILES.map((name) => join(dataDir, name)).find((path) => exists(path));
}
