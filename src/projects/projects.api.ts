import { scanPages } from '../core/paging';
import { UsageError } from '../core/errors';
import { isRecord } from '../core/values';
import { assertPage, hasUid, malformed, unwrap } from '../transport/envelope';
import type { ErrorMessages } from '../transport/errors';
import type { RestApiClient, RestRequest } from '../transport/rest-client';
import type { DetectedFramework } from '../environments/types';
import { providerScopeQuery } from '../git/git.provider';
import { asRedactedFailure } from '../environments/environment.errors';
import { PROJECT_CREATE_WITH_SECRETS_MESSAGES, PROJECT_ERROR_MESSAGES } from './project.errors';
import type {
  CreateProjectInput,
  IdentifiedProject,
  Project,
  ProjectResponse,
  ProjectUpdate,
  ProjectsPage,
} from './types';

export * from './types';

export const PROJECT_SCAN_PAGE_SIZE = 100;

export interface ListProjectsParams {
  org: string;
  limit?: number;
  skip?: number;
}

export interface PageProjectsParams {
  org: string;
  pageSize?: number;
}

export interface GetProjectParams {
  org: string;
  project: string;
}

export interface DeleteProjectParams {
  org: string;
  project: string;
}

export interface CreateProjectParams {
  org: string;
  input: CreateProjectInput;
}

export interface GitFrameworkParams {
  org: string;
  provider: string;
  repoName: string;
  branchName: string;
  namespace?: string;
  projectUid?: string;
}

export interface FileFrameworkParams {
  org: string;
  uploadUid: string;
}

export interface UpdateProjectParams {
  org: string;
  project: string;
  update: ProjectUpdate;
}

function suppliedFields(update: ProjectUpdate): ProjectUpdate {
  const body: ProjectUpdate = {};

  for (const [field, value] of Object.entries(update) as [keyof ProjectUpdate, string | undefined][]) {
    if (value !== undefined) {
      body[field] = value;
    }
  }

  return body;
}

export class ProjectScanLimitError extends UsageError {
  constructor() {
    super(
      'This organization has too many projects to search by name. Pass --project with the project UID instead.',
    );
    this.name = 'ProjectScanLimitError';
  }
}

export class ProjectsApi {
  constructor(private readonly client: RestApiClient) {}

  private request<T>(req: RestRequest, messages: ErrorMessages = PROJECT_ERROR_MESSAGES): Promise<T> {
    return this.client.request<T>(req, messages);
  }

  async list(params: ListProjectsParams): Promise<ProjectsPage> {
    const response = await this.request<ProjectsPage>({
      method: 'GET',
      path: '/projects',
      orgUid: params.org,
      query: { limit: params.limit, skip: params.skip },
    });

    assertPage(response, 'projects', 'project list');

    return response;
  }

  pages(params: PageProjectsParams): AsyncGenerator<ProjectsPage> {
    return scanPages(
      (window) => this.list({ org: params.org, ...window }),
      (page) => page.projects,
      params.pageSize ?? PROJECT_SCAN_PAGE_SIZE,
      () => new ProjectScanLimitError(),
    );
  }

  async get(params: GetProjectParams): Promise<Project> {
    const response = await this.request<ProjectResponse>({
      method: 'GET',
      path: `/projects/${params.project}`,
      orgUid: params.org,
      projectUid: params.project,
    });

    return unwrap<Project>(response, 'project', 'project response');
  }

  async update(params: UpdateProjectParams): Promise<Project> {
    const response = await this.request<ProjectResponse>({
      method: 'PUT',
      path: `/projects/${params.project}`,
      orgUid: params.org,
      projectUid: params.project,
      body: suppliedFields(params.update),
    });

    return unwrap<Project>(response, 'project', 'project response');
  }

  async create(params: CreateProjectParams): Promise<IdentifiedProject> {
    const secrets = params.input.environment?.secrets ?? [];
    const messages = secrets.length > 0 ? PROJECT_CREATE_WITH_SECRETS_MESSAGES : PROJECT_ERROR_MESSAGES;
    const response = await this.request<ProjectResponse>(
      {
        method: 'POST',
        path: '/projects',
        orgUid: params.org,
        body: params.input,
      },
      messages,
    ).catch((error: unknown) => {
      throw secrets.length > 0 ? asRedactedFailure(error, secrets, messages) : error;
    });
    const project = unwrap<Project>(response, 'project', 'project response');

    if (!hasUid(project)) {
      throw malformed('Unexpected response: a project response without a project uid.');
    }

    return project;
  }

  gitFramework(params: GitFrameworkParams): Promise<DetectedFramework> {
    return this.framework({
      method: 'GET',
      path: '/projects/framework',
      orgUid: params.org,
      query: {
        provider: params.provider,
        repoName: params.repoName,
        branchName: params.branchName,
        ...providerScopeQuery(params),
      },
    });
  }

  fileFramework(params: FileFrameworkParams): Promise<DetectedFramework> {
    return this.framework({
      method: 'GET',
      path: '/projects/file-framework',
      orgUid: params.org,
      query: { uploadUid: params.uploadUid },
    });
  }

  private async framework(req: RestRequest): Promise<DetectedFramework> {
    const response = await this.request<DetectedFramework>(req);

    if (!isRecord(response)) {
      throw malformed('Unexpected response: a framework response that was not an object.');
    }

    return response;
  }

  async delete(params: DeleteProjectParams): Promise<void> {
    await this.request<unknown>({
      method: 'DELETE',
      path: `/projects/${params.project}`,
      orgUid: params.org,
      projectUid: params.project,
    });
  }
}
