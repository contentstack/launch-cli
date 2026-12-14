import type { ServiceContext } from '../core/service-context';
import type { ApiSurface } from '../resources';
import { DeploymentFollower, SITE_OPEN_DELAY_MS } from './deployment.follower';
import type { WatchTiming } from './deployment.watcher';

const SCOPE = { org: 'org1', project: 'p1', environment: 'e1', deployment: 'd1' };

function harness(options: { withoutOpenUrl?: boolean; openFails?: boolean; statuses?: string[] } = {}) {
  const timeline: string[] = [];
  const polled: unknown[] = [];
  const logged: unknown[] = [];

  const api = {
    deployments: {
      get: async (params: unknown) => {
        polled.push(params);
        const statuses = options.statuses ?? ['LIVE'];
        return { uid: 'd1', status: statuses[Math.min(polled.length, statuses.length) - 1] };
      },
    },
    deploymentLogs: {
      after: async (params: unknown) => {
        logged.push(params);
        return [];
      },
    },
  } as unknown as ApiSurface;

  const services: ServiceContext = {
    api,
    ux: { print: (message: string) => timeline.push(`print ${message}`), inquire: async () => undefined as never },
    isTTY: false,
    outputIsTTY: false,
    openUrl: options.withoutOpenUrl
      ? undefined
      : async (url: string) => {
        timeline.push(`open ${url}`);

        return options.openFails !== true;
      },
  };

  const timing: WatchTiming = {
    sleep: async (ms: number) => {
      timeline.push(`sleep ${ms}`);
    },
    now: () => 0,
    pollDelayMs: 1000,
    maxBackoffSteps: 3,
    timeoutMs: 60_000,
    logSettleMs: 3000,
  };

  return { follower: new DeploymentFollower(services, timing), timeline, polled, logged };
}

describe('DeploymentFollower.watch', () => {
  it('polls the deployment and reads its logs in the scope it was given, keeping on reading them while they settle', async () => {
    const { follower, polled, logged } = harness({ statuses: ['DEPLOYING', 'LIVE'] });

    const outcome = await follower.watch(SCOPE);

    expect(outcome).toEqual(expect.objectContaining({ kind: 'success', status: 'LIVE' }));
    expect(polled).toEqual([SCOPE, SCOPE]);
    expect(logged).toEqual(Array(5).fill({ ...SCOPE, timestamp: '1970-01-01T00:00:00.000Z' }));
  });
});

describe('DeploymentFollower.waitUntilLive', () => {
  it('polls the target in the scope it was given until it is LIVE, whatever it starts as, and reads no build logs', async () => {
    const { follower, polled, logged, timeline } = harness({ statuses: ['ARCHIVED', 'DEPLOYED', 'LIVE'] });

    const outcome = await follower.waitUntilLive(SCOPE);

    expect(outcome).toEqual(expect.objectContaining({ kind: 'success', status: 'LIVE' }));
    expect(polled).toEqual([SCOPE, SCOPE, SCOPE]);
    expect(logged).toEqual([]);
    expect(timeline).toEqual(['sleep 1000', 'sleep 2000']);
  });

  it('hands the stop signal to the wait so an already stopped wait never polls', async () => {
    const { follower, polled } = harness();
    const reason = new Error('interrupted');
    const controller = new AbortController();
    controller.abort(reason);

    await expect(follower.waitUntilLive(SCOPE, controller.signal)).rejects.toBe(reason);
    expect(polled).toEqual([]);
  });
});

describe('DeploymentFollower.waitUntilEnded', () => {
  it.each([['CANCELLED'], ['LIVE'], ['FAILED'], ['SKIPPED']])(
    'polls through the in-flight statuses until the deployment ends as %s, and reads no build logs',
    async (ending) => {
      const { follower, polled, logged, timeline } = harness({ statuses: ['QUEUED', 'DEPLOYING', ending] });

      const outcome = await follower.waitUntilEnded(SCOPE);

      expect(outcome).toEqual(expect.objectContaining({ status: ending }));
      expect(polled).toEqual([SCOPE, SCOPE, SCOPE]);
      expect(logged).toEqual([]);
      expect(timeline).toEqual(['sleep 1000', 'sleep 2000']);
    },
  );

  it('hands the stop signal to the wait so an already stopped wait never polls', async () => {
    const { follower, polled } = harness();
    const reason = new Error('interrupted');
    const controller = new AbortController();
    controller.abort(reason);

    await expect(follower.waitUntilEnded(SCOPE, controller.signal)).rejects.toBe(reason);
    expect(polled).toEqual([]);
  });
});

describe('DeploymentFollower.watch stopped from outside', () => {
  it('hands the stop signal to the wait loop so an already stopped wait never polls', async () => {
    const { follower, polled, logged } = harness();
    const reason = new Error('interrupted');
    const controller = new AbortController();
    controller.abort(reason);

    await expect(follower.watch(SCOPE, controller.signal)).rejects.toBe(reason);
    expect(polled).toEqual([]);
    expect(logged).toEqual([]);
  });
});

describe('DeploymentFollower.announceLive', () => {
  it('prints the deployment url, then opens it once the site has had time to come up', async () => {
    const { follower, timeline } = harness();

    await follower.announceLive({ uid: 'd1', status: 'LIVE', deploymentUrl: 'site.example.test' });

    expect(timeline).toEqual([
      'print ✔ Deployment is live.',
      'print Deployment URL: https://site.example.test',
      `sleep ${SITE_OPEN_DELAY_MS}`,
      'open https://site.example.test',
    ]);
  });

  it('prints the open-this-url warning after the attempt when the browser could not be opened', async () => {
    const { follower, timeline } = harness({ openFails: true });

    await follower.announceLive({ uid: 'd1', status: 'LIVE', deploymentUrl: 'site.example.test' });

    expect(timeline).toEqual([
      'print ✔ Deployment is live.',
      'print Deployment URL: https://site.example.test',
      `sleep ${SITE_OPEN_DELAY_MS}`,
      'open https://site.example.test',
      'print warn: Could not open a browser. Open this URL: https://site.example.test',
    ]);
  });

  it('falls back to the first domain with a url when the deployment carries none', async () => {
    const { follower, timeline } = harness({ withoutOpenUrl: true });

    await follower.announceLive({ uid: 'd1', status: 'LIVE' }, [{}, { url: 'custom.example.test' }, { url: 'other.example.test' }]);

    expect(timeline).toEqual(['print ✔ Deployment is live.', 'print Deployment URL: https://custom.example.test']);
  });

  it('never announces the preview url, a screenshot image, and uses the domain when the deployment url is empty', async () => {
    const { follower, timeline } = harness();

    await follower.announceLive({ uid: 'd1', status: 'LIVE', deploymentUrl: '', previewUrl: 'images.example.test/preview.png' }, [
      { url: 'https://www.example.com' },
    ]);

    expect(timeline).toEqual([
      'print ✔ Deployment is live.',
      'print Deployment URL: https://www.example.com',
      `sleep ${SITE_OPEN_DELAY_MS}`,
      'open https://www.example.com',
    ]);
  });

  it('still confirms the deployment is live, and opens nothing, when there is no url to show', async () => {
    const { follower, timeline } = harness();

    await follower.announceLive({ uid: 'd1', status: 'LIVE' }, [{}]);

    expect(timeline).toEqual(['print ✔ Deployment is live.']);
  });

  it('neither waits nor opens anything when there is no browser to open', async () => {
    const { follower, timeline } = harness({ withoutOpenUrl: true });

    await follower.announceLive({ uid: 'd1', status: 'LIVE', deploymentUrl: 'https://site.example.test' });

    expect(timeline).toEqual(['print ✔ Deployment is live.', 'print Deployment URL: https://site.example.test']);
  });

  it.each([['live'], [' LIVE ']])('confirms a deployment whose status %j normalises to LIVE', async (status) => {
    const { follower, timeline } = harness({ withoutOpenUrl: true });

    await follower.announceLive({ uid: 'd1', status });

    expect(timeline).toEqual(['print ✔ Deployment is live.']);
  });

  it('prints the url but not the live line for a deployment whose status is DEPLOYED, and still opens it', async () => {
    const { follower, timeline } = harness();

    await follower.announceLive({ uid: 'd1', status: 'DEPLOYED', deploymentUrl: 'site.example.test' });

    expect(timeline).toEqual([
      'print Deployment URL: https://site.example.test',
      `sleep ${SITE_OPEN_DELAY_MS}`,
      'open https://site.example.test',
    ]);
  });

  it.each([['DEPLOYED'], [undefined]])('prints nothing for a %s deployment with no url to show', async (status) => {
    const { follower, timeline } = harness();

    await follower.announceLive({ uid: 'd1', status }, [{}]);

    expect(timeline).toEqual([]);
  });
});

