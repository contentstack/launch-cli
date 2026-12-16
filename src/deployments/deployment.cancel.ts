import type { InterruptSource } from '../core/interruptible-ux';
import { onInterrupt } from '../core/interruptible-ux';
import type { ServiceContext } from '../core/service-context';
import { asSentence, messageOf } from '../core/values';
import { DeploymentUnsuccessfulError, DeploymentWaitInterruptedError } from './deployment.errors';
import type { DeploymentScope as FollowedDeployment } from './deployment.follower';
import { DeploymentFollower } from './deployment.follower';
import {
  cancelInterruptedMessage,
  cancelNotEffectiveMessage,
  cancelRequestedLine,
  cancelUnconfirmedMessage,
} from './deployment.presenter';
import type { DeploymentOutcome, WatchTiming } from './deployment.watcher';
import type { DeploymentScope } from './deployments.api';

const CANCELLED_STATUS = 'CANCELLED';

export interface CancelRequest extends DeploymentScope {
  deployment: string;
}

export interface CancelFollowing {
  waitUntilEnded(scope: FollowedDeployment, stop?: AbortSignal): Promise<DeploymentOutcome>;
}

export interface DeploymentCancelDeps {
  signals?: InterruptSource;
  follower?: CancelFollowing;
}

export class DeploymentCancel {
  private readonly follower: CancelFollowing;
  private readonly signals: InterruptSource;

  constructor(
    private readonly services: ServiceContext,
    timing: WatchTiming,
    deps: DeploymentCancelDeps = {},
  ) {
    this.follower = deps.follower ?? new DeploymentFollower(services, timing);
    this.signals = deps.signals ?? process;
  }

  async cancel(request: CancelRequest): Promise<void> {
    await this.services.api.deployments.cancel(request);

    this.services.ux.print(cancelRequestedLine(request.deployment));

    const followed = {
      org: request.org,
      project: request.project,
      environment: request.environment,
      deployment: request.deployment,
    };
    const outcome = await this.waitFor(followed);

    if (outcome.kind === 'timed-out') {
      throw new DeploymentUnsuccessfulError(cancelUnconfirmedMessage(followed, { status: outcome.status }));
    }

    if (outcome.status !== CANCELLED_STATUS) {
      throw new DeploymentUnsuccessfulError(cancelNotEffectiveMessage(request.deployment, outcome.status));
    }
  }

  private async waitFor(followed: FollowedDeployment): Promise<DeploymentOutcome> {
    const stop = new AbortController();
    const release = onInterrupt(
      () => stop.abort(new DeploymentWaitInterruptedError(cancelInterruptedMessage(followed))),
      this.signals,
    );

    try {
      return await this.follower.waitUntilEnded(followed, stop.signal);
    } catch (error) {
      if (stop.signal.aborted) {
        throw stop.signal.reason;
      }

      throw new DeploymentUnsuccessfulError(
        cancelUnconfirmedMessage(followed, { status: 'NONE', reason: asSentence(messageOf(error)) }),
      );
    } finally {
      release();
    }
  }
}
