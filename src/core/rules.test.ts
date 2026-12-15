import { InputDependencyError, UsageError } from './errors';
import type { InputSource } from './resolution';
import type { InputSources, ResolvedValues } from './rules';
import { atLeastOneOf, atMostOneOf, exactlyOneOf, onlyWithValueOf, requireValueOf } from './rules';

function from(source: InputSource, values: ResolvedValues): InputSources {
  return Object.fromEntries(Object.keys(values).map((key) => [key, source]));
}

function typed(values: ResolvedValues): [ResolvedValues, InputSources] {
  return [values, from('flag', values)];
}

describe('exactlyOneOf', () => {
  it('passes when exactly one of the named inputs was supplied', () => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule({ limit: 10, skip: undefined }, { limit: 'flag' })).not.toThrow();
  });

  it('fails naming every flag when none of them was supplied', () => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule({}, {})).toThrow(UsageError);
    expect(() => rule({}, {})).toThrow('Pass exactly one of --limit, --skip; none was supplied.');
  });

  it('fails naming the supplied flags when more than one was supplied', () => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 10, skip: 5 }))).toThrow(UsageError);
    expect(() => rule(...typed({ limit: 10, skip: 5 }))).toThrow(
      'Pass exactly one of --limit, --skip; --limit, --skip were supplied.',
    );
  });

  it('counts a value from the flag, the config file or a prompt as supplied, and one from a default as not', () => {
    const rule = exactlyOneOf('limit', 'skip');

    for (const source of ['flag', 'config', 'prompt'] as const) {
      expect(() => rule({ limit: 10, skip: 0 }, { limit: 'flag', skip: source })).toThrow(
        '--limit, --skip were supplied.',
      );
    }

    expect(() => rule({ limit: 10, skip: 0 }, { limit: 'flag', skip: 'default' })).not.toThrow();
  });

  it('does not count a value that carries no source as supplied', () => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule({ limit: 10, skip: 5 }, { limit: 'flag' })).not.toThrow();
  });

  it.each([[null], [undefined], [false], [''], ['   ']])('does not count %p as a supplied value', (value) => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 10, skip: value }))).not.toThrow();
  });

  it('counts a boolean flag sitting at false as not supplied and one set true as supplied', () => {
    const rule = exactlyOneOf('yes', 'limit');

    expect(() => rule(...typed({ yes: false, limit: undefined }))).toThrow(
      'Pass exactly one of --yes, --limit; none was supplied.',
    );
    expect(() => rule(...typed({ yes: true, limit: undefined }))).not.toThrow();
  });

  it('counts a numeric zero the user supplied as supplied', () => {
    const rule = exactlyOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 0 }))).not.toThrow();
    expect(() => rule(...typed({ limit: 0, skip: 5 }))).toThrow('--limit, --skip were supplied.');
  });
});

describe('atLeastOneOf', () => {
  it('passes when one of the named inputs was supplied', () => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule({ limit: 10, skip: undefined }, { limit: 'flag' })).not.toThrow();
  });

  it('passes when every named input was supplied', () => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 10, skip: 5 }))).not.toThrow();
  });

  it('fails naming every flag when none of them was supplied', () => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule({}, {})).toThrow(UsageError);
    expect(() => rule({}, {})).toThrow('Pass at least one of --limit, --skip; none was supplied.');
  });

  it('fails when the only values present were filled in by their defaults', () => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule({ limit: 100, skip: 0 }, from('default', { limit: 100, skip: 0 }))).toThrow(
      'Pass at least one of --limit, --skip; none was supplied.',
    );
  });

  it.each([[null], [undefined], [false], [''], ['   ']])('does not count %p as a supplied value', (value) => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: value, skip: value }))).toThrow(
      'Pass at least one of --limit, --skip; none was supplied.',
    );
  });

  it('counts a numeric zero the user supplied as supplied', () => {
    const rule = atLeastOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 0 }))).not.toThrow();
  });
});

describe('onlyWithValueOf', () => {
  const SUPPORTED = ['ANALOG', 'ANGULAR', 'NUXT', 'ASTRO', 'REMIX', 'OTHER'];

  it('fails loudly when the command never declared the gate input, rather than letting it through', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule({ 'server-cmd': 'npm start' }, { 'server-cmd': 'flag' })).toThrow(InputDependencyError);
    expect(() => rule({ 'server-cmd': 'npm start' }, { 'server-cmd': 'flag' })).toThrow(
      '--server-cmd cannot be checked without --framework: declare framework in the command inputs.',
    );
  });

  it('fails on an undeclared gate on every run, even when the gated flag was not supplied', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule({}, {})).toThrow(InputDependencyError);
    expect(() => rule({}, {})).toThrow(
      '--server-cmd cannot be checked without --framework: declare framework in the command inputs.',
    );
  });

  it('still leaves a declared but absent gate to the command', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule({ 'server-cmd': 'npm start', framework: undefined }, { 'server-cmd': 'flag' })).not.toThrow();
  });

  it('passes when the gated flag was not supplied at all, whatever the gate says', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule(...typed({ framework: 'NEXTJS' }))).not.toThrow();
    expect(() => rule({ framework: undefined }, {})).not.toThrow();
  });

  it('passes when the gated value came only from a default, whatever the gate says', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() =>
      rule({ 'server-cmd': 'npm start', framework: 'NEXTJS' }, { 'server-cmd': 'default', framework: 'flag' }),
    ).not.toThrow();
  });

  it('passes when the gate value is one the rule allows', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    for (const framework of SUPPORTED) {
      expect(() => rule(...typed({ 'server-cmd': 'npm start', framework }))).not.toThrow();
    }
  });

  it('leaves the decision to the command when the gate value came only from a default, allowed or not', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() =>
      rule({ 'server-cmd': 'npm start', framework: 'NUXT' }, { 'server-cmd': 'flag', framework: 'default' }),
    ).not.toThrow();
    expect(() =>
      rule({ 'server-cmd': 'npm start', framework: 'NEXTJS' }, { 'server-cmd': 'flag', framework: 'default' }),
    ).not.toThrow();
  });

  it('fails naming every supported value and the value it actually found', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: 'NEXTJS' }))).toThrow(UsageError);
    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: 'NEXTJS' }))).toThrow(
      '--server-cmd cannot be used with --framework NEXTJS. Use one of ANALOG, ANGULAR, NUXT, ASTRO, REMIX, OTHER.',
    );
  });

  it('words the value and the supported values through the display function when one is given', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED, (value) => value.toLowerCase());

    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: 'NEXTJS' }))).toThrow(
      '--server-cmd cannot be used with --framework nextjs. Use one of analog, angular, nuxt, astro, remix, other.',
    );
  });

  it('leaves the decision to the command when the gate has not been decided yet, because it may be prompted or detected later', () => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: undefined }))).not.toThrow();
    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: null }))).not.toThrow();
    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: '' }))).not.toThrow();
    expect(() => rule(...typed({ 'server-cmd': 'npm start', framework: 7 }))).not.toThrow();
  });

  it.each([[null], [undefined], [false], [''], ['   ']])('does not gate on %p as a supplied gated value', (value) => {
    const rule = onlyWithValueOf('server-cmd', 'framework', SUPPORTED);

    expect(() => rule(...typed({ 'server-cmd': value, framework: 'NEXTJS' }))).not.toThrow();
  });
});

describe('requireValueOf', () => {
  it('accepts a value the gate allows', () => {
    expect(() => requireValueOf('branch', 'type', ['GitHub'], 'GitHub')).not.toThrow();
  });

  it('names the allowed value and the found one when the gate holds another', () => {
    expect(() => requireValueOf('branch', 'type', ['GitHub'], 'FileUpload')).toThrow(UsageError);
    expect(() => requireValueOf('branch', 'type', ['GitHub'], 'FileUpload')).toThrow(
      '--branch cannot be used with --type FileUpload. Use --type GitHub.',
    );
  });

  it('shows the display form of the found value and of the allowed value', () => {
    const display = (value: string): string => `<${value}>`;

    expect(() => requireValueOf('branch', 'type', ['GITPROVIDER'], 'FILEUPLOAD', display)).toThrow(
      '--branch cannot be used with --type <FILEUPLOAD>. Use --type <GITPROVIDER>.',
    );
  });

  it('names every allowed value in display form when the gate was not supplied at all', () => {
    const display = (value: string): string => `<${value}>`;

    expect(() => requireValueOf('branch', 'type', ['A', 'B'], undefined, display)).toThrow(
      '--branch cannot be used without --type. Use one of <A>, <B>.',
    );
  });
});

describe('atMostOneOf', () => {
  it('passes for none and for exactly one supplied', () => {
    const rule = atMostOneOf('limit', 'skip');

    expect(() => rule({}, {})).not.toThrow();
    expect(() => rule({ limit: 10 }, { limit: 'flag' })).not.toThrow();
  });

  it('fails with the exactly-one wording naming the supplied flags when two were supplied', () => {
    const rule = atMostOneOf('limit', 'skip');

    expect(() => rule(...typed({ limit: 10, skip: 5 }))).toThrow(UsageError);
    expect(() => rule(...typed({ limit: 10, skip: 5 }))).toThrow(
      'Pass exactly one of --limit, --skip; --limit, --skip were supplied.',
    );
  });

  it('does not count a default or an empty value as supplied', () => {
    const rule = atMostOneOf('limit', 'skip');

    expect(() => rule({ limit: 10, skip: 0 }, { limit: 'flag', skip: 'default' })).not.toThrow();
    expect(() => rule(...typed({ limit: 10, skip: '' }))).not.toThrow();
  });
});
