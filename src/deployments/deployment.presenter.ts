import { stripVTControlCharacters } from 'node:util';

import type { TableColumn } from '../core/render';
import { UID_WIDTH } from '../core/render';
import { styled } from '../core/style';
import { webUrlOf } from '../core/url';
import { isAbsent, withoutControlCharacters } from '../core/values';
import { DEPLOYMENT_WAIT_TIMEOUT_MS } from './deployment.status';
import type { DeploymentScope } from './deployments.api';
import type { Deployment, DeploymentLog } from './types';

const GUTTER = '  ';
const CLOCK_WIDTH = 8;
const CONTINUATION = ' '.repeat(CLOCK_WIDTH + GUTTER.length);
const NARROWEST_WRAP = 24;
const MS_PER_MINUTE = 60_000;

/* eslint-disable no-control-regex */
const OSC_SEQUENCE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)/g;
const NON_SGR_CSI = /[\u001b\u009b]\[[0-?]*[ -/]*[@-ln-~]/g;
const LONE_ESCAPE = /\u001b[^[\]]/g;
const OVERWRITING_CONTROL = /[\u0007\u0008\u000b\u000c]|\r(?!\n)/g;
const COLOUR_SEQUENCE = /[\u001b\u009b]\[[0-9;:]*m/g;
/* eslint-enable no-control-regex */

export function deploymentUrlOf(deployment: Deployment): string | undefined {
  return webUrlOf(deployment.deploymentUrl);
}

export function deploymentLiveLine(outputIsTTY: boolean): string {
  return styled('\u2714 Deployment is live.', 'green', outputIsTTY);
}

export function deploymentUrlLine(url: string, outputIsTTY: boolean): string {
  return `${styled('Deployment URL:', 'bold', outputIsTTY)} ${styled(url, 'cyan', outputIsTTY)}`;
}

export function colouredLogMessage(message: string): string {
  return message
    .replace(OSC_SEQUENCE, '')
    .replace(NON_SGR_CSI, '')
    .replace(LONE_ESCAPE, '')
    .replace(OVERWRITING_CONTROL, '');
}

function printableUnits(message: string): string[] {
  const units: string[] = [];
  let plainFrom = 0;

  COLOUR_SEQUENCE.lastIndex = 0;

  for (let found = COLOUR_SEQUENCE.exec(message); found !== null; found = COLOUR_SEQUENCE.exec(message)) {
    units.push(...message.slice(plainFrom, found.index), found[0]);
    plainFrom = found.index + found[0].length;
  }

  units.push(...message.slice(plainFrom));

  return units;
}

export function wrapLogMessage(message: string, width: number): string[] {
  const rows: string[] = [];
  let row = '';
  let printed = 0;
  let breakAfter = -1;
  let breakPrinted = 0;

  for (const unit of printableUnits(message)) {
    const colour = unit.length > 1;

    if (!colour && printed === width) {
      const carried = breakAfter === -1 ? '' : row.slice(breakAfter);
      rows.push(breakAfter === -1 ? row : row.slice(0, breakAfter).trimEnd());
      row = carried;
      printed = breakAfter === -1 ? 0 : printed - breakPrinted;
      breakAfter = -1;
    }

    if (!colour && unit === ' ' && printed === 0 && rows.length > 0) {
      continue;
    }

    row += unit;

    if (!colour) {
      printed += 1;

      if (unit === ' ') {
        breakAfter = row.length;
        breakPrinted = printed;
      }
    }
  }

  rows.push(row);

  return rows;
}

export function clockOf(time: number): string {
  const at = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

function stampOf(time: number): string {
  return `${new Date(time).toISOString().slice(0, 23).replace('T', ' ')}:`;
}

export function deploymentLogLine(log: DeploymentLog, outputIsTTY: boolean, columns?: number): string {
  const time = Date.parse(log.timestamp ?? '');
  const raw = log.message ?? '';
  const message = outputIsTTY ? colouredLogMessage(raw) : stripVTControlCharacters(raw);

  if (Number.isNaN(time)) {
    return message;
  }

  if (!outputIsTTY) {
    return message === '' ? stampOf(time) : `${stampOf(time)}${GUTTER}${message}`;
  }

  const stamp = styled(clockOf(time), 'dim', outputIsTTY);

  if (message === '') {
    return stamp;
  }

  const width = (columns ?? 0) - CONTINUATION.length;

  if (width < NARROWEST_WRAP) {
    return `${stamp}${GUTTER}${message}`;
  }

  return wrapLogMessage(message, width)
    .map((row, index) => (index === 0 ? `${stamp}${GUTTER}${row}` : `${CONTINUATION}${row}`))
    .join('\n');
}

export interface FirstDeploymentFailure {
  created?: string;
  createdBrief?: string;
  plural?: boolean;
  org: string;
  project: string;
  status: string;
  environmentUid?: string;
  environmentName?: string;
  deploymentUid?: string;
  reason?: string;
  timedOut?: boolean;
}

export const UNSUCCESSFUL_ENDINGS: Record<string, string> = {
  FAILED: 'failed',
  CANCELLED: 'was canceled',
  SKIPPED: 'was skipped',
};

export function statusWord(status: string): string {
  return status.toLowerCase();
}

function escapedForDoubleQuotes(value: string): string {
  return value.replace(/[\\"$`]/g, '\\$&');
}

function environmentFlagOf(failure: FirstDeploymentFailure): string {
  if (failure.environmentUid !== undefined) {
    return ` --env ${failure.environmentUid}`;
  }

  return failure.environmentName === undefined ? '' : ` --env "${escapedForDoubleQuotes(failure.environmentName)}"`;
}

function createdSentence(failure: FirstDeploymentFailure, created = failure.created): string {
  if (created === undefined) {
    return '';
  }

  return ` ${created} ${failure.plural === true ? 'were' : 'was'} created.`;
}

export function firstDeploymentFailureMessage(failure: FirstDeploymentFailure): string {
  const scope = `--org ${failure.org} --project ${failure.project}`;
  const environment = environmentFlagOf(failure);
  const deployment = failure.deploymentUid === undefined ? '' : ` --deployment ${failure.deploymentUid}`;
  const subject = failure.deploymentUid === undefined ? 'The deployment' : `Deployment "${failure.deploymentUid}"`;
  const created = createdSentence(failure);

  if (failure.deploymentUid === undefined && failure.reason === undefined && failure.timedOut !== true) {
    return (
      `No deployment was found to follow.${created}\n` +
      `To check, run:\n  csdx launch:deployments:list ${scope}${environment}`
    );
  }

  if (failure.timedOut === true) {
    return (
      `${subject} is still ${statusWord(failure.status)} after ${DEPLOYMENT_WAIT_TIMEOUT_MS / MS_PER_MINUTE} minutes.` +
      `${createdSentence(failure, failure.createdBrief ?? failure.created)}\n` +
      `To check its status, run:\n  csdx launch:deployments:get ${scope}${environment}${deployment}`
    );
  }

  if (failure.reason !== undefined) {
    return (
      `${subject} could not be followed to completion: ${failure.reason}${created}\n` +
      `To check its status, run:\n  csdx launch:deployments:get ${scope}${environment}${deployment}`
    );
  }

  const outcome = UNSUCCESSFUL_ENDINGS[failure.status] ?? `ended with status ${statusWord(failure.status)}`;

  return (
    `${subject} ${outcome}.${createdSentence(failure, failure.createdBrief ?? failure.created)}\n` +
    `To see the cause, run:\n  csdx launch:logs:get ${scope}${environment}${deployment}`
  );
}

export function rollbackStartedLine(uid: string): string {
  return `Rollback to deployment "${uid}" started.`;
}

export interface DeploymentFollowUp {
  org: string;
  project: string;
  environment: string;
  deployment: string;
}

function checkDeploymentCommand(followUp: DeploymentFollowUp): string {
  return (
    `csdx launch:deployments:get --org ${followUp.org} --project ${followUp.project} ` +
    `--env ${followUp.environment} --deployment ${followUp.deployment}`
  );
}

export function rollbackInterruptedMessage(followUp: DeploymentFollowUp): string {
  return (
    `Stopped waiting. The rollback to deployment "${followUp.deployment}" was not canceled ` +
    'and continues on Launch.\n' +
    `To check its status, run:\n  ${checkDeploymentCommand(followUp)}`
  );
}

export function rollbackUnconfirmedMessage(
  followUp: DeploymentFollowUp,
  result: { status: string; reason?: string },
): string {
  const check = `To check whether the rollback completed, run:\n  ${checkDeploymentCommand(followUp)}`;

  if (result.reason !== undefined) {
    return `The rollback to deployment "${followUp.deployment}" could not be confirmed: ${result.reason}\n${check}`;
  }

  const minutes = DEPLOYMENT_WAIT_TIMEOUT_MS / MS_PER_MINUTE;

  const still = `is still ${statusWord(result.status)} after ${minutes} minutes.`;

  return `Deployment "${followUp.deployment}" ${still}\n${check}`;
}

export function cancelRequestedLine(uid: string): string {
  return `Cancel requested for deployment "${uid}". Waiting for it to stop...`;
}

export function cancelInterruptedMessage(followUp: DeploymentFollowUp): string {
  return (
    `Stopped waiting. The cancel request for deployment "${followUp.deployment}" was sent ` +
    'and continues on Launch.\n' +
    `To check its status, run:\n  ${checkDeploymentCommand(followUp)}`
  );
}

export function cancelUnconfirmedMessage(
  followUp: DeploymentFollowUp,
  result: { status: string; reason?: string },
): string {
  const check = `To check its status, run:\n  ${checkDeploymentCommand(followUp)}`;

  if (result.reason !== undefined) {
    return `The cancel of deployment "${followUp.deployment}" could not be confirmed: ${result.reason}\n${check}`;
  }

  const minutes = DEPLOYMENT_WAIT_TIMEOUT_MS / MS_PER_MINUTE;

  const still = `is still ${statusWord(result.status)} after ${minutes} minutes.`;

  return `Deployment "${followUp.deployment}" ${still}\n${check}`;
}

export function cancelNotEffectiveMessage(uid: string, status: string): string {
  return `Deployment "${uid}" was not canceled: it finished first with status ${statusWord(status)}.`;
}

export function deploymentRollbackQuestion(uid: string): string {
  return `Are you sure you want to roll back this environment to deployment "${uid}"?`;
}

export function deploymentRollbackRequirement(uid: string): string {
  return `Rolling back this environment to deployment "${uid}" needs confirmation.`;
}

export function deploymentCancelQuestion(uid: string): string {
  return `Are you sure you want to cancel deployment "${uid}"?`;
}

export function deploymentCancelRequirement(uid: string): string {
  return `Canceling deployment "${uid}" needs confirmation.`;
}

export function rolledBackLine(uid: string, outputIsTTY: boolean): string {
  return styled(`\u2714 Environment rolled back to deployment "${uid}" successfully.`, 'green', outputIsTTY);
}

export function deploymentCancelledLine(uid: string, outputIsTTY: boolean): string {
  return styled(`\u2714 Deployment "${uid}" canceled successfully.`, 'green', outputIsTTY);
}

export function deploymentNotRolledBackLine(outputIsTTY: boolean): string {
  return styled('Environment not rolled back.', 'yellow', outputIsTTY);
}

export function deploymentNotCancelledLine(outputIsTTY: boolean): string {
  return styled('Deployment not canceled.', 'yellow', outputIsTTY);
}

export interface DeploymentDetailRow {
  field: string;
  value: string;
}

const SHORT_COMMIT_LENGTH = 7;

const SUBJECT_MAX_LENGTH = 72;

function singleLine(value: string): string {
  return withoutControlCharacters(value).trim();
}

function text(value: string | undefined | null): string {
  if (value === undefined || value === null || isAbsent(value)) {
    return '-';
  }

  const line = singleLine(value);

  return line === '' ? '-' : line;
}

function commitSubject(message: string | undefined | null): string {
  const subject = (message ?? '')
    .split(/\r\n|[\n\r]/)
    .map(singleLine)
    .find((line) => line !== '');

  if (subject === undefined) {
    return '-';
  }

  const units = [...subject];

  return units.length > SUBJECT_MAX_LENGTH ? `${units.slice(0, SUBJECT_MAX_LENGTH - 1).join('')}\u2026` : subject;
}

function shortCommit(value: string | undefined): string {
  const hash = text(value);

  return hash.length > SHORT_COMMIT_LENGTH ? hash.slice(0, SHORT_COMMIT_LENGTH) : hash;
}

export function deploymentColumns(showGit: boolean): TableColumn<Deployment>[] {
  const columns: TableColumn<Deployment>[] = [
    { header: 'DEPLOYMENT UID', value: (deployment) => text(deployment.uid), minWidth: UID_WIDTH },
    { header: 'STATUS', value: (deployment) => text(deployment.status) },
  ];

  if (showGit) {
    columns.push({ header: 'COMMIT', value: (deployment) => shortCommit(deployment.commitHash) });
  }

  columns.push({ header: 'UPDATED', value: (deployment) => text(deployment.updatedAt) });

  if (showGit) {
    columns.push({ header: 'BRANCH', value: (deployment) => text(deployment.gitBranch) });
  }

  return columns;
}

export const DEPLOYMENT_DETAIL_COLUMNS: TableColumn<DeploymentDetailRow>[] = [
  { header: 'FIELD', value: (row) => row.field, label: true },
  { header: 'VALUE', value: (row) => row.value, minWidth: UID_WIDTH },
];

export function deploymentVariablesSummary(deployment: Deployment, scope: DeploymentScope): string {
  const count = Array.isArray(deployment.environmentVariables) ? deployment.environmentVariables.length : 0;

  const flags = `--org ${scope.org} --project ${scope.project} --env ${scope.environment}`;

  return `${count} (list them with csdx launch:variables:list ${flags})`;
}

export function deploymentDetailRows(
  deployment: Deployment,
  showGit: boolean,
  scope: DeploymentScope,
): DeploymentDetailRow[] {
  const gitRows: DeploymentDetailRow[] = [
    { field: 'BRANCH', value: text(deployment.gitBranch) },
    { field: 'COMMIT', value: text(deployment.commitHash) },
    { field: 'COMMIT MESSAGE', value: commitSubject(deployment.commitMessage) },
  ];
  return [
    { field: 'DEPLOYMENT UID', value: text(deployment.uid) },
    { field: 'STATUS', value: text(deployment.status) },
    ...(showGit ? gitRows : []),
    { field: 'URL', value: text(deploymentUrlOf(deployment)) },
    { field: 'ENVIRONMENT VARIABLES', value: deploymentVariablesSummary(deployment, scope) },
    { field: 'CREATED AT', value: text(deployment.createdAt) },
    { field: 'UPDATED AT', value: text(deployment.updatedAt) },
  ];
}
