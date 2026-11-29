import { describeOccurrence, occurrences, productionSources } from '../support/sources';

const COMMENT_LINE = /^(\/\/|\/\*|\*)/;

const RULES: [string, RegExp][] = [
  ['names the API behind Launch', /\b(?:Launch|Management) API\b/],
  ['prints an HTTP status', /\bHTTP \$\{|\bfailed with status \$\{/],
];

describe('guard: user-facing wording follows one style', () => {
  it.each(RULES)('has no message in src that %s', (_rule, pattern) => {
    const offenders = productionSources()
      .flatMap((source) => occurrences(source, pattern))
      .filter((hit) => !COMMENT_LINE.test(hit.text))
      .map(describeOccurrence);

    expect(offenders).toEqual([]);
  });
});
