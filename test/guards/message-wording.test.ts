import { describeOccurrence, occurrences, productionSources } from '../support/sources';

const COMMENT_LINE = /^(\/\/|\/\*|\*)/;

const RULES: [string, RegExp][] = [
  ['names the API behind Launch', /\b(?:Launch|Management) API\b/],
  ['prints an HTTP status', /\bHTTP \$\{|\bfailed with status \$\{/],
];

const CL_9513_FILES = [
  'cache/cache.errors.ts',
  'cache/cache.inputs.ts',
  'commands/launch/deployments/cancel.ts',
  'commands/launch/deployments/rollback.ts',
  'commands/launch/env/delete.ts',
  'commands/launch/env/update.ts',
  'commands/launch/projects/delete.ts',
  'commands/launch/site/open.ts',
  'commands/launch/variables/unset.ts',
  'core/errors.ts',
  'core/launch-command.ts',
  'core/prompt.ts',
  'core/region.ts',
  'core/rules.ts',
  'deployments/deployment.create.ts',
  'deployments/deployment.errors.ts',
  'deployments/deployment.presenter.ts',
  'deployments/deployment.prompt.ts',
  'environments/environment.builder.ts',
  'environments/environment.errors.ts',
  'environments/environment.inputs.ts',
  'environments/environment.presenter.ts',
  'environments/environment.update.prompt.ts',
  'environments/environment.update.ts',
  'environments/frameworks.ts',
  'git/git.errors.ts',
  'git/git.presenter.ts',
  'organizations/organization.prompt.ts',
  'projects/project.create.ts',
  'projects/project.errors.ts',
  'projects/project.inputs.ts',
  'projects/project.presenter.ts',
  'transport/errors.ts',
  'transport/event-stream.ts',
  'transport/rest-client.ts',
  'uploads/upload.archive.ts',
  'uploads/upload.errors.ts',
  'uploads/upload.transfer.ts',
  'variables/variable.chooser.ts',
  'variables/variable.summary.ts',
  'variables/variable.unset.ts',
];

const CL_9513_RULES: [string, RegExp][] = [
  ['ends a sentence with "!"', /[A-Za-z0-9.)]!(?=['"`]|\\n|\$\{|\s+['"`]|\s+[A-Z])/],
  ['says "Please"', /\bPlease\b/],
  [
    'puts a path in single quotes',
    /\\'(?:\$\{[^}]*\}|[./~])[^'\s]*\\'|[`"](?:(?:[^`"$]|\$\{[^}]*\})*\s)?'(?:\$\{[^}]*\}|[./~])[^'\s]*'/,
  ],
];

describe('guard: user-facing wording follows one style', () => {
  it.each(RULES)('has no message in src that %s', (_rule, pattern) => {
    const offenders = productionSources()
      .flatMap((source) => occurrences(source, pattern))
      .filter((hit) => !COMMENT_LINE.test(hit.text))
      .map(describeOccurrence);

    expect(offenders).toEqual([]);
  });

  it('lists only source files that exist', () => {
    const known = productionSources().map((source) => source.path);

    expect(CL_9513_FILES.filter((path) => !known.includes(path))).toEqual([]);
  });

  it.each(CL_9513_RULES)('has no message in a file CL-9513 touched that %s', (_rule, pattern) => {
    const offenders = productionSources()
      .filter((source) => CL_9513_FILES.includes(source.path))
      .flatMap((source) => occurrences(source, pattern))
      .filter((hit) => !COMMENT_LINE.test(hit.text))
      .map(describeOccurrence);

    expect(offenders).toEqual([]);
  });
});
