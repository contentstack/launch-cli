import { FlagInput, loadChalk } from '@contentstack/cli-utilities';
import Contentfly from '../../util/cloud-function';
import { isValidServingHost } from '../../util/cloud-function/serving-host';
import { Flags, Command } from '@oclif/core';
import { Logger } from '../../util';

export default class Functions extends Command {
  static description = 'Serve cloud functions';
  private sharedConfig!: { projectBasePath: string; port: number; host?: string };

  static examples = [
    '$ csdx launch:functions',
    '$ csdx launch:functions --port=port',
    '$ csdx launch:functions --data-dir <path/of/current/working/dir>',
    '$ csdx launch:functions --data-dir <path/of/current/working/dir> -p "port number"',
    '$ csdx launch:functions --host 0.0.0.0',
  ];

  static flags: FlagInput = {
    port: Flags.string({
      char: 'p',
      default: '3000',
      description: 'Port number',
    }),
    host: Flags.string({
      description:
        'Network interface to listen on. By default the server accepts connections from this machine only '
        + '(127.0.0.1 and ::1). Use 0.0.0.0 to expose the server to the network.',
    }),
    'data-dir': Flags.string({
      char: 'd',
      description: 'Current working directory',
    }),
  };

  private isValidPort(input: string): boolean {
    const port = Number(input);
    return Number.isInteger(port) && port >= 0 && port <= 65535;
  }

  async init(): Promise<void> {
    await loadChalk();
    const { flags } = await this.parse(Functions);
    const currentWorkingDirectory = process.cwd();
    const projectBasePath = flags['data-dir'] || currentWorkingDirectory;
    
    const logger = new Logger({ projectBasePath });
    this.log = logger.log.bind(logger);
    
    const port = process.env.PORT || flags.port;
    if (!this.isValidPort(port)) {
      this.log('Invalid port number. Please provide a valid port number between 0 and 65535.', 'error');
      this.exit(1);
    }

    const host = flags.host?.trim();
    if (host !== undefined && !isValidServingHost(host)) {
      this.log(
        'Invalid host. Please provide an IP address or a hostname to listen on, '
        + 'for example 127.0.0.1, 0.0.0.0 or localhost.',
        'error',
      );
      this.exit(1);
    }

    this.sharedConfig = {
      projectBasePath,
      port: Number(port),
      host,
    };
  }

  async run(): Promise<void> {
    const { projectBasePath, port, host } = this.sharedConfig;
    try {
      await new Contentfly(projectBasePath).serveCloudFunctions(port, host);
    } catch (error: any) {
      if (error?.code !== 'EADDRINUSE') {
        throw error;
      }
      const hostSuffix = host ? ` on ${host}` : '';
      this.logToStderr(`Port ${port} is already in use${hostSuffix} (EADDRINUSE)`);
      this.exit(1);
    }
  }
}
