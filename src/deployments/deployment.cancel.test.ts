import { randomBytes } from 'node:crypto';

import type { LaunchError } from '../core/errors';
import type { ServiceContext } from '../core/service-context';
import type { ApiSurface } from '../resources';
import { LaunchApiError } from '../transport/errors';
import { DeploymentCancel } from './deployment.cancel';
import { DeploymentUnsuccessfulError, DeploymentWaitInterruptedError } from './deployment.errors';
import type { DeploymentOutcome, WatchTiming } from './deployment.watcher';
import { DEPLOYMENT_POLL_DELAY_MS, DEPLOYMENT_WAIT_TIMEOUT_MS } from './deployment.watcher';

const ORG = `blt${randomBytes(8).toString('hex')}`;
const PROJECT = randomBytes(12).toString('hex');
const ENVIRONMENT = randomBytes(12).toString('hex');
const TARGET = randomBytes(12).toString('hex');

const REQUEST = { org: ORG, project: PROJECT, environment: ENVIRONMENT, deployment: TARGET };
const CHECK =
  `csdx launch:deployments:get --org ${ORG} --project ${PROJECT} --env ${ENVIRONMENT} --deployment ${TARGET}`;

class FakeSignals {
  readonly listeners: (() => void)[] = [];
  readonly registered: string[] = [];

  on(signal: 'SIGINT', listener: () => void): void {
    this.registered.push(signal);
    this.listeners.push(listener);
  }

  removeListener(_signal: 'SIGINT', listener: () => void): void {
    const index = this.listeners.indexOf(listener);

    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }

  interrupt(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

function harness(
  options: {
    outcome?: DeploymentOutcome;
    wait?: (scope: unknown, stop?: AbortSignal) => Promise<DeploymentOutcome>;
    cancelFails?: Error;
  } = {},
) {
  const timeline: string[] = [];
  const cancelled: unknown[] = [];
  const waited: { scope: unknown; stop?: AbortSignal }[] = [];
  const signals = new FakeSignals();

  const api = {
    deployments: {
      cancel: async (params: unknown) => {
        timeline.push('cancel');
        cancelled.push(params);

        if (options.cancelFails !== undefined) {
          throw options.cancelFails;
        }
      },
    },
  } as unknown as ApiSurface;

  const services: ServiceContext = {
    api,
    ux: { print: (message: string) => timeline.push(`print ${message}`), inquire: async () => undefined as never },
    isTTY: false,
    outputIsTTY: false,
  };

  const timing: WatchTiming = {
    sleep: async () => undefined,
    now: () => 0,
    pollDelayMs: 1,
    maxBackoffSteps: 1,
    timeoutMs: 1,
  };

  const follower = {
    waitUntilEnded: async (scope: unknown, stop?: AbortSignal): Promise<DeploymentOutcome> => {
      timeline.push('wait');
      waited.push({ scope, stop });

      if (options.wait !== undefined) {
        return options.wait(scope, stop);
      }

      return options.outcome ?? { kind: 'success', status: 'CANCELLED', deployment: { uid: TARGET, status: 'CANCELLED' } };
    },
  };

  const cancel = new DeploymentCancel(services, timing, { signals, follower });

  return { cancel, signals, timeline, cancelled, waited };
}

async function failureOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error('expected the cancel to fail');
    },
    (error: unknown) => error as Error,
  );
}

describe('DeploymentCancel', () => {
  it('sends the cancel, says it was requested, then waits for the deployment in its own scope and says nothing more', async () => {
    const { cancel, timeline, cancelled, waited } = harness();

    await cancel.cancel(REQUEST);

    expect(cancelled).toEqual([REQUEST]);
    expect(waited.map((call) => call.scope)).toEqual([REQUEST]);
    expect(timeline).toEqual([
      'cancel',
      `print Cancel requested for deployment "${TARGET}". Waiting for it to stop...`,
      'wait',
    ]);
  });

  it('propagates a rejected cancel request without announcing it or waiting', async () => {
    const failure = new LaunchApiError(400, [{ code: 'launch.DEPLOYMENT.CANCEL_NOT_ALLOWED', message: 'x' }]);
    const { cancel, timeline, waited } = harness({ cancelFails: failure });

    await expect(cancel.cancel(REQUEST)).rejects.toBe(failure);

    expect(timeline).toEqual(['cancel']);
    expect(waited).toEqual([]);
  });

  it('reports a deployment that is still running when the wait ran out, naming its status and deployments:get, exit 1', async () => {
    const { cancel } = harness({
      outcome: { kind: 'timed-out', status: 'DEPLOYING', deployment: { uid: TARGET, status: 'DEPLOYING' } },
    });

    const failure = await failureOf(cancel.cancel(REQUEST));

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect((failure as LaunchError).exitCode).toBe(1);
    expect(failure.message).toBe(
      `Deployment "${TARGET}" is still deploying after 20 minutes.\nTo check its status, run:\n  ${CHECK}`,
    );
  });

  it.each([
    ['LIVE', 'live'],
    ['FAILED', 'failed'],
    ['SKIPPED', 'skipped'],
  ])('reports a deployment that ended as %s before the cancel took effect as an error naming that status', async (status, word) => {
    const { cancel } = harness({ outcome: { kind: 'success', status, deployment: { uid: TARGET, status } } });

    const failure = await failureOf(cancel.cancel(REQUEST));

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect((failure as LaunchError).exitCode).toBe(1);
    expect(failure.message).toBe(`Deployment "${TARGET}" was not canceled: it finished first with status ${word}.`);
  });

  it('reports a poll error as an unconfirmed cancel with its reason and deployments:get, exit 1', async () => {
    const { cancel } = harness({
      wait: async () => {
        throw new LaunchApiError(503, []);
      },
    });

    const failure = await failureOf(cancel.cancel(REQUEST));

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect((failure as LaunchError).exitCode).toBe(1);
    expect(failure.message).toMatch(
      new RegExp(
        `^The cancel of deployment "${TARGET}" could not be confirmed: .+\\.\nTo check its status, run:\n  ${CHECK}$`,
      ),
    );
  });
});

describe('DeploymentCancel interrupted with Ctrl-C while waiting', () => {
  function waitingForever(stopHolder: { stop?: AbortSignal }) {
    return (_scope: unknown, stop?: AbortSignal) =>
      new Promise<DeploymentOutcome>((_resolve, reject) => {
        stopHolder.stop = stop;
        stop?.addEventListener('abort', () => reject(stop.reason), { once: true });
      });
  }

  it('stops the wait, says the cancel was requested and continues on Launch, names deployments:get, and exits 3', async () => {
    const holder: { stop?: AbortSignal } = {};
    const { cancel, signals, cancelled } = harness({ wait: waitingForever(holder) });

    const running = failureOf(cancel.cancel(REQUEST));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(signals.registered).toEqual(['SIGINT']);
    expect(holder.stop?.aborted).toBe(false);

    signals.interrupt();
    const failure = await running;

    expect(holder.stop?.aborted).toBe(true);
    expect(failure).toBeInstanceOf(DeploymentWaitInterruptedError);
    expect((failure as LaunchError).exitCode).toBe(3);
    expect(failure.message).toBe(
      `Stopped waiting. The cancel request for deployment "${TARGET}" was sent and continues on Launch.\n` +
        `To check its status, run:\n  ${CHECK}`,
    );
    expect(cancelled).toHaveLength(1);
    expect(signals.listeners).toEqual([]);
  });

  it('registers no listener when the cancel request is refused', async () => {
    const { cancel, signals } = harness({ cancelFails: new Error('refused') });

    await failureOf(cancel.cancel(REQUEST));

    expect(signals.registered).toEqual([]);
  });

  it('removes the listener after a wait that failed', async () => {
    const { cancel, signals } = harness({
      wait: async () => {
        throw new LaunchApiError(503, []);
      },
    });

    await failureOf(cancel.cancel(REQUEST));

    expect(signals.registered).toEqual(['SIGINT']);
    expect(signals.listeners).toEqual([]);
  });

  it('stops listening once Ctrl-C has been heard, so a second one is not swallowed', async () => {
    const holder: { stop?: AbortSignal } = {};
    const { cancel, signals } = harness({ wait: waitingForever(holder) });

    const running = failureOf(cancel.cancel(REQUEST));
    await new Promise<void>((resolve) => setImmediate(resolve));
    signals.interrupt();
    await running;

    expect(signals.listeners).toEqual([]);
  });

  it('removes the listener after a wait that ended on its own', async () => {
    const { cancel, signals } = harness();

    await cancel.cancel(REQUEST);

    expect(signals.registered).toEqual(['SIGINT']);
    expect(signals.listeners).toEqual([]);
  });
});

describe('DeploymentCancel waiting through the real follower', () => {
  function pollingHarness(statuses: string[], clockStepMs = 0) {
    const sleeps: number[] = [];
    const polled: string[] = [];
    let clock = 0;
    const api = {
      deployments: {
        cancel: async () => undefined,
        get: async () => {
          const status = statuses[Math.min(polled.length, statuses.length - 1)];
          polled.push(status);
          return { uid: TARGET, status };
        },
      },
      deploymentLogs: { after: async () => [] },
    } as unknown as ApiSurface;
    const services: ServiceContext = {
      api,
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
      outputIsTTY: false,
    };
    const timing: WatchTiming = {
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += clockStepMs === 0 ? ms : clockStepMs;
      },
      now: () => clock,
      pollDelayMs: DEPLOYMENT_POLL_DELAY_MS,
      maxBackoffSteps: 5,
      timeoutMs: DEPLOYMENT_WAIT_TIMEOUT_MS,
      logSettleMs: 0,
    };
    const cancel = new DeploymentCancel(services, timing, { signals: new FakeSignals() });

    return { cancel, sleeps, polled };
  }

  it('polls until the deployment is CANCELLED, sleeping the backed-off poll delay between polls, and succeeds', async () => {
    const { cancel, sleeps, polled } = pollingHarness(['DEPLOYING', 'DEPLOYING', 'CANCELLED']);

    await expect(cancel.cancel(REQUEST)).resolves.toBeUndefined();

    expect(polled).toEqual(['DEPLOYING', 'DEPLOYING', 'CANCELLED']);
    expect(sleeps).toEqual([DEPLOYMENT_POLL_DELAY_MS, DEPLOYMENT_POLL_DELAY_MS * 2]);
  });

  it('ends with the status it finished with when it was LIVE before the cancel took effect', async () => {
    const { cancel, polled } = pollingHarness(['QUEUED', 'LIVE']);

    const failure = await failureOf(cancel.cancel(REQUEST));

    expect(polled).toEqual(['QUEUED', 'LIVE']);
    expect(failure.message).toBe(`Deployment "${TARGET}" was not canceled: it finished first with status live.`);
  });

  it('gives up after the 20 minute deploy limit and names the status it last saw', async () => {
    const { cancel, sleeps } = pollingHarness(['DEPLOYING']);

    const failure = await failureOf(cancel.cancel(REQUEST));

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect(failure.message).toContain('is still deploying after 20 minutes.');
    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBe(1_190_000);
  });
});
