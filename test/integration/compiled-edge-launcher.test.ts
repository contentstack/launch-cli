import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve as resolvePath } from 'node:path';

import * as ts from 'typescript';

import {
  EXPECTED_LAUNCHER_SCENARIOS,
  EXPECTED_ROUTER_SCENARIOS,
  runGeneratedLauncher,
  runGeneratedRouter,
} from '../support/edge-launcher-child';

const projectRoot = resolvePath(__dirname, '..', '..');
const sourceDirectory = join(projectRoot, 'src', 'functions', 'edge');
const tempDirs: string[] = [];

function compile(...names: string[]): string {
  const tsconfigText = readFileSync(join(projectRoot, 'tsconfig.json'), 'utf8');
  const tsconfig = ts.parseConfigFileTextToJson(join(projectRoot, 'tsconfig.json'), tsconfigText);
  const { options } = ts.convertCompilerOptionsFromJson(tsconfig.config.compilerOptions, projectRoot);

  const dir = mkdtempSync(join(projectRoot, '.compiled-loader-edge-'));
  tempDirs.push(dir);
  for (const name of names) {
    const emitted = ts.transpileModule(readFileSync(join(sourceDirectory, `${name}.ts`), 'utf8'), {
      compilerOptions: options,
    });
    writeFileSync(join(dir, `${name}.js`), emitted.outputText);
  }

  return join(dir, `${names[0]}.js`);
}

afterEach(() => {
  tempDirs.forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
  tempDirs.length = 0;
});

describe('compiled edge sources', () => {
  it('builds a launcher module that runs every launcher behaviour when the launcher is the commonjs build output', () => {
    const { edgeLauncherSource } = createRequire(__filename)(compile('edge-launcher')) as {
      edgeLauncherSource(bundleSpecifier: string): string;
    };

    expect(runGeneratedLauncher(edgeLauncherSource('./bundle.mjs'))).toEqual(EXPECTED_LAUNCHER_SCENARIOS);
  });

  it('builds a router module that redirects, rewrites and hands an unmatched request on when the router is the commonjs build output', () => {
    const { edgeRouterSource } = createRequire(__filename)(compile('edge-router', 'route-rules')) as {
      edgeRouterSource(): string;
    };

    expect(runGeneratedRouter(edgeRouterSource())).toEqual(EXPECTED_ROUTER_SCENARIOS);
  });
});
