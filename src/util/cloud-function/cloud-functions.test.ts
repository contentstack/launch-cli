import express from 'express';
import rollup from 'rollup';

import { CloudFunctions } from './cloud-functions';
import { loadDataURL } from './load-data-url';
import { checkIfDirectoryExists, walkFileSystem } from './os-helper';

jest.mock('express', () => {
  const expressMock: any = jest.fn();
  expressMock.json = jest.fn();
  expressMock.urlencoded = jest.fn();
  return { __esModule: true, default: expressMock };
});
jest.mock('rollup', () => ({ __esModule: true, default: { rollup: jest.fn() } }));
jest.mock('@rollup/plugin-node-resolve', () => ({ nodeResolve: jest.fn() }));
jest.mock('@rollup/plugin-commonjs', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@rollup/plugin-json', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('dotenv', () => ({ __esModule: true, default: { config: jest.fn() } }));
jest.mock('./load-data-url');
jest.mock('./os-helper');

describe('CloudFunctions', () => {
  describe('serve', () => {
    let listenMock: jest.Mock;
    let listenErrorsByHost: Record<string, Error>;
    let closeMocksByHost: Record<string, jest.Mock>;
    let consoleLogMock: jest.SpyInstance;

    beforeEach(() => {
      listenErrorsByHost = {};
      closeMocksByHost = {};
      listenMock = jest.fn((_port: number, host: string, onListening: () => void) => {
        const listenError = listenErrorsByHost[host];
        if (!listenError) {
          queueMicrotask(onListening);
        }
        closeMocksByHost[host] = jest.fn();
        return {
          close: closeMocksByHost[host],
          once: (eventName: string, onError: (error: Error) => void) => {
            if (eventName === 'error' && listenError) {
              onError(listenError);
            }
          },
        };
      });
      (express as unknown as jest.Mock).mockReturnValue({
        disable: jest.fn(),
        use: jest.fn(),
        all: jest.fn(),
        listen: listenMock,
      });
      (checkIfDirectoryExists as jest.Mock).mockReturnValue(true);
      (walkFileSystem as jest.Mock).mockReturnValue(
        (async function* () {
          yield '/path/to/source/functions/hello.js';
        })(),
      );
      (rollup.rollup as jest.Mock).mockResolvedValue({
        generate: jest.fn().mockResolvedValue({ output: [{ code: 'export default () => undefined;' }] }),
      });
      (loadDataURL as jest.Mock).mockResolvedValue({ default: jest.fn() });
      consoleLogMock = jest.spyOn(console, 'log').mockImplementation();
    });

    afterEach(() => {
      consoleLogMock.mockRestore();
      jest.resetAllMocks();
    });

    it('should listen on both loopback addresses when no host is given', async () => {
      const cloudFunctions = new CloudFunctions('/path/to/source');

      await cloudFunctions.serve(4000);

      expect(express).toHaveBeenCalledTimes(1);
      expect(listenMock).toHaveBeenCalledTimes(2);
      expect(listenMock).toHaveBeenNthCalledWith(1, 4000, '127.0.0.1', expect.any(Function));
      expect(listenMock).toHaveBeenNthCalledWith(2, 4000, '::1', expect.any(Function));
      expect(consoleLogMock.mock.calls.filter(([message]) => message === 'Serving on port 4000')).toHaveLength(1);
    });

    it.each([{ servingHost: '0.0.0.0' }, { servingHost: '::1' }, { servingHost: '127.0.0.1' }])(
      'should listen on the given host and name it in the serving message -> $servingHost',
      async ({ servingHost }) => {
        const cloudFunctions = new CloudFunctions('/path/to/source');

        await cloudFunctions.serve(4000, servingHost);

        expect(listenMock).toHaveBeenCalledTimes(1);
        expect(listenMock).toHaveBeenCalledWith(4000, servingHost, expect.any(Function));
        expect(consoleLogMock).toHaveBeenCalledWith(`Serving on port 4000 (host ${servingHost})`);
      },
    );

    it.each([{ errorCode: 'EADDRNOTAVAIL' }, { errorCode: 'EAFNOSUPPORT' }])(
      'should serve on the IPv4 loopback alone when IPv6 is not available -> $errorCode',
      async ({ errorCode }) => {
        listenErrorsByHost['::1'] = Object.assign(new Error(`listen ${errorCode} ::1:4000`), { code: errorCode });
        const cloudFunctions = new CloudFunctions('/path/to/source');

        await cloudFunctions.serve(4000);

        expect(listenMock).toHaveBeenCalledTimes(2);
        expect(listenMock).toHaveBeenNthCalledWith(1, 4000, '127.0.0.1', expect.any(Function));
        expect(listenMock).toHaveBeenNthCalledWith(2, 4000, '::1', expect.any(Function));
        expect(closeMocksByHost['127.0.0.1']).not.toHaveBeenCalled();
        expect(consoleLogMock.mock.calls.filter(([message]) => message === 'Serving on port 4000')).toHaveLength(1);
      },
    );

    it('should stop the IPv4 loopback and reject when the IPv6 loopback fails for another reason', async () => {
      const listenError = Object.assign(new Error('listen EADDRINUSE: address already in use ::1:4000'), {
        code: 'EADDRINUSE',
      });
      listenErrorsByHost['::1'] = listenError;
      const cloudFunctions = new CloudFunctions('/path/to/source');

      const serving = cloudFunctions.serve(4000);

      await expect(serving).rejects.toBe(listenError);
      expect(listenMock).toHaveBeenCalledTimes(2);
      expect(listenMock).toHaveBeenNthCalledWith(1, 4000, '127.0.0.1', expect.any(Function));
      expect(listenMock).toHaveBeenNthCalledWith(2, 4000, '::1', expect.any(Function));
      expect(closeMocksByHost['127.0.0.1']).toHaveBeenCalledTimes(1);
      expect(consoleLogMock).not.toHaveBeenCalledWith(expect.stringContaining('Serving on port'));
    });

    it('should reject with the listen error when the given host cannot be bound', async () => {
      const listenError = new Error('listen EADDRNOTAVAIL: address not available 10.255.255.1:4000');
      listenErrorsByHost['10.255.255.1'] = listenError;
      const cloudFunctions = new CloudFunctions('/path/to/source');

      const serving = cloudFunctions.serve(4000, '10.255.255.1');

      await expect(serving).rejects.toBe(listenError);
      expect(listenMock).toHaveBeenCalledTimes(1);
      expect(listenMock).toHaveBeenCalledWith(4000, '10.255.255.1', expect.any(Function));
      expect(consoleLogMock).not.toHaveBeenCalledWith(expect.stringContaining('Serving on port'));
    });

    it('should reject without trying the IPv6 loopback when the IPv4 loopback cannot be bound', async () => {
      const listenError = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:4000'), {
        code: 'EADDRINUSE',
      });
      listenErrorsByHost['127.0.0.1'] = listenError;
      const cloudFunctions = new CloudFunctions('/path/to/source');

      const serving = cloudFunctions.serve(4000);

      await expect(serving).rejects.toBe(listenError);
      expect(listenMock).toHaveBeenCalledTimes(1);
      expect(listenMock).toHaveBeenCalledWith(4000, '127.0.0.1', expect.any(Function));
      expect(consoleLogMock).not.toHaveBeenCalledWith(expect.stringContaining('Serving on port'));
    });
  });
});
