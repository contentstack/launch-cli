import AdmZip from 'adm-zip';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { fileUploadAdapter as cliUtilitiesJestMock } from '../test/mocks/cli-utilities';
import FileUpload from './file-upload';
import BaseClass from './base-class';
import { cliux } from '@contentstack/cli-utilities';
import { DeploymentStatus } from '../types/launch';
import config from '../config';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);

// adm-zip defines its methods as own properties on each instance, not on the prototype,
// so the constructor is mocked rather than spied on. esModuleInterop resolves the source's
// default import to `.default`, hence the __esModule shape.
const writeZipPromiseMock = jest.fn();
jest.mock('adm-zip', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    addLocalFile: jest.fn(),
    writeZipPromise: writeZipPromiseMock,
  })),
}));

describe('FileUpload Adapter', () => {
  let logMock: jest.Mock;
  let exitMock: jest.Mock;

  beforeEach(() => {
    logMock = jest.fn();
    exitMock = jest.fn().mockImplementation(() => {
      throw new Error('1');
    });
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('runFileUploadFlow', () => {
    let getEnvironmentMock: jest.SpyInstance;
    let handleExistingProjectMock: jest.SpyInstance;
    let handleNewProjectMock: jest.SpyInstance;
    let prepareLaunchConfigMock: jest.SpyInstance;
    let showLogsMock: jest.SpyInstance;
    let showDeploymentUrlMock: jest.SpyInstance;
    let showSuggestionMock: jest.SpyInstance;

    beforeEach(() => {
      getEnvironmentMock = jest
        .spyOn(BaseClass.prototype, 'getEnvironment')
        .mockResolvedValue({ uid: 'env-123', name: 'Default', frameworkPreset: 'OTHER' });
      handleExistingProjectMock = jest
        .spyOn(FileUpload.prototype as any, 'handleExistingProject')
        .mockResolvedValue(undefined);
      handleNewProjectMock = jest
        .spyOn(FileUpload.prototype as any, 'handleNewProject')
        .mockResolvedValue(undefined);
      prepareLaunchConfigMock = jest.spyOn(BaseClass.prototype, 'prepareLaunchConfig').mockImplementation(() => {});
      showLogsMock = jest.spyOn(BaseClass.prototype, 'showLogs').mockResolvedValue(true);
      showDeploymentUrlMock = jest.spyOn(BaseClass.prototype, 'showDeploymentUrl').mockImplementation(() => {});
      showSuggestionMock = jest.spyOn(BaseClass.prototype, 'showSuggestion').mockImplementation(() => {});
    });

    afterEach(() => {
      getEnvironmentMock.mockRestore();
      handleExistingProjectMock.mockRestore();
      handleNewProjectMock.mockRestore();
      prepareLaunchConfigMock.mockRestore();
      showLogsMock.mockRestore();
      showDeploymentUrlMock.mockRestore();
      showSuggestionMock.mockRestore();
    });

    it('should exit with code 1 when deployment status is FAILED for existing project', async () => {
      const fileUploadInstance = new FileUpload({
        config: {
          isExistingProject: true,
          currentDeploymentStatus: DeploymentStatus.FAILED,
        },
        log: logMock,
        exit: exitMock,
      } as any);

      try {
        await fileUploadInstance.run();
      } catch (error: any) {
        expect(error.message).toBe('1');
      }

      expect(getEnvironmentMock).toHaveBeenCalled();
      expect(handleExistingProjectMock).toHaveBeenCalled();
      expect(prepareLaunchConfigMock).toHaveBeenCalled();
      expect(showLogsMock).toHaveBeenCalled();
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(showDeploymentUrlMock).not.toHaveBeenCalled();
      expect(showSuggestionMock).not.toHaveBeenCalled();
    });

    it('should exit with code 1 when deployment status is FAILED for new project', async () => {
      const fileUploadInstance = new FileUpload({
        config: {
          isExistingProject: false,
          currentDeploymentStatus: DeploymentStatus.FAILED,
        },
        log: logMock,
        exit: exitMock,
      } as any);

      try {
        await fileUploadInstance.run();
      } catch (error: any) {
        expect(error.message).toBe('1');
      }

      expect(handleNewProjectMock).toHaveBeenCalled();
      expect(prepareLaunchConfigMock).toHaveBeenCalled();
      expect(showLogsMock).toHaveBeenCalled();
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(showDeploymentUrlMock).not.toHaveBeenCalled();
      expect(showSuggestionMock).not.toHaveBeenCalled();
    });

    it('should exit with code 1 when deployment status is CANCELLED for new project', async () => {
      const fileUploadInstance = new FileUpload({
        config: {
          isExistingProject: false,
          currentDeploymentStatus: DeploymentStatus.CANCELLED,
        },
        log: logMock,
        exit: exitMock,
      } as any);

      try {
        await fileUploadInstance.run();
      } catch (error: any) {
        expect(error.message).toBe('1');
      }

      expect(handleNewProjectMock).toHaveBeenCalled();
      expect(prepareLaunchConfigMock).toHaveBeenCalled();
      expect(showLogsMock).toHaveBeenCalled();
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(showDeploymentUrlMock).not.toHaveBeenCalled();
      expect(showSuggestionMock).not.toHaveBeenCalled();
    });

    it('should continue normally when deployment status is not FAILED', async () => {
      const fileUploadInstance = new FileUpload({
        config: {
          isExistingProject: true,
          currentDeploymentStatus: DeploymentStatus.LIVE,
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.run();

      expect(getEnvironmentMock).toHaveBeenCalled();
      expect(handleExistingProjectMock).toHaveBeenCalled();
      expect(prepareLaunchConfigMock).toHaveBeenCalled();
      expect(showLogsMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
      expect(showDeploymentUrlMock).toHaveBeenCalled();
      expect(showSuggestionMock).toHaveBeenCalled();
    });
  });

  describe('prepareAndUploadNewProjectFile', () => {
    let selectOrgMock: jest.SpyInstance;
    let createSignedUploadUrlMock: jest.SpyInstance;
    let archiveMock: jest.SpyInstance;
    let uploadFileMock: jest.SpyInstance;
    let detectFrameworkMock: jest.SpyInstance;
    let handleEnvImportFlowMock: jest.SpyInstance;

    beforeEach(() => {
      selectOrgMock = jest.spyOn(BaseClass.prototype, 'selectOrg').mockResolvedValue();
      createSignedUploadUrlMock = jest.spyOn(FileUpload.prototype, 'createSignedUploadUrl').mockResolvedValue({
        uploadUid: 'upload-123',
        uploadUrl: 'https://example.com/upload',
        fields: [],
        headers: [],
        method: 'PUT',
      });
      archiveMock = jest.spyOn(FileUpload.prototype, 'archive').mockResolvedValue({
        zipName: 'test.zip',
        zipPath: '/path/to/test.zip',
        projectName: 'test-project',
      });
      uploadFileMock = jest.spyOn(FileUpload.prototype, 'uploadFile').mockResolvedValue();
      detectFrameworkMock = jest.spyOn(BaseClass.prototype, 'detectFramework').mockResolvedValue();
      handleEnvImportFlowMock = jest.spyOn(BaseClass.prototype, 'handleEnvImportFlow').mockResolvedValue();
    });

    afterEach(() => {
      selectOrgMock.mockRestore();
      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      detectFrameworkMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it('should prompt for server command when framework supports it and serverCommand is not provided', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project'); // projectName
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default'); // environmentName
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build'); // buildCommand
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist'); // outputDirectory
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm start'); // serverCommand

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': undefined,
          },
          framework: 'OTHER',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      expect(cliux.inquire).toHaveBeenCalledWith({
        type: 'input',
        name: 'serverCommand',
        message: 'Server Command',
      });
      expect(fileUploadInstance.config.serverCommand).toBe('npm start');
    });

    it('should not prompt for server command when framework does not support it', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist'); 

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': undefined,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const serverCommandCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'serverCommand',
      );
      expect(serverCommandCalls.length).toBe(0);
    });

    it('should not prompt for server command when serverCommand is already provided in flags', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist'); 

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': 'npm run serve',
          },
          framework: 'OTHER',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const serverCommandCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'serverCommand',
      );
      expect(serverCommandCalls.length).toBe(0);
      expect(fileUploadInstance.config.flags['server-command']).toBe('npm run serve');
    });

    it('should not set serverCommand when user provides empty input', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce(''); 

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': undefined,
          },
          framework: 'OTHER',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      expect(cliux.inquire).toHaveBeenCalledWith({
        type: 'input',
        name: 'serverCommand',
        message: 'Server Command',
      });
      expect(fileUploadInstance.config.serverCommand).toBeUndefined();
    });

    it('should not prompt for server command when framework is not set', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build'); 
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist'); 

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': undefined,
          },
          framework: undefined,
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const serverCommandCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'serverCommand',
      );
      expect(serverCommandCalls.length).toBe(0);
    });

    it('should prompt Enable Streaming Responses after server command when response-mode omitted for OTHER preset',
      async () => {
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm start');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('streaming');

        const createSignedUploadUrlMock = jest
          .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
          .mockResolvedValue({ uploadUid: 'test-upload-uid' });
        const archiveMock = jest
          .spyOn(FileUpload.prototype as any, 'archive')
          .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
        const uploadFileMock = jest
          .spyOn(FileUpload.prototype as any, 'uploadFile')
          .mockResolvedValue(undefined);

        const fileUploadInstance = new FileUpload({
          config: {
            flags: {
              'server-command': undefined,
              'response-mode': undefined,
            },
            framework: 'OTHER',
            supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
            outputDirectories: { OTHER: './dist' },
          },
          log: logMock,
          exit: exitMock,
        } as any);

        await fileUploadInstance.prepareAndUploadNewProjectFile();

        expect(cliux.inquire).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'search-list',
            name: 'responseMode',
            message: 'Response mode',
            choices: [
              { name: 'Buffered', value: 'buffered' },
              { name: 'Streaming', value: 'streaming' },
            ],
          }),
        );
        expect(fileUploadInstance.config.isStreamingEnabled).toBe(true);

        createSignedUploadUrlMock.mockRestore();
        archiveMock.mockRestore();
        uploadFileMock.mockRestore();
      });

    it('should not prompt Enable Streaming Response when response-mode flag is streaming', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': 'npm start',
            'response-mode': 'streaming',
          },
          framework: 'OTHER',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const enableStreamingCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'responseMode',
      );
      expect(enableStreamingCalls.length).toBe(0);
      expect(fileUploadInstance.config.isStreamingEnabled).toBe(true);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
    });

    it('should not prompt Enable Streaming Response when response-mode flag is buffered', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./dist');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'server-command': 'npm start',
            'response-mode': 'buffered',
          },
          framework: 'OTHER',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { OTHER: './dist' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const enableStreamingCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'responseMode',
      );
      expect(enableStreamingCalls.length).toBe(0);
      expect(fileUploadInstance.config.isStreamingEnabled).toBe(false);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
    });

    it('should prompt Enable Streaming Responses for Gatsby when flag is not provided', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('streaming');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': undefined,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const serverCommandCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'serverCommand',
      );
      expect(serverCommandCalls.length).toBe(0);
      expect(cliux.inquire).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'search-list',
          name: 'responseMode',
          message: 'Response mode',
          choices: [
            { name: 'Buffered', value: 'buffered' },
            { name: 'Streaming', value: 'streaming' },
          ],
        }),
      );
      expect(fileUploadInstance.config.isStreamingEnabled).toBe(true);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it('should apply response-mode flag for Gatsby without prompt', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': 'buffered',
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const enableStreamingCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'responseMode',
      );
      expect(enableStreamingCalls.length).toBe(0);
      expect(fileUploadInstance.config.isStreamingEnabled).toBe(false);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it.each([
      ['streaming', true],
      ['buffered', false],
    ])('should map Response Mode selection "%s" to isStreamingEnabled %s', async (input, expected) => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce(input);

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': undefined,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      expect(fileUploadInstance.config.isStreamingEnabled).toBe(expected);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it('Response Mode prompt should offer buffered and streaming choices', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('streaming');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': undefined,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const responseModeCall = (cliux.inquire as jest.Mock).mock.calls.find(
        (call) => call[0]?.name === 'responseMode',
      );

      expect(responseModeCall[0].type).toBe('search-list');
      expect(responseModeCall[0].choices).toEqual([
        { name: 'Buffered', value: 'buffered' },
        { name: 'Streaming', value: 'streaming' },
      ]);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it.each([
      ['a "yes" answer maps to enabled', true, true],
      ['a "no" answer maps to disabled', false, false],
    ])(
      'should prompt Enable Contentstack Authentication (default enabled) when disable-cs-auth is not provided — %s',
      async (_label, answer, expected) => {
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');
        (cliux.inquire as jest.Mock).mockResolvedValueOnce(answer);

        const createSignedUploadUrlMock = jest
          .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
          .mockResolvedValue({ uploadUid: 'test-upload-uid' });
        const archiveMock = jest
          .spyOn(FileUpload.prototype as any, 'archive')
          .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
        const uploadFileMock = jest
          .spyOn(FileUpload.prototype as any, 'uploadFile')
          .mockResolvedValue(undefined);

        const fileUploadInstance = new FileUpload({
          config: {
            flags: {
              'response-mode': 'buffered',
            },
            framework: 'GATSBY',
            supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
            outputDirectories: { GATSBY: './public' },
          },
          log: logMock,
          exit: exitMock,
        } as any);

        const handleEnvImportFlowMock = jest
          .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
          .mockResolvedValue(undefined);

        await fileUploadInstance.prepareAndUploadNewProjectFile();

        expect(cliux.inquire).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'confirm',
            name: 'contentstackAuth',
            default: true,
          }),
        );
        expect(fileUploadInstance.config.isContentstackAuthenticationEnabled).toBe(expected);

        createSignedUploadUrlMock.mockRestore();
        archiveMock.mockRestore();
        uploadFileMock.mockRestore();
        handleEnvImportFlowMock.mockRestore();
      },
    );


    it('should disable Contentstack Authentication without prompt when --disable-cs-auth is passed', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': 'buffered',
            'disable-cs-auth': true,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const contentstackAuthCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'contentstackAuth',
      );
      expect(contentstackAuthCalls.length).toBe(0);
      expect(fileUploadInstance.config.isContentstackAuthenticationEnabled).toBe(false);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });

    it('should enable Contentstack Authentication without prompt when --enable-cs-auth is passed', async () => {
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('test-project');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('npm run build');
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('./public');

      const createSignedUploadUrlMock = jest
        .spyOn(FileUpload.prototype as any, 'createSignedUploadUrl')
        .mockResolvedValue({ uploadUid: 'test-upload-uid' });
      const archiveMock = jest
        .spyOn(FileUpload.prototype as any, 'archive')
        .mockResolvedValue({ zipName: 'test.zip', zipPath: '/path/to/test.zip', projectName: 'test-project' });
      const uploadFileMock = jest
        .spyOn(FileUpload.prototype as any, 'uploadFile')
        .mockResolvedValue(undefined);

      const fileUploadInstance = new FileUpload({
        config: {
          flags: {
            'response-mode': 'buffered',
            'enable-cs-auth': true,
          },
          framework: 'GATSBY',
          supportedFrameworksForServerCommands: ['ANGULAR', 'OTHER', 'REMIX', 'NUXT'],
          outputDirectories: { GATSBY: './public' },
        },
        log: logMock,
        exit: exitMock,
      } as any);

      const handleEnvImportFlowMock = jest
        .spyOn(fileUploadInstance, 'handleEnvImportFlow' as any)
        .mockResolvedValue(undefined);

      await fileUploadInstance.prepareAndUploadNewProjectFile();

      const contentstackAuthCalls = (cliux.inquire as jest.Mock).mock.calls.filter(
        (call) => call[0]?.name === 'contentstackAuth',
      );
      expect(contentstackAuthCalls.length).toBe(0);
      expect(fileUploadInstance.config.isContentstackAuthenticationEnabled).toBe(true);

      createSignedUploadUrlMock.mockRestore();
      archiveMock.mockRestore();
      uploadFileMock.mockRestore();
      handleEnvImportFlowMock.mockRestore();
    });
  });

  describe('archive', () => {
    const createInstance = () =>
      new FileUpload({
        config: {
          projectBasePath: '/tmp/launch-project',
          fileUploadConfig: { exclude: [] },
        },
        log: logMock,
        exit: exitMock,
      } as any);

    beforeEach(() => {
      // the suite-wide afterEach calls jest.resetAllMocks(), which strips the
      // constructor implementation registered in the jest.mock factory above.
      (AdmZip as unknown as jest.Mock).mockImplementation(() => ({
        addLocalFile: jest.fn(),
        writeZipPromise: writeZipPromiseMock,
      }));
    });

    it('should log the failure once and exit when zipping rejects', async () => {
      writeZipPromiseMock.mockRejectedValue(new Error('disk full'));
      const fileUploadInstance = createInstance();

      await expect(fileUploadInstance.archive()).rejects.toThrow('1');

      expect(logMock).toHaveBeenCalledTimes(1);
      expect(logMock).toHaveBeenCalledWith('Zipping project process failed! Please try again.');
      expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should return the zip details and not exit when zipping resolves', async () => {
      writeZipPromiseMock.mockResolvedValue(undefined);
      const fileUploadInstance = createInstance();

      const result = await fileUploadInstance.archive();

      expect(result.projectName).toBe('launch-project');
      expect(result.zipName).toMatch(/^\d+_launch-project\.zip$/);
      expect(exitMock).not.toHaveBeenCalled();
      expect(logMock).not.toHaveBeenCalled();
    });

    let projectDir: string;
    let zipMock: { addLocalFile: jest.Mock; writeZipPromise: jest.Mock };

    const writeProjectFiles = (files: Record<string, string>) => {
      for (const [relativePath, contents] of Object.entries(files)) {
        const target = join(projectDir, relativePath);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, contents, 'utf8');
      }
    };

    const createProjectInstance = () =>
      new FileUpload({
        config: {
          projectBasePath: projectDir,
          fileUploadConfig: config.fileUploadConfig,
        },
        log: logMock,
        exit: exitMock,
      } as any);

    const addedFileNames = () => zipMock.addLocalFile.mock.calls.map(([path]) => path.slice(projectDir.length + 1));
    const addedZipFolders = () => zipMock.addLocalFile.mock.calls.map(([, zipFolder]) => zipFolder);
    const leftOutSummary = () => logMock.mock.calls.find(([message]) => String(message).includes('left out'))?.[0];
    const listedPackages = (summary: string) => summary.split('\n').filter((line) => line.startsWith('  pkg-'));
    const printedText = () =>
      JSON.stringify([
        ...logMock.mock.calls,
        ...(cliux.print as jest.Mock).mock.calls,
        ...(cliux.loader as jest.Mock).mock.calls,
      ]);

    const useProjectOnDisk = () => {
      projectDir = mkdtempSync(join(tmpdir(), 'launch-cli-archive-'));
      zipMock = {
        addLocalFile: jest.fn(),
        writeZipPromise: jest.fn().mockResolvedValue(undefined),
      };
      (AdmZip as unknown as jest.Mock).mockImplementation(() => zipMock);
    };

    afterEach(() => {
      if (projectDir) {
        rmSync(projectDir, { recursive: true, force: true });
        projectDir = '';
      }
    });

    it('should add only the kept files, each under its own folder inside the zip', async () => {
      useProjectOnDisk();
      writeProjectFiles({
        'package.json': '{}',
        'launch.json': '{}',
        '.env.production': 'A=1',
        'old.zip': 'zip',
        'logs/server.log': 'log',
        'node_modules/pkg/index.js': 'js',
        'src/index.ts': 'ts',
        'src/logs/a.log': 'log',
        'src/node_modules/a.js': 'js',
        'src/.env': 'A=1',
        'functions/api/hello.js': 'js',
      });
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();

      expect(addedFileNames()).toEqual([
        'functions/api/hello.js',
        'launch.json',
        'package.json',
        'src/index.ts',
        'src/logs/a.log',
      ]);
      expect(addedZipFolders()).toEqual(['functions/api', '', '', 'src', 'src/logs']);
    });

    it('should not add a link that points outside the project and should report it', async () => {
      useProjectOnDisk();
      const outsideDir = mkdtempSync(join(tmpdir(), 'launch-cli-outside-'));
      writeFileSync(join(outsideDir, 'credentials'), 'outside', 'utf8');
      writeProjectFiles({ 'package.json': '{}', 'shared/theme.css': 'css' });
      symlinkSync(join(outsideDir, 'credentials'), join(projectDir, 'credentials'));
      symlinkSync(outsideDir, join(projectDir, 'shared/home'));
      symlinkSync(join(projectDir, 'shared'), join(projectDir, 'shared/self'));
      symlinkSync(join(projectDir, 'shared/theme.css'), join(projectDir, 'theme.css'));
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();
      rmSync(outsideDir, { recursive: true, force: true });

      expect(addedFileNames()).toEqual(['package.json', 'shared/theme.css', 'theme.css']);
      expect(logMock.mock.calls).toEqual([
        ['Skipping 2 symbolic link(s) that point outside the project folder: credentials, shared/home', 'info'],
        ['Skipping 1 symbolic link(s) that point to a folder containing them: shared/self', 'info'],
      ]);
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should print the count and topmost left-out paths and keep returning the zip details', async () => {
      useProjectOnDisk();
      writeProjectFiles({
        'node_modules/pkg/index.js': 'js',
        '.env': 'A=1',
        'apps/web/.env': 'A=1',
        'apps/web/index.ts': 'ts',
        'package.json': '{}',
      });
      const fileUploadInstance = createProjectInstance();

      const result = await fileUploadInstance.archive();

      const summaries = logMock.mock.calls.filter(([message]) => String(message).includes('left out'));
      expect(summaries).toHaveLength(1);
      const summary = leftOutSummary() as string;
      expect(summary).toContain('3 paths were left out of the upload');
      expect(summary).toContain('  .env');
      expect(summary).toContain('  apps/web/.env');
      expect(summary).toContain('  node_modules');
      expect(summary).not.toContain('node_modules/pkg');
      expect(summary).not.toContain('more');
      expect(exitMock).not.toHaveBeenCalled();
      expect(result.projectName).toBe(projectDir.split('/').pop());
      expect(result.zipName).toMatch(/^\d+_launch-cli-archive-.+\.zip$/);
    });

    it('should list the first 20 sorted left-out paths and summarize the rest', async () => {
      useProjectOnDisk();
      const files: Record<string, string> = { 'package.json': '{}' };
      for (let index = 1; index <= 23; index++) {
        files[`pkg-${String(index).padStart(2, '0')}/node_modules/a.js`] = 'js';
      }
      writeProjectFiles(files);
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();

      const summary = leftOutSummary() as string;
      const listed = listedPackages(summary);
      expect(summary).toContain('23 paths were left out of the upload');
      expect(listed).toHaveLength(20);
      expect(listed[0]).toBe('  pkg-01/node_modules');
      expect(listed[19]).toBe('  pkg-20/node_modules');
      expect(summary).toContain('  and 3 more');
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should not add an "and more" line when exactly 20 paths are left out', async () => {
      useProjectOnDisk();
      const files: Record<string, string> = { 'package.json': '{}' };
      for (let index = 1; index <= 20; index++) {
        files[`pkg-${String(index).padStart(2, '0')}/node_modules/a.js`] = 'js';
      }
      writeProjectFiles(files);
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();

      const summary = leftOutSummary() as string;
      expect(summary).toContain('20 paths were left out of the upload');
      expect(listedPackages(summary)).toHaveLength(20);
      expect(summary).not.toContain('more');
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should print nothing about left-out paths when nothing is left out', async () => {
      useProjectOnDisk();
      writeProjectFiles({ 'package.json': '{}', 'src/index.ts': 'ts' });
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();

      expect(logMock).not.toHaveBeenCalled();
      expect(addedFileNames()).toEqual(['package.json', 'src/index.ts']);
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should warn once about a literal token in .npmrc without printing it and still add the file', async () => {
      useProjectOnDisk();
      const token = randomUUID();
      writeProjectFiles({
        'package.json': '{}',
        '.npmrc': `//registry.npmjs.org/:_authToken=${token}\n`,
      });
      const fileUploadInstance = createProjectInstance();

      await fileUploadInstance.archive();

      const warnings = logMock.mock.calls.filter(([, level]) => level === 'warn');
      expect(warnings).toHaveLength(1);
      expect(warnings[0][0]).toContain('.npmrc');
      expect(warnings[0][0]).toContain('Launch environment variable');
      expect(printedText()).not.toContain(token);
      expect(addedFileNames()).toContain('.npmrc');
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should not throw or warn when token files are dangling symlinks or symlinks to folders', async () => {
      useProjectOnDisk();
      writeProjectFiles({ 'package.json': '{}', 'target-folder/readme.txt': 'text', 'apps/web/index.ts': 'ts' });
      symlinkSync(join(projectDir, 'missing-target'), join(projectDir, 'apps/web/.npmrc'));
      symlinkSync(join(projectDir, 'target-folder'), join(projectDir, '.yarnrc.yml'));
      const fileUploadInstance = createProjectInstance();

      const result = await fileUploadInstance.archive();

      expect(logMock.mock.calls).toEqual([['Skipping 1 broken symbolic link(s): apps/web/.npmrc', 'info']]);
      expect(addedFileNames()).toEqual(['.yarnrc.yml/readme.txt', 'apps/web/index.ts', 'package.json', 'target-folder/readme.txt']);
      expect(exitMock).not.toHaveBeenCalled();
      expect(result.projectName).toBe(projectDir.split('/').pop());
    });
  });
});

