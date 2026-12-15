import AdmZip from 'adm-zip';
import map from 'lodash/map';
import omit from 'lodash/omit';
import find from 'lodash/find';
import FormData from 'form-data';
import filter from 'lodash/filter';
import isEmpty from 'lodash/isEmpty';
import { basename, resolve } from 'path';
import { cliux, configHandler, HttpClient } from '@contentstack/cli-utilities';
import { createReadStream, existsSync, PathLike, statSync, readFileSync } from 'fs';

import { print } from '../util';
import BaseClass from './base-class';
import { getFileList } from '../util/fs';
import { findExcludedPaths, findLiteralTokenFiles, isExcludedFromUpload } from '../util/upload-exclusions';
import { createSignedUploadUrlMutation, importProjectMutation } from '../graphql';
import { SignedUploadUrlData, FileUploadMethod, DeploymentStatus } from '../types/launch';
import config from '../config';

const MAX_LISTED_LEFT_OUT_PATHS = 20;

export default class FileUpload extends BaseClass {
  /**
   * @method run
   *
   * @return {*}  {Promise<void>}
   * @memberof FileUpload
   */
  async run(): Promise<void> {
    if (this.config.isExistingProject) {
      const environment = await this.getEnvironment();
      await this.handleExistingProject(environment.uid);
    } else {
      await this.handleNewProject();
    }

    this.prepareLaunchConfig();
    await this.showLogs();
    if (
      this.config.currentDeploymentStatus === DeploymentStatus.FAILED ||
      this.config.currentDeploymentStatus === DeploymentStatus.CANCELLED
    ) {
      this.exit(1);
    }
    this.showDeploymentUrl();
    this.showSuggestion();
  }

  private async handleExistingProject(environment: string): Promise<void> {
    await this.initApolloClient();

    let redeployLatest = this.config['redeploy-latest'];
    let redeployLastUpload = this.config['redeploy-last-upload'];

    if (!redeployLatest && !redeployLastUpload) {
      await this.confirmRedeployment();
      const latestRedeploymentConfirmed = await this.confirmLatestRedeployment();
      redeployLatest = latestRedeploymentConfirmed;
      redeployLastUpload = !latestRedeploymentConfirmed;
    }

    if (redeployLastUpload && redeployLatest) {
      this.log('redeploy-last-upload and redeploy-latest flags are not supported together.', 'error');
      this.exit(1);
    }

    let uploadUid;
    if (redeployLatest) {
      const signedUploadUrlData = await this.createSignedUploadUrl();
      uploadUid = signedUploadUrlData.uploadUid;
      const { zipName, zipPath } = await this.archive();
      await this.uploadFile(zipName, zipPath, signedUploadUrlData);
    }

    await this.createNewDeployment(true, environment, uploadUid);
  }

  private async confirmRedeployment(): Promise<void> {
    const redeploy = await cliux.inquire({
      type: 'confirm',
      name: 'deployLatestCommit',
      message: 'Do you want to redeploy this existing Launch project?',
    });
    if (!redeploy) {
      this.log('Project redeployment aborted.', 'info');
      this.exit(1);
    }
  }

  private async confirmLatestRedeployment(): Promise<boolean | void> {
    const choices = [
      ...map(config.supportedFileUploadMethods, (fileUploadMethod) => ({
        value: fileUploadMethod,
        name: `Redeploy with ${fileUploadMethod}`,
      }))
    ];

    const selectedFileUploadMethod: FileUploadMethod = await cliux.inquire({
      choices: choices,
      type: 'search-list',
      name: 'fileUploadMethod',
      message: 'Choose a redeploy method to proceed',
    });
    if (selectedFileUploadMethod === FileUploadMethod.LastFileUpload) {
      return false;
    }
    return true;
  }

  private async handleNewProject(): Promise<void> {
    const uploadUid = await this.prepareAndUploadNewProjectFile();
    await this.createNewProject(uploadUid);
  }

  /**
   * @method createNewProject - Create new launch project
   *
   * @return {*}  {Promise<void>}
   * @memberof FileUpload
   */
  async createNewProject(uploadUid: string): Promise<void> {
    const {
      framework,
      projectName,
      buildCommand,
      outputDirectory,
      environmentName,
      serverCommand,
      isStreamingEnabled,
      isContentstackAuthenticationEnabled,
    } = this.config;
    await this.apolloClient
      .mutate({
        mutation: importProjectMutation,
        variables: {
          project: {
            projectType: 'FILEUPLOAD',
            name: projectName,
            fileUpload: { uploadUid },
            environment: {
              frameworkPreset: framework,
              outputDirectory: outputDirectory,
              name: environmentName || 'Default',
              environmentVariables: map(this.envVariables, ({ key, value }) => ({ key, value })),
              buildCommand: buildCommand === undefined || buildCommand === null ? 'npm run build' : buildCommand,
              ...(serverCommand && serverCommand.trim() !== '' ? { serverCommand } : {}),
              isStreamingEnabled: isStreamingEnabled ?? false,
              isContentstackAuthenticationEnabled: isContentstackAuthenticationEnabled ?? true,
            },
          },
          skipGitData: true,
        },
      })
      .then(({ data: { project } }) => {
        this.log('New project created successfully', 'info');
        const [firstEnvironment] = project.environments;
        this.config.currentConfig = project;
        this.config.currentConfig.deployments = map(firstEnvironment.deployments.edges, 'node');
        this.config.currentConfig.environments[0] = omit(this.config.currentConfig.environments[0], ['deployments']);
      })
      .catch(async (error) => {
        const canRetry = await this.handleNewProjectCreationError(error);

        if (canRetry) {
          return this.createNewProject(uploadUid);
        }
      });
  }

  /**
   * @method prepareForNewProjectCreation - prepare necessary data for new project creation
   *
   * @return {*}  {Promise<void>}
   * @memberof FileUpload
   */
  async prepareAndUploadNewProjectFile(): Promise<string> {
    const {
      name,
      framework,
      environment,
      'build-command': buildCommand,
      'out-dir': outputDirectory,
      'variable-type': variableType,
      'env-variables': envVariables,
      'server-command': serverCommand,
      'response-mode': responseMode,
      'enable-cs-auth': enableCsAuth,
      'disable-cs-auth': disableCsAuth,
      alias,
    } = this.config.flags;
    const { token, apiKey } = configHandler.get(`tokens.${alias}`) ?? {};
    this.config.selectedStack = apiKey;
    this.config.deliveryToken = token;
    // this.fileValidation();
    await this.selectOrg();
    const signedUploadUrlData = await this.createSignedUploadUrl();
    const { zipName, zipPath, projectName } = await this.archive();
    await this.uploadFile(zipName, zipPath, signedUploadUrlData);
    this.config.projectName =
      name ||
      (await cliux.inquire({
        type: 'input',
        name: 'projectName',
        message: 'Project Name',
        default: projectName,
        validate: this.inquireRequireValidation,
      }));
    this.config.environmentName =
      environment ||
      (await cliux.inquire({
        type: 'input',
        default: 'Default',
        name: 'environmentName',
        message: 'Environment Name',
        validate: this.inquireRequireValidation,
      }));
    if (framework) {
      this.config.framework = ((
        find(this.config.listOfFrameWorks, {
          name: framework,
        }) as Record<string, any>
      ).value || '') as string;
      print([
        { message: '?', color: 'green' },
        { message: 'Framework Preset', bold: true },
        { message: this.config.framework, color: 'cyan' },
      ]);
    } else {
      await this.detectFramework();
    }
    this.config.buildCommand =
      buildCommand ||
      (await cliux.inquire({
        type: 'input',
        name: 'buildCommand',
        message: 'Build Command',
        default: this.config.framework === 'OTHER' ? null : 'npm run build',
      }));
    this.config.outputDirectory =
      outputDirectory ||
      (await cliux.inquire({
        type: 'input',
        name: 'outputDirectory',
        message: 'Output Directory',
        default: (this.config.outputDirectories as Record<string, string>)[this.config?.framework || 'OTHER'],
      }));
    if (this.config.framework && this.config.supportedFrameworksForServerCommands.includes(this.config.framework)) {
      if (!serverCommand) {
        const serverCommandInput = await cliux.inquire({
          type: 'input',
          name: 'serverCommand',
          message: 'Server Command',
        });
        if (serverCommandInput) {
          this.config.serverCommand = serverCommandInput;
        }
      } else {
        this.config.serverCommand = serverCommand;
      }
    }
    if (!responseMode) {
      const selectedResponseMode = (await cliux.inquire({
        type: 'search-list',
        name: 'responseMode',
        message: 'Response mode',
        choices: [
          { name: 'Buffered', value: 'buffered' },
          { name: 'Streaming', value: 'streaming' },
        ],
      })) as string;
      this.config.isStreamingEnabled = selectedResponseMode === 'streaming';
    } else {
      this.config.isStreamingEnabled = responseMode === 'streaming';
    }
    if (enableCsAuth) {
      this.config.isContentstackAuthenticationEnabled = true;
    } else if (disableCsAuth) {
      this.config.isContentstackAuthenticationEnabled = false;
    } else {
      this.config.isContentstackAuthenticationEnabled = (await cliux.inquire({
        type: 'confirm',
        name: 'contentstackAuth',
        message:
          // eslint-disable-next-line max-len
          'Enable Contentstack Authentication? Restricts access to this environment to members of your Contentstack organization.',
        default: true,
      })) as boolean;
    }
    this.config.variableType = variableType as unknown as string;
    this.config.envVariables = envVariables;
    await this.handleEnvImportFlow();
    return signedUploadUrlData.uploadUid;
  }

  /**
   * @method fileValidation - validate the working directory
   *
   * @memberof FileUpload
   */
  fileValidation() {
    const basePath = this.config.projectBasePath;
    const packageJsonPath = resolve(basePath, 'package.json');

    if (!existsSync(packageJsonPath)) {
      this.log('Package.json file not found.', 'info');
      this.exit(1);
    }
  }

  /**
   * @method archive - Archive the files and directory to be uploaded for launch project
   *
   * @return {*}
   * @memberof FileUpload
   */
  async archive() {
    cliux.loader('Preparing zip file');
    const projectName = basename(this.config.projectBasePath);
    const zipName = `${Date.now()}_${projectName}.zip`;
    const zipPath = resolve(this.config.projectBasePath, zipName);
    const zip = new AdmZip();
    const rules = this.config.fileUploadConfig;
    const leftOutPaths = findExcludedPaths(this.config.projectBasePath, rules);
    const literalTokenFiles = findLiteralTokenFiles(this.config.projectBasePath, rules);
    const zipEntries = filter(
      await getFileList(this.config.projectBasePath, true, true),
      (entry) => !isExcludedFromUpload(entry, rules),
    );

    for (const entry of zipEntries) {
      const entryPath = `${this.config.projectBasePath}/${entry}`;
      const state = statSync(entryPath);

      switch (true) {
      case state.isDirectory(): // NOTE folder
        zip.addLocalFolder(entryPath, entry, (zipPath: string) => !isExcludedFromUpload(zipPath, rules));
        break;
      case state.isFile(): // NOTE check is file
        zip.addLocalFile(entryPath);
        break;
      }
    }

    try {
      await zip.writeZipPromise(zipPath);
    } catch {
      this.log('Zipping project process failed! Please try again.');
      this.exit(1);
    }

    cliux.loader();
    this.reportLeftOutPaths(leftOutPaths);
    this.warnAboutLiteralTokens(literalTokenFiles);
    return { zipName, zipPath, projectName };
  }

  private reportLeftOutPaths(leftOut: string[]): void {
    if (leftOut.length === 0) {
      return;
    }

    const shown = leftOut.slice(0, MAX_LISTED_LEFT_OUT_PATHS);
    const remaining = leftOut.length - shown.length;
    const noun = leftOut.length === 1 ? 'path was' : 'paths were';
    const lines = [`${leftOut.length} ${noun} left out of the upload:`, ...map(shown, (path) => `  ${path}`)];

    if (remaining > 0) {
      lines.push(`  and ${remaining} more`);
    }

    this.log(lines.join('\n'), 'info');
  }

  private warnAboutLiteralTokens(tokenFiles: string[]): void {
    for (const tokenFile of tokenFiles) {
      this.log(
        `${tokenFile} contains a literal auth token and is included in the upload. ` +
          'Move the token to a Launch environment variable and reference it from the file instead.',
        'warn',
      );
    }
  }

  /**
   * @method createSignedUploadUrl - create pre signed url for file upload
   *
   * @return {*}  {Promise<SignedUploadUrlData>}
   * @memberof FileUpload
   */
  async createSignedUploadUrl(): Promise<SignedUploadUrlData> {
    try {
      const result = await this.apolloClient.mutate({ mutation: createSignedUploadUrlMutation });
      const signedUploadUrlData = result.data.signedUploadUrl;
      this.config.uploadUid = signedUploadUrlData.uploadUid;
      return signedUploadUrlData;
    } catch (error) {
      this.log('Something went wrong. Please try again.', 'warn');
      if (error instanceof Error) {
        this.log(error.message, 'error');
      }
      this.exit(1);
      return {} as SignedUploadUrlData;
    }
  }

  /**
   * @method uploadFile - Upload file in to s3 bucket
   *
   * @param {string} fileName
   * @param {PathLike} filePath
   * @return {*}  {Promise<void>}
   * @memberof FileUpload
   */
  async uploadFile(fileName: string, filePath: PathLike, signedUploadUrlData: SignedUploadUrlData): Promise<void> {
    const { uploadUrl, fields, headers, method } = signedUploadUrlData;
    const formData = new FormData();

    if (!isEmpty(fields)) {
      for (const { formFieldKey, formFieldValue } of fields) {
        formData.append(formFieldKey, formFieldValue);
      }

      formData.append('file', createReadStream(filePath), fileName);
      await this.submitFormData(formData, uploadUrl);
    } else if (method === 'PUT') {
      await this.uploadWithHttpClient(filePath, uploadUrl, headers);
    }
  }

  private async submitFormData(formData: FormData, uploadUrl: string): Promise<void> {
    cliux.loader('Starting file upload...');
    try {
      await new Promise<void>((resolve, reject) => {
        formData.submit(uploadUrl, (error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });

      cliux.loader();
    } catch (error) {
      cliux.loader('File upload failed!');
      this.log('File upload failed. Please try again.', 'error');
      if (error instanceof Error) {
        this.log(error.message, 'error');
      }
      this.exit(1);
    }
  }

  private async uploadWithHttpClient(
    filePath: PathLike,
    uploadUrl: string,
    headers: { key: string; value: string }[],
  ): Promise<void> {
    cliux.loader('Starting file upload...');
    const httpClient = new HttpClient();
    const file = readFileSync(filePath);

    // Convert headers array to a headers object
    const headerObject = headers?.reduce((acc, { key, value }) => {
      acc[key] = value;
      return acc;
    }, {} as Record<string, string>);

    try {
      httpClient.headers({ 'Content-Type': 'application/zip' });
      if (headerObject !== undefined) httpClient.headers(headerObject);
      const response = (await httpClient.put(uploadUrl, file)) as any;
      const { status } = response;

      if (status >= 200 && status < 300) {
        cliux.loader();
      } else {
        cliux.loader('File upload failed!');
        this.log('File upload failed. Please try again.', 'error');
        this.log(`Error: ${status}, ${response?.statusText}`, 'error');
        this.exit(1);
      }
    } catch (error) {
      cliux.loader('File upload failed!');
      this.log('File upload failed. Please try again.', 'error');
      if (error instanceof Error) {
        this.log(`Error: ${error.message}`, 'error');
      }
      this.exit(1);
    }
  }
}
