import { randomUUID } from 'node:crypto';

import { Parser } from '@oclif/core';

import { catalog } from '../resources';
import { gluedValue } from '../../test/support/glued-value';
import { variableFlags, variableResolution } from './variable.inputs';

describe('variable inputs', () => {
  it('names each flag as the Commands Details "All flags" tables name it', () => {
    expect(Object.keys(variableFlags)).toEqual(['var', 'secret', 'dotenv', 'key', 'from-stack', 'alias']);
  });

  it.each(['var', 'secret', 'dotenv', 'key'] as const)('declares %s repeatable so each occurrence and each value is kept', (name) => {
    expect(variableFlags[name].multiple).toBe(true);
  });

  it.each(['var', 'secret', 'dotenv', 'key', 'from-stack', 'alias'] as const)('never marks %s required at parse time', (name) => {
    expect(variableFlags[name].required).toBeFalsy();
  });

  it('gives every flag a resolution entry that reads no config file, prompts nowhere and defaults to nothing', () => {
    expect(Object.keys(variableResolution)).toEqual(Object.keys(variableFlags));

    for (const spec of Object.values(variableResolution) as object[]) {
      expect(spec).toEqual({});
    }
  });

  it('declares --from-stack as a presence-only flag and --alias as a single value with the short form -a', () => {
    expect(variableFlags['from-stack'].type).toBe('boolean');
    expect(variableFlags.alias.type).toBe('option');
    expect(variableFlags.alias.multiple).toBeFalsy();
    expect(variableFlags.alias.char).toBe('a');
  });

  it('parses --from-stack with no value and --alias -a with one', async () => {
    const parsed = await Parser.parse(['--from-stack', '-a', 'my-prod'], {
      flags: { 'from-stack': variableFlags['from-stack'], alias: variableFlags.alias },
    });

    expect(parsed.flags['from-stack']).toBe(true);
    expect(parsed.flags.alias).toBe('my-prod');
  });

  it('describes --var without showing a value that looks like a secret', () => {
    expect(variableFlags.var.description).toContain('KEY=VALUE');
    expect(variableFlags.var.description).not.toMatch(/sk_|ghp_|password/i);
  });

  it('parses --var A=1 B=2 and --var A=1 --var B=2 to the same values', async () => {
    const spaced = await Parser.parse(['--var', 'A=1', 'B=2'], { flags: { var: variableFlags.var } });
    const repeated = await Parser.parse(['--var', 'A=1', '--var', 'B=2'], { flags: { var: variableFlags.var } });

    expect(spaced.flags.var).toEqual(['A=1', 'B=2']);
    expect(repeated.flags.var).toEqual(spaced.flags.var);
  });

  it('stops --var at the next flag instead of swallowing it', async () => {
    const parsed = await Parser.parse(['--var', 'A=1', 'B=2', '--project', 'x'], {
      flags: { var: variableFlags.var, project: catalog.project },
    });

    expect(parsed.flags.var).toEqual(['A=1', 'B=2']);
    expect(parsed.flags.project).toBe('x');
  });

  it('keeps a quoted value with a space as one value and an equals sign inside a value', async () => {
    const parsed = await Parser.parse(['--var', 'MSG=hello world', 'TOKEN=a=b'], { flags: { var: variableFlags.var } });

    expect(parsed.flags.var).toEqual(['MSG=hello world', 'TOKEN=a=b']);
  });

  it('collects repeated --dotenv and --key occurrences in order', async () => {
    const parsed = await Parser.parse(['--dotenv', 'a.env', '--dotenv', 'b.env', '--key', 'X', 'Y'], {
      flags: { dotenv: variableFlags.dotenv, key: variableFlags.key },
    });

    expect(parsed.flags['dotenv']).toEqual(['a.env', 'b.env']);
    expect(parsed.flags.key).toEqual(['X', 'Y']);
  });

  it('parses a comma-joined list and repeated occurrences of the secret flag to the same keys in order', async () => {
    const joined = await Parser.parse(['--secret', 'A,B', '--secret', 'C'], { flags: { secret: variableFlags.secret } });
    const trailing = await Parser.parse(['--secret', 'A', '--secret', 'B,C'], {
      flags: { secret: variableFlags.secret },
    });

    expect(joined.flags.secret).toEqual(['A', 'B', 'C']);
    expect(trailing.flags.secret).toEqual(['A', 'B', 'C']);
  });

  it('stops --secret at the next flag instead of swallowing it', async () => {
    const parsed = await Parser.parse(['--secret', 'STRIPE_KEY', '--project', 'x'], {
      flags: { secret: variableFlags.secret, project: catalog.project },
    });

    expect(parsed.flags.secret).toEqual(['STRIPE_KEY']);
    expect(parsed.flags.project).toBe('x');
  });

  it('takes one key per occurrence of the secret flag, so a value typed after the key is a stray argument and not a key', async () => {
    const value = gluedValue();

    await expect(
      Parser.parse(['--secret', 'STRIPE_KEY', value], { flags: { secret: variableFlags.secret }, strict: true }),
    ).rejects.toThrow('Unexpected argument');
  });

  it('describes --var as a variable whose value can be read in the UI', () => {
    expect(variableFlags.var.description).toContain('variable, the value can be read in the UI');
  });

  it('describes --secret as write-only and replacing, without a move sentence', () => {
    const description = variableFlags.secret.description ?? '';

    expect(description).toContain("write-only, the value can't be read back. Replaces the value if KEY is already a secret.");
    expect(description).not.toMatch(/moves?/i);
  });

  it('describes --key as naming a variable or a secret to remove', () => {
    expect(variableFlags.key.description).toBe('Key of a variable or a secret to remove, repeatable');
  });

  it('says --dotenv - reads standard input when --secret is given', () => {
    expect(variableFlags.dotenv.description).toContain('with --secret, - reads the dotenv text from standard input');
  });
});
