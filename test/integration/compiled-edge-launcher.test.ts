import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve as resolvePath } from 'node:path';

import * as ts from 'typescript';

import { EXPECTED_LAUNCHER_SCENARIOS, runGeneratedLauncher } from '../support/edge-launcher-child';

const projectRoot = resolvePath(__dirname, '..', '..');
const sourcePath = join(projectRoot, 'src', 'functions', 'edge', 'edge-launcher.ts');
const tempDirs: string[] = [];

function compileLauncher(): string {
  const tsconfigText = readFileSync(join(projectRoot, 'tsconfig.json'), 'utf8');
  const tsconfig = ts.parseConfigFileTextToJson(join(projectRoot, 'tsconfig.json'), tsconfigText);
  const { options } = ts.convertCompilerOptionsFromJson(tsconfig.config.compilerOptions, projectRoot);
  const emitted = ts.transpileModule(readFileSync(sourcePath, 'utf8'), { compilerOptions: options });

  const dir = mkdtempSync(join(projectRoot, '.compiled-loader-edge-launcher-'));
  tempDirs.push(dir);
  const outputPath = join(dir, 'edge-launcher.js');
  writeFileSync(outputPath, emitted.outputText);

  return outputPath;
}

afterEach(() => {
  tempDirs.forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
  tempDirs.length = 0;
});

describe('compiled edgeLauncherSource', () => {
  it('builds a module that runs every launcher behaviour when the launcher is the commonjs build output', () => {
    const { edgeLauncherSource } = createRequire(__filename)(compileLauncher()) as {
      edgeLauncherSource(bundleSpecifier: string): string;
    };

    expect(runGeneratedLauncher(edgeLauncherSource('./bundle.mjs'))).toEqual(EXPECTED_LAUNCHER_SCENARIOS);
  });
});
