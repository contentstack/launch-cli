import { LaunchApiError } from './errors';
import { MALFORMED_CODE, assertArray, assertPage, hasUid, malformed, unwrap } from './envelope';

function failureFrom(act: () => unknown): LaunchApiError {
  try {
    act();
  } catch (error) {
    return error as LaunchApiError;
  }

  throw new Error('the call was expected to throw and did not');
}

describe('response envelope', () => {
  it('reports a malformed body as an http 200 LaunchApiError carrying the wire code', () => {
    const error = malformed('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(200);
    expect(error.code).toBe(MALFORMED_CODE);
    expect(MALFORMED_CODE).toBe('launch.RESPONSE.MALFORMED');
    expect(error.message).toBe('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');
  });

  it('returns the member the envelope carries', () => {
    expect(unwrap<{ uid: string }>({ project: { uid: 'p1' } }, 'project', 'project response')).toEqual({ uid: 'p1' });
  });

  it.each([
    [undefined],
    [null],
    ['a string'],
    [{}],
    [{ project: null }],
    [{ project: 'p1' }],
    [{ project: [] }],
  ])('refuses %p as an envelope that carries no project', (response) => {
    const error = failureFrom(() => unwrap(response, 'project', 'project response'));

    expect(error.code).toBe(MALFORMED_CODE);
    expect(error.message).toBe('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');
  });

  it('chooses the article from the member so the wording reads correctly', () => {
    expect(failureFrom(() => unwrap({}, 'environment', 'environment response')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
    expect(failureFrom(() => assertArray({}, 'environments', 'environment list')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
    expect(failureFrom(() => assertArray({}, 'deployments', 'deployment list')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
  });

  it('chooses each article on its own, so a vowel-initial array name reads correctly', () => {
    expect(failureFrom(() => assertArray({}, 'environments', 'environments response')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
    expect(failureFrom(() => assertArray({}, 'environments', 'deployment list')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
    expect(failureFrom(() => assertPage({ uploads: [] }, 'uploads', 'upload list')).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
  });

  it('accepts a page that carries both the array and the pagination block', () => {
    expect(() => assertPage({ projects: [], pagination: {} }, 'projects', 'project list')).not.toThrow();
  });

  it.each([[undefined], [null], ['a string'], [{}], [{ projects: {} }], [{ projects: 'no' }]])(
    'refuses %p as a page that carries no projects array',
    (response) => {
      const error = failureFrom(() => assertPage(response, 'projects', 'project list'));

      expect(error.code).toBe(MALFORMED_CODE);
      expect(error.message).toBe('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');
    },
  );

  it.each([[{ projects: [] }], [{ projects: [], pagination: null }], [{ projects: [], pagination: 'no' }]])(
    'refuses %p as a page that carries no pagination block',
    (response) => {
      const error = failureFrom(() => assertPage(response, 'projects', 'project list'));

      expect(error.message).toBe('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');
    },
  );

  it.each([[undefined], [null], [''], ['   '], [7]])('does not count %p as a uid', (uid) => {
    expect(hasUid({ uid })).toBe(false);
  });

  it('counts a non-blank string as a uid', () => {
    expect(hasUid({ uid: 'p1' })).toBe(true);
  });
});
