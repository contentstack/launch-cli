import { CLOUD_FUNCTIONS_DIRECTORY, EDGE_FUNCTION_PATH } from './constants';

enum CloudFunctionErrorTypes {
  TOP_LEVEL_DYNAMIC_ROUTE_ERROR = 'TopLevelDynamicRouteError',
  INVALID_FILEPATH_NAMING_ERROR = 'InvalidFilepathNamingError',
  INDISTINCT_DYNAMIC_ROUTE_NAMES_IN_PATH_ERROR = 'IndistinctDynamicRouteNamesInPathError',
  EXISTING_DYNAMIC_ROUTE_AT_SAME_LEVEL_ERROR = 'ExistingDynamicRouteAtSameLevelError',
  FUNCTIONS_DIRECTORY_NOT_FOUND = 'FunctionsDirectoryNotFound',
  PORT_IN_USE_ERROR = 'PortInUseError',
  INVALID_HOST_ERROR = 'InvalidHostError',
  FUNCTION_LOAD_ERROR = 'FunctionLoadError',
  MISSING_PACKAGE_ERROR = 'MissingPackageError',
  LAUNCH_JSON_ERROR = 'LaunchJsonError',
  EDGE_BUNDLE_ERROR = 'EdgeBundleError',
  EDGE_RUNTIME_UNAVAILABLE_ERROR = 'EdgeRuntimeUnavailableError',
}

export class TopLevelDynamicRouteError extends Error {
  constructor(filepath: string) {
    super(
      `A [param] is not supported at the top level: ${filepath}. ` +
        `Move it into a sub-folder, for example /api${filepath}.`,
    );
    this.name = CloudFunctionErrorTypes.TOP_LEVEL_DYNAMIC_ROUTE_ERROR;
  }
}

export class InvalidFilepathNamingError extends Error {
  constructor(filepath: string) {
    super(
      `The function path ${filepath} has an invalid name. ` +
        'Use only letters, numbers, hyphens, underscores and [param].',
    );
    this.name = CloudFunctionErrorTypes.INVALID_FILEPATH_NAMING_ERROR;
  }
}

export class IndistinctDynamicRouteNamesInPathError extends Error {
  constructor(filepath: string) {
    super(
      `The function path ${filepath} uses the same parameter name more than once. ` +
        'Give each [param] a unique name.',
    );
    this.name = CloudFunctionErrorTypes.INDISTINCT_DYNAMIC_ROUTE_NAMES_IN_PATH_ERROR;
  }
}

export class ExistingDynamicRouteAtSameLevelError extends Error {
  constructor(filepath: string, conflictingFilepath: string) {
    super(`The path "${filepath}" conflicts with "${conflictingFilepath}" on the same hierarchical level.`);
    this.name = CloudFunctionErrorTypes.EXISTING_DYNAMIC_ROUTE_AT_SAME_LEVEL_ERROR;
  }
}
export class FunctionsDirectoryNotFoundError extends Error {
  constructor(sourceDirectoryPath: string) {
    super(`No ${CLOUD_FUNCTIONS_DIRECTORY} directory found at "${sourceDirectoryPath}".`);
    this.name = CloudFunctionErrorTypes.FUNCTIONS_DIRECTORY_NOT_FOUND;
  }
}

export class PortInUseError extends Error {
  constructor(port: number) {
    super(`Port ${port} is already in use. Pass --port with a free port, or stop whatever is serving on ${port}.`);
    this.name = CloudFunctionErrorTypes.PORT_IN_USE_ERROR;
  }
}

export class InvalidHostError extends Error {
  constructor(host: unknown) {
    super(`Invalid host "${String(host)}". Use an IP address or a hostname.`);
    this.name = CloudFunctionErrorTypes.INVALID_HOST_ERROR;
  }
}

export class FunctionLoadError extends Error {
  constructor(
    functionFile: string,
    readonly cause: unknown,
    location?: { file: string; absoluteFile: string; line: number; column: number },
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      location
        ? `Could not load ${functionFile}: ${reason.replace(` in ${location.absoluteFile}`, '')} ` +
            `(${location.file}:${location.line}:${location.column})`
        : `Could not load ${functionFile}: ${reason}`,
    );
    this.name = CloudFunctionErrorTypes.FUNCTION_LOAD_ERROR;
  }
}

export function missingPackageMessage(importer: string, packageName: string): string {
  return `${importer} imports "${packageName}", which is not installed. Run npm install in the project.`;
}

export class MissingPackageError extends Error {
  constructor(
    readonly importer: string,
    packageName: string,
  ) {
    super(missingPackageMessage(importer, packageName));
    this.name = CloudFunctionErrorTypes.MISSING_PACKAGE_ERROR;
  }
}

export class LaunchJsonError extends Error {
  constructor(message: string) {
    super(`launch.json error: ${message}`);
    this.name = CloudFunctionErrorTypes.LAUNCH_JSON_ERROR;
  }
}

export class EdgeBundleError extends Error {
  constructor(reason: string) {
    super(`Could not bundle ${EDGE_FUNCTION_PATH}: ${reason}`);
    this.name = CloudFunctionErrorTypes.EDGE_BUNDLE_ERROR;
  }
}

export class EdgeRuntimeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = CloudFunctionErrorTypes.EDGE_RUNTIME_UNAVAILABLE_ERROR;
  }
}
