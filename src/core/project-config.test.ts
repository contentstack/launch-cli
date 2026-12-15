import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { UsageError } from './errors';
import type { ConfigFileError } from './project-config';
import { DEFAULT_BLOCK_KEY, ProjectConfigStore, configSourceNotice } from './project-config';

const tempDirs: string[] = [];

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'launch-cfg-'));
  tempDirs.push(dir);
  return join(dir, '.cs-launch.json');
}

function storeFor(contents: unknown): ProjectConfigStore {
  const path = tempPath();
  writeFileSync(path, JSON.stringify(contents));
  return new ProjectConfigStore(path);
}

function fileAt(store: ProjectConfigStore): unknown {
  return JSON.parse(readFileSync(store.path, 'utf8'));
}

afterEach(() => {
  tempDirs.forEach((dir) => {
    rmSync(dir, { recursive: true, force: true });
  });
  tempDirs.length = 0;
});

describe('ProjectConfigStore.load from a path the user named', () => {
  it('refuses a path that does not exist rather than behaving as if the file were empty', () => {
    const path = join(tempPath(), 'missing.json');
    const store = new ProjectConfigStore(path, true);

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow(`--config file not found: ${path}`);
  });

  it('refuses a directory rather than swallowing the read failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cfg-dir-'));
    tempDirs.push(dir);
    const store = new ProjectConfigStore(dir, true);

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow(new UsageError(`Could not read config file ${dir}: it is a folder, not a file.`));
  });

  it('refuses a file that is not valid JSON', () => {
    const path = tempPath();
    writeFileSync(path, '{ not json');
    const store = new ProjectConfigStore(path, true);

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow(new UsageError(`Config file ${path} is not valid JSON.`));
  });

  it.each([['[]'], ['"text"'], ['7'], ['null']])('refuses the JSON %s because it holds no config blocks', (contents) => {
    const path = tempPath();
    writeFileSync(path, contents);
    const store = new ProjectConfigStore(path, true);

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow(`Config file ${path} is not a Launch project config.`);
  });

  it('loads a usable file exactly as the implicit path would', () => {
    const path = tempPath();
    writeFileSync(path, JSON.stringify({ project: { uid: 'p1', organizationUid: 'org1' } }));

    expect(new ProjectConfigStore(path, true).load()).toEqual({ uid: 'p1', organizationUid: 'org1' });
  });

  it('names a disagreeing config without a flag hint, since a named config is always read', () => {
    const path = tempPath();
    writeFileSync(path, JSON.stringify({ main: { uid: 'p1', organizationUid: 'org1' }, dev: { uid: 'p2', organizationUid: 'org1' } }));
    const store = new ProjectConfigStore(path, true);

    expect(() => store.load()).toThrow(`Config file ${path} does not agree on one project (blocks: main, dev).`);
    expect(() => store.load()).not.toThrow('Pass --org');
  });

  it.each([[false], [undefined]])('stays silent about an unusable file when required is %p', (required) => {
    const path = join(tempPath(), 'missing.json');

    expect(new ProjectConfigStore(path, required).load()).toEqual({});
  });
});

describe('ProjectConfigStore.load', () => {
  it('returns the sole config block', () => {
    expect(storeFor({ project: { uid: 'p1', organizationUid: 'org1' } }).load()).toEqual({
      uid: 'p1',
      organizationUid: 'org1',
    });
  });

  it('returns an empty object when the file does not exist', () => {
    expect(new ProjectConfigStore('/nope/.cs-launch.json').load()).toEqual({});
  });

  it.each([[false], [true]])(
    'refuses a file that exists but is not valid JSON, naming it, when required is %p',
    (required) => {
      const path = tempPath();
      writeFileSync(path, 'not json');

      expect(() => new ProjectConfigStore(path, required).load()).toThrow(
        new UsageError(
          `Config file ${path} is not valid JSON.${required ? '' : ' Pass --org and --project to skip it.'}`,
        ),
      );
    },
  );

  it('uses the shared block when several branch blocks name the same project', () => {
    const store = storeFor({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p1', organizationUid: 'org1' },
    });

    expect(store.load()).toEqual({ uid: 'p1', organizationUid: 'org1' });
  });

  it('uses the shared block for a realistic two-branch v1 config file', () => {
    const store = storeFor({
      main: {
        uid: 'blt1111111111111111',
        organizationUid: 'blt2222222222222222',
        name: 'my-site',
        environments: [{ uid: 'blt3333333333333333', name: 'Default' }],
      },
      'feature/checkout': {
        uid: 'blt1111111111111111',
        organizationUid: 'blt2222222222222222',
        name: 'my-site',
        environments: [{ uid: 'blt4444444444444444', name: 'Preview' }],
      },
    });

    expect(store.load().uid).toBe('blt1111111111111111');
    expect(store.load().organizationUid).toBe('blt2222222222222222');
  });

  it('raises a usage error when the branch blocks name different projects', () => {
    const store = storeFor({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p2', organizationUid: 'org1' },
    });

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow('--org');
    expect(() => store.load()).toThrow('--project');
    expect(() => store.load()).toThrow('does not agree on one project (blocks: main, staging)');
  });

  it('raises a usage error when the branch blocks name different organizations', () => {
    const store = storeFor({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p1', organizationUid: 'org2' },
    });

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow('does not agree on one project (blocks: main, staging)');
  });

  it('raises a usage error when a branch block is not an object', () => {
    const store = storeFor({ main: { uid: 'p1', organizationUid: 'org1' }, staging: 'p1' });

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow('does not agree on one project (blocks: main, staging)');
  });

  it('raises a usage error when a branch block is null', () => {
    expect(() => storeFor({ main: { uid: 'p1', organizationUid: 'org1' }, staging: null }).load()).toThrow(UsageError);
  });

  it('raises a usage error when every branch block is a primitive', () => {
    const store = storeFor({ main: 'p1', staging: 'p1' });

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow('does not agree on one project (blocks: main, staging)');
  });

  it('returns an empty object when the sole block holds a primitive instead of a project', () => {
    expect(storeFor({ main: 'x' }).load()).toEqual({});
  });

  it('returns an empty object when the sole block is an array', () => {
    expect(storeFor({ main: [{ uid: 'p1', organizationUid: 'org1' }] }).load()).toEqual({});
  });

  it('returns an empty object when the sole block is null', () => {
    expect(storeFor({ main: null }).load()).toEqual({});
  });

  it('raises a usage error when every branch block is an array', () => {
    const store = storeFor({ main: [{ uid: 'p1' }], staging: [{ uid: 'p1' }] });

    expect(() => store.load()).toThrow(UsageError);
    expect(() => store.load()).toThrow('does not agree on one project (blocks: main, staging)');
  });

  it('returns an empty object when the file holds no blocks at all', () => {
    expect(storeFor({}).load()).toEqual({});
  });

  it.each([[[{ uid: 'p1', organizationUid: 'org1' }]], [[]], [null], [42], ['string'], [true]])(
    'refuses a file whose contents %p are not a project config, naming it',
    (contents) => {
      const store = storeFor(contents);

      expect(() => store.load()).toThrow(
        new UsageError(
          `Config file ${store.path} is not a Launch project config. Expected an object such as { "project": { "uid": "<project-uid>", "organizationUid": "<org-uid>" } }.`,
        ),
      );
    },
  );
});

describe('ProjectConfigStore.save', () => {
  it('writes a single default block when the file does not exist yet', () => {
    const store = new ProjectConfigStore(tempPath());

    store.save({ uid: 'p1', organizationUid: 'org1' });

    expect(fileAt(store)).toEqual({ [DEFAULT_BLOCK_KEY]: { uid: 'p1', organizationUid: 'org1' } });
    expect(store.load()).toEqual({ uid: 'p1', organizationUid: 'org1' });
  });

  it('writes a single default block when the existing file holds no blocks', () => {
    const store = storeFor({});

    store.save({ uid: 'p1', organizationUid: 'org1' });

    expect(fileAt(store)).toEqual({ [DEFAULT_BLOCK_KEY]: { uid: 'p1', organizationUid: 'org1' } });
  });

  it.each([['{ not json '], ['not json'], ['']])(
    'refuses to overwrite a file whose contents %p are not valid JSON, leaving it byte for byte',
    (contents) => {
      const path = tempPath();
      writeFileSync(path, contents);
      const store = new ProjectConfigStore(path);

      const failure = (() => {
        try {
          store.save({ uid: 'p1', organizationUid: 'org1' });
          return undefined;
        } catch (error) {
          return error;
        }
      })();

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as UsageError).message).toContain(`Config file ${path} is not valid JSON.`);
      expect((failure as ConfigFileError).reason).toBe('it is not valid JSON');
      expect(readFileSync(path, 'utf8')).toBe(contents);
    },
  );

  it.each([['[{"keep":"me"}]'], ['[]'], ['null'], ['42'], ['"string"'], ['true']])(
    'refuses to overwrite a file whose root %s is not a config object, leaving it byte for byte',
    (contents) => {
      const path = tempPath();
      writeFileSync(path, contents);
      const store = new ProjectConfigStore(path);

      expect(() => store.save({ uid: 'p1', organizationUid: 'org1' })).toThrow(
        new UsageError(
          `Config file ${path} is not a Launch project config. Expected an object such as { "project": { "uid": "<project-uid>", "organizationUid": "<org-uid>" } }.`,
        ),
      );
      expect(readFileSync(path, 'utf8')).toBe(contents);
    },
  );

  it('refuses to write to a path that exists but cannot be read as a file', () => {
    const path = tempPath();
    mkdirSync(path);
    const store = new ProjectConfigStore(path);

    expect(() => store.save({ uid: 'p1', organizationUid: 'org1' })).toThrow(
      `Could not read config file ${path}: it is a folder, not a file.`,
    );
  });

  it('refuses an unparseable file the same way whether or not the user named the path', () => {
    const path = tempPath();
    writeFileSync(path, '{ not json ');

    expect(() => new ProjectConfigStore(path, true).save({ uid: 'p1' })).toThrow(new UsageError(`Config file ${path} is not valid JSON.`));
    expect(readFileSync(path, 'utf8')).toBe('{ not json ');
  });

  it('merges into the sole existing block rather than replacing it', () => {
    const store = storeFor({ main: { uid: 'p1', organizationUid: 'org1', name: 'old-name' } });

    store.save({ organizationUid: 'org2' });

    expect(fileAt(store)).toEqual({ main: { uid: 'p1', organizationUid: 'org2', name: 'old-name' } });
  });

  it('updates every branch block and discards none of them', () => {
    const store = storeFor({
      main: {
        uid: 'p1',
        organizationUid: 'org1',
        name: 'my-site',
        environments: [{ uid: 'e1', name: 'Default' }],
      },
      'feature/checkout': {
        uid: 'p1',
        organizationUid: 'org1',
        name: 'my-site',
        environments: [{ uid: 'e2', name: 'Preview' }],
      },
    });

    store.save({ uid: 'p1', organizationUid: 'org2' });

    expect(fileAt(store)).toEqual({
      main: { uid: 'p1', organizationUid: 'org2', name: 'my-site', environments: [{ uid: 'e1', name: 'Default' }] },
      'feature/checkout': {
        uid: 'p1',
        organizationUid: 'org2',
        name: 'my-site',
        environments: [{ uid: 'e2', name: 'Preview' }],
      },
    });
  });

  it('refuses to write over branch blocks that do not agree on one project', () => {
    const store = storeFor({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p2', organizationUid: 'org1' },
    });

    expect(() => store.save({ organizationUid: 'org2' })).toThrow(UsageError);
    expect(() => store.save({ organizationUid: 'org2' })).toThrow(
      `Config file ${store.path} does not agree on one project (blocks: main, staging). ` +
        'Pass --org and --project to choose one.',
    );
    expect(fileAt(store)).toEqual({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p2', organizationUid: 'org1' },
    });
  });

  it('refuses to write when the sole existing block names a different project', () => {
    const store = storeFor({ main: { uid: 'p1', organizationUid: 'org1', name: 'other-site' } });

    expect(() => store.save({ uid: 'p2', organizationUid: 'org1' })).toThrow(UsageError);
    expect(() => store.save({ uid: 'p2', organizationUid: 'org1' })).toThrow(
      `Config file ${store.path} already links this folder to project p1. Remove that file to create a new project.`,
    );
    expect(fileAt(store)).toEqual({ main: { uid: 'p1', organizationUid: 'org1', name: 'other-site' } });
  });

  it('refuses to write when every agreeing branch block names a different project', () => {
    const store = storeFor({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p1', organizationUid: 'org1' },
    });

    expect(() => store.save({ uid: 'p2', organizationUid: 'org1' })).toThrow('already links this folder to project p1');
    expect(fileAt(store)).toEqual({
      main: { uid: 'p1', organizationUid: 'org1' },
      staging: { uid: 'p1', organizationUid: 'org1' },
    });
  });

  it('writes over a block whose project uid is absent rather than treating it as a different project', () => {
    const store = storeFor({ main: { organizationUid: 'org1' } });

    store.save({ uid: 'p2', organizationUid: 'org1' });

    expect(fileAt(store)).toEqual({ main: { uid: 'p2', organizationUid: 'org1' } });
  });

  it('replaces a sole non-object block rather than spreading a primitive into it', () => {
    const store = storeFor({ main: 'x' });

    store.save({ uid: 'p1', organizationUid: 'org1' });

    expect(fileAt(store)).toEqual({ main: { uid: 'p1', organizationUid: 'org1' } });
  });

  it('writes the file so that a later load reads back exactly what was saved', () => {
    const store = new ProjectConfigStore(tempPath());
    const config = { uid: 'p1', organizationUid: 'org1' };

    store.save(config);

    expect(store.load()).toEqual(config);
    expect(readFileSync(store.path, 'utf8').endsWith('\n')).toBe(true);
  });

  it('loads only the string or null values it knows, and leaves everything else in the file alone', () => {
    const path = tempPath();
    writeFileSync(
      path,
      JSON.stringify({
        project: { uid: 42, organizationUid: null, name: 'my-site', environments: [{ uid: 'e1' }], extra: true },
      }),
    );
    const store = new ProjectConfigStore(path);

    const loaded = store.load();
    store.save({ organizationUid: 'org1' });

    expect(loaded).toEqual({ organizationUid: null });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      project: { uid: 42, organizationUid: 'org1', name: 'my-site', environments: [{ uid: 'e1' }], extra: true },
    });
  });

  it('loads only the known values from branch blocks that agree on one project', () => {
    const path = tempPath();
    writeFileSync(
      path,
      JSON.stringify({
        main: { uid: 'p1', organizationUid: 'org1', environments: [] },
        dev: { uid: 'p1', organizationUid: 'org1', name: { not: 'text' } },
      }),
    );

    expect(new ProjectConfigStore(path).load()).toEqual({ uid: 'p1', organizationUid: 'org1' });
  });
});

describe('ProjectConfigStore config-file hints name only the given flags', () => {
  it('names a single flag when the command declares only --org', () => {
    const path = tempPath();
    writeFileSync(path, '{ not json');
    const store = new ProjectConfigStore(path, false, ['--org']);

    expect(() => store.load()).toThrow(new UsageError(`Config file ${path} is not valid JSON. Pass --org to skip it.`));
  });

  it('names a single flag in the branch-disagreement hint too', () => {
    const path = tempPath();
    writeFileSync(path, JSON.stringify({ main: { uid: 'p1', organizationUid: 'org1' }, dev: { uid: 'p2', organizationUid: 'org1' } }));
    const store = new ProjectConfigStore(path, false, ['--org']);

    expect(() => store.load()).toThrow(
      `Config file ${path} does not agree on one project (blocks: main, dev). Pass --org to choose one.`,
    );
  });

  it('drops the sentence entirely when the command declares neither flag', () => {
    const path = tempPath();
    writeFileSync(path, '{ not json');
    const store = new ProjectConfigStore(path, false, []);

    const failure = (() => {
      try {
        store.load();
      } catch (error) {
        return error as UsageError;
      }
      throw new Error('expected load() to throw');
    })();

    expect(failure.message).toBe(`Config file ${path} is not valid JSON.`);
    expect(failure.message).not.toContain('Pass');
  });

  it('defaults to --org and --project when no flags are given', () => {
    const path = tempPath();
    writeFileSync(path, '{ not json');
    const store = new ProjectConfigStore(path);

    expect(() => store.load()).toThrow(`Config file ${path} is not valid JSON. Pass --org and --project to skip it.`);
  });
});

describe('configSourceNotice', () => {
  it('names the one value it took from the config file', () => {
    expect(configSourceNotice(['project'], '/work/site/.cs-launch.json', false)).toBe(
      'Using the project UID from /work/site/.cs-launch.json.',
    );
  });

  it('joins two values with "and" and speaks of UIDs', () => {
    expect(configSourceNotice(['organization', 'project'], '/work/site/.cs-launch.json', false)).toBe(
      'Using the organization and project UIDs from /work/site/.cs-launch.json.',
    );
  });

  it('separates three or more values with commas and puts "and" before the last', () => {
    const labels = ['organization', 'project', 'environment'];

    expect(configSourceNotice(labels, '/work/site/.cs-launch.json', false)).toBe(
      'Using the organization, project and environment UIDs from /work/site/.cs-launch.json.',
    );
  });

  it('names a config file the user pointed at by its full path', () => {
    expect(configSourceNotice(['project'], '/work/shared/envs/staging.json', false)).toBe(
      'Using the project UID from /work/shared/envs/staging.json.',
    );
  });

  it('has nothing to say when no value came from the config file', () => {
    expect(configSourceNotice([], '/work/site/.cs-launch.json', false)).toBeUndefined();
  });
});
