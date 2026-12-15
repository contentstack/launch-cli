import { baseClassAdapter as cliUtilitiesJestMock } from '../test/mocks/cli-utilities';
import BaseClass from './base-class';
import { cliux as ux, ContentstackClient } from '@contentstack/cli-utilities';
import config from '../config';
import { FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE } from '../util/deployment-errors';
import { openUrl } from '../util/open-url';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);
jest.mock('../util/open-url', () => ({ openUrl: jest.fn(async () => undefined) }));

describe('BaseClass', () => {
  let baseClass: BaseClass;
  let logMock: jest.Mock;
  let exitMock: jest.Mock;
  let managementSdkMock: jest.Mocked<ContentstackClient>;

  beforeEach(() => {
    logMock = jest.fn();
    exitMock = jest.fn();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('handleEnvImportFlow', () => {
    beforeEach(() => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: config.variablePreparationTypeOptions,
      } as any);
    });

    it('should handle string variableType by converting to array - Import variables from a stack', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: 'Import variables from a stack',
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle string variableType by converting to array - Manually add custom variables to the list', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: 'Manually add custom variables to the list',
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle string variableType by converting to array - Import variables from the .env.local file', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: 'Import variables from the .env.local file',
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle string variableType by converting to array - Skip adding environment variables', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: 'Skip adding environment variables',
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      await baseClass.handleEnvImportFlow();

      expect(baseClass.envVariables).toEqual([]);
      expect(logMock).toHaveBeenCalledWith('Skipped adding environment variables.', 'info');
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should fail if string to array conversion is removed', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: 'Skip adding environment variables',
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      await baseClass.handleEnvImportFlow();

      expect(exitMock).not.toHaveBeenCalled();
      expect(logMock).not.toHaveBeenCalledWith(
        'The \'Skip adding environment variables\' option cannot be combined with other environment variable options. Please choose either \'Skip adding environment variables\' or one or more of the other available options.',
        'error',
      );
    });

    it('should handle two options: Import from stack and Manually add variables', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: ['Import variables from a stack', 'Manually add custom variables to the list'],
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle two options: Import from stack and Import from .env.local', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: ['Import variables from a stack', 'Import variables from the .env.local file'],
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle two options: Manually add and Import from .env.local', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: ['Manually add custom variables to the list', 'Import variables from the .env.local file'],
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should handle all three options: Import from stack, Manually add, and Import from .env.local', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: [
            'Import variables from a stack',
            'Manually add custom variables to the list',
            'Import variables from the .env.local file',
          ],
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should fail when Skip is combined with other options', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          variableType: ['Skip adding environment variables', 'Import variables from a stack'],
          variablePreparationTypeOptions: config.variablePreparationTypeOptions,
        },
      } as any);

      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce(undefined);

      await baseClass.handleEnvImportFlow();

      expect(logMock).toHaveBeenCalledWith(
        'The \'Skip adding environment variables\' option cannot be combined with other environment variable options. Please choose either \'Skip adding environment variables\' or one or more of the other available options.',
        'error',
      );
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(importEnvFromStackMock).toHaveBeenCalled();
    });

    it('should exit if no options are selected', async () => {
      (ux.inquire as jest.Mock).mockResolvedValueOnce([]);

      await baseClass.handleEnvImportFlow();

      expect(logMock).toHaveBeenCalledWith(
        'Please select at least one option by pressing <space>, then press <enter> to proceed.',
        'error',
      );
      expect(exitMock).toHaveBeenCalledWith(1);
    });

    it('should exit if "Skip adding environment variables" is selected with other options', async () => {
      const exitMockWithThrow = jest.fn().mockImplementation(() => {
        throw new Error('Exit called');
      });
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMockWithThrow,
        config: config.variablePreparationTypeOptions,
      } as any);
      
      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      (ux.inquire as jest.Mock).mockResolvedValueOnce([
        'Skip adding environment variables',
        'Import variables from a stack',
      ]);

      await expect(baseClass.handleEnvImportFlow()).rejects.toThrow('Exit called');

      expect(logMock).toHaveBeenCalledWith(
        'The \'Skip adding environment variables\' option cannot be combined with other environment variable options. Please choose either \'Skip adding environment variables\' or one or more of the other available options.',
        'error',
      );

      expect(exitMockWithThrow).toHaveBeenCalledWith(1);
      expect(importEnvFromStackMock).not.toHaveBeenCalled();
    });

    it('should call importEnvFromStack if "Import variables from a stack" is selected', async () => {
      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();

      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Import variables from a stack']);

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
    });

    it('should call promptForEnvValues if "Manually add custom variables to the list" is selected', async () => {
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();

      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Manually add custom variables to the list']);

      await baseClass.handleEnvImportFlow();

      expect(promptForEnvValuesMock).toHaveBeenCalled();
    });

    it('should call importVariableFromLocalConfig if "Import variables from the .env.local file" is selected', async () => {
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();

      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Import variables from the .env.local file']);

      await baseClass.handleEnvImportFlow();

      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
    });

    it('should set envVariables to an empty array if "Skip adding environment variables" is selected', async () => {
      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Skip adding environment variables']);

      await baseClass.handleEnvImportFlow();

      expect(baseClass.envVariables).toEqual([]);
      expect(logMock).toHaveBeenCalledWith('Skipped adding environment variables.', 'info');
    });

    it('should call importEnvFromStack and promptForEnvValues if "Import variables from a stack" and "Manually add custom variables to the list" both are selected.', async () => {
      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();

      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Import variables from a stack', 'Manually add custom variables to the list']);

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalledWith(1);
    });

    it('should call importVariableFromLocalConfig and importEnvFromStack if "Import variables from a stack" and "Import variables from the .env.local file" is selected', async () => {
      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();
      (ux.inquire as jest.Mock).mockResolvedValueOnce([
        'Import variables from a stack',
        'Import variables from the .env.local file',
      ]);

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalledWith(1);
    });

    it('should call promptForEnvValues and importVariableFromLocalConfig if "Manually add custom variables to the list" and "Import variables from the .env.local file" is selected', async () => {
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();
      (ux.inquire as jest.Mock).mockResolvedValueOnce([
        'Manually add custom variables to the list',
        'Import variables from the .env.local file',
      ]);

      await baseClass.handleEnvImportFlow();

      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalledWith(1);
    });

    it('should call importEnvFromStack, promptForEnvValues and importVariableFromLocalConfig if all three options selected', async () => {
      const importEnvFromStackMock = jest.spyOn(baseClass, 'importEnvFromStack').mockResolvedValueOnce();
      const promptForEnvValuesMock = jest.spyOn(baseClass, 'promptForEnvValues').mockResolvedValueOnce();
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockResolvedValueOnce();
      (ux.inquire as jest.Mock).mockResolvedValueOnce([
        'Import variables from a stack',
        'Manually add custom variables to the list',
        'Import variables from the .env.local file',
      ]);

      await baseClass.handleEnvImportFlow();

      expect(importEnvFromStackMock).toHaveBeenCalled();
      expect(promptForEnvValuesMock).toHaveBeenCalled();
      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(exitMock).not.toHaveBeenCalledWith(1);
    });

    it('should call printAllVariables if envVariables has values', async () => {
      const expectedEnv = [{ key: 'API_KEY', value: '12345' }];
      const importVariableFromLocalConfigMock = jest
        .spyOn(baseClass, 'importVariableFromLocalConfig')
        .mockImplementationOnce(() => {
          baseClass.envVariables = expectedEnv;
          return Promise.resolve();
        });

      const printAllVariablesMock = jest.spyOn(baseClass, 'printAllVariables').mockImplementation();

      (ux.inquire as jest.Mock).mockResolvedValueOnce(['Import variables from the .env.local file']);

      await baseClass.handleEnvImportFlow();

      expect(importVariableFromLocalConfigMock).toHaveBeenCalled();
      expect(printAllVariablesMock).toHaveBeenCalled();
      expect(baseClass.envVariables).toEqual(expectedEnv);
    });
  });

  describe('importVariableFromLocalConfig', () => {
    jest.mock('dotenv', () => ({
      config: jest.fn().mockReturnValueOnce({ parsed: null }),
    }));

    beforeEach(() => {
      baseClass = new BaseClass({
        config: {
          projectBasePath: './baseClass',
        },
        log: logMock,
        exit: exitMock,
      } as any);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('should log an error and exit if no .env.local file is found', async () => {
      jest.mock('dotenv', () => ({
        config: jest.fn().mockReturnValueOnce({ parsed: {} }),
      }));

      await baseClass.importVariableFromLocalConfig();

      expect(logMock).toHaveBeenCalledWith('No .env.local file found.', 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
    });
  });

  describe('selectStack', () => {
    beforeEach(() => {
      managementSdkMock = {
        stack: jest.fn().mockReturnThis(),
        query: jest.fn().mockReturnThis(),
        find: jest.fn(),
      } as unknown as jest.Mocked<ContentstackClient>;

      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        managementSdk: managementSdkMock,
        config: {
          currentConfig: { organizationUid: 'org_uid' },
        },
      } as any);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('should exit with error if no stacks are found', async () => {
      (managementSdkMock as any).find.mockResolvedValueOnce({ items: [] });
      exitMock.mockImplementation(() => {
        throw new Error('exit');
      });

      await expect(baseClass.selectStack()).rejects.toThrow('exit');

      expect(logMock).toHaveBeenCalledWith(
        'No stacks were found in your organization, or you do not have access to any. Please create a stack in the organization to proceed in the organization.',
        'error',
      );
      expect(exitMock).toHaveBeenCalledWith(1);
    });
  });

  describe('selectDeliveryToken', () => {
    beforeEach(() => {
      managementSdkMock = {
        stack: jest.fn().mockReturnThis(),
        deliveryToken: jest.fn().mockReturnThis(),
        query: jest.fn().mockReturnThis(),
        find: jest.fn(),
      } as unknown as jest.Mocked<ContentstackClient>;

      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        managementSdk: managementSdkMock,
        config: {
          selectedStack: { api_key: 'test_api_key' },
        },
      } as any);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('should log an error and exit if no delivery tokens are found', async () => {
      (managementSdkMock as any).find.mockResolvedValueOnce({ items: [] });
      exitMock.mockImplementation(() => {
        throw new Error('exit');
      });

      await expect(baseClass.selectDeliveryToken()).rejects.toThrow('exit');

      expect(logMock).toHaveBeenCalledWith(
        'No delivery tokens were found in the selected stack. Please create a delivery token in the stack to continue.',
        'error',
      );
      expect(exitMock).toHaveBeenCalledWith(1);
    });
  });

  describe('handleEnvVariables', () => {
    beforeEach(() => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {},
      } as any);
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('should parse environment variables from config string with various value formats including URLs', async () => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          envVariables: 'APP_ENV:prod, API_URL:https://api.example.com/v1, DB_URL:postgresql://localhost:5432/dbname',
        },
      } as any);

      await baseClass.promptForEnvValues();

      expect(baseClass.envVariables).toEqual([
        { key: 'APP_ENV', value: 'prod' },
        { key: 'API_URL', value: 'https://api.example.com/v1' },
        { key: 'DB_URL', value: 'postgresql://localhost:5432/dbname' },
      ]);
    });
  });

  describe('createNewDeployment', () => {
    let mutateMock: jest.Mock;

    beforeEach(() => {
      mutateMock = jest.fn();
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        apolloClient: { mutate: mutateMock } as any,
        config: {
          currentConfig: { deployments: [] },
        },
      } as any);
    });

    it('should log success and append deployment when mutate succeeds', async () => {
      const deployment = { uid: 'dep-1', status: 'PENDING' };
      mutateMock.mockResolvedValueOnce({ data: { deployment } });

      await baseClass.createNewDeployment(false, 'env-uid-1');

      expect(mutateMock).toHaveBeenCalled();
      expect(logMock).toHaveBeenCalledWith('Deployment process started.!', 'info');
      expect(baseClass.config.currentConfig.deployments).toEqual([deployment]);
      expect(exitMock).not.toHaveBeenCalled();
    });

    it('should log file size limit message and exit when mutate fails with deployment file size error', async () => {
      const apolloError = {
        graphQLErrors: [
          {
            extensions: {
              exception: {
                messages: ['launch.DEPLOYMENT.INVALID_FILE_SIZE'],
              },
            },
          },
        ],
      };
      mutateMock.mockRejectedValueOnce(apolloError);

      await baseClass.createNewDeployment(true, 'env-uid-2', 'upload-uid-1');

      expect(logMock).toHaveBeenCalledWith('Deployment process failed.!', 'error');
      expect(logMock).toHaveBeenCalledWith(apolloError, 'debug');
      expect(logMock).toHaveBeenCalledWith(FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE, 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(logMock).not.toHaveBeenCalledWith(apolloError, 'error');
    });

    it('should log raw error and exit when mutate fails with a non file size error', async () => {
      const otherError = new Error('GraphQL failure');
      mutateMock.mockRejectedValueOnce(otherError);

      await baseClass.createNewDeployment(false, 'env-uid-3');

      expect(logMock).toHaveBeenCalledWith('Deployment process failed.!', 'error');
      expect(logMock).toHaveBeenCalledWith(otherError, 'error');
      expect(logMock).not.toHaveBeenCalledWith(FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE, 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
    });
  });

  describe('handleNewProjectCreationError', () => {
    beforeEach(() => {
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        config: {
          projectCreationRetryMaxCount: 3,
        },
      } as any);
    });

    it('should log file size limit message and exit when error is launch.DEPLOYMENT.INVALID_FILE_SIZE', async () => {
      const apolloError = {
        graphQLErrors: [
          {
            extensions: {
              exception: {
                messages: ['launch.DEPLOYMENT.INVALID_FILE_SIZE'],
              },
            },
          },
        ],
      };

      await baseClass.handleNewProjectCreationError(apolloError);

      expect(logMock).toHaveBeenCalledWith('New project creation failed!', 'error');
      expect(logMock).toHaveBeenCalledWith(apolloError, 'debug');
      expect(logMock).toHaveBeenCalledWith(FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE, 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(logMock).not.toHaveBeenCalledWith(apolloError, 'error');
    });

    it('should log file size limit message and exit when error is launch.DEPLOYMENT.FILE_UPLOAD_FAILED in errorObject', async () => {
      const apolloError = {
        graphQLErrors: [
          {
            extensions: {
              exception: {
                errorObject: {
                  uploadUid: [{ code: 'launch.DEPLOYMENT.FILE_UPLOAD_FAILED' }],
                },
              },
            },
          },
        ],
      };

      await baseClass.handleNewProjectCreationError(apolloError);

      expect(logMock).toHaveBeenCalledWith('New project creation failed!', 'error');
      expect(logMock).toHaveBeenCalledWith(apolloError, 'debug');
      expect(logMock).toHaveBeenCalledWith(FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE, 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(logMock).not.toHaveBeenCalledWith(apolloError, 'error');
    });

    it('should log raw error and exit when error is not a known handled case', async () => {
      const apolloError = {
        graphQLErrors: [
          {
            extensions: {
              exception: {
                messages: ['launch.PROJECTS.UPLOADED_FILE_NOT_FOUND_ERROR'],
              },
            },
          },
        ],
      };

      await baseClass.handleNewProjectCreationError(apolloError);

      expect(logMock).toHaveBeenCalledWith('New project creation failed!', 'error');
      expect(logMock).toHaveBeenCalledWith(apolloError, 'error');
      expect(logMock).not.toHaveBeenCalledWith(FILE_UPLOAD_SIZE_LIMIT_USER_MESSAGE, 'error');
      expect(exitMock).toHaveBeenCalledWith(1);
    });
  });

  describe('detectFramework', () => {
    it('should scope the framework query to the selected GitHub connection namespace', async () => {
      const apolloClient = {
        query: jest.fn().mockResolvedValueOnce({ data: { framework: { framework: 'GATSBY' } } }),
      } as any;
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        apolloClient,
        config: {
          provider: 'GitHub',
          listOfFrameWorks: [],
          repository: { fullName: 'test-user/eleventy-sample', defaultBranch: 'main' },
          userConnection: { provider: 'GitHub', namespace: 'org-account' },
        },
      } as any);
      (ux.inquire as jest.Mock).mockResolvedValueOnce('GATSBY');

      await baseClass.detectFramework();

      expect(apolloClient.query).toHaveBeenCalledWith({
        query: expect.anything(),
        variables: {
          query: {
            provider: 'GitHub',
            repoName: 'test-user/eleventy-sample',
            branchName: 'main',
            namespace: 'org-account',
          },
        },
      });
    });
  });

  describe('showDeploymentUrl', () => {
    const buildWithDeployments = (deployments: Record<string, any>[]) =>
      new BaseClass({ log: logMock, exit: exitMock, config: { currentConfig: { deployments } } } as any);
    const printedOutput = () => (ux.print as jest.Mock).mock.calls.map(([message]) => message).join('\n');

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should print and open the https URL of the latest deployment given as a bare host', () => {
      baseClass = buildWithDeployments([
        { deploymentUrl: 'older-site.contentstackapps.com' },
        { deploymentUrl: 'my-site.contentstackapps.com' },
      ]);

      baseClass.showDeploymentUrl();
      jest.runAllTimers();

      expect(printedOutput()).toContain('https://my-site.contentstackapps.com');
      expect(openUrl).toHaveBeenCalledWith('https://my-site.contentstackapps.com');
    });

    it.each([['https-handler://my-site.contentstackapps.com'], ['file:///etc/hosts'], [undefined]])(
      'should print nothing and open nothing when the deployment URL is not a web address: %p',
      (deploymentUrl) => {
        baseClass = buildWithDeployments([{ uid: 'deployment-uid', deploymentUrl }]);

        expect(() => baseClass.showDeploymentUrl()).not.toThrow();
        jest.runAllTimers();

        expect(ux.print).not.toHaveBeenCalled();
        expect(openUrl).not.toHaveBeenCalled();
      },
    );
  });

  describe('selectBranch', () => {
    it('should scope the branches query to the selected GitHub connection namespace', async () => {
      const apolloClient = {
        query: jest.fn().mockResolvedValueOnce({
          data: { branches: { edges: [], pageData: { page: 1 }, pageInfo: { hasNextPage: false } } },
        }),
      } as any;
      baseClass = new BaseClass({
        log: logMock,
        exit: exitMock,
        apolloClient,
        config: {
          provider: 'GitHub',
          flags: {},
          repository: { fullName: 'test-user/eleventy-sample' },
          userConnection: { provider: 'GitHub', namespace: 'org-account' },
        },
      } as any);
      (ux.inquire as jest.Mock).mockResolvedValueOnce('main');

      await baseClass.selectBranch();

      expect(apolloClient.query).toHaveBeenCalledWith({
        query: expect.anything(),
        variables: {
          page: 1,
          first: 100,
          query: { provider: 'GitHub', repoName: 'test-user/eleventy-sample', namespace: 'org-account' },
        },
      });
    });
  });
});
