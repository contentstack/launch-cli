import type { ApiSurface } from '../resources';
import { CancelledError, InputDependencyError, MissingInputError, UsageError } from './errors';
import type { UxLike } from './prompt';
import type { FlagKey } from '../resources';
import type { AnyInputs } from './inputs';
import { inputs } from './inputs';
import * as resolutionModule from '../resources';
import type { AnyResolutionSpec } from './resolution';
import { resolveInputs, resolveInputsTraced, sourcesOfFailure } from './resolve';
import { atLeastOneOf, exactlyOneOf } from './rules';

const ORG_UID = 'blt1111111111111111';
const ORG_FROM_FLAG = 'blt2222222222222222';

function withResolution<T>(replacement: Record<string, AnyResolutionSpec>, run: () => Promise<T>): Promise<T> {
  const holder = resolutionModule as unknown as { resolutionTable: Record<string, AnyResolutionSpec> };
  const original = holder.resolutionTable;
  holder.resolutionTable = replacement;

  return run().finally(() => {
    holder.resolutionTable = original;
  });
}

function reversedResolution(): Record<string, AnyResolutionSpec> {
  return Object.fromEntries(Object.entries(resolutionModule.resolutionTable).reverse());
}

function recordingServices(seen: unknown[]) {
  const ux: UxLike = { print: () => undefined, inquire: async () => PROJECT_UID as never };
  const api = {
    projects: {
      list: async (params: { org: string }) => {
        seen.push(params.org);
        return { pagination: { count: 1, limit: 1, skip: null }, projects: [{ uid: PROJECT_UID, name: 'Project One' }] };
      },
      pages: async function* (params: { org: string }) {
        seen.push(params.org);
        yield { pagination: { count: 1, limit: 1, skip: null }, projects: [{ uid: PROJECT_UID, name: 'Project One' }] };
      },
      get: async (params: { org: string; project: string }) => ({ uid: params.project, organizationUid: params.org }),
    },
  } as unknown as ApiSurface;

  return { api, ux, isTTY: true };
}

const PROJECT_UID = 'a'.repeat(24);

function services(overrides: Partial<{ isTTY: boolean; answer: unknown }> = {}) {
  const ux: UxLike = {
    print: () => undefined,
    inquire: async () => overrides.answer as never,
  };
  return {
    api: {
      projects: {
        list: async () => ({
          pagination: { count: 1, limit: 1, skip: 0 },
          projects: [{ uid: PROJECT_UID, name: 'Project One' }],
        }),
        pages: async function* () {
          yield {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
        get: async (params: { org: string; project: string }) => ({ uid: params.project, organizationUid: params.org }),
      },
    } as unknown as ApiSurface,
    ux,
    isTTY: overrides.isTTY ?? false,
  };
}

describe('resolveInputs', () => {
  it('prefers the flag, then config, then the default', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, limit: {}, skip: {} }), {
      parsed: { org: ORG_FROM_FLAG },
      projectConfig: { organizationUid: 'from-config' },
      services: services(),
    });

    expect(resolved).toEqual({ org: ORG_FROM_FLAG, limit: 100, skip: 0 });
  });

  it('falls back to config when the flag is absent', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true } }), {
      parsed: {},
      projectConfig: { organizationUid: 'from-config' },
      services: services(),
    });

    expect(resolved.org).toBe('from-config');
  });

  it('prompts when there is a TTY and no earlier source', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services: services({ isTTY: true, answer: PROJECT_UID }),
    });

    expect(resolved.project).toBe(PROJECT_UID);
  });

  it('throws a MissingInputError naming the flag when nothing resolves and there is no TTY', async () => {
    const promise = resolveInputs(inputs({ org: { required: true } }), {
      parsed: {},
      projectConfig: {},
      services: services(),
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow(
      'Missing required value for --org. Pass --org or set it in .cs-launch.json.',
    );
  });

  it('advises only the remedies that exist for a required input with no config key and no prompt', async () => {
    const promise = resolveInputs(inputs({ name: { required: true } }), {
      parsed: {},
      projectConfig: { organizationUid: 'from-config' },
      services: services({ isTTY: true }),
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow(new MissingInputError('name', { config: false }));
    await expect(promise).rejects.toThrow('Missing required value for --name. Pass --name.');
  });

  it('advises the config file but not a terminal for a required input that has a config key and no prompt', async () => {
    const promise = withResolution({ ...resolutionModule.resolutionTable, org: { configPath: 'organizationUid' } }, () =>
      resolveInputs(inputs({ org: { required: true } }), { parsed: {}, projectConfig: {}, services: services() }),
    );

    await expect(promise).rejects.toThrow('Missing required value for --org. Pass --org or set it in .cs-launch.json.');
  });

  it('leaves an optional unresolved input undefined instead of throwing', async () => {
    const resolved = await resolveInputs(inputs({ org: {}, project: {} }), {
      parsed: {},
      projectConfig: {},
      services: services(),
    });

    expect(resolved.project).toBeUndefined();
  });

  it('resolves in catalog order so a prompt reads an earlier value even when the inputs literal is reversed', async () => {
    const seen: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async () => PROJECT_UID as never,
    };
    const api = {
      projects: {
        list: async (params: { org: string }) => {
          seen.push(params.org);
          return {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
      },
    } as unknown as ApiSurface;

    const resolved = await resolveInputs(inputs({ project: { required: true }, org: { required: true } }), {
      parsed: { org: ORG_FROM_FLAG },
      projectConfig: {},
      services: { api, ux, isTTY: true },
    });

    expect(seen).toEqual([ORG_FROM_FLAG]);
    expect(resolved).toEqual({ org: ORG_FROM_FLAG, project: PROJECT_UID });
  });

  it('resolves inputs in declaration order so a later prompt can read an earlier value', async () => {
    const seen: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async () => PROJECT_UID as never,
    };
    const api = {
      projects: {
        list: async (params: { org: string }) => {
          seen.push(params.org);
          return {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
      },
    } as unknown as ApiSurface;

    await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_FROM_FLAG },
      projectConfig: {},
      services: { api, ux, isTTY: true },
    });

    expect(seen).toEqual([ORG_FROM_FLAG]);
  });

  it('keeps an explicitly passed --skip 0 rather than treating it as absent', async () => {
    const resolved = await resolveInputs(inputs({ skip: {} }), {
      parsed: { skip: 0 },
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ skip: 0 });
  });

  it('resolves the MissingInputError flag property to the flag name', async () => {
    const promise = resolveInputs(inputs({ org: { required: true } }), {
      parsed: {},
      projectConfig: {},
      services: services(),
    });

    await expect(promise).rejects.toMatchObject({ flag: 'org', name: 'MissingInputError' });
  });

  it('reads the project uid straight out of the config block', async () => {
    const resolved = await resolveInputs(inputs({ org: {}, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: { uid: PROJECT_UID },
      services: services(),
    });

    expect(resolved.project).toBe(PROJECT_UID);
  });

  it('does not prompt for an optional input that is absent and there is a TTY but no prompt rule', async () => {
    const resolved = await resolveInputs(inputs({ config: {} }), {
      parsed: {},
      projectConfig: {},
      services: services({ isTTY: true }),
    });

    expect(resolved.config).toBeUndefined();
  });

  it('normalises a project name supplied by flag into its uid', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID, project: 'Project One' },
      projectConfig: {},
      services: services(),
    });

    expect(resolved.project).toBe(PROJECT_UID);
  });

  it('takes the config file uid field as a uid even when it reads like a name', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: { uid: 'Project One' },
      services: services(),
    });

    expect(resolved.project).toBe('Project One');
  });

  it('treats a null organizationUid in the config file as absent and reports the missing input', async () => {
    const promise = resolveInputs(inputs({ org: { required: true } }), {
      parsed: {},
      projectConfig: { organizationUid: null },
      services: services(),
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow('Missing required value for --org.');
  });

  it('prompts when the config file holds a null value rather than accepting it', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: { uid: null },
      services: services({ isTTY: true, answer: PROJECT_UID }),
    });

    expect(resolved.project).toBe(PROJECT_UID);
  });

  it('falls through to the default when the flag value is null', async () => {
    const resolved = await resolveInputs(inputs({ limit: {}, skip: {} }), {
      parsed: { limit: null, skip: null },
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ limit: 100, skip: 0 });
  });

  it('leaves an optional input resolved from a null config value undefined rather than null', async () => {
    const resolved = await resolveInputs(inputs({ org: {}, project: {} }), {
      parsed: {},
      projectConfig: { uid: null },
      services: services(),
    });

    expect(resolved.project).toBeUndefined();
    expect(resolved.project).not.toBeNull();
  });

  it('does not normalise a project input that resolved to nothing', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, project: {} }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services: services(),
    });

    expect(resolved.project).toBeUndefined();
  });

  it('propagates the cancellation the picker raises when the user chooses nothing', async () => {
    const promise = resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services: services({ isTTY: true, answer: undefined }),
    });

    await expect(promise).rejects.toBeInstanceOf(CancelledError);
    await expect(promise).rejects.toThrow('Cancelled. Nothing was changed.');
  });

  it('does not prompt on a TTY when the flag already carries the value', async () => {
    const inquired: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async (payload: unknown) => {
        inquired.push(payload);
        return undefined as never;
      },
    };
    const api = {
      projects: {
        list: async () => ({
          pagination: { count: 1, limit: 1, skip: 0 },
          projects: [{ uid: PROJECT_UID, name: 'Project One' }],
        }),
        pages: async function* () {
          yield {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
        get: async (params: { org: string; project: string }) => ({ uid: params.project, organizationUid: params.org }),
      },
    } as unknown as ApiSurface;

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID, project: PROJECT_UID },
      projectConfig: {},
      services: { api, ux, isTTY: true },
    });

    expect(resolved.project).toBe(PROJECT_UID);
    expect(inquired).toEqual([]);
  });

  it('does not prompt on a TTY when the config file already carries the value', async () => {
    const inquired: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async (payload: unknown) => {
        inquired.push(payload);
        return undefined as never;
      },
    };
    const api = {
      projects: {
        list: async () => ({
          pagination: { count: 1, limit: 1, skip: 0 },
          projects: [{ uid: PROJECT_UID, name: 'Project One' }],
        }),
        pages: async function* () {
          yield {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
        get: async (params: { org: string; project: string }) => ({ uid: params.project, organizationUid: params.org }),
      },
    } as unknown as ApiSurface;

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: { uid: PROJECT_UID },
      services: { api, ux, isTTY: true },
    });

    expect(resolved.project).toBe(PROJECT_UID);
    expect(inquired).toEqual([]);
  });

  it('propagates a usage error raised while normalising a value', async () => {
    const promise = resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID, project: 'ghost' },
      projectConfig: {},
      services: services(),
    });

    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toThrow('No project named "ghost" found in this organization.');
  });

  it('defaults yes to false when the flag was not passed', async () => {
    const resolved = await resolveInputs(inputs({ yes: {} }), {
      parsed: {},
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ yes: false });
  });

  it('excludes parsed flags the spec does not declare', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true } }), {
      parsed: { org: ORG_UID, limit: 10, skip: 5, config: '/tmp/.cs-launch.json' },
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ org: ORG_UID });
    expect(Object.keys(resolved)).toEqual(['org']);
  });

  it.each(['', '   ', '\t\n'])('treats the blank --org %j as absent and reports the missing input', async (blank) => {
    const promise = resolveInputs(inputs({ org: { required: true } }), {
      parsed: { org: blank },
      projectConfig: {},
      services: services(),
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow('Missing required value for --org.');
  });

  it.each(['', '   '])('treats the blank organizationUid %j in the config file as absent', async (blank) => {
    const promise = resolveInputs(inputs({ org: { required: true } }), {
      parsed: {},
      projectConfig: { organizationUid: blank },
      services: services(),
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow('Missing required value for --org.');
  });

  it.each(['', '   '])('leaves an optional input given the blank value %j undefined rather than blank', async (blank) => {
    const resolved = await resolveInputs(inputs({ org: {} }), {
      parsed: { org: blank },
      projectConfig: {},
      services: services(),
    });

    expect(resolved.org).toBeUndefined();
    expect(resolved).toEqual({ org: undefined });
  });

  it.each(['', '   '])('prompts rather than normalising a blank --project %j', async (blank) => {
    const inquired: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async (payload: unknown) => {
        inquired.push(payload);
        return PROJECT_UID as never;
      },
    };
    const api = {
      projects: {
        list: async () => ({
          pagination: { count: 1, limit: 1, skip: 0 },
          projects: [{ uid: PROJECT_UID, name: 'Project One' }],
        }),
        pages: async function* () {
          yield {
            pagination: { count: 1, limit: 1, skip: 0 },
            projects: [{ uid: PROJECT_UID, name: 'Project One' }],
          };
        },
        get: async (params: { org: string; project: string }) => ({ uid: params.project, organizationUid: params.org }),
      },
    } as unknown as ApiSurface;

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID, project: blank },
      projectConfig: {},
      services: { api, ux, isTTY: true },
    });

    expect(resolved.project).toBe(PROJECT_UID);
    expect(inquired).toHaveLength(1);
  });

  it('hands the prompt the command own declaration of the input and prompts only where promptWhen accepts it', async () => {
    const declared: unknown[] = [];
    const table = {
      deployment: {
        promptWhen: (input: { picker?: string }) => input.picker !== undefined,
        prompt: async (args: { input: unknown }) => {
          declared.push(args.input);
          return 'picked';
        },
      },
    } as unknown as Record<string, AnyResolutionSpec>;
    const ask = (spec: AnyInputs) =>
      withResolution(table, () =>
        resolveInputs(spec, { parsed: {}, projectConfig: {}, services: services({ isTTY: true }) }),
      );

    const withPicker = await ask({ deployment: { required: true, picker: 'in-flight' } } as AnyInputs);
    const without = await ask({ deployment: {} } as AnyInputs);

    expect(withPicker).toEqual({ deployment: 'picked' });
    expect(declared).toEqual([{ required: true, picker: 'in-flight' }]);
    expect(without).toEqual({ deployment: undefined });
  });

  it('does not ask promptWhen at all when the flag already carries the value', async () => {
    const asked: unknown[] = [];
    const table = {
      deployment: {
        promptWhen: (input: unknown) => {
          asked.push(input);
          return true;
        },
        prompt: async () => 'picked',
      },
    } as unknown as Record<string, AnyResolutionSpec>;

    const resolved = await withResolution(table, () =>
      resolveInputs({ deployment: { required: true } } as AnyInputs, {
        parsed: { deployment: 'given' },
        projectConfig: {},
        services: services({ isTTY: true }),
      }),
    );

    expect(resolved).toEqual({ deployment: 'given' });
    expect(asked).toEqual([]);
  });

  it('keeps a numeric zero supplied on argv rather than treating it as absent', async () => {
    const resolved = await resolveInputs(inputs({ limit: {}, skip: {} }), {
      parsed: { limit: 0, skip: 0 },
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ limit: 0, skip: 0 });
  });

  it('keeps a false boolean supplied on argv rather than treating it as absent', async () => {
    const resolved = await resolveInputs(inputs({ yes: {} }), {
      parsed: { yes: false },
      projectConfig: {},
      services: services(),
    });

    expect(resolved).toEqual({ yes: false });
  });
});

describe('resolveInputs dependency ordering', () => {
  it('normalises project against the resolved org even when the resolution entries are reversed', async () => {
    const seen: unknown[] = [];

    const resolved = await withResolution(reversedResolution(), () =>
      resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
        parsed: { org: ORG_FROM_FLAG, project: 'Project One' },
        projectConfig: {},
        services: recordingServices(seen),
      }),
    );

    expect(seen).toEqual([ORG_FROM_FLAG]);
    expect(resolved).toEqual({ org: ORG_FROM_FLAG, project: PROJECT_UID });
  });

  it('prompts project against the resolved org even when the resolution entries are reversed', async () => {
    const seen: unknown[] = [];

    const resolved = await withResolution(reversedResolution(), () =>
      resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
        parsed: { org: ORG_FROM_FLAG },
        projectConfig: {},
        services: recordingServices(seen),
      }),
    );

    expect(seen).toEqual([ORG_FROM_FLAG]);
    expect(resolved).toEqual({ org: ORG_FROM_FLAG, project: PROJECT_UID });
  });

  it('throws naming both flags when a command declares project without org', async () => {
    const spec: AnyInputs = { project: { required: true } };

    const promise = resolveInputs(spec, {
      parsed: { project: 'Project One' },
      projectConfig: {},
      services: recordingServices([]),
    });

    await expect(promise).rejects.toBeInstanceOf(InputDependencyError);
    await expect(promise).rejects.toThrow(
      '--project cannot be resolved without --org: declare org in the command inputs.',
    );
  });

  it('throws naming the cycle rather than looping when two inputs depend on each other', async () => {
    const cyclic = {
      ...resolutionModule.resolution,
      org: { ...resolutionModule.resolution.org, dependsOn: ['project'] as FlagKey[] },
    };

    const promise = withResolution(cyclic, () =>
      resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
        parsed: { org: ORG_UID, project: 'Project One' },
        projectConfig: {},
        services: recordingServices([]),
      }),
    );

    await expect(promise).rejects.toBeInstanceOf(InputDependencyError);
    await expect(promise).rejects.toThrow('--project -> --org -> --project is a dependency cycle.');
  });

  it('refuses to normalise a value whose declared dependency resolved to nothing', async () => {
    const seen: unknown[] = [];

    const promise = resolveInputs(inputs({ org: {}, project: {} }), {
      parsed: { project: 'Project One' },
      projectConfig: {},
      services: { ...recordingServices(seen), isTTY: false },
    });

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow('Missing required value for --org.');
    expect(seen).toEqual([]);
  });

  it('refuses to prompt for a value whose declared dependency resolved to nothing', async () => {
    const seen: unknown[] = [];

    const promise = withResolution({ ...resolutionModule.resolutionTable, org: { configPath: 'organizationUid' } }, () =>
      resolveInputs(inputs({ org: {}, project: {} }), {
        parsed: {},
        projectConfig: {},
        services: { ...recordingServices(seen), isTTY: true },
      }),
    );

    await expect(promise).rejects.toBeInstanceOf(MissingInputError);
    await expect(promise).rejects.toThrow('Missing required value for --org.');
    expect(seen).toEqual([]);
  });

  it('leaves both inputs undefined when neither the dependency nor the dependent was supplied', async () => {
    const seen: unknown[] = [];

    const resolved = await resolveInputs(inputs({ org: {}, project: {} }), {
      parsed: {},
      projectConfig: {},
      services: { ...recordingServices(seen), isTTY: false },
    });

    expect(resolved).toEqual({ org: undefined, project: undefined });
    expect(seen).toEqual([]);
  });

  it('normalises as usual once the declared dependency resolved to a value', async () => {
    const seen: unknown[] = [];

    const resolved = await resolveInputs(inputs({ org: {}, project: {} }), {
      parsed: { org: ORG_UID, project: 'Project One' },
      projectConfig: {},
      services: recordingServices(seen),
    });

    expect(resolved).toEqual({ org: ORG_UID, project: PROJECT_UID });
    expect(seen).toEqual([ORG_UID]);
  });

  it('takes a config-supplied project uid as a uid rather than sniffing its shape', async () => {
    const seen: unknown[] = [];

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: { uid: 'blt4d9e2a7c1f6b3085' },
      services: { ...recordingServices(seen), isTTY: false },
    });

    expect(resolved.project).toBe('blt4d9e2a7c1f6b3085');
    expect(seen).toEqual([]);
  });

  it('still looks up a project name supplied on argv, the one place the value is ambiguous', async () => {
    const seen: unknown[] = [];

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID, project: 'Project One' },
      projectConfig: {},
      services: recordingServices(seen),
    });

    expect(resolved.project).toBe(PROJECT_UID);
    expect(seen).toEqual([ORG_UID]);
  });

  it('takes a picked project uid as a uid rather than sniffing its shape', async () => {
    const seen: unknown[] = [];
    const base = recordingServices(seen);
    const services = {
      ...base,
      ux: { print: () => undefined, inquire: async () => 'blt4d9e2a7c1f6b3085' as never },
      isTTY: true,
    };

    const resolved = await resolveInputs(inputs({ org: { required: true }, project: { required: true } }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services,
    });

    expect(resolved.project).toBe('blt4d9e2a7c1f6b3085');
    expect(seen).toEqual([ORG_UID]);
  });

  it('runs a normalize that declares no dependency at all without demanding one', async () => {
    const custom = {
      ...resolutionModule.resolution,
      org: { ...resolutionModule.resolution.org, normalize: async (value: unknown) => `${String(value)}-normalised` },
    };

    const resolved = await withResolution(custom, () =>
      resolveInputs(inputs({ org: { required: true } }), {
        parsed: { org: ORG_UID },
        projectConfig: {},
        services: recordingServices([]),
      }),
    );

    expect(resolved).toEqual({ org: `${ORG_UID}-normalised` });
  });

  it('restores the catalog order for inputs that declare no dependency at all', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, limit: {}, skip: {} }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services: services(),
    });

    expect(Object.keys(resolved)).toEqual(['org', 'limit', 'skip']);
  });
});

describe('resolveInputs cross-flag rules', () => {
  it('evaluates declared rules against the resolved values and returns them when every rule passes', async () => {
    const resolved = await resolveInputs(inputs({ org: { required: true }, limit: {} }), {
      parsed: { org: ORG_UID, limit: 10 },
      projectConfig: {},
      services: services(),
      rules: [exactlyOneOf('org', 'skip')],
    });

    expect(resolved).toEqual({ org: ORG_UID, limit: 10 });
  });

  it('throws the rule usage error when a rule fails against the resolved values', async () => {
    const promise = resolveInputs(inputs({ org: { required: true }, limit: {} }), {
      parsed: { org: ORG_UID, limit: 10 },
      projectConfig: {},
      services: services(),
      rules: [exactlyOneOf('org', 'limit')],
    });

    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toThrow('Pass exactly one of --org, --limit; --org, --limit were supplied.');
  });
});

describe('resolveInputs cross-flag rules and where a value came from', () => {
  it('does not count an input that only its default filled in as supplied', async () => {
    const resolved = await resolveInputs(inputs({ limit: {}, skip: {} }), {
      parsed: { limit: 10 },
      projectConfig: {},
      services: services(),
      rules: [exactlyOneOf('limit', 'skip')],
    });

    expect(resolved).toEqual({ limit: 10, skip: 0 });
  });

  it('counts an input the user typed as supplied even when it equals the default', async () => {
    const promise = resolveInputs(inputs({ limit: {}, skip: {} }), {
      parsed: { limit: 10, skip: 0 },
      projectConfig: {},
      services: services(),
      rules: [exactlyOneOf('limit', 'skip')],
    });

    await expect(promise).rejects.toThrow('Pass exactly one of --limit, --skip; --limit, --skip were supplied.');
  });

  it('reports none supplied when every named input came from its default', async () => {
    const promise = resolveInputs(inputs({ limit: {}, skip: {} }), {
      parsed: {},
      projectConfig: {},
      services: services(),
      rules: [atLeastOneOf('limit', 'skip')],
    });

    await expect(promise).rejects.toThrow('Pass at least one of --limit, --skip; none was supplied.');
  });

  it('counts a value from the config file as supplied', async () => {
    const promise = resolveInputs(inputs({ org: {}, limit: {} }), {
      parsed: { limit: 10 },
      projectConfig: { organizationUid: ORG_UID },
      services: services(),
      rules: [exactlyOneOf('org', 'limit')],
    });

    await expect(promise).rejects.toThrow('--org, --limit were supplied.');
  });

  it('counts a value the user answered at a prompt as supplied', async () => {
    const promise = resolveInputs(inputs({ org: { required: true }, project: {} }), {
      parsed: { org: ORG_UID },
      projectConfig: {},
      services: services({ isTTY: true, answer: PROJECT_UID }),
      rules: [exactlyOneOf('org', 'project')],
    });

    await expect(promise).rejects.toThrow('--org, --project were supplied.');
  });

  it('does not count a string that resolved to nothing as supplied', async () => {
    const resolved = await resolveInputs(inputs({ org: {}, limit: {} }), {
      parsed: { org: '   ', limit: 10 },
      projectConfig: {},
      services: services(),
      rules: [exactlyOneOf('org', 'limit')],
    });

    expect(resolved).toEqual({ org: undefined, limit: 10 });
  });
});

describe('MissingInputError', () => {
  it('is a UsageError so it maps to the usage exit code with every other usage failure', () => {
    const error = new MissingInputError('org', { config: true });

    expect(error).toBeInstanceOf(UsageError);
    expect(error.name).toBe('MissingInputError');
    expect(error.flag).toBe('org');
  });
});

describe('resolveInputsTraced', () => {
  it('reports where each resolved value came from alongside the values', async () => {
    const traced = await resolveInputsTraced(inputs({ org: { required: true }, limit: {}, skip: {} }), {
      parsed: { skip: 5 },
      projectConfig: { organizationUid: 'from-config' },
      services: services(),
    });

    expect(traced).toEqual({
      resolved: { org: 'from-config', limit: 100, skip: 5 },
      sources: { org: 'config', limit: 'default', skip: 'flag' },
    });
  });
});

describe('sourcesOfFailure', () => {
  async function failureOf(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => {
        throw new Error('expected the resolution to fail');
      },
      (error: unknown) => error,
    );
  }

  it('carries the config sources taken before a required input turned out missing', async () => {
    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: {}, project: {}, env: { required: true } }), {
        parsed: {},
        projectConfig: { organizationUid: ORG_UID, uid: PROJECT_UID },
        services: services(),
      }),
    );

    expect(failure).toBeInstanceOf(MissingInputError);
    expect((failure as MissingInputError).flag).toBe('env');
    expect(sourcesOfFailure(failure)).toEqual({ org: 'config', project: 'config' });
  });

  it('counts a project uid read from the config file even though the project then turned out to belong to another organization', async () => {
    const lookedUp: unknown[] = [];
    const stale = services();
    stale.api.projects.get = async (params: { org: string; project: string }) => {
      lookedUp.push(params);
      return { uid: params.project, organizationUid: ORG_FROM_FLAG };
    };

    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: { required: true }, project: { required: true } }), {
        parsed: {},
        projectConfig: { organizationUid: ORG_UID, uid: PROJECT_UID },
        services: stale,
      }),
    );

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe(`No project with UID "${PROJECT_UID}" found in this organization.`);
    expect(lookedUp).toEqual([{ org: ORG_UID, project: PROJECT_UID }]);
    expect(sourcesOfFailure(failure)).toEqual({ org: 'config', project: 'config' });
  });

  it('carries the sources taken so far when a project flag names no project', async () => {
    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: { required: true }, project: { required: true } }), {
        parsed: { project: 'ghost' },
        projectConfig: { organizationUid: ORG_UID, uid: PROJECT_UID },
        services: services(),
      }),
    );

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('No project named "ghost" found in this organization.');
    expect(sourcesOfFailure(failure)).toEqual({ org: 'config' });
  });

  it('carries no source and never reads the config file when the org flag is a name', async () => {
    const loaded: string[] = [];

    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: { required: true }, project: {} }), {
        parsed: { org: 'acme' },
        projectConfig: () => {
          loaded.push('read');
          return { organizationUid: ORG_UID, uid: PROJECT_UID };
        },
        services: services(),
      }),
    );

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('--org accepts an organization UID, not a name.');
    expect(sourcesOfFailure(failure)).toEqual({});
    expect(loaded).toEqual([]);
  });

  it.each([null, '', '   '])('carries no source when the organizationUid in the config file is %j', async (blank) => {
    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: { required: true } }), {
        parsed: {},
        projectConfig: { organizationUid: blank },
        services: services(),
      }),
    );

    expect(failure).toBeInstanceOf(MissingInputError);
    expect((failure as MissingInputError).flag).toBe('org');
    expect(sourcesOfFailure(failure)).toEqual({});
  });

  it('keeps every source gathered when a cross-flag rule fails after all inputs resolved', async () => {
    const asked: unknown[] = [];
    const prompting = services({ isTTY: true });
    prompting.ux.inquire = (async (question: unknown) => {
      asked.push(question);
      return 'FileUpload';
    }) as UxLike['inquire'];

    const failure = await failureOf(
      resolveInputsTraced(inputs({ org: {}, type: {}, limit: {} }), {
        parsed: {},
        projectConfig: { organizationUid: ORG_UID },
        services: prompting,
        rules: [exactlyOneOf('org', 'type')],
      }),
    );

    expect(failure).toBeInstanceOf(UsageError);
    expect(String(failure)).toContain('exactly one of --org, --type');
    expect(asked).toHaveLength(1);
    expect(sourcesOfFailure(failure)).toEqual({ org: 'config', type: 'prompt', limit: 'default' });
  });

  it('hands back the very error the normalizer threw, unchanged, from both resolve entry points', async () => {
    const thrown = new UsageError('--org accepts an organization UID, not a name.');
    const original = resolutionModule.resolutionTable.org;
    const failing = { ...resolutionModule.resolutionTable, org: { ...original, normalize: async () => { throw thrown; } } };
    const args = { parsed: { org: ORG_UID }, projectConfig: {}, services: services() };
    const spec = inputs({ org: { required: true } });

    const fromResolve = await failureOf(withResolution(failing, () => resolveInputs(spec, args)));
    const fromTraced = await failureOf(withResolution(failing, () => resolveInputsTraced(spec, args)));

    expect(fromResolve).toBe(thrown);
    expect(fromTraced).toBe(thrown);
    expect(thrown.exitCode).toBe(2);
    expect(thrown.message).toBe('--org accepts an organization UID, not a name.');
  });

  it('answers with no sources for an error the resolver did not raise', () => {
    const unrelated = new Error('unrelated');
    const notAnObject = 'not an error object';

    const fromError = sourcesOfFailure(unrelated);
    const fromString = sourcesOfFailure(notAnObject);

    expect(fromError).toEqual({});
    expect(fromString).toEqual({});
  });
});
