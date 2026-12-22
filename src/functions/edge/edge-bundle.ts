import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { isBuiltin } from 'module';
import path from 'path';
import type { Plugin } from 'rollup';

import { styled } from '../../core/style';
import { messageOf } from '../../core/values';
import {
  CLOUD_FUNCTIONS_DIRECTORY,
  EDGE_BUNDLE_MAX_BYTES,
  EDGE_FUNCTION_FILE_NAME,
  EDGE_FUNCTION_PATH,
} from '../constants';
import { EdgeBundleError, missingPackageMessage } from '../function.errors';

export const NO_EDGE_FUNCTION = 'no edge function';

const EDGE_BUNDLE_FILE_NAME = 'edge-function.mjs';

const COMMONJS_EXTERNAL_MODULE = /^\0(.*)\?commonjs-external$/;
const WORKERD_BUILT_IN = /^cloudflare:/;

interface ExternalImport {
  specifier: string;
  requiringFile: string;
}

const NOT_AN_EDGE_FUNCTION =
  `${EDGE_FUNCTION_FILE_NAME} does not contain a valid export function. ` + 'Skipping deploying to edge.';

export type Minifier = (code: string) => Promise<{ code?: string }>;

export interface EdgeBundleOptions {
  projectDirectory: string;
  outputDirectory: string;
  minify?: Minifier;
}

export interface EdgeBundle {
  file: string;
}

function statOf(target: string): ReturnType<typeof statSync> {
  return statSync(target, { throwIfNoEntry: false });
}

export function findEdgeFunction(projectDirectory: string): string | undefined {
  const functionsDirectory = path.join(projectDirectory, CLOUD_FUNCTIONS_DIRECTORY);
  if (!statOf(functionsDirectory)?.isDirectory()) {
    return undefined;
  }

  if (!readdirSync(functionsDirectory).includes(EDGE_FUNCTION_FILE_NAME)) {
    return undefined;
  }

  const edgeFunctionFile = path.join(functionsDirectory, EDGE_FUNCTION_FILE_NAME);

  return statOf(edgeFunctionFile)?.isFile() ? edgeFunctionFile : undefined;
}

async function hasDefaultExportFunction(source: string): Promise<boolean> {
  const { parseAst } = await import('rollup/dist/parseAst.js');
  try {
    const exportDefault = parseAst(source).body.find((node) => node.type === 'ExportDefaultDeclaration');

    return (
      exportDefault?.type === 'ExportDefaultDeclaration' && exportDefault.declaration.type === 'FunctionDeclaration'
    );
  } catch {
    return false;
  }
}

export async function bundleEdgeFunction(options: EdgeBundleOptions): Promise<EdgeBundle | typeof NO_EDGE_FUNCTION> {
  const edgeFunctionFile = findEdgeFunction(options.projectDirectory);
  if (edgeFunctionFile === undefined) {
    return NO_EDGE_FUNCTION;
  }

  if (!(await hasDefaultExportFunction(readFileSync(edgeFunctionFile, 'utf8')))) {
    console.log(NOT_AN_EDGE_FUNCTION);
    return NO_EDGE_FUNCTION;
  }

  const code = await bundleToCode(edgeFunctionFile, realpathSync(options.projectDirectory));
  if (Buffer.byteLength(code) > EDGE_BUNDLE_MAX_BYTES) {
    warnWhenMinifiedTooLarge(await minifiedSizeOf(code, options.minify ?? minifyWithTerser));
  }

  const file = path.join(options.outputDirectory, EDGE_BUNDLE_FILE_NAME);
  writeFileSync(file, code);

  return { file };
}

function warnWhenMinifiedTooLarge(minifiedBytes: number): void {
  if (minifiedBytes <= EDGE_BUNDLE_MAX_BYTES) {
    return;
  }

  const warning =
    `warn: ${EDGE_FUNCTION_PATH} is ${minifiedBytes} bytes after minifying. ` +
    `Production may reject edge bundles over 1 MiB (${EDGE_BUNDLE_MAX_BYTES} bytes).`;
  console.log(styled(warning, 'yellow', process.stdout.isTTY === true));
}

async function minifiedSizeOf(code: string, minify: Minifier): Promise<number> {
  const { code: minified } = await minify(code).catch(asBundleError);
  if (minified === undefined) {
    throw new EdgeBundleError('the minifier returned no code.');
  }

  return Buffer.byteLength(minified);
}

async function minifyWithTerser(code: string): Promise<{ code?: string }> {
  const { minify } = await import('terser');

  return minify(code, { module: true });
}

function recordExternalImports(found: ExternalImport[]): Plugin {
  return {
    name: 'launch-record-external-imports',
    buildEnd() {
      for (const moduleId of this.getModuleIds()) {
        const { isExternal, importers, dynamicImporters } = this.getModuleInfo(moduleId)!;
        if (!isExternal || WORKERD_BUILT_IN.test(moduleId)) {
          continue;
        }

        const importer = importers[0] ?? dynamicImporters[0];
        const required = COMMONJS_EXTERNAL_MODULE.exec(importer);
        found.push(
          required === null
            ? { specifier: moduleId, requiringFile: importer }
            : { specifier: required[1], requiringFile: this.getModuleInfo(importer)!.importers[0] },
        );
      }
    },
  };
}

function asBundleError(error: unknown): never {
  throw new EdgeBundleError(messageOf(error));
}

function unresolvedImportError(
  { specifier, requiringFile }: ExternalImport,
  projectDirectory: string,
): EdgeBundleError {
  const importer = path.relative(projectDirectory, requiringFile);

  return new EdgeBundleError(
    isBuiltin(specifier)
      ? `${importer} imports "${specifier}", a Node.js built-in module. ` +
          'The edge runtime has no Node.js built-in modules.'
      : missingPackageMessage(importer, specifier),
  );
}

async function bundleToCode(edgeFunctionFile: string, projectDirectory: string): Promise<string> {
  const [{ rollup }, { nodeResolve }, { default: commonjs }, { default: json }] = await Promise.all([
    import('rollup'),
    import('@rollup/plugin-node-resolve'),
    import('@rollup/plugin-commonjs'),
    import('@rollup/plugin-json'),
  ]);
  const externalImports: ExternalImport[] = [];
  const bundle = await rollup({
    input: edgeFunctionFile,
    external: [WORKERD_BUILT_IN],
    plugins: [
      nodeResolve({
        rootDir: projectDirectory,
        preferBuiltins: false,
        browser: true,
        exportConditions: ['workerd', 'worker', 'browser'],
      }),
      commonjs({ transformMixedEsModules: true }),
      json(),
      recordExternalImports(externalImports),
    ],
    onwarn: (warning, defaultHandler) => {
      if (warning.code !== 'UNRESOLVED_IMPORT') {
        defaultHandler(warning);
      }
    },
  }).catch(asBundleError);
  if (externalImports.length > 0) {
    throw unresolvedImportError(externalImports[0], projectDirectory);
  }

  const { output } = await bundle.generate({ format: 'esm', inlineDynamicImports: true }).catch(asBundleError);

  return output[0].code;
}
