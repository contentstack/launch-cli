import {
  EdgeBundleError,
  EdgeRuntimeUnavailableError,
  ExistingDynamicRouteAtSameLevelError,
  FunctionsDirectoryNotFoundError,
  IndistinctDynamicRouteNamesInPathError,
  InvalidFilepathNamingError,
  InvalidHostError,
  LaunchJsonError,
  MissingPackageError,
  TopLevelDynamicRouteError,
} from './function.errors';

describe('cloud function errors', () => {
  it('names and describes a top level dynamic route', () => {
    const error = new TopLevelDynamicRouteError('/[id]');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('TopLevelDynamicRouteError');
    expect(error.message).toBe(
      'A [param] is not supported at the top level: /[id]. Move it into a sub-folder, for example /api/[id].',
    );
  });

  it('names and describes an invalid filepath naming', () => {
    const error = new InvalidFilepathNamingError('/api/we!rd');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InvalidFilepathNamingError');
    expect(error.message).toBe(
      'The function path /api/we!rd has an invalid name. Use only letters, numbers, hyphens, underscores and [param].',
    );
  });

  it('names and describes indistinct dynamic route names', () => {
    const error = new IndistinctDynamicRouteNamesInPathError('/api/[id]/[id]');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('IndistinctDynamicRouteNamesInPathError');
    expect(error.message).toBe(
      'The function path /api/[id]/[id] uses the same parameter name more than once. Give each [param] a unique name.',
    );
  });

  it('names and describes a conflicting dynamic route at the same level', () => {
    const error = new ExistingDynamicRouteAtSameLevelError('/api/[slug]', '/api/[id]');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ExistingDynamicRouteAtSameLevelError');
    expect(error.message).toBe('The path "/api/[slug]" conflicts with "/api/[id]" on the same hierarchical level.');
  });

  it('names and describes a missing functions directory', () => {
    const error = new FunctionsDirectoryNotFoundError('/tmp/project');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('FunctionsDirectoryNotFound');
    expect(error.message).toBe('No functions directory found at "/tmp/project".');
  });

  it.each(['', '0', 'http://localhost'])('names and describes the invalid host %p', (host) => {
    const error = new InvalidHostError(host);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InvalidHostError');
    expect(error.message).toBe(`Invalid host "${host}". Use an IP address or a hostname.`);
  });

  it('keeps an empty filepath in the rendered message', () => {
    expect(new TopLevelDynamicRouteError('').message).toBe(
      'A [param] is not supported at the top level: . Move it into a sub-folder, for example /api.',
    );
    expect(new FunctionsDirectoryNotFoundError('').message).toBe('No functions directory found at "".');
  });

  it('names a launch.json error and prefixes its message the way the deployment log does', () => {
    const error = new LaunchJsonError('file size exceeds 5MB');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('LaunchJsonError');
    expect(error.message).toBe('launch.json error: file size exceeds 5MB');
  });

  it('names a missing package and tells the user to install it', () => {
    const error = new MissingPackageError('functions/hello.js', 'left-pad');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('MissingPackageError');
    expect(error.importer).toBe('functions/hello.js');
    expect(error.message).toBe(
      'functions/hello.js imports "left-pad", which is not installed. Run npm install in the project.',
    );
  });

  it('names an edge bundle failure and puts the reason after the file it could not bundle', () => {
    const error = new EdgeBundleError('the minifier returned no code.');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('EdgeBundleError');
    expect(error.message).toBe('Could not bundle functions/[proxy].edge.js: the minifier returned no code.');
  });

  it('names an edge runtime that cannot run and keeps the message it was given', () => {
    const error = new EdgeRuntimeUnavailableError('workerd is not available.');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('EdgeRuntimeUnavailableError');
    expect(error.message).toBe('workerd is not available.');
  });
});
