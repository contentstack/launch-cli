import { Command } from '@oclif/core';
import { existsSync, statSync } from 'node:fs';

import { EXIT_RUNTIME, EXIT_USAGE } from '../../../core/constants';
import { failureOutputOf, reportFailure } from '../../../core/failure';
import Contentfly from '../../../functions';
import { PortInUseError } from '../../../functions/function.errors';
import { isValidHost, isValidPort, serveFlags } from '../../../functions/function.inputs';
import { Logger } from '../../../functions/function.logger';

export default class Functions extends Command {
  static description = 'Serve cloud functions locally';
  private sharedConfig!: { projectBasePath: string; port: number; host?: string };

  static examples = [
    '$ csdx launch:functions:serve',
    '$ csdx launch:functions:serve --type cloud',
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
      this.error(`Invalid host "${host}". Use an IP address or a hostname.`, { exit: EXIT_RUNTIME });
    }

    this.sharedConfig = {
      projectBasePath,
      port: Number(port),
      ...(host === undefined ? {} : { host }),
    };
  }

  async run(): Promise<void> {
    try {
      await new Contentfly(this.sharedConfig.projectBasePath).serveCloudFunctions(
        this.sharedConfig.port,
        this.sharedConfig.host
      );
    } catch (error) {
      if (error instanceof PortInUseError) {
        this.error(error.message, { exit: EXIT_USAGE });
      }

      throw error;
    }
  }

  protected async catch(err: Error): Promise<unknown> {
    return reportFailure(err, failureOutputOf((original) => super.catch(original)));
  }
}
