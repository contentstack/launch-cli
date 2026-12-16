import { MAX_PAGES } from '../core/constants';
import { DEPLOYMENT_WAIT_TIMEOUT_MS } from '../deployments/deployment.watcher';
import { UNSUCCESSFUL_ENDINGS, clockOf, deploymentLogLine, statusWord } from '../deployments/deployment.presenter';
import type { Deployment } from '../deployments/types';
import { styled } from '../core/style';
import { isRecord } from '../core/values';
import { SERVER_LOG_RETENTION_HOURS } from './log-window';
import { SERVER_LOGS_PAGE_CAP, type ServerLog } from './types';

const RETENTION_HOURS = SERVER_LOG_RETENTION_HOURS;

const MS_PER_MINUTE = 60_000;

interface DeploymentScopeLabels {
  org: string;
  project: string;
  environment: string;
}

function deploymentLogsHint(scope: DeploymentScopeLabels, deploymentUid: string): string {
  const flags = `--org ${scope.org} --project ${scope.project} --env ${scope.environment}`;

  return `csdx launch:logs:get ${flags} --deployment ${deploymentUid}`;
}

export interface ServerLogsResume extends DeploymentScopeLabels {
  deployment: string;
  startTime: number;
  endTime: number;
  search?: string;
  cursor: string;
}

function shellQuoted(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isoOf(time: number): string {
  return new Date(time).toISOString();
}

function timestampOf(value: ServerLog['timestamp']): string | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? isoOf(value) : undefined;
  }

  return typeof value === 'string' ? value : undefined;
}

export function serverLogLine(log: ServerLog, outputIsTTY: boolean, columns?: number): string {
  const entry: ServerLog = isRecord(log) ? log : {};
  const message = typeof entry.message === 'string' ? entry.message : undefined;

  return deploymentLogLine({ message, timestamp: timestampOf(entry.timestamp) }, outputIsTTY, columns);
}

export function noDeploymentLogsLine(deployment: string, outputIsTTY: boolean): string {
  return styled(`No deployment logs found for deployment ${deployment}.`, 'yellow', outputIsTTY);
}

export function noServerLogsLine(startTime: number, endTime: number, outputIsTTY: boolean, search?: string): string {
  const found = search === undefined ? 'found' : `matched "${search}"`;

  return styled(`No server logs ${found} between ${isoOf(startTime)} and ${isoOf(endTime)}.`, 'yellow', outputIsTTY);
}

export function serverLogsCapLine(outputIsTTY: boolean): string {
  return styled(
    `Showing the newest ${SERVER_LOGS_PAGE_CAP} server log lines in this window. ` +
      'Narrow --since/--until to see earlier ones.',
    'yellow',
    outputIsTTY,
  );
}

export function serverLogsPageCapLine(outputIsTTY: boolean): string {
  return styled(`Stopped after ${MAX_PAGES} pages of server logs; more remain in this window.`, 'yellow', outputIsTTY);
}

export function serverLogsResumeLine(resume: ServerLogsResume): string {
  const window = `--type server --since ${isoOf(resume.startTime)} --until ${isoOf(resume.endTime)}`;
  const search = resume.search === undefined ? '' : ` --search ${shellQuoted(resume.search)}`;

  return (
    `To resume, run:\n  ${deploymentLogsHint(resume, resume.deployment)} ${window}` +
    `${search} --cursor ${shellQuoted(resume.cursor)}`
  );
}

export function serverLogsExpiredLine(outputIsTTY: boolean, search?: string): string {
  const matching = search === undefined ? '' : ` matching "${search}"`;
  const line =
    `This window is older than ${RETENTION_HOURS} hours and has no server logs${matching}; ` +
    `showing the last ${RETENTION_HOURS} hours instead.`;

  return styled(line, 'yellow', outputIsTTY);
}

export function serverLogsRetentionLine(clampedFrom: number, outputIsTTY: boolean): string {
  const line = `Server logs are kept for ${RETENTION_HOURS} hours. Showing logs from ${isoOf(clampedFrom)}.`;

  return styled(line, 'yellow', outputIsTTY);
}

export function stoppedFollowingLine(outputIsTTY: boolean): string {
  return styled('Ctrl-C pressed. Log session ended.', 'yellow', outputIsTTY);
}

export function liveSessionLine(endsAt: number, outputIsTTY: boolean): string {
  return styled(`Live session ends at ${clockOf(endsAt)}. Press Ctrl-C to stop.`, 'dim', outputIsTTY);
}

export function liveSessionEndedLine(): string {
  return 'The live session reached its time limit. Run the command again to keep following.';
}

export function noLiveLinesLine(outputIsTTY: boolean): string {
  return styled('No live server logs arrived during this session.', 'yellow', outputIsTTY);
}

export function liveStreamLostMessage(attempts: number): string {
  return (
    `Lost the connection to the live server logs after ${attempts} attempts. ` +
    'Check your network connection and run the command again.'
  );
}

export function deploymentEndedUnsuccessfully(status: string): boolean {
  return Object.prototype.hasOwnProperty.call(UNSUCCESSFUL_ENDINGS, status);
}

export function deploymentStatusLine(deployment: Deployment, status: string): string {
  const number = typeof deployment.deploymentNumber === 'number' ? ` #${deployment.deploymentNumber}` : '';

  return `Deployment${number} ${UNSUCCESSFUL_ENDINGS[status] ?? `is ${statusWord(status)}`}.`;
}

export function logsWaitTimedOutMessage(status: string, scope: DeploymentScopeLabels, deployment: string): string {
  const minutes = DEPLOYMENT_WAIT_TIMEOUT_MS / MS_PER_MINUTE;

  return (
    `Timed out after ${minutes} minutes; the deployment is still ${statusWord(status)}.\n` +
    `To keep following it, run:\n  ${deploymentLogsHint(scope, deployment)}`
  );
}
