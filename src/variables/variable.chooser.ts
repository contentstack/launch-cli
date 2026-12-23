import { basename } from 'node:path';

import { UsageError } from '../core/errors';
import { askChoices, askText } from '../core/prompt';
import { renderTable } from '../core/render';
import type { ServiceContext } from '../core/service-context';
import type { EnvironmentVariableInput } from '../environments/types';
import {
  PROMPT_KEY_WORDING,
  assertCreateSecretKeys,
  chosenDotenvKeyError,
  chosenVariableError,
  noSecretKeysEnteredError,
} from '../secrets/secret.rules';
import { detectEnvFile, readEnvFiles } from './variable.files';
import type { EnvFileSource } from './variable.files';
import { mergeSources } from './variable.merge';
import type { MergedVariables, VariableSource } from './variable.merge';
import { parseAssignment, splitLine } from './variable.parse';
import { pairColumns } from './variable.presenter';
import { noteSkipped } from './variable.sources';
import type { VariableIo } from './variable.io';
import type { StackImporter } from './variable.stack';
import { completeValues } from './variable.values';

export interface ChooserPrompt {
  message: string;
  skippable: boolean;
  secrets?: boolean;
}

export interface ChosenSources {
  merged: MergedVariables;
  secretKeys: string[];
}

export const STACK_CHOICE = 'Import variables from a stack';
export const FILE_CHOICE = 'Import variables from a dotenv file';
export const TYPED_CHOICE = 'Manually add custom variables';
export const WRITE_ONLY_CHOICE = 'Add secrets (write-only)';
export const SKIP_CHOICE = 'Skip adding environment variables';
const FILE_QUESTION = 'Path to the dotenv file';
export const TYPED_QUESTION =
  'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")';
const TYPED_EMPTY = 'Enter at least one variable.';
export const SECRET_KEYS_QUESTION = 'Enter secret key names only, separated by spaces, no values (e.g. KEY1 KEY2)';
const TYPED_LABEL = 'manual entry';

async function askForFile(
  detected: string | undefined,
  services: ServiceContext,
  io: VariableIo,
): Promise<EnvFileSource[]> {
  const path = await askText(services.ux, FILE_QUESTION, detected);
  const sources = await readEnvFiles([path], io);

  sources.forEach((source) => noteSkipped(source, services.ux));

  return sources;
}

async function askForTyped(services: ServiceContext, io: VariableIo): Promise<EnvironmentVariableInput[]> {
  const line = await askText(services.ux, TYPED_QUESTION, undefined, undefined, TYPED_EMPTY);
  const typed = await completeValues(splitLine(line).map(parseAssignment), { services, readStdin: io.readStdin });

  renderTable(services.ux, pairColumns(), typed, process.stdout.columns, services.outputIsTTY === true);

  return typed;
}

async function askForSecretKeys(
  services: ServiceContext,
  chosen: MergedVariables,
  skippedKeys: string[],
): Promise<string[]> {
  const line = await askText(services.ux, SECRET_KEYS_QUESTION);
  const keys = line.split(/[\s,]+/).filter((key) => key !== '');

  if (keys.length === 0) {
    throw noSecretKeysEnteredError();
  }

  assertCreateSecretKeys(keys, PROMPT_KEY_WORDING);

  const clash = keys.find((key) => chosen.variables.some((variable) => variable.key === key));

  if (clash !== undefined) {
    throw chosenVariableError(clash);
  }

  const skippedClash = keys.find((key) => skippedKeys.includes(key));

  if (skippedClash !== undefined) {
    throw chosenDotenvKeyError(skippedClash);
  }

  return keys;
}

export async function chooseSources(
  dataDir: string,
  services: ServiceContext,
  io: VariableIo,
  stack: StackImporter,
  prompt: ChooserPrompt,
): Promise<ChosenSources | undefined> {
  const detected = detectEnvFile(dataDir, io.exists, io.isFolder);
  const fileName = detected === undefined ? FILE_CHOICE : `${FILE_CHOICE} (${basename(detected)} found)`;
  const choices = [
    { name: STACK_CHOICE, value: STACK_CHOICE },
    { name: fileName, value: FILE_CHOICE },
    { name: TYPED_CHOICE, value: TYPED_CHOICE },
    ...(prompt.secrets === true ? [{ name: WRITE_ONLY_CHOICE, value: WRITE_ONLY_CHOICE }] : []),
    ...(prompt.skippable ? [{ name: SKIP_CHOICE, value: SKIP_CHOICE }] : []),
  ];
  const picked = await askChoices(services.ux, prompt.message, choices, { requireOne: false });

  if (picked.includes(SKIP_CHOICE) && picked.length > 1) {
    throw new UsageError(`"${SKIP_CHOICE}" can't be combined with other options.`);
  }

  if (picked.length === 0 || picked.includes(SKIP_CHOICE)) {
    if (prompt.skippable) {
      services.ux.print('Skipped adding environment variables.');
    }

    return undefined;
  }

  const sources: VariableSource[] = [];
  const skippedKeys: string[] = [];

  if (picked.includes(STACK_CHOICE)) {
    sources.push({ label: 'stack', variables: await stack() });
  }

  if (picked.includes(FILE_CHOICE)) {
    const fileSources = await askForFile(detected, services, io);

    sources.push(...fileSources);
    skippedKeys.push(...fileSources.flatMap((source) => source.skipped));
  }

  if (picked.includes(TYPED_CHOICE)) {
    sources.push({ label: TYPED_LABEL, variables: await askForTyped(services, io) });
  }

  const merged = mergeSources(sources);
  const secretKeys = picked.includes(WRITE_ONLY_CHOICE) ? await askForSecretKeys(services, merged, skippedKeys) : [];

  return { merged, secretKeys };
}
