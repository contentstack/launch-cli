import type { Readable } from 'node:stream';
import { parse as parseCookieHeader } from 'cookie';
import dotenv from 'dotenv';
import type {
  NextFunction,
  Request,
  Response,
} from 'express';
import express from 'express';
import type { Express } from 'express-serve-static-core';
import { ReadStream, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import type { Server } from 'http';
import { isBuiltin } from 'module';
import { createServer, isIP } from 'net';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';
import { parse as parseQueryString } from 'querystring';
import type { Plugin, RollupLog } from 'rollup';
import { fileURLToPath, pathToFileURL } from 'url';

import { styled } from '../core/style';
import { isRecord } from '../core/values';
import { CloudFunctionsValidator } from './cloud-functions-validator';
import {
  CLOUD_FUNCTIONS_DIRECTORY,
  CLOUD_FUNCTIONS_SUPPORTED_EXTENSION,
  DYNAMIC_ROUTE_SEGMENT,
  ENV_FILE_NAME,
} from './constants';
import {
  FunctionLoadError,
  FunctionsDirectoryNotFoundError,
  InvalidHostError,
  MissingPackageError,
  PortInUseError,
} from './function.errors';
import { isValidHost } from './function.inputs';
import { walkFileSystem, checkIfDirectoryExists } from './os-helper';
import type { CloudFunctionResource } from './types';

type CloudFunctionHandler = CloudFunctionResource['handler'];

const DEPLOYED_PAYLOAD_LIMIT_BYTES = 6 * 1024 * 1024;
const DEPLOYED_REDIRECT_STATUS = 307;
const INVALID_REDIRECT_MESSAGE =
  "Invalid redirect arguments. Please use a single argument URL, e.g. res.redirect('/destination') " +
  "or use a status code and URL, e.g. res.redirect(307, '/destination').";

function isHandler(value: unknown): value is CloudFunctionHandler {
  return typeof value === 'function';
}

interface SourceLocation {
  file: string;
  absoluteFile: string;
  line: number;
  column: number;
}

const STACK_FRAME = /\(?((?:file:\/\/)?(?:\/|[A-Za-z]:\\)[^\s():]+):(\d+):(\d+)\)?/g;

export type ImportersById = Map<string, readonly string[]>;

/**
 * A deployed function is one CommonJS bundle, so every module in it has `require`, `__dirname` and `__filename`.
 * Serve bundles to an ES module, which has none of them, so its first line defines them, pointing at the function's
 * own file. Rollup never gives a bundled top-level declaration one of these three names (it renames a function's own
 * `__dirname` to `__dirname$1`), so the line cannot collide with what the function declares for itself.
 */
function deployedModuleGlobals(functionFile: string): string {
  return [
    `const __filename = ${JSON.stringify(functionFile)};`,
    `const __dirname = ${JSON.stringify(path.dirname(functionFile))};`,
    "const require = (await import('node:module')).createRequire(__filename);",
  ].join(' ');
}

function recordImporters(importersById: ImportersById, staticImportersById: ImportersById): Plugin {
  return {
    name: 'launch-record-importers',
    buildEnd() {
      for (const moduleId of this.getModuleIds()) {
        const moduleInfo = this.getModuleInfo(moduleId);
        if (moduleInfo) {
          importersById.set(moduleId, [...moduleInfo.importers, ...moduleInfo.dynamicImporters]);
          staticImportersById.set(moduleId, moduleInfo.importers);
        }
      }
    },
  };
}

function importersMatching(
  moduleId: string,
  importersById: ImportersById,
  accepts: (importer: string) => boolean,
  visited = new Set<string>(),
): string[] {
  return (importersById.get(moduleId) ?? []).flatMap((importer) => {
    if (accepts(importer)) {
      return [importer];
    }

    if (visited.has(importer)) {
      return [];
    }

    visited.add(importer);
    return importersMatching(importer, importersById, accepts, visited);
  });
}

function realFilesImporting(moduleId: string, importersById: ImportersById): string[] {
  return importersMatching(moduleId, importersById, (importer) => path.isAbsolute(importer));
}

export function functionFilesImporting(
  moduleId: string,
  importersById: ImportersById,
  functionsDirectory: string,
): string[] {
  return importersMatching(
    moduleId,
    importersById,
    (importer) => path.isAbsolute(importer) && !isOutsideDirectory(functionsDirectory, importer),
  );
}

class OutsideImportReporter {
  private readonly reported = new Set<string>();

  constructor(
    private readonly projectDirectory: string,
    private readonly functionsDirectory: string,
  ) {}

  report(importersById: ImportersById): void {
    [...importersById.keys()]
      .filter((moduleId) => path.isAbsolute(moduleId))
      .filter((moduleId) => isOutsideDirectory(this.functionsDirectory, moduleId))
      .filter((moduleId) => !moduleId.split(path.sep).includes('node_modules'))
      .forEach((outsideFile) => {
        functionFilesImporting(outsideFile, importersById, this.functionsDirectory).forEach((importer) => {
          this.warnOnce(importer, outsideFile);
        });
      });
  }

  private warnOnce(importer: string, outsideFile: string): void {
    const pair = `${importer}\0${outsideFile}`;
    if (this.reported.has(pair)) {
      return;
    }

    this.reported.add(pair);
    const importerPath = path.relative(this.projectDirectory, importer);
    const outsidePath = path.relative(this.projectDirectory, outsideFile);
    const warning =
      `warn: ${importerPath} imports ${outsidePath}, ` +
      `which is outside ${CLOUD_FUNCTIONS_DIRECTORY}/ and will not be available when deployed.`;
    console.log(styled(warning, 'yellow', process.stdout.isTTY === true));
  }
}

export function isOutsideDirectory(directory: string, file: string, pathApi: path.PlatformPath = path): boolean {
  const relativePath = pathApi.relative(directory, file);
  return relativePath === '..' || relativePath.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relativePath);
}

function attachCookies(request: Request, _response: Response, next: NextFunction): void {
  request.cookies = request.headers.cookie ? parseCookieHeader(request.headers.cookie) : {};
  next();
}

function defaultToNoStore(_request: Request, response: Response, next: NextFunction): void {
  if (!response.getHeader('cache-control')) {
    response.setHeader('cache-control', 'no-store');
  }
  next();
}

function redirectLikeDeployedFunctions(_request: Request, response: Response, next: NextFunction): void {
  response.redirect = ((statusOrUrl: unknown, url?: unknown): void => {
    const [status, location] =
      typeof statusOrUrl === 'string' ? [DEPLOYED_REDIRECT_STATUS, statusOrUrl] : [statusOrUrl, url];
    if (typeof status !== 'number' || typeof location !== 'string') {
      throw new Error(INVALID_REDIRECT_MESSAGE);
    }
    response.writeHead(status, { Location: location }).end();
  }) as Response['redirect'];
  next();
}

function sendLikeDeployedFunctions(_request: Request, response: Response, next: NextFunction): void {
  const send = response.send.bind(response);
  const json = response.json.bind(response);
  response.json = ((body?: unknown): Response => json(body)) as Response['json'];
  response.send = ((body?: unknown): Response =>
    typeof body === 'number' ? response.json(body) : send(body)) as Response['send'];
  next();
}

const LATE_CHANGE_METHODS = [
  'end',
  'write',
  'writeHead',
  'setHeader',
  'removeHeader',
  'appendHeader',
  'setHeaders',
  'sendFile',
  'download',
  'sendfile',
] as const;

interface Answering {
  requestedUrl: string;
  handlerReturned: boolean;
  sendingFile: boolean;
  warned: boolean;
}

type ResponseMethods = Record<string, (...args: unknown[]) => unknown>;

function warnLateChange(answering: Answering): void {
  if (answering.warned) {
    return;
  }
  answering.warned = true;
  const warning =
    `warn: ${answering.requestedUrl} changed its response after it had been ended. ` +
    'The change was ignored; deployed AWS functions end the response when the handler returns.';
  console.log(styled(warning, 'yellow', process.stdout.isTTY === true));
}

function answerServerError(response: Response): void {
  if (!response.headersSent) {
    response.getHeaderNames().forEach((name) => response.removeHeader(name));
    response.setHeader('cache-control', 'no-store');
  }
  response.statusCode = 500;
  response.statusMessage = '';
  try {
    response.end();
  } catch (error) {
    console.error(error);
    response.destroy();
  }
}

// When serve detaches a source, Node's unpipe pauses it if no other pipe is left (and resumes it if the
// response's backpressure had paused it and it still has a 'data' reader). Serve never resumes a stream
// the function owns, so a function's own pause holds and a synchronous producer does not run. It
// restores only what is its own to restore: a file stream (fs.ReadStream, whose reads are asynchronous)
// that was flowing to a 'data' reader keeps flowing to it, and on the next turn the exchange's request
// is resumed so the keep-alive connection can serve its next request, and a file stream that nothing
// reads is destroyed so it does not keep its descriptor open.
function detach(source: Readable, response: Response, request: Request): void {
  ignoringNonStreams(() => {
    const wasFlowing = source.readableFlowing === true;
    source.unpipe(response);
    if (source instanceof ReadStream && wasFlowing && !source.readableFlowing && source.listenerCount('data') > 0) {
      source.resume();
    }
    setImmediate(() => ignoringNonStreams(() => settleDetached(source, request)));
  });
}

function settleDetached(source: Readable, request: Request): void {
  if (source === request) {
    request.resume();
  } else if (
    source instanceof ReadStream &&
    !source.destroyed &&
    source.listenerCount('data') === 0 &&
    source.listenerCount('readable') === 0
  ) {
    source.destroy();
  }
}

// pipe() resumes a source that the detach left paused. Pause it again from its 'resume' event, which
// Node emits just before the source would start to flow: always if the function had paused it before
// piping it, otherwise only if nothing (another pipe or a 'data' reader) reads it by then.
function keepPaused(source: Readable, pausedByFunction: boolean): void {
  const pauseAgain = (): void => {
    if (pausedByFunction || source.listenerCount('data') === 0) {
      source.pause();
    }
  };
  ignoringNonStreams(() => source.once('resume', pauseAgain));
  setImmediate(() => ignoringNonStreams(() => source.removeListener('resume', pauseAgain)));
}

// A stream-like object without the full Readable API is left to the function as it is.
function ignoringNonStreams(step: () => void): void {
  try {
    step();
  } catch {
    // Nothing serve can settle on it.
  }
}

// Each source is detached the moment the response ends (or closes first), so nothing it writes later
// reaches the ended response. A source piped into a response that has already ended is detached at
// once, and kept paused if the detach paused it.
function detachWhenEnded(response: Response, request: Request): () => void {
  const piped = new Set<Readable>();
  const detachAll = (): void => {
    piped.forEach((source) => detach(source, response, request));
    piped.clear();
  };
  response.on('pipe', (source: Readable) => {
    if (!response.writableEnded && !response.destroyed) {
      piped.add(source);
      return;
    }
    // Node's own 'data' listener has already resumed the source unless the function had paused it.
    const pausedByFunction = source.readableFlowing === false;
    detach(source, response, request);
    if (source.readableFlowing === false) {
      keepPaused(source, pausedByFunction);
    }
  });
  response.on('unpipe', (source: Readable) => piped.delete(source));
  response.once('close', detachAll);
  return detachAll;
}

function trackAnswering(request: Request, response: Response): Answering {
  const answering: Answering = {
    requestedUrl: request.originalUrl,
    handlerReturned: false,
    sendingFile: false,
    warned: false,
  };
  const methods = response as unknown as ResponseMethods;
  const detachAll = detachWhenEnded(response, request);
  (['sendFile', 'sendfile'] as const).forEach((method) => {
    if (typeof methods[method] !== 'function') {
      return;
    }
    const sendFile = methods[method].bind(response);
    methods[method] = (...args: unknown[]): unknown => {
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        args[args.length - 1] = (error: unknown): void => {
          answering.sendingFile = false;
          try {
            callback(error);
          } finally {
            endLikeDeployedFunctions(response, answering);
          }
        };
      }
      const sent = sendFile(...args);
      answering.sendingFile = true;
      return sent;
    };
  });
  LATE_CHANGE_METHODS.forEach((method) => {
    if (typeof methods[method] !== 'function') {
      return;
    }
    const change = methods[method].bind(response);
    methods[method] = (...args: unknown[]): unknown => {
      const noOpEnd = method === 'end' && (typeof args[0] === 'function' || !args[0]);
      if (!response.writableEnded || noOpEnd) {
        const result = change(...args);
        if (method === 'end' && response.writableEnded) {
          detachAll();
        }
        return result;
      }
      warnLateChange(answering);
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        const code =
          method === 'write' || method === 'end' ? 'ERR_STREAM_WRITE_AFTER_END' : 'ERR_STREAM_ALREADY_FINISHED';
        process.nextTick(callback, Object.assign(new Error('The response was already ended.'), { code }));
      }
      return method === 'write' ? false : response;
    };
  });
  return answering;
}

function endLikeDeployedFunctions(response: Response, answering: Answering): void {
  if (!answering.handlerReturned || answering.sendingFile || response.writableEnded || response.headersSent) {
    return;
  }
  try {
    response.end();
  } catch (error) {
    console.error(error);
    answerServerError(response);
  }
}

/**
 * Each deployed function is its own Lambda, so a file that fails to load fails only its own route, with a 502, and
 * every other function keeps serving. Serve logs why at startup and on each request to that route.
 */
function answerFailedLoad(failure: FunctionLoadError): CloudFunctionHandler {
  console.error(failure.message);
  const answer = (_request: Request, response: Response): void => {
    console.error(failure.message);
    response.status(502).end();
  };
  return answer as CloudFunctionHandler;
}

export function answerNotFound(_request: Request, response: Response): void {
  response.status(404).end();
}

export function answerRequestError(
  error: Error & { status?: number; type?: string },
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (response.headersSent) {
    next(error);
    return;
  }
  const status = error.status ?? 500;
  console.error(`Request rejected before the function ran: ${status} ${error.type ?? error.name}`);
  response.status(status).end();
}

function applyRequestMiddleware(app: Express): void {
  app.use(defaultToNoStore);
  app.use(attachCookies);
  app.use(redirectLikeDeployedFunctions);
  app.use(sendLikeDeployedFunctions);
  app.use(readBodyLikeDeployedFunctions);
}

function requestError(status: number, type: string, message: string): Error & { status: number; type: string } {
  return Object.assign(new Error(message), { status, type });
}

function hasBody(request: Request): boolean {
  return request.headers['transfer-encoding'] !== undefined || Number(request.headers['content-length']) > 0;
}

function bufferBody(request: Request): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const settle = (): void => {
      request.off('readable', read);
      request.off('error', fail);
    };
    const fail = (): void => {
      settle();
      reject(requestError(400, 'request.aborted', 'request aborted'));
    };
    const read = (): void => {
      let chunk: Buffer | null;
      while ((chunk = request.read() as Buffer | null) !== null) {
        size += chunk.length;
        if (size > DEPLOYED_PAYLOAD_LIMIT_BYTES) {
          settle();
          request.resume();
          reject(requestError(413, 'entity.too.large', 'request entity too large'));
          return;
        }
        chunks.push(chunk);
      }
      if (request.complete) {
        settle();
        const body = Buffer.concat(chunks);
        if (body.length > 0) {
          request.unshift(body);
        }
        resolve(body);
      }
    };
    request.on('readable', read);
    request.once('error', fail);
  });
}

function parseBody(request: Request, body: Buffer): unknown {
  if (body.length === 0) {
    return undefined;
  }
  if (request.is('json')) {
    try {
      return JSON.parse(body.toString());
    } catch {
      throw requestError(400, 'entity.parse.failed', 'invalid json');
    }
  }
  if (request.is('application/octet-stream')) {
    return body;
  }
  if (request.is('urlencoded')) {
    return parseQueryString(body.toString());
  }
  if (request.is('text/plain')) {
    return body.toString();
  }
  return undefined;
}

/**
 * Reading the body marks the request as consumed, so Node no longer dumps it when the response finishes. Drain
 * what the function left unread, as Node would, so its 'end' and 'close' events still fire.
 */
function drainUnreadBody(request: Request): void {
  if (!request.readableEnded && request.listenerCount('data') === 0 && request.listenerCount('readable') === 0) {
    request.resume();
  }
}

function readBodyLikeDeployedFunctions(request: Request, response: Response, next: NextFunction): void {
  if (!hasBody(request)) {
    request.body = undefined;
    next();
    return;
  }
  setImmediate(() => {
    if (request.complete && request.readableLength === 0) {
      request.body = undefined;
      next();
      return;
    }
    bufferBody(request)
      .then((body) => {
        response.once('finish', () => drainUnreadBody(request));
        return parseBody(request, body);
      })
      .then((parsed) => {
        request.body = parsed;
        process.nextTick(next);
      }, next);
  });
}

import { loadDataURL } from './load-data-url';

export function listenFailure(error: NodeJS.ErrnoException, servingPort: number): Error {
  return error.code === 'EADDRINUSE' ? new PortInUseError(servingPort) : error;
}

const LOOPBACK_IPV4 = '127.0.0.1';
const LOOPBACK_IPV6 = '::1';
const WILDCARD_IPV6 = '::';
const WILDCARD_IPV4 = '0.0.0.0';
const IPV6_UNAVAILABLE_CODES: (string | undefined)[] = ['EAFNOSUPPORT', 'EADDRNOTAVAIL'];

export function servingUrlOf(servingPort: number, host?: string): string {
  if (host === undefined) {
    return `http://localhost:${servingPort}`;
  }

  return `http://${isIP(host) === 6 ? `[${host}]` : host}:${servingPort}`;
}

function listenOn(app: Express, port: number, host: string): Promise<Server> {
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });

    server.once('error', reject);
  });
}

async function listenOnLoopbackIPv6(app: Express, port: number): Promise<Server | undefined> {
  try {
    return await listenOn(app, port, LOOPBACK_IPV6);
  } catch (error) {
    if (IPV6_UNAVAILABLE_CODES.includes((error as NodeJS.ErrnoException).code)) {
      return undefined;
    }

    throw error;
  }
}

function bindAndRelease(port: number, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => probe.close(() => reject(error)));
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

async function probeWildcard(port: number): Promise<void> {
  try {
    await bindAndRelease(port, WILDCARD_IPV6);
  } catch (error) {
    if (!IPV6_UNAVAILABLE_CODES.includes((error as NodeJS.ErrnoException).code)) {
      throw error;
    }

    await bindAndRelease(port, WILDCARD_IPV4);
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

export class CloudFunctions {
  private cloudFunctionsDirectoryPath: string;
  private pathToSourceCode: string;
  private bundleDirectoryPath?: string;
  private bundleCount = 0;

  constructor(pathToSourceCode: string) {
    this.cloudFunctionsDirectoryPath = path.join(
      pathToSourceCode.replace(/^(\.\.(\/|\\|$))+/, ''),
      CLOUD_FUNCTIONS_DIRECTORY
    );
    this.pathToSourceCode = pathToSourceCode;
  }

  async serve(servingPort: number, host?: string): Promise<Server[] | undefined> {
    if (host !== undefined && !isValidHost(host)) {
      throw new InvalidHostError(host);
    }

    const directoryExists = checkIfDirectoryExists(
      this.cloudFunctionsDirectoryPath
    );
    if (!directoryExists) {
      throw new FunctionsDirectoryNotFoundError(this.pathToSourceCode);
    }
    dotenv.config({ path: path.join(this.pathToSourceCode, ENV_FILE_NAME) });
    process.setSourceMapsEnabled(true);

    const cloudFunctionResources = await this.parseCloudFunctionResources();

    const hasCloudFunctionResources = cloudFunctionResources.length;
    if (!hasCloudFunctionResources) {
      console.log('No cloud functions found.');
      return;
    }

    const cloudFunctionsValidator = new CloudFunctionsValidator(
      cloudFunctionResources
    );
    const error = cloudFunctionsValidator.validate();
    if (error) {
      throw error;
    }
    const { exactRouteResources, dynamicRouteResources } =
      this.transformAndSegregateResourcesByRoutes(cloudFunctionResources);

    const app = express();
    app.disable('x-powered-by');
    app.set('query parser', 'simple');
    app.set('case sensitive routing', true);
    app.set('strict routing', true);
    applyRequestMiddleware(app);
    this.applyAppRouter(exactRouteResources, app);
    this.applyAppRouter(dynamicRouteResources, app);
    app.use(answerNotFound);
    app.use(answerRequestError);

    return this.startServer(
      app,
      servingPort,
      [...exactRouteResources, ...dynamicRouteResources],
      host
    );
  }

  private printServing(
    servingPort: number,
    host: string | undefined,
    cloudFunctionResources: CloudFunctionResource[]
  ): void {
    console.log('Cloud functions found:');
    cloudFunctionResources.forEach(({ apiResourceURI }) => {
      console.log(`  λ ${apiResourceURI}`);
    });
    console.log('');
    const url = styled(servingUrlOf(servingPort, host), 'cyan', process.stdout.isTTY === true);
    console.log(`Serving cloud functions at ${url}`);
  }

  private async startServer(
    app: Express,
    servingPort: number,
    cloudFunctionResources: CloudFunctionResource[],
    host?: string
  ): Promise<Server[]> {
    const servers: Server[] = [];
    let port = servingPort;

    try {
      if (host === undefined && port !== 0 && process.platform === 'darwin') {
        await probeWildcard(port);
      }

      const primary = await listenOn(app, port, host ?? LOOPBACK_IPV4);
      servers.push(primary);
      port = (primary.address() as AddressInfo).port;
      if (host === undefined) {
        const secondary = await listenOnLoopbackIPv6(app, port);
        if (secondary) {
          servers.push(secondary);
        }
      }
    } catch (error) {
      await Promise.all(servers.map(closeServer));
      throw listenFailure(error as NodeJS.ErrnoException, port);
    }

    this.printServing(port, host, cloudFunctionResources);
    return servers;
  }

  private applyAppRouter(cloudFunctionResources: CloudFunctionResource[], app: Express): void {
    cloudFunctionResources.forEach((cloudFunctionResource) => {
      app.all(cloudFunctionResource.apiResourceURI, async (request: Request, response: Response) => {
        const answering = trackAnswering(request, response);
        request.query = { ...request.query, ...request.params };
        try {
          await cloudFunctionResource.handler(request, response);
        } catch (error) {
          console.error(error);
          if (!response.writableEnded) {
            answerServerError(response);
          }
        }
        answering.handlerReturned = true;
        endLikeDeployedFunctions(response, answering);
      });
    });
  }

  private isProxyEdgeFile(filename: string): boolean {
    const PROXY_EDGE_FILENAME = '[proxy].edge.js';
    return filename === PROXY_EDGE_FILENAME;
  }

  private async parseCloudFunctionResources(): Promise<CloudFunctionResource[]> {
    try {
      return await this.loadCloudFunctionResources();
    } finally {
      this.removeBundleDirectory();
    }
  }

  private async loadCloudFunctionResources(): Promise<CloudFunctionResource[]> {
    const filePaths = await walkFileSystem(this.cloudFunctionsDirectoryPath);
    const outsideImports = new OutsideImportReporter(
      realpathSync(this.pathToSourceCode),
      realpathSync(this.cloudFunctionsDirectoryPath),
    );

    const cloudFunctionResources: CloudFunctionResource[] = [];
    for await (const filePath of filePaths) {
      const parsedPath = path.parse(filePath);

      if (this.isProxyEdgeFile(parsedPath.base)
        || parsedPath.ext !== CLOUD_FUNCTIONS_SUPPORTED_EXTENSION
      ) {
        continue;
      }

      const handler = await this.buildHandlerForFilepath(filePath, outsideImports).catch((cause: unknown) => {
        const relativeFile = path.relative(this.cloudFunctionsDirectoryPath, filePath);
        const functionFile = path.join(CLOUD_FUNCTIONS_DIRECTORY, relativeFile);
        if (cause instanceof MissingPackageError && cause.importer === functionFile) {
          throw cause;
        }

        return answerFailedLoad(new FunctionLoadError(functionFile, cause, this.sourceLocation(cause)));
      });
      if (!handler) {
        continue;
      }

      const relativeParsedPath = path.parse(
        path.relative(this.cloudFunctionsDirectoryPath, filePath)
      );

      const apiResourceURI = `/${path.join(
        relativeParsedPath.dir,
        relativeParsedPath.name
      )}`;

      cloudFunctionResources.push({
        cloudFunctionFilePath: filePath,
        apiResourceURI,
        handler
      });
    }

    return cloudFunctionResources;
  }

  private transformAndSegregateResourcesByRoutes(
    cloudFunctionResources: CloudFunctionResource[]
  ): {
    exactRouteResources: CloudFunctionResource[];
    dynamicRouteResources: CloudFunctionResource[];
  } {
    const exactRouteResources: CloudFunctionResource[] = [];
    const dynamicRouteResources: CloudFunctionResource[] = [];

    cloudFunctionResources.forEach(
      (cloudFunctionResource: CloudFunctionResource) => {
        if (
          cloudFunctionResource.apiResourceURI.match(DYNAMIC_ROUTE_SEGMENT) !==
          null
        ) {
          const apiResourceURI = cloudFunctionResource.apiResourceURI.replace(
            DYNAMIC_ROUTE_SEGMENT,
            ':$1'
          );

          dynamicRouteResources.push({
            ...cloudFunctionResource,
            apiResourceURI,
          });
        } else {
          exactRouteResources.push(cloudFunctionResource);
        }
      }
    );

    return { exactRouteResources, dynamicRouteResources };
  }

  private sourceLocation(cause: unknown): SourceLocation | undefined {
    try {
      return this.bundlerLocation(cause) ?? this.stackLocation(cause);
    } catch {
      return undefined;
    }
  }

  private bundlerLocation(cause: unknown): SourceLocation | undefined {
    const loc = isRecord(cause) && isRecord(cause.loc) ? cause.loc : undefined;
    if (!loc || typeof loc.file !== 'string' || typeof loc.line !== 'number' || typeof loc.column !== 'number') {
      return undefined;
    }

    const file = path.relative(realpathSync(this.pathToSourceCode), realpathSync(loc.file));
    return { file, absoluteFile: loc.file, line: loc.line, column: loc.column };
  }

  private stackLocation(cause: unknown): SourceLocation | undefined {
    if (!(cause instanceof Error) || !cause.stack) {
      return undefined;
    }

    const projectDirectory = realpathSync(this.pathToSourceCode);
    for (const [, frameFile, line, column] of cause.stack.matchAll(STACK_FRAME)) {
      const absoluteFile = frameFile.startsWith('file:') ? fileURLToPath(frameFile) : frameFile;
      if (!existsSync(absoluteFile)) {
        continue;
      }

      const realFile = realpathSync(absoluteFile);
      if (!isOutsideDirectory(projectDirectory, realFile) && !realFile.split(path.sep).includes('node_modules')) {
        const file = path.relative(projectDirectory, realFile);
        return { file, absoluteFile, line: Number(line), column: Number(column) };
      }
    }

    return undefined;
  }

  private refuseMissingPackages(unresolvedImports: RollupLog[], staticImportersById: ImportersById): void {
    unresolvedImports.forEach((warning) => {
      const packageName = String(warning.exporter);
      if (isBuiltin(packageName)) {
        return;
      }

      const [importer] = realFilesImporting(packageName, staticImportersById);
      if (importer) {
        throw new MissingPackageError(
          path.relative(realpathSync(this.pathToSourceCode), realpathSync(importer)),
          packageName,
        );
      }

      console.warn(warning.message);
    });
  }

  private removeBundleDirectory(): void {
    if (this.bundleDirectoryPath) {
      rmSync(this.bundleDirectoryPath, { recursive: true, force: true });
      this.bundleDirectoryPath = undefined;
    }
  }

  private bundleDirectory(): string {
    this.bundleDirectoryPath ??= realpathSync(mkdtempSync(path.join(tmpdir(), 'launch-functions-')));
    return this.bundleDirectoryPath;
  }

  private async buildHandlerForFilepath(
    cloudFunctionFilePath: string,
    outsideImports: OutsideImportReporter,
  ): Promise<CloudFunctionHandler | null> {
    const [{ rollup }, { nodeResolve }, { default: commonjs }, { default: json }] = await Promise.all([
      import('rollup'),
      import('@rollup/plugin-node-resolve'),
      import('@rollup/plugin-commonjs'),
      import('@rollup/plugin-json'),
    ]);
    const importersById: ImportersById = new Map();
    const staticImportersById: ImportersById = new Map();
    const unresolvedImports: RollupLog[] = [];
    const bundle = await rollup({
      input: cloudFunctionFilePath,
      plugins: [
        nodeResolve({ preferBuiltins: true }),
        commonjs({ ignoreDynamicRequires: true, transformMixedEsModules: true }),
        json(),
        recordImporters(importersById, staticImportersById),
      ],
      onwarn: (warning, defaultHandler) => {
        if (warning.code === 'UNRESOLVED_IMPORT' && warning.exporter) {
          unresolvedImports.push(warning);
          return;
        }

        defaultHandler(warning);
      },
    });
    this.refuseMissingPackages(unresolvedImports, staticImportersById);
    outsideImports.report(importersById);

    const bundleFile = path.join(
      this.bundleDirectory(),
      `${this.bundleCount++}-${path.basename(cloudFunctionFilePath, CLOUD_FUNCTIONS_SUPPORTED_EXTENSION)}.mjs`,
    );
    const { output } = await bundle.generate({
      format: 'esm',
      banner: deployedModuleGlobals(realpathSync(cloudFunctionFilePath)),
      inlineDynamicImports: true,
      sourcemap: true,
      sourcemapExcludeSources: true,
      file: bundleFile,
    });
    writeFileSync(bundleFile, `${output[0].code}\n//# sourceMappingURL=${output[0].map?.toUrl()}\n`);
    const module = await loadDataURL(pathToFileURL(bundleFile).href);

    const exported = module.default;

    if (isHandler(exported)) {
      return exported;
    }

    if (isRecord(exported) && isHandler(exported.default)) {
      return exported.default;
    }

    return null;
  }
}
