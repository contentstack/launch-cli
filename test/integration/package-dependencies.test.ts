import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative, resolve as resolvePath } from 'node:path';

import * as ts from 'typescript';

import { MINIFLARE_VERSION } from '../../src/functions/constants';

const projectRoot = resolvePath(__dirname, '..', '..');
const sourceRoot = join(projectRoot, 'src');

interface PackageJson {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  oclif?: { plugins?: string[] };
}

const LAZY_EDGE_LOADER = join('src', 'functions', 'edge', 'load-miniflare.ts');
const MINIFLARE_PIN = '4.20260730.0';

function readPackage(): PackageJson {
  return JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as PackageJson;
}

function compilerOptions(): ts.CompilerOptions {
  const tsconfigPath = join(projectRoot, 'tsconfig.json');
  const tsconfig = ts.parseConfigFileTextToJson(tsconfigPath, readFileSync(tsconfigPath, 'utf8'));

  return ts.convertCompilerOptionsFromJson(tsconfig.config.compilerOptions, projectRoot).options;
}

function runtimeSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return runtimeSources(path);
    }

    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function packageOf(specifier: string): string {
  const parts = specifier.split('/');

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function isBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || builtinModules.includes(packageOf(specifier));
}

function requiredPackages(): Map<string, string[]> {
  const options = compilerOptions();
  const found = new Map<string, string[]>();

  for (const path of runtimeSources(sourceRoot)) {
    const emitted = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: options, fileName: path });

    for (const match of emitted.outputText.matchAll(/require\((["'])([^"']+)\1\)/g)) {
      const specifier = match[2];

      if (specifier.startsWith('.') || isBuiltin(specifier)) {
        continue;
      }

      const name = packageOf(specifier);
      found.set(name, [...(found.get(name) ?? []), relative(projectRoot, path)]);
    }
  }

  return found;
}

function undeclaredPackages(required: Map<string, string[]>, pkg: PackageJson): string[] {
  const dependencies = Object.keys(pkg.dependencies ?? {});
  const optional = Object.keys(pkg.optionalDependencies ?? {});

  return [...required.entries()]
    .filter(
      ([name, files]) =>
        !dependencies.includes(name) &&
        !(optional.includes(name) && files.every((file) => file === LAZY_EDGE_LOADER)),
    )
    .map(([name, files]) => `${name} (required by ${files.join(', ')})`);
}

describe('package dependencies', () => {
  it('declares every package the compiled runtime code requires as a production dependency', () => {
    const required = requiredPackages();

    expect(required.has('tslib')).toBe(true);
    expect(required.has('@oclif/core')).toBe(true);
    expect(undeclaredPackages(required, readPackage())).toEqual([]);
  });

  it('pins miniflare exactly under optionalDependencies, required only by the lazy edge loader', () => {
    const pkg = readPackage();

    expect(pkg.optionalDependencies?.miniflare).toBe(MINIFLARE_PIN);
    expect(MINIFLARE_VERSION).toBe(pkg.optionalDependencies?.miniflare);
    expect(pkg.dependencies?.miniflare).toBeUndefined();
    expect(requiredPackages().get('miniflare')).toEqual([LAZY_EDGE_LOADER]);
  });

  it('accepts a package required only by the lazy edge loader when it is an optional dependency', () => {
    const required = new Map([['miniflare', [LAZY_EDGE_LOADER]]]);

    const undeclared = undeclaredPackages(required, { optionalDependencies: { miniflare: MINIFLARE_PIN } });

    expect(undeclared).toEqual([]);
  });

  it('rejects the lazily loaded package once it is removed from optionalDependencies', () => {
    const { optionalDependencies, ...withoutOptional } = readPackage();
    const required = requiredPackages();

    const undeclared = undeclaredPackages(required, withoutOptional);

    expect(optionalDependencies?.miniflare).toBe(MINIFLARE_PIN);
    expect(undeclared).toEqual([`miniflare (required by ${LAZY_EDGE_LOADER})`]);
  });

  it('rejects an optional dependency that any other file requires', () => {
    const required = new Map([['miniflare', [LAZY_EDGE_LOADER, join('src', 'functions', 'edge', 'edge-runtime.ts')]]]);

    const undeclared = undeclaredPackages(required, { optionalDependencies: { miniflare: MINIFLARE_PIN } });

    expect(undeclared).toEqual([
      `miniflare (required by ${LAZY_EDGE_LOADER}, ${join('src', 'functions', 'edge', 'edge-runtime.ts')})`,
    ]);
  });

  it('still rejects any other undeclared package', () => {
    const required = new Map([['left-pad', [join('src', 'x.ts')]]]);

    const undeclared = undeclaredPackages(required, { optionalDependencies: { miniflare: MINIFLARE_PIN } });

    expect(undeclared).toEqual([`left-pad (required by ${join('src', 'x.ts')})`]);
  });

  it('declares every oclif plugin as a production dependency', () => {
    const pkg = readPackage();
    const declared = Object.keys(pkg.dependencies ?? {});

    const plugins = pkg.oclif?.plugins ?? [];
    const undeclared = plugins.filter((plugin) => !declared.includes(plugin));

    expect(plugins).toContain('@oclif/plugin-help');
    expect(undeclared).toEqual([]);
  });
});
