import { Command } from '@oclif/core';
import { existsSync, statSync } from 'node:fs';

import { EXIT_RUNTIME, EXIT_USAGE } from '../../../core/constants';
import { failureOutputOf, reportFailure } from '../../../core/failure';
import { messageOf } from '../../../core/values';
import { SIGNAL_EXIT_CODES, TERMINATION_SIGNALS } from '../../../functions/constants';
import type { EdgeServer } from '../../../functions/edge/edge-runtime';
import Contentfly from '../../../functions';
import {
  EdgeBundleError,
  EdgeRuntimeUnavailableError,
  InvalidHostError,
  LaunchJsonError,
  PortInUseError,
} from '../../../functions/function.errors';
import { isValidHost, isValidPort, serveFlags } from '../../../functions/function.inputs';
import { Logger } from '../../../functions/function.logger';

export default class Functions extends Command {
  static description = 'Serve cloud functions locally';
  private sharedConfig!: { projectBasePath: string; port: number; host?: string; type?: string };

  static examples = [
    '$ csdx launch:functions:serve',
    '$ csdx launch:functions:serve --type cloud',
    '$ csdx launch:functions:serve --type edge',
    '$ csdx launch:functions:serve --port <port-number>',
    '$ csdx launch:functions:serve --data-dir <project-folder>',
    '$ csdx launch:functions:serve --data-dir <project-folder> --port <port-number>',
    '$ csdx launch:functions:serve --host 0.0.0.0',
    '$ csdx launch:functions:serve --host 0.0.0.0 --port <port-number>',
  ];

  static flags = serveFlags;

  async init(): Promise<void> {
    const { flags } = await this.parse(Functions);
    const currentWorkingDirectory = process.cwd();
    const projectBasePath = flags['data-dir'] || currentWorkingDirectory;
    if (!existsSync(projectBasePath)) {
      this.error(`--data-dir "${projectBasePath}" does not exist.`, { exit: EXIT_RUNTIME });
    }

    if (!statSync(projectBasePath).isDirectory()) {
      this.error(`--data-dir ${projectBasePath} is not a directory`, { exit: EXIT_RUNTIME });
    }

    const logger = new Logger({ projectBasePath });
    this.log = logger.log.bind(logger);

    const port = flags.port;
    if (!isValidPort(port)) {
      const message = 'Invalid port number. Use a port between 0 and 65535.';
      this.error(message, { exit: EXIT_RUNTIME });
    }

    const host = flags.host;
    if (host !== undefined && !isValidHost(host)) {
      this.error(new InvalidHostError(host).message, { exit: EXIT_RUNTIME });
    }

    this.sharedConfig = {
      projectBasePath,
      port: Number(port),
      ...(host === undefined ? {} : { host }),
      ...(flags.type === undefined ? {} : { type: flags.type }),
    };
  }

  async run(): Promise<void> {
    try {
      await this.serve();
    } catch (error) {
      if (error instanceof PortInUseError) {
        this.error(error.message, { exit: EXIT_USAGE });
      }

      if (
        error instanceof EdgeBundleError ||
        error instanceof EdgeRuntimeUnavailableError ||
        error instanceof LaunchJsonError
      ) {
        this.error(error.message, { exit: EXIT_RUNTIME });
      }

      throw error;
    }
  }

  private async serve(): Promise<void> {
    const { projectBasePath, port, host, type } = this.sharedConfig;
    if (type === 'edge') {
      await this.serveEdge(projectBasePath, port);
      return;
    }

    await new Contentfly(projectBasePath).serveCloudFunctions(port, host);
  }

  private async serveEdge(projectDirectory: string, port: number): Promise<void> {
    let server: EdgeServer | undefined;
    const handlers = TERMINATION_SIGNALS.map((signal) => {
      const handler = (): void => {
        removeHandlers();
        (server?.stop() ?? Promise.resolve())
          .catch((error: unknown) => console.error(messageOf(error)))
          .finally(() => process.exit(SIGNAL_EXIT_CODES[signal]));
      };

      return { signal, handler };
    });
    const removeHandlers = (): void => handlers.forEach(({ signal, handler }) => process.off(signal, handler));
    handlers.forEach(({ signal, handler }) => process.on(signal, handler));

    try {
      const { serveEdge } = await import('../../../functions/edge/edge-runtime');
      server = await serveEdge({ projectDirectory, port });
    } catch (error) {
      removeHandlers();
      throw error;
    }
  }

  protected async catch(err: Error): Promise<unknown> {
    return reportFailure(err, failureOutputOf((original) => super.catch(original)));
  }
}
