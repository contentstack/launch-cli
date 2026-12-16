import { functionsCommand as cliUtilitiesJestMock } from '../../test/mocks/cli-utilities';
import Functions from './functions';
import { Logger } from '../../util';
import { Contentfly } from '../../util/cloud-function/contentfly';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);

jest.mock('../../util');
jest.mock('../../util/cloud-function/contentfly');

describe('Functions Command', () => {
  describe('init', () => {
    let originalParseMethod: (typeof Functions.prototype)['parse'];
    let logMock: jest.Mock;

    beforeEach(() => {
      originalParseMethod = Functions.prototype['parse'];

      logMock = jest.fn();
      (Logger as jest.Mock).mockImplementation(() => ({
        log: logMock,
      }));

      Functions.prototype['parse'] = jest
        .fn()
        .mockResolvedValueOnce({ flags: { 'data-dir': '/path/to/data/dir', port: '4000' } });
    });

    afterEach(() => {
      Functions.prototype['parse'] = originalParseMethod;
      jest.resetAllMocks();
    });

    it('should initialize the command and set the sharedConfig values', async () => {
      const functionsCommand = new Functions([], {} as any);

      await functionsCommand.init();

      expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
      expect(functionsCommand['sharedConfig']).toEqual({
        projectBasePath: '/path/to/data/dir',
        port: 4000,
        host: undefined,
      });
    });

    it('should set the host from the "host" flag', async () => {
      Functions.prototype['parse'] = jest
        .fn()
        .mockResolvedValueOnce({ flags: { 'data-dir': '/path/to/data/dir', port: '4000', host: ' 0.0.0.0 ' } });
      const functionsCommand = new Functions([], {} as any);

      await functionsCommand.init();

      expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
      expect(functionsCommand['sharedConfig']).toEqual({
        projectBasePath: '/path/to/data/dir',
        port: 4000,
        host: '0.0.0.0',
      });
    });

    it('should give the "host" flag no default value and no short character', () => {
      const hostFlag = (Functions.flags as any).host;

      expect(hostFlag.default).toBeUndefined();
      expect(hostFlag.char).toBeUndefined();
      expect(hostFlag.description).toBe(
        'Network interface to listen on. By default the server accepts connections from this machine only '
          + '(127.0.0.1 and ::1). Use 0.0.0.0 to expose the server to the network.',
      );
    });

    it.each([
      { hostFlagInput: '' },
      { hostFlagInput: '   ' },
      { hostFlagInput: 'http://localhost' },
      { hostFlagInput: '999.1.1.1' },
    ])(
      'should log an error and exit if the "host" flag input is empty or invalid -> "$hostFlagInput"',
      async ({ hostFlagInput }) => {
        Functions.prototype['parse'] = jest
          .fn()
          .mockResolvedValueOnce({ flags: { 'data-dir': '/path/to/data/dir', port: '4000', host: hostFlagInput } });
        const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
        const functionsCommand = new Functions([], {} as any);

        await functionsCommand.init();

        expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
        expect(logMock).toHaveBeenCalledWith(
          'Invalid host. Please provide an IP address or a hostname to listen on, for example 127.0.0.1, 0.0.0.0 or localhost.',
          'error',
        );
        expect(logMock).not.toHaveBeenCalledWith(expect.stringContaining('999.1.1.1'), 'error');
        expect(exitMock).toHaveBeenCalledWith(1);
      },
    );

    it('should fall back to process.cwd() when data-dir flag is not provided', async () => {
      Functions.prototype['parse'] = jest
        .fn()
        .mockResolvedValueOnce({ flags: { 'data-dir': undefined, port: '3000' } });
      const functionsCommand = new Functions([], {} as any);

      await functionsCommand.init();

      expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
      expect(functionsCommand['sharedConfig']).toEqual({
        projectBasePath: process.cwd(),
        port: 3000,
        host: undefined,
      });
    });

    it.each([{ portFlagInput: 'invalidPortInput' }, { portFlagInput: '999999' }, { portFlagInput: '-200' }])(
      'should log an error and exit if the "port" flag input is invalid -> $portFlagInput',
      async ({ portFlagInput }) => {
        Functions.prototype['parse'] = jest
          .fn()
          .mockResolvedValueOnce({ flags: { 'data-dir': '/path/to/data/dir', port: portFlagInput } });
        const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
        const functionsCommand = new Functions([], {} as any);

        await functionsCommand.init();

        expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
        expect(logMock).toHaveBeenCalledWith(
          'Invalid port number. Please provide a valid port number between 0 and 65535.',
          'error',
        );
        expect(exitMock).toHaveBeenCalledWith(1);
      },
    );

    describe('init -> environment variable input handling', () => {
      const originalProcessEnv = { ...process.env };

      afterEach(() => {
        process.env = originalProcessEnv;
      });

      it('should set the port based on the PORT environment variable', async () => {
        process.env.PORT = '5000';
        const functionsCommand = new Functions([], {} as any);

        await functionsCommand.init();

        expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
        expect(functionsCommand['sharedConfig']).toEqual({
          projectBasePath: '/path/to/data/dir',
          port: 5000,
          host: undefined,
        });
      });

      it.each([
        { portEnvironmentVariableValue: 'invalidPortInput' },
        { portEnvironmentVariableValue: '999999' },
        { portEnvironmentVariableValue: '-200' },
      ])(
        'should log an error and exit if the "PORT" environment variable value is invalid -> $portEnvironmentVariableValue',
        async ({ portEnvironmentVariableValue }) => {
          process.env.PORT = portEnvironmentVariableValue;
          const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
          const functionsCommand = new Functions([], {} as any);

          await functionsCommand.init();

          expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
          expect(logMock).toHaveBeenCalledWith(
            'Invalid port number. Please provide a valid port number between 0 and 65535.',
            'error',
          );
          expect(exitMock).toHaveBeenCalledWith(1);
        },
      );
    });
  });

  describe('run', () => {
    let serveCloudFunctionsMock: jest.Mock;

    beforeEach(() => {
      serveCloudFunctionsMock = jest.fn();
      (Contentfly as jest.Mock).mockImplementation(() => ({
        serveCloudFunctions: serveCloudFunctionsMock,
      }));
    });

    afterEach(() => {
      jest.resetAllMocks();
    });

    it('should call serveCloudFunctions with the correct port and host', async () => {
      const functionsCommand = new Functions([], {} as any);
      functionsCommand['sharedConfig'] = {
        projectBasePath: '/path/to/data/dir',
        port: 4000,
        host: '0.0.0.0',
      };

      await functionsCommand.run();

      expect(Contentfly).toHaveBeenCalledWith('/path/to/data/dir');
      expect(serveCloudFunctionsMock).toHaveBeenCalledWith(4000, '0.0.0.0');
    });

    it('should print a one-line error and exit with code 1 when the port is already in use on the given host', async () => {
      const addressInUseError = Object.assign(new Error('listen EADDRINUSE: address already in use 0.0.0.0:4000'), {
        code: 'EADDRINUSE',
      });
      serveCloudFunctionsMock.mockRejectedValue(addressInUseError);
      const logToStderrMock = jest.spyOn(Functions.prototype, 'logToStderr').mockImplementation();
      const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
      const functionsCommand = new Functions([], {} as any);
      functionsCommand['sharedConfig'] = {
        projectBasePath: '/path/to/data/dir',
        port: 4000,
        host: '0.0.0.0',
      };

      await functionsCommand.run();

      expect(logToStderrMock).toHaveBeenCalledTimes(1);
      expect(logToStderrMock).toHaveBeenCalledWith('Port 4000 is already in use on 0.0.0.0 (EADDRINUSE)');
      expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should omit the host from the error when the port is already in use and no host was given', async () => {
      const addressInUseError = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:3000'), {
        code: 'EADDRINUSE',
      });
      serveCloudFunctionsMock.mockRejectedValue(addressInUseError);
      const logToStderrMock = jest.spyOn(Functions.prototype, 'logToStderr').mockImplementation();
      const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
      const functionsCommand = new Functions([], {} as any);
      functionsCommand['sharedConfig'] = {
        projectBasePath: '/path/to/data/dir',
        port: 3000,
        host: undefined,
      };

      await functionsCommand.run();

      expect(logToStderrMock).toHaveBeenCalledTimes(1);
      expect(logToStderrMock).toHaveBeenCalledWith('Port 3000 is already in use (EADDRINUSE)');
      expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should print the whole error on a single unwrapped line when the host is long', async () => {
      const longHost = 'devbox-01.eng.internal.example.com';
      const addressInUseError = Object.assign(new Error(`listen EADDRINUSE: address already in use ${longHost}:4000`), {
        code: 'EADDRINUSE',
      });
      serveCloudFunctionsMock.mockRejectedValue(addressInUseError);
      const logToStderrMock = jest.spyOn(Functions.prototype, 'logToStderr').mockImplementation();
      const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
      const functionsCommand = new Functions([], {} as any);
      functionsCommand['sharedConfig'] = {
        projectBasePath: '/path/to/data/dir',
        port: 4000,
        host: longHost,
      };

      await functionsCommand.run();

      expect(logToStderrMock).toHaveBeenCalledTimes(1);
      expect(logToStderrMock).toHaveBeenCalledWith(`Port 4000 is already in use on ${longHost} (EADDRINUSE)`);
      expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should rethrow an error that is not EADDRINUSE unchanged', async () => {
      const otherError = Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:80'), {
        code: 'EACCES',
      });
      serveCloudFunctionsMock.mockRejectedValue(otherError);
      const logToStderrMock = jest.spyOn(Functions.prototype, 'logToStderr').mockImplementation();
      const exitMock = jest.spyOn(Functions.prototype, 'exit').mockImplementation();
      const functionsCommand = new Functions([], {} as any);
      functionsCommand['sharedConfig'] = {
        projectBasePath: '/path/to/data/dir',
        port: 80,
        host: undefined,
      };

      await expect(functionsCommand.run()).rejects.toBe(otherError);

      expect(logToStderrMock).not.toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });
  });
});
