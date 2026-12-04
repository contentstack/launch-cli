import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';

import { productionSources } from '../support/sources';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const DATA_DIR = tmpdir();

const CONFIG: Record<string, unknown> = {
  authorisationType: 'BASIC',
  authtoken: 'test-authtoken',
  email: 'cli-user@example.test',
  region: {
    name: 'integration',
    cma: 'https://cma.integration.test',
    cda: 'https://cda.integration.test',
    uiHost: 'https://app.integration.test',
    launchHubUrl: LAUNCH_HUB_URL,
  },
};

let config: Interfaces.Config;

const V1_COMMAND_MESSAGE = 'Launch CLI v2 has new commands. Run csdx launch --help to see them.';

const RETIRED_NAMES = [
  'launch',
  'launch:deployments',
  'launch:environments',
  'launch:open',
  'launch:logs',
  'launch:rollback',
  'launch:functions',
];

const PLANNED_COMMANDS: Record<string, string> = {
};

function commandsNamedInSource(): string[] {
  const named = productionSources().flatMap((source) => [...source.text.matchAll(/\blaunch(?::[a-z][a-z-]*)+/g)].map((match) => match[0]));

  return [...new Set(named)].sort();
}

describe('integration: retired V1 command names', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.exitCode = 0;
    nock.emitter.removeAllListeners('no match');
    nock.cleanAll();
  });

  it('prints a retired name once as a lowercase error line, the same shape as every other error', async () => {
    const { stderr } = await runCommand(['launch:environments'], config);

    expect(stderr).toBe(`error: ${V1_COMMAND_MESSAGE}\n`);
  });

  it.each(RETIRED_NAMES)('exits 2 with the one message every retired V1 name shares, for %s', async (name) => {
    const { error } = await runCommand([name], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(V1_COMMAND_MESSAGE);
  });

  it('keeps the retired names refusing even when V1 flags are passed alongside them', async () => {
    const { error } = await runCommand(['launch:logs', '--type', 'deployment', '--data-dir', DATA_DIR], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(V1_COMMAND_MESSAGE);
  });

  it('leaves the live child of the retired functions topic reachable', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'launch-retired-serve-'));

    const { error } = await runCommand(['launch:functions:serve', '--port', '70000', '--data-dir', projectDir], config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe('Invalid port number. Please provide a valid port number between 0 and 65535.');
    expect(error?.message).not.toBe(V1_COMMAND_MESSAGE);
    const logs = join(projectDir, 'logs');
    const deadline = Date.now() + 5000;
    while ((!existsSync(logs) || readdirSync(logs).length < 1) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect(readdirSync(logs).sort()).toEqual(['error.log']);
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('leaves the live child of the retired logs topic reachable', async () => {
    const registered = new Set(config.commands.map((command) => command.id));

    const { error } = await runCommand(['launch:logs:get', '--org', 'o1', '--project', 'p1', '--type', 'build'], config);

    expect(registered.has('launch:logs:get')).toBe(true);
    expect(PLANNED_COMMANDS['launch:logs:get']).toBeUndefined();
    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('--type must be one of deployment, server, live; "build" is not.');
    expect(error?.message).not.toBe(V1_COMMAND_MESSAGE);
  });

  it('shows --type and never --log-type in launch:logs:get --help', async () => {
    const { stdout } = await runCommand(['launch:logs:get', '--help'], config);

    expect(stdout).toContain('--type=<value>');
    expect(stdout).toContain('--since=<value>');
    expect(stdout).toContain('--until=<value>');
    expect(stdout).not.toContain('--log-type');
  });

  it('names only commands that exist or are planned in a ticket, wherever the CLI tells a user to run one', () => {
    const registered = new Set(config.commands.map((command) => command.id));
    const named = commandsNamedInSource();
    const unknown = named.filter((id) => !registered.has(id) && PLANNED_COMMANDS[id] === undefined);

    expect(named).toEqual(expect.arrayContaining(['launch:deployments:create', 'launch:logs:get', 'launch:site:open']));
    expect(unknown).toEqual([]);
  });

  it('drops a command from the planned list once it ships, so the list cannot hide a typo later', () => {
    const registered = new Set(config.commands.map((command) => command.id));

    expect(Object.entries(PLANNED_COMMANDS).filter(([id]) => registered.has(id))).toEqual([]);
  });

  it('registers deployments:list, deployments:get and deployments:create as real commands while launch:deployments stays retired', async () => {
    const registered = new Set(config.commands.map((command) => command.id));
    const { error } = await runCommand(['launch:deployments'], config);

    expect(registered.has('launch:deployments:list')).toBe(true);
    expect(registered.has('launch:deployments:get')).toBe(true);
    expect(registered.has('launch:deployments:create')).toBe(true);
    expect(PLANNED_COMMANDS['launch:deployments:list']).toBeUndefined();
    expect(PLANNED_COMMANDS['launch:deployments:get']).toBeUndefined();
    expect(PLANNED_COMMANDS['launch:deployments:create']).toBeUndefined();
    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(V1_COMMAND_MESSAGE);
  });

  it('registers deployments:rollback and deployments:cancel as real commands while launch:rollback stays retired', async () => {
    const registered = new Set(config.commands.map((command) => command.id));
    const { error } = await runCommand(['launch:rollback'], config);

    expect(registered.has('launch:deployments:rollback')).toBe(true);
    expect(registered.has('launch:deployments:cancel')).toBe(true);
    expect(PLANNED_COMMANDS['launch:deployments:rollback']).toBeUndefined();
    expect(PLANNED_COMMANDS['launch:deployments:cancel']).toBeUndefined();
    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(V1_COMMAND_MESSAGE);
  });

  it('lists the V2 topics under launch --help', async () => {
    const { stdout } = await runCommand(['launch', '--help'], config);

    expect(stdout).toContain('launch:projects');
    expect(stdout).toContain('launch:functions');
    expect(stdout).toContain('launch:site');
  });

  it.each([
    ['launch', 'Manage Contentstack Launch projects, environments and deployments'],
    ['launch:deployments', 'Create, view, roll back and cancel deployments'],
    ['launch:logs', 'Read deployment, server and live logs'],
    ['launch:functions', 'Run cloud functions locally'],
  ])('opens %s --help with its topic line alone, saying nothing about the retired command', async (name, topic) => {
    const { stdout } = await runCommand([name, '--help'], config);

    expect(stdout.split('\n')[0]).toBe(topic);
    expect(stdout).not.toContain('DESCRIPTION');
    expect(stdout).not.toContain('removed');
  });

  it('lists no retired command under launch --help', async () => {
    const { stdout } = await runCommand(['launch', '--help'], config);

    expect(stdout).not.toContain('COMMANDS');
  });

  it.each([
    ['launch:site', 'launch:site:open', 'Open the live site of an environment'],
    ['launch:deployments', 'launch:deployments:create', 'Deploy a Launch environment'],
  ])('lists %s with a one-line summary for %s', async (topic, command, summary) => {
    const { stdout } = await runCommand([topic, '--help'], config);
    expect(stdout).toMatch(new RegExp(`\\n\\s+${command}\\s+${summary}\\n`));
  });

  it.each(['launch:secrets:list', 'launch:secrets:set', 'launch:secrets:unset'])(
    'does not register %s and answers it as an unknown command with exit 2 and no request',
    async (name) => {
      const registered = config.commands.map((command) => command.id);
      const requests: string[] = [];
      nock.emitter.on('no match', (request: { path?: string }) => requests.push(String(request.path)));

      const { error, stderr } = await runCommand([name], config);

      expect(registered).not.toContain(name);
      expect(stderr).toBe('error: Run csdx launch --help to see all commands.\n');
      expect(error?.oclif?.exit).toBe(2);
      expect(requests).toEqual([]);
      expect(nock.pendingMocks()).toEqual([]);
    },
  );

  it('lists no launch:secrets topic under launch --help', async () => {
    const { stdout } = await runCommand(['launch', '--help'], config);

    expect(stdout).not.toContain('launch:secrets');
  });

  it('registers launch:site:open and no launch:site:view', () => {
    const registered = config.commands.map((command) => command.id);

    expect(registered).toContain('launch:site:open');
    expect(registered).not.toContain('launch:site:view');
  });

  it('lists the launch:logs topic with its own description under launch --help', async () => {
    const { stdout } = await runCommand(['launch', '--help'], config);

    expect(stdout).toContain('launch:logs');
    expect(stdout).toContain('Read deployment, server and live logs');
  });

  it("lists the logs resource's verb under launch:logs --help", async () => {
    const { stdout } = await runCommand(['launch:logs', '--help'], config);

    expect(stdout).toContain('launch:logs:get');
  });

  it('lists the launch:cache topic with its own description under launch --help', async () => {
    const { stdout } = await runCommand(['launch', '--help'], config);

    expect(stdout).toContain('launch:cache');
    expect(stdout).toContain('Purge the CDN cache of a Launch environment');
  });

  it("lists the cache resource's verb under launch:cache --help", async () => {
    const { stdout } = await runCommand(['launch:cache', '--help'], config);

    expect(stdout).toContain('launch:cache:purge');
  });

  it("lists the projects resource's verbs under launch:projects --help", async () => {
    const { stdout } = await runCommand(['launch:projects', '--help'], config);

    expect(stdout).toContain('launch:projects:list');
    expect(stdout).toContain('launch:projects:get');
  });
});
