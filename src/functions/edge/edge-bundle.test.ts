import { randomBytes } from 'crypto';
import fs, {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { stdoutReportingTTY } from '../../../test/support/terminal';
import { EdgeBundleError } from '../function.errors';
import { bundleEdgeFunction, findEdgeFunction, NO_EDGE_FUNCTION } from './edge-bundle';

const NOT_AN_EDGE_FUNCTION = '[proxy].edge.js does not contain a valid export function. Skipping deploying to edge.';

function snapshotOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length))
    .sort();
}

const ONE_MIB = 1048576;

const BUILTIN = 'a Node.js built-in module. The edge runtime has no Node.js built-in modules.';

async function rejectsWithBundleError(pending: Promise<unknown>, message: string | RegExp): Promise<void> {
  const error = await pending.then(
    () => undefined,
    (rejection: unknown) => rejection,
  );

  expect(error).toBeInstanceOf(EdgeBundleError);
  expect((error as EdgeBundleError).name).toBe('EdgeBundleError');
  if (typeof message === 'string') {
    expect((error as EdgeBundleError).message).toContain(message);
  } else {
    expect((error as EdgeBundleError).message).toMatch(message);
  }
}

function minifierReturning(bytes: number): {
  minify: (code: string) => Promise<{ code?: string }>;
  received: string[];
} {
  const received: string[] = [];
  const minify = async (code: string): Promise<{ code?: string }> => {
    received.push(code);
    return { code: 'x'.repeat(bytes) };
  };

  return { minify, received };
}

function undecoratableFunction(padding: string): string {
  return `function dec() {}\n@dec class A {}\nconst padding = "${padding}";\nexport default function handler() { return new Response(String(A) + padding); }\n`;
}

let project: string;
let output: string;
let elsewhere: string;
let printed: string[];

async function writeFunctionBundlingTo(bytes: number): Promise<void> {
  const functionWith = (padding: number): string =>
    `export default function handler() { return new Response("${'x'.repeat(padding)}"); }\n`;
  writeProjectFile('functions/[proxy].edge.js', functionWith(0));
  await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });
  const bundleFile = join(output, 'edge-function.mjs');
  const emptyBytes = statSync(bundleFile).size;
  rmSync(bundleFile);
  writeProjectFile('functions/[proxy].edge.js', functionWith(bytes - emptyBytes));
}

async function inWorkingDirectory<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const original = process.cwd();
  process.chdir(folder);
  try {
    return await run();
  } finally {
    process.chdir(original);
  }
}

function writeProjectFile(relativePath: string, source: string): void {
  const absolutePath = join(project, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, source);
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), 'launch-edge-bundle-')));
  output = realpathSync(mkdtempSync(join(tmpdir(), 'launch-edge-output-')));
  elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'launch-edge-cwd-')));
  printed = [];
  jest.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line));
  });
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(output, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

describe('findEdgeFunction', () => {
  it('finds functions/[proxy].edge.js by its literal name and no other file', () => {
    writeProjectFile('functions/p.edge.js', 'export default function () {}');
    writeProjectFile('functions/proxy.edge.js', 'export default function () {}');

    expect(findEdgeFunction(project)).toBeUndefined();

    writeProjectFile('functions/[proxy].edge.js', 'export default function () {}');

    expect(findEdgeFunction(project)).toBe(join(project, 'functions', '[proxy].edge.js'));
  });

  it('finds no edge function when a directory is named functions/[proxy].edge.js', () => {
    mkdirSync(join(project, 'functions', '[proxy].edge.js'), { recursive: true });

    expect(findEdgeFunction(project)).toBeUndefined();
  });

  it('finds no edge function when functions/[proxy].edge.js is a link to nothing', () => {
    mkdirSync(join(project, 'functions'));
    symlinkSync(join(project, 'missing.js'), join(project, 'functions', '[proxy].edge.js'));

    expect(findEdgeFunction(project)).toBeUndefined();
  });

  it('finds the edge function behind a link to a file', () => {
    writeProjectFile('shared/edge.js', 'export default function () {}');
    mkdirSync(join(project, 'functions'));
    symlinkSync(join(project, 'shared', 'edge.js'), join(project, 'functions', '[proxy].edge.js'));

    expect(findEdgeFunction(project)).toBe(join(project, 'functions', '[proxy].edge.js'));
  });

  it('finds no edge function when there is no functions folder', () => {
    expect(findEdgeFunction(project)).toBeUndefined();
  });

  it('finds no edge function when functions is a file', () => {
    writeProjectFile('functions', 'not a folder');

    expect(findEdgeFunction(project)).toBeUndefined();
  });

  it('finds no edge function named [Proxy].edge.js even when the file system answers for either case', () => {
    writeProjectFile('functions/[Proxy].edge.js', 'export default function () {}');
    const requested: string[] = [];
    const answerForEitherCase = jest.spyOn(fs, 'statSync').mockImplementation(((target: string) => {
      requested.push(String(target));
      const isFunctionsFolder = String(target) === join(project, 'functions');

      return { isFile: () => !isFunctionsFolder, isDirectory: () => isFunctionsFolder };
    }) as unknown as typeof fs.statSync);

    const found = findEdgeFunction(project);

    expect(found).toBeUndefined();
    expect(requested).not.toContain(join(project, 'functions', '[proxy].edge.js'));
    answerForEitherCase.mockRestore();
  });
});

describe('bundleEdgeFunction', () => {
  it('skips a file whose only export is a named one and bundles nothing', async () => {
    writeProjectFile('functions/[proxy].edge.js', 'export function handler() { return new Response("x"); }');

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toBe(NO_EDGE_FUNCTION);
    expect(printed).toEqual([NOT_AN_EDGE_FUNCTION]);
    expect(readdirSync(output)).toEqual([]);
  });

  it('skips a file whose source cannot be parsed and does not throw', async () => {
    writeProjectFile('functions/[proxy].edge.js', 'export default (');

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toBe(NO_EDGE_FUNCTION);
    expect(printed).toEqual([NOT_AN_EDGE_FUNCTION]);
    expect(readdirSync(output)).toEqual([]);
  });

  it.each([
    ['an empty file', ''],
    ['a file whose default export is an object', 'export default { fetch() {} };'],
    ['a file whose default export is an arrow function', 'export default () => new Response("x");'],
    ['a file whose default export is an identifier', 'function handler() {}\nexport default handler;'],
  ])('skips %s', async (_description, source) => {
    writeProjectFile('functions/[proxy].edge.js', source);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toBe(NO_EDGE_FUNCTION);
    expect(printed).toEqual([NOT_AN_EDGE_FUNCTION]);
    expect(readdirSync(output)).toEqual([]);
  });

  it('reports no edge function without printing anything when functions/[proxy].edge.js does not exist', async () => {
    writeProjectFile('functions/proxy.edge.js', 'export default function () {}');

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toBe(NO_EDGE_FUNCTION);
    expect(printed).toEqual([]);
    expect(readdirSync(output)).toEqual([]);
  });

  it('bundles the function, its local modules and the worker build of a package into one es module', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import greet from './lib/greet.js';\nimport fromPackage from 'edge-pkg';\n" +
        'export default async function handler() { return new Response(greet() + fromPackage); }\n',
    );
    writeProjectFile('functions/lib/greet.js', "export default function greet() { return 'hello '; }\n");
    writeProjectFile(
      'node_modules/edge-pkg/package.json',
      JSON.stringify({
        name: 'edge-pkg',
        version: '1.0.0',
        exports: { '.': { worker: './worker.js', node: './node.js', default: './node.js' } },
      }),
    );
    writeProjectFile('node_modules/edge-pkg/worker.js', "export default 'from-worker';\n");
    writeProjectFile('node_modules/edge-pkg/node.js', "export default 'from-node';\n");
    const projectBefore = snapshotOf(project);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    const files = readdirSync(output);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.m?js$/);
    expect(result).toEqual({ file: join(output, files[0]) });
    const bundle = readFileSync(join(output, files[0]), 'utf8');
    expect(bundle).not.toMatch(/^\s*import\s/m);
    expect(bundle).toContain('from-worker');
    expect(bundle).not.toContain('from-node');
    expect(bundle).toContain('hello ');
    expect(bundle).toMatch(/export\s*\{[^}]*as default/);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it('rejects naming the file and the specifier when the function imports fs, leaving no bundle and no project file', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import { readFileSync } from 'fs';\nexport default function handler() { return new Response(String(readFileSync)); }\n",
    );
    const projectBefore = snapshotOf(project);

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(failure, /^Could not bundle functions\/\[proxy\]\.edge\.js: .*"fs"/);
    expect(readdirSync(output)).toEqual([]);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it.each(['path', 'node:crypto'])(
    'rejects naming the file and the specifier as a built-in module when the function imports %s',
    async (specifier) => {
      writeProjectFile(
        'functions/[proxy].edge.js',
        `import imported from '${specifier}';\nexport default function handler() { return new Response(String(imported)); }\n`,
      );

      const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

      await rejectsWithBundleError(
        failure,
        `Could not bundle functions/[proxy].edge.js: functions/[proxy].edge.js imports "${specifier}", ${BUILTIN}`,
      );
      expect(readdirSync(output)).toEqual([]);
    },
  );

  it('rejects naming the file and the package as not installed when the function imports a package the project lacks', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import imported from 'not-installed-pkg';\nexport default function handler() { return new Response(String(imported)); }\n",
    );

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: functions/[proxy].edge.js imports "not-installed-pkg", which is not installed. Run npm install in the project.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it.each(['fs', 'node:crypto'])(
    'rejects naming the file and the specifier when the function reaches %s only through a dynamic import',
    async (specifier) => {
      writeProjectFile(
        'functions/[proxy].edge.js',
        `export default async function handler() { const imported = await import('${specifier}'); return new Response(String(imported)); }\n`,
      );
      const projectBefore = snapshotOf(project);

      const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

      await rejectsWithBundleError(
        failure,
        `Could not bundle functions/[proxy].edge.js: functions/[proxy].edge.js imports "${specifier}", ${BUILTIN}`,
      );
      expect(readdirSync(output)).toEqual([]);
      expect(snapshotOf(project)).toEqual(projectBefore);
      expect(printed).toEqual([]);
    },
  );

  it('rejects naming the package file when an installed package reaches a built-in only through a dynamic import', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import load from 'lazy-pkg';\nexport default function handler() { return new Response(String(load)); }\n",
    );
    writeProjectFile(
      'node_modules/lazy-pkg/package.json',
      JSON.stringify({ name: 'lazy-pkg', version: '1.0.0', type: 'module', main: 'index.js' }),
    );
    writeProjectFile('node_modules/lazy-pkg/index.js', "export default () => import('node:crypto');\n");
    const projectBefore = snapshotOf(project);

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/lazy-pkg/index.js imports "node:crypto", a Node.js built-in module. The edge runtime has no Node.js built-in modules.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it('rejects naming the package file when a commonjs package reaches a built-in only through a dynamic import', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import load from 'cjs-lazy';\nexport default function handler() { return new Response(String(load)); }\n",
    );
    writeProjectFile(
      'node_modules/cjs-lazy/package.json',
      JSON.stringify({ name: 'cjs-lazy', version: '1.0.0', main: 'index.js' }),
    );
    writeProjectFile('node_modules/cjs-lazy/index.js', "module.exports = () => import('util');\n");
    const projectBefore = snapshotOf(project);

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/cjs-lazy/index.js imports "util", a Node.js built-in module. The edge runtime has no Node.js built-in modules.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it('rejects naming the project path of the file when the project folder is reached through a link and the function imports fs', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import { readFileSync } from 'fs';\nexport default function handler() { return new Response(String(readFileSync)); }\n",
    );
    const linked = join(elsewhere, 'linked-project');
    symlinkSync(project, linked);

    const failure = bundleEdgeFunction({ projectDirectory: linked, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: functions/[proxy].edge.js imports "fs", ' + BUILTIN,
    );
    expect(readdirSync(output)).toEqual([]);
  });

  it('rejects naming the project path of the package file when the project folder is reached through a link and a package imports a missing one', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import value from 'cjs-lacking';\nexport default function handler() { return new Response(String(value)); }\n",
    );
    writeProjectFile(
      'node_modules/cjs-lacking/package.json',
      JSON.stringify({ name: 'cjs-lacking', version: '1.0.0', main: 'index.js' }),
    );
    writeProjectFile('node_modules/cjs-lacking/index.js', "module.exports = require('not-installed-pkg');\n");
    const linked = join(elsewhere, 'linked-project');
    symlinkSync(project, linked);

    const failure = bundleEdgeFunction({ projectDirectory: linked, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/cjs-lacking/index.js imports "not-installed-pkg", which is not installed. Run npm install in the project.',
    );
    expect(readdirSync(output)).toEqual([]);
  });

  it('rejects naming the module that imports the specifier when a local module imports fs', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import read from './lib/read.js';\nexport default function handler() { return new Response(String(read)); }\n",
    );
    writeProjectFile('functions/lib/read.js', "import { readFileSync } from 'fs';\nexport default readFileSync;\n");

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: functions/lib/read.js imports "fs", a Node.js built-in module. The edge runtime has no Node.js built-in modules.',
    );
    expect(readdirSync(output)).toEqual([]);
  });

  it('rejects with the bundle error when a module of the function cannot be parsed', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import broken from './lib/broken.js';\nexport default function handler() { return new Response(String(broken)); }\n",
    );
    writeProjectFile('functions/lib/broken.js', 'export default (;\n');

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(failure, /^Could not bundle functions\/\[proxy\]\.edge\.js: [^]*broken\.js/);
    expect(readdirSync(output)).toEqual([]);
  });

  it('bundles a function with an anonymous default export', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      'export default async function () { return new Response("anonymous"); }\n',
    );

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readdirSync(output)).toEqual(['edge-function.mjs']);
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toContain('anonymous');
    expect(printed).toEqual([]);
  });

  it('rejects with the bundle error naming the missing file when a local import does not exist', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import missing from './lib/missing.js';\nexport default function handler() { return new Response(String(missing)); }\n",
    );
    const projectBefore = snapshotOf(project);

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(failure, /^Could not bundle functions\/\[proxy\]\.edge\.js: [^]*\.\/lib\/missing\.js/);
    expect(readdirSync(output)).toEqual([]);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it('bundles modules that import each other', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import { ping } from './lib/a.js';\nexport default function handler() { return new Response(ping(1)); }\n",
    );
    writeProjectFile(
      'functions/lib/a.js',
      "import { pong } from './b.js';\nexport function ping(n) { return n > 0 ? pong(n - 1) : 'done'; }\n",
    );
    writeProjectFile(
      'functions/lib/b.js',
      "import { ping } from './a.js';\nexport function pong(n) { return ping(n); }\n",
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(readdirSync(output)).toHaveLength(1);
    expect(result).toEqual({ file: join(output, readdirSync(output)[0]) });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('Circular dependency');
  });

  it('does not run the minifier on a small bundle and prints no warning', async () => {
    writeProjectFile('functions/[proxy].edge.js', 'export default function handler() { return new Response("x"); }\n');
    const { minify, received } = minifierReturning(ONE_MIB + 1);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    expect(received).toEqual([]);
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readdirSync(output)).toEqual(['edge-function.mjs']);
    expect(printed).toEqual([]);
  });

  it('does not run the minifier on a bundle of exactly 1 MiB', async () => {
    await writeFunctionBundlingTo(ONE_MIB);
    const { minify, received } = minifierReturning(ONE_MIB + 1);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    expect(received).toEqual([]);
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(statSync(join(output, 'edge-function.mjs')).size).toBe(ONE_MIB);
    expect(printed).toEqual([]);
  });

  it('warns once and still resolves with the bundle when the minified bundle is one byte over 1 MiB', async () => {
    await writeFunctionBundlingTo(ONE_MIB + 1);
    const { minify, received } = minifierReturning(ONE_MIB + 1);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    expect(readdirSync(output)).toEqual(['edge-function.mjs']);
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(received).toEqual([readFileSync(join(output, 'edge-function.mjs'), 'utf8')]);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain('functions/[proxy].edge.js');
    expect(printed[0]).toContain('1048577 bytes');
    expect(printed[0]).toContain('Production may reject edge bundles over 1 MiB (1048576 bytes).');
  });

  it('prints no warning and resolves with the bundle when the minified bundle is exactly 1 MiB', async () => {
    await writeFunctionBundlingTo(ONE_MIB + 1);
    const { minify, received } = minifierReturning(ONE_MIB);

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    expect(received).toHaveLength(1);
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readdirSync(output)).toEqual(['edge-function.mjs']);
    expect(printed).toEqual([]);
  });

  it('rejects and writes no bundle when the minifier returns no code', async () => {
    await writeFunctionBundlingTo(ONE_MIB + 1);
    const received: string[] = [];
    const minify = async (code: string): Promise<{ code?: string }> => {
      received.push(code);
      return {};
    };

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    await rejectsWithBundleError(failure, 'Could not bundle functions/[proxy].edge.js: the minifier returned no code.');
    expect(received).toHaveLength(1);
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('rejects with the bundle prefix and the minifier message when the minifier fails, leaving no bundle', async () => {
    await writeFunctionBundlingTo(ONE_MIB + 1);
    const received: string[] = [];
    const minify = async (code: string): Promise<{ code?: string }> => {
      received.push(code);
      throw new Error('minifier exploded');
    };

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });

    await rejectsWithBundleError(failure, 'Could not bundle functions/[proxy].edge.js: minifier exploded');
    expect(received).toHaveLength(1);
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('warns once with the real minifier and still writes the bundle when a function embeds 1.5 MiB of data', async () => {
    const payload = randomBytes(768 * 1024).toString('hex');
    writeProjectFile(
      'functions/[proxy].edge.js',
      `const payload = '${payload}';\nexport default function handler() { return new Response(payload); }\n`,
    );

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toContain(payload);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain('functions/[proxy].edge.js');
    expect(printed[0]).toContain('Production may reject edge bundles over 1 MiB (1048576 bytes).');
  });

  it('bundles a commonjs package and a json file into the one module', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import cjs from 'cjs-pkg';\nimport data from './data.json';\n" +
        'export default function handler() { return new Response(cjs.value + data.greeting); }\n',
    );
    writeProjectFile('functions/data.json', JSON.stringify({ greeting: 'from-json' }));
    writeProjectFile(
      'node_modules/cjs-pkg/package.json',
      JSON.stringify({ name: 'cjs-pkg', version: '1.0.0', main: 'index.js' }),
    );
    writeProjectFile('node_modules/cjs-pkg/index.js', "module.exports = { value: 'from-cjs' };\n");

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    const bundle = readFileSync(join(output, 'edge-function.mjs'), 'utf8');
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(bundle).toContain('from-cjs');
    expect(bundle).toContain('from-json');
    expect(bundle).not.toMatch(/^\s*import\s/m);
  });

  it('reports no edge function and prints nothing when functions/[proxy].edge.js is a directory', async () => {
    mkdirSync(join(project, 'functions', '[proxy].edge.js'), { recursive: true });

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toBe(NO_EDGE_FUNCTION);
    expect(printed).toEqual([]);
    expect(readdirSync(output)).toEqual([]);
  });

  it.each(['fs', 'node:crypto'])(
    'rejects naming the package file and not a proxy id when an installed package requires %s',
    async (specifier) => {
      writeProjectFile(
        'functions/[proxy].edge.js',
        "import cjs from 'cjs-builtin';\nexport default function handler() { return new Response(String(cjs)); }\n",
      );
      writeProjectFile(
        'node_modules/cjs-builtin/package.json',
        JSON.stringify({ name: 'cjs-builtin', version: '1.0.0', main: 'index.js' }),
      );
      writeProjectFile('node_modules/cjs-builtin/index.js', `module.exports = require('${specifier}');\n`);

      const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

      await rejectsWithBundleError(
        failure,
        `Could not bundle functions/[proxy].edge.js: node_modules/cjs-builtin/index.js imports "${specifier}", ${BUILTIN}`,
      );
      expect(readdirSync(output)).toEqual([]);
      expect(printed).toEqual([]);
    },
  );

  it('rejects naming the package file when an installed package requires a built-in and the working directory holds an unparsable file of that name', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import inspect from 'cjs-util';\nexport default function handler() { return new Response(String(inspect)); }\n",
    );
    writeProjectFile(
      'node_modules/cjs-util/package.json',
      JSON.stringify({ name: 'cjs-util', version: '1.0.0', main: 'index.js' }),
    );
    writeProjectFile('node_modules/cjs-util/index.js', "module.exports = require('util').inspect;\n");
    writeFileSync(join(elsewhere, 'util.js'), 'module.exports = (;\n');
    const projectBefore = snapshotOf(project);

    const failure = inWorkingDirectory(elsewhere, () =>
      bundleEdgeFunction({ projectDirectory: project, outputDirectory: output }),
    );

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/cjs-util/index.js imports "util", a Node.js built-in module. The edge runtime has no Node.js built-in modules.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(snapshotOf(project)).toEqual(projectBefore);
    expect(printed).toEqual([]);
  });

  it('rejects an installed package that requires a package the project lacks even when the working directory holds an unparsable one', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import value from 'cjs-lacking';\nexport default function handler() { return new Response(String(value)); }\n",
    );
    writeProjectFile(
      'node_modules/cjs-lacking/package.json',
      JSON.stringify({ name: 'cjs-lacking', version: '1.0.0', main: 'index.js' }),
    );
    writeFileSync(
      join(project, 'node_modules', 'cjs-lacking', 'index.js'),
      "module.exports = require('only-in-cwd');\n",
    );
    mkdirSync(join(elsewhere, 'node_modules', 'only-in-cwd'), { recursive: true });
    writeFileSync(
      join(elsewhere, 'node_modules', 'only-in-cwd', 'package.json'),
      JSON.stringify({ name: 'only-in-cwd', version: '1.0.0' }),
    );
    writeFileSync(join(elsewhere, 'node_modules', 'only-in-cwd', 'index.js'), 'module.exports = (;\n');

    const failure = inWorkingDirectory(elsewhere, () =>
      bundleEdgeFunction({ projectDirectory: project, outputDirectory: output }),
    );

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/cjs-lacking/index.js imports "only-in-cwd", which is not installed. Run npm install in the project.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('rejects naming the package file when an installed package requires a built-in and the project root holds a file of that name', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import inspect from 'cjs-util';\nexport default function handler() { return new Response(String(inspect)); }\n",
    );
    writeProjectFile(
      'node_modules/cjs-util/package.json',
      JSON.stringify({ name: 'cjs-util', version: '1.0.0', main: 'index.js' }),
    );
    writeProjectFile('node_modules/cjs-util/index.js', "module.exports = require('util').inspect;\n");
    writeProjectFile('util.js', 'module.exports = {};\n');

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(
      failure,
      'Could not bundle functions/[proxy].edge.js: node_modules/cjs-util/index.js imports "util", a Node.js built-in module. The edge runtime has no Node.js built-in modules.',
    );
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('bundles the browser build of a package that offers one beside a build that imports a built-in', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import value from 'browser-pkg';\nexport default function handler() { return new Response(value); }\n",
    );
    writeProjectFile(
      'node_modules/browser-pkg/package.json',
      JSON.stringify({
        name: 'browser-pkg',
        version: '1.0.0',
        exports: { '.': { browser: './index.browser.js', default: './index.js' } },
      }),
    );
    writeProjectFile('node_modules/browser-pkg/index.browser.js', "export default 'from-browser';\n");
    writeProjectFile(
      'node_modules/browser-pkg/index.js',
      "import { randomUUID } from 'node:crypto';\nexport default randomUUID();\n",
    );

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toContain('from-browser');
  });

  it('bundles the browser entry named by the browser field of a package without an exports map', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import value from 'field-pkg';\nexport default function handler() { return new Response(value); }\n",
    );
    writeProjectFile(
      'node_modules/field-pkg/package.json',
      JSON.stringify({ name: 'field-pkg', version: '1.0.0', main: 'index.js', browser: 'index.browser.js' }),
    );
    writeProjectFile('node_modules/field-pkg/index.browser.js', "export default 'from-browser-field';\n");
    writeProjectFile(
      'node_modules/field-pkg/index.js',
      "import { randomUUID } from 'node:crypto';\nexport default randomUUID();\n",
    );

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toContain('from-browser-field');
  });

  it('keeps an import of a workerd built-in module in the bundle', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "import { connect } from 'cloudflare:sockets';\nexport default function handler() { return new Response(String(connect)); }\n",
    );

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toMatch(/from\s*['"]cloudflare:sockets['"]/);
    expect(printed).toEqual([]);
  });

  it('bundles a require of a commonjs file made from an es module and leaves no require call', async () => {
    writeProjectFile(
      'functions/[proxy].edge.js',
      "const helper = require('../lib/helper.cjs');\nexport default function handler() { return new Response(helper.value); }\n",
    );
    writeProjectFile('lib/helper.cjs', "module.exports = { value: 'from-helper' };\n");

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    const bundle = readFileSync(join(output, 'edge-function.mjs'), 'utf8');
    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(bundle).toContain('from-helper');
    expect(bundle).not.toMatch(/\brequire\(/);
  });

  it('rejects with the bundle prefix and the terser message when terser cannot read a bundle over 1 MiB, leaving no bundle', async () => {
    writeProjectFile('functions/[proxy].edge.js', undecoratableFunction('x'.repeat(ONE_MIB)));

    const failure = bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    await rejectsWithBundleError(failure, "Could not bundle functions/[proxy].edge.js: Unexpected character '@'");
    expect(readdirSync(output)).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('bundles a small function that terser cannot read because the minifier is not run', async () => {
    writeProjectFile('functions/[proxy].edge.js', undecoratableFunction('x'));

    const result = await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output });

    expect(result).toEqual({ file: join(output, 'edge-function.mjs') });
    expect(readFileSync(join(output, 'edge-function.mjs'), 'utf8')).toContain('@dec');
    expect(printed).toEqual([]);
  });

  it('draws the size warning in yellow when stdout is a terminal', async () => {
    await writeFunctionBundlingTo(ONE_MIB + 1);
    const { minify } = minifierReturning(ONE_MIB + 1);
    const restore = stdoutReportingTTY(true);

    try {
      await bundleEdgeFunction({ projectDirectory: project, outputDirectory: output, minify });
    } finally {
      restore();
    }

    expect(printed).toHaveLength(1);
    expect(printed[0].startsWith('\u001b[33mwarn: functions/[proxy].edge.js is 1048577 bytes')).toBe(true);
    expect(printed[0].endsWith('(1048576 bytes).\u001b[39m')).toBe(true);
  });
});
