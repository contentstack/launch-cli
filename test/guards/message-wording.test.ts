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
  'projects/project.source.ts',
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

const QUOTES = ["'", '"', '`'];

const INTERPOLATION = 'X';

function literalBodies(line: string): { quote: string; body: string }[] {
  const found: { quote: string; body: string }[] = [];
  let index = 0;

  while (index < line.length) {
    const quote = line[index];

    if (!QUOTES.includes(quote)) {
      index += 1;
      continue;
    }

    let body = '';
    let cursor = index + 1;
    let closed = false;

    while (cursor < line.length && !closed) {
      const char = line[cursor];

      if (char === '\\') {
        body += line.slice(cursor, cursor + 2);
        cursor += 2;
      } else if (quote === '`' && char === '$' && line[cursor + 1] === '{') {
        let depth = 0;

        cursor += 1;

        do {
          depth += line[cursor] === '{' ? 1 : line[cursor] === '}' ? -1 : 0;
          cursor += 1;
        } while (depth > 0 && cursor < line.length);

        body += INTERPOLATION;
      } else if (char === quote) {
        closed = true;
        cursor += 1;
      } else {
        body += char;
        cursor += 1;
      }
    }

    if (closed) {
      found.push({ quote, body });
    }

    index = closed ? cursor : index + 1;
  }

  return found;
}

function putsPathInSingleQuotes(line: string): boolean {
  return literalBodies(line).some(({ quote, body }) =>
    quote === "'" ? /\\'[^'\s%\\]+\\'/.test(body) : /(?:^|[^A-Za-z0-9])'[^'\s%]+'/.test(body),
  );
}

const CL_9513_RULES: [string, (line: string) => boolean][] = [
  ['ends a sentence with "!"', (line) => /(?<!\(\?)(?<=[^\s])!(?=['"`]|\\n|\$\{|\s+['"`]|\s+[A-Z])/.test(line)],
  ['says "Please"', (line) => /\bplease\b/i.test(line)],
  ['puts a path in single quotes', putsPathInSingleQuotes],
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

  it.each(CL_9513_RULES)('has no message in a file CL-9513 touched that %s', (_rule, breaks) => {
    const offenders = productionSources()
      .filter((source) => CL_9513_FILES.includes(source.path))
      .flatMap((source) =>
        source.text.split('\n').flatMap((text, index) => {
          const line = text.trim();

          return COMMENT_LINE.test(line) || !breaks(line) ? [] : [{ path: source.path, line: index + 1, text: line }];
        }),
      )
      .map(describeOccurrence);

    expect(offenders).toEqual([]);
  });
});
