import { randomBytes } from 'node:crypto';

import { configHandler } from '@contentstack/cli-utilities';

import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError } from '../core/errors';
import { LaunchApiError, LaunchNetworkError, NETWORK_ERROR_CODES, PROXY_ERROR_CODES, SESSION_TIMED_OUT_MESSAGE, diagnoseTransportError, isForbiddenOrMissing, messageForCode, parseErrorEnvelope, refusalError } from './errors';

const MESSAGES = {
  'launch.RESOURCE.DUPLICATE_NAME': 'Something of that name already exists.',
  'launch.RESOURCE.LIMIT_REACHED': 'That limit has been reached.',
};

describe('parseErrorEnvelope', () => {
  it('reads the field-named entry the management service sends for a validation failure', () => {
    const error = parseErrorEnvelope(400, {
      errors: [{ name: { code: 'launch.PROJECTS.NAME.TOO_LONG', message: 'Project name must be 200 characters or fewer.' } }],
      status: 400,
    });

    expect(error.message).toBe('Project name must be 200 characters or fewer.');
    expect(error.code).toBe('launch.PROJECTS.NAME.TOO_LONG');
    expect(error.errors).toEqual([
      { field: 'name', code: 'launch.PROJECTS.NAME.TOO_LONG', message: 'Project name must be 200 characters or fewer.' },
    ]);
  });

  it('maps a field-named code to the supplied wording, as it does a top-level one', () => {
    const error = parseErrorEnvelope(
      409,
      { errors: [{ name: { code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'duplicate' } }] },
      MESSAGES,
    );

    expect(error.message).toBe('Something of that name already exists.');
  });

  it('keeps every entry, field-named or not, in the order the service sent them', () => {
    const error = parseErrorEnvelope(400, {
      errors: [
        { description: { code: 'launch.PROJECTS.DESCRIPTION.TOO_LONG', message: 'too long' } },
        { code: 'launch.BODY_EMPTY', message: 'empty' },
      ],
    });

    expect(error.errors).toEqual([
      { field: 'description', code: 'launch.PROJECTS.DESCRIPTION.TOO_LONG', message: 'too long' },
      { code: 'launch.BODY_EMPTY', message: 'empty' },
    ]);
    expect(error.message).toBe('too long');
  });

  it('words a field-keyed validation failure whose message is only Bad request as the field not being valid', () => {
    const error = parseErrorEnvelope(400, {
      errors: [{ environment: { code: 'property environment should not exist', message: 'Bad request' } }],
      status: 400,
    });

    expect(error.message).toBe('The request was not accepted: environment is not valid.');
    expect(error.status).toBe(400);
    expect(error.exitCode).toBe(1);
    expect(error.code).toBe('property environment should not exist');
  });

  it('names at most the first three rejected fields, saying a generic one is not valid and keeping the service wording of any other', () => {
    const error = parseErrorEnvelope(400, {
      errors: [
        { a: { code: 'a is bad', message: 'Bad request' } },
        { b: { code: 'b is bad' } },
        { e: { message: 'no code' } },
        { c: { code: 'c-code', message: 'c is bad' } },
        { d: { code: 'd is bad', message: 'Bad request' } },
        { code: 'launch.BODY_EMPTY', message: 'empty' },
      ],
    });

    expect(error.message).toBe('The request was not accepted: a is not valid; b is not valid; c is bad.');
  });

  it('looks a code-shaped message up in the wording map when the entry carries no code, leaving the code as sent', () => {
    const error = parseErrorEnvelope(404, { errors: [{ message: 'launch.RESOURCE.DUPLICATE_NAME' }] }, MESSAGES);

    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.errors).toEqual([{ message: 'launch.RESOURCE.DUPLICATE_NAME' }]);
    expect(error.message).toBe('Something of that name already exists.');
  });

  it('looks a code-shaped message with surrounding whitespace up in the wording map', () => {
    const error = parseErrorEnvelope(404, { errors: [{ message: ' launch.RESOURCE.LIMIT_REACHED\n' }] }, MESSAGES);

    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.message).toBe('That limit has been reached.');
  });

  it('keeps the entry code over a code-shaped message', () => {
    const error = parseErrorEnvelope(
      404,
      { errors: [{ code: 'launch.RESOURCE.LIMIT_REACHED', message: 'launch.RESOURCE.DUPLICATE_NAME' }] },
      MESSAGES,
    );

    expect(error.code).toBe('launch.RESOURCE.LIMIT_REACHED');
    expect(error.message).toBe('That limit has been reached.');
  });

  it('keeps the wording of a code-shaped message nothing maps, with the code as sent', () => {
    const error = parseErrorEnvelope(404, { errors: [{ message: 'launch.RESOURCE.UNLISTED' }] }, MESSAGES);

    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.message).toBe('launch.RESOURCE.UNLISTED');
  });

  it('says a field is not valid when its message is only a code, rather than printing the code', () => {
    const error = parseErrorEnvelope(400, {
      errors: [
        { a: { code: 'x', message: 'Bad request' } },
        { b: { message: 'launch.GIT_PROVIDER.NOT_FOUND' } },
      ],
    });

    expect(error.message).toBe('The request was not accepted: a is not valid; b is not valid.');
  });

  it.each([['!'], ['?!'], ['...'], [' . ']])(
    'says a field is not valid when its message %j is nothing but closing marks',
    (message) => {
      const error = parseErrorEnvelope(400, {
        errors: [{ a: { code: 'x', message: 'Bad request' } }, { b: { code: 'y', message } }],
      });

      expect(error.message).toBe('The request was not accepted: a is not valid; b is not valid.');
    },
  );

  it.each([
    ['a nested code', 'launch.GIT_PROVIDER.TOKEN.EXPIRED'],
    ['a code with a digit', 'launch.GIT_PROVIDER.OAUTH2_FAILED'],
    ['a nested code with a digit', 'launch.PROVIDER.V2.NOT_FOUND'],
  ])('looks %s sent as the message alone up in the wording map, leaving the code as sent', (_case, message) => {
    const error = parseErrorEnvelope(404, { errors: [{ message }] }, { [message]: 'Mapped wording.' });

    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.message).toBe('Mapped wording.');
  });

  it.each([
    ['launch.resource.duplicate_name'],
    ['launch.RESOURCE'],
    ['launch.RESOURCE.DUPLICATE_NAME was refused'],
    ['Not found'],
    ['launch'],
    ['launch..X'],
    ['launch.resource.NOT_FOUND'],
    ['launch.A.b'],
  ])(
    'does not read the message %j as a code',
    (message) => {
      const error = parseErrorEnvelope(404, { errors: [{ message }] }, MESSAGES);

      expect(error.code).toBe('launch.UNKNOWN');
      expect(error.message).toBe(message);
    },
  );

  it('drops the closing full stop of a service detail so the joined list never reads "long.; c"', () => {
    const error = parseErrorEnvelope(400, {
      errors: [
        { name: { code: 'x', message: 'Bad request' } },
        { description: { code: 'y', message: 'Description is too long.' } },
        { c: { code: 'z', message: 'Bad request' } },
      ],
    });

    expect(error.message).toBe(
      'The request was not accepted: name is not valid; Description is too long; c is not valid.',
    );
  });

  it.each([
    ['Name is wrong!', 'Name is wrong'],
    ['Is name wrong?', 'Is name wrong'],
    ['Too long!!', 'Too long'],
    ['Really?!', 'Really'],
    ['Wait...', 'Wait'],
  ])('ends the service detail %j with one full stop, reading %j', (message, shown) => {
    const error = parseErrorEnvelope(400, {
      errors: [{ a: { code: 'x', message: 'Bad request' } }, { name: { code: 'y', message } }],
    });

    expect(error.message).toBe(`The request was not accepted: a is not valid; ${shown}.`);
  });

  it.each([['Bad request'], ['bad request'], [' Bad request '], ['']])(
    'treats %j as the generic message and says the field is not valid',
    (message) => {
      const error = parseErrorEnvelope(400, { errors: [{ name: { code: 'name is bad', message } }] });

      expect(error.message).toBe('The request was not accepted: name is not valid.');
    },
  );

  it('keeps a mapped code wording over the field-keyed wording', () => {
    const error = parseErrorEnvelope(
      400,
      { errors: [{ name: { code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'Bad request' } }] },
      MESSAGES,
    );

    expect(error.message).toBe('Something of that name already exists.');
  });

  it('falls back to the message when the first field has a generic message and no code', () => {
    const error = parseErrorEnvelope(400, { errors: [{ name: { message: 'Bad request' } }] });

    expect(error.message).toBe('Bad request');
  });

  it('leaves a Bad request with no field alone', () => {
    const error = parseErrorEnvelope(400, { errors: [{ code: 'x', message: 'Bad request' }] });

    expect(error.message).toBe('Bad request');
  });

  it.each<[string, unknown]>([
    ['a field whose value is not an object', { name: 'oops' }],
    ['a field whose value is null', { name: null }],
    ['two fields in one entry', { name: { code: 'a', message: 'a' }, type: { code: 'b', message: 'b' } }],
    ['an empty entry', {}],
  ])('does not guess at %s and falls back to the status message', (_label, entry) => {
    const error = parseErrorEnvelope(400, { errors: [entry] });

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
  });

  it('maps a known code to the supplied wording and keeps status, code and raw errors', () => {
    const error = parseErrorEnvelope(
      409,
      { errors: [{ code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'duplicate' }], status: 409 },
      MESSAGES,
    );

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe('launch.RESOURCE.DUPLICATE_NAME');
    expect(error.message).toBe('Something of that name already exists.');
    expect(error.errors).toEqual([{ code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'duplicate' }]);
  });

  it('falls back to the API message when the supplied wording has no entry for the code', () => {
    const error = parseErrorEnvelope(400, { errors: [{ code: 'launch.SOMETHING.ELSE', message: 'bad input' }] }, MESSAGES);

    expect(error.message).toBe('bad input');
    expect(error.code).toBe('launch.SOMETHING.ELSE');
    expect(error.status).toBe(400);
    expect(error.errors).toEqual([{ code: 'launch.SOMETHING.ELSE', message: 'bad input' }]);
  });

  it('falls back to the API message when no wording was supplied at all', () => {
    const error = parseErrorEnvelope(409, { errors: [{ code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'duplicate' }] });

    expect(error.message).toBe('duplicate');
    expect(error.code).toBe('launch.RESOURCE.DUPLICATE_NAME');
    expect(error.status).toBe(409);
  });

  it.each([[null], ['a string'], [42]])('falls back to the status when the whole body is %p', (body) => {
    const error = parseErrorEnvelope(502, body, MESSAGES);

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.errors).toEqual([]);
  });

  it('keeps only string codes and messages from an untrusted errors array', () => {
    const error = parseErrorEnvelope(
      400,
      { errors: [{ code: 7, message: { nested: true } }, null, 'text', { code: 'launch.X', message: 'second' }] },
      MESSAGES,
    );

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.errors).toEqual([{}, {}, {}, { code: 'launch.X', message: 'second' }]);
  });

  it('uses a string message even when the code beside it is not a string', () => {
    const error = parseErrorEnvelope(400, { errors: [{ code: ['launch.X'], message: 'readable' }] }, MESSAGES);

    expect(error.message).toBe('readable');
    expect(error.code).toBe('launch.UNKNOWN');
  });

  it('falls back to the status when the body carries no errors array', () => {
    const error = parseErrorEnvelope(502, { nope: true }, MESSAGES);

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.status).toBe(502);
    expect(error.errors).toEqual([]);
  });

  it.each([
    ['carrying the forbidden-resource code and its own message', { errors: [{ code: 'launch.FORBIDDEN_RESOURCE', message: 'Forbidden Resource' }] }],
    ['carrying an entry with no code', { errors: [{ message: 'Forbidden' }] }],
    ['carrying an empty errors array', { errors: [] }],
  ])('words a 403 %s as needing an organization admin, with no mapped code', (_label, body) => {
    const error = parseErrorEnvelope(403, body, MESSAGES);

    expect(error.message).toBe('Permission denied. Ask an organization admin for access.');
    expect(error.status).toBe(403);
    expect(error.exitCode).toBe(1);
  });

  it('reads a field-keyed 403 as a rejected field', () => {
    const error = parseErrorEnvelope(403, { errors: [{ name: { code: 'launch.X', message: 'Bad request' } }] }, MESSAGES);

    expect(error.message).toBe('The request was not accepted: name is not valid.');
    expect(error.status).toBe(403);
  });

  it.each([
    ['an object that is not an envelope', { nope: true }],
    ['an empty string', ''],
    ['an HTML page', '<html><body>Forbidden</body></html>'],
    ['no body', undefined],
    ['an errors value that is not an array', { errors: 'Forbidden' }],
  ])('keeps the generic wording for a 403 carrying %s', (_label, body) => {
    const error = parseErrorEnvelope(403, body, MESSAGES);

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(error.status).toBe(403);
  });

  it.each([
    ['the environment limit on a project create', 'launch.ENVIRONMENT.LIMIT_REACHED', 'Environment limit has reached.'],
    ['the domain limit', 'launch.DOMAINS.LIMIT_REACHED', 'Domain limit reached.'],
  ])('keeps the service text of a 403 for %s when the map has no wording for its code', (_label, code, text) => {
    const error = parseErrorEnvelope(403, { errors: [{ code, message: text }] }, MESSAGES);

    expect(error.message).toBe(text);
    expect(error.code).toBe(code);
    expect(error.status).toBe(403);
    expect(error.exitCode).toBe(1);
  });

  it('words a 403 whose code is launch.FORBIDDEN_RESOURCE as needing an organization admin', () => {
    const error = parseErrorEnvelope(403, { errors: [{ code: 'launch.FORBIDDEN_RESOURCE', message: 'Forbidden' }] }, MESSAGES);

    expect(error.message).toBe('Permission denied. Ask an organization admin for access.');
  });

  it.each([
    ['a code', { code: 'launch.GIT_PROVIDER.FORBIDDEN', message: 'Access to git provider is forbidden.' }, 'Access to git provider is forbidden.'],
    ['a code-shaped message alone', { message: 'launch.GIT_PROVIDER.FORBIDDEN' }, 'launch.GIT_PROVIDER.FORBIDDEN'],
  ])('keeps the service text of a 403 naming a Git provider by %s when the map has no wording for it', (_label, entry, text) => {
    const body = { errors: [entry] };

    const error = parseErrorEnvelope(403, body, MESSAGES);

    expect(error.message).toBe(text);
    expect(error.status).toBe(403);
  });

  it('keeps a mapped code wording over the permission wording on a 403', () => {
    const error = parseErrorEnvelope(
      403,
      { errors: [{ code: 'launch.RESOURCE.DUPLICATE_NAME', message: 'Forbidden' }] },
      MESSAGES,
    );

    expect(error.message).toBe('Something of that name already exists.');
  });

  it.each([401, 404, 409])('leaves the API wording of a %i alone', (status) => {
    const error = parseErrorEnvelope(status, { errors: [{ code: 'launch.FORBIDDEN_RESOURCE', message: 'Forbidden Resource' }] }, MESSAGES);

    expect(error.message).toBe('Forbidden Resource');
  });

  it('returns undefined from messageForCode when no code is given', () => {
    expect(messageForCode(MESSAGES, undefined)).toBeUndefined();
  });

  it('returns undefined from messageForCode when the code is not in the dictionary', () => {
    expect(messageForCode(MESSAGES, 'launch.NOT.LISTED')).toBeUndefined();
  });

  it.each([
    ['a code directly under the prefix', 'launch.RESOURCE.ANYTHING', 'That resource could not be used.'],
    ['a code nested under the prefix', 'launch.RESOURCE.NESTED.CODE', 'That resource could not be used.'],
    ['a code outside the prefix', 'launch.OTHER.ANYTHING', undefined],
    ['the prefix without its trailing dot', 'launch.RESOURCE', undefined],
  ])('answers %s from a trailing-star entry', (_case, code, expected) => {
    const messages = { 'launch.RESOURCE.*': 'That resource could not be used.' };

    expect(messageForCode(messages, code)).toBe(expected);
  });

  it.each([
    ['the exact code', 'launch.RESOURCE.GONE', 'That resource is gone.'],
    ['another code under the same prefix', 'launch.RESOURCE.OTHER', 'That resource could not be used.'],
  ])('prefers the exact code over a trailing-star entry for %s', (_case, code, expected) => {
    const messages = {
      'launch.RESOURCE.*': 'That resource could not be used.',
      'launch.RESOURCE.GONE': 'That resource is gone.',
    };

    expect(messageForCode(messages, code)).toBe(expected);
  });

  it('uses a mapped message for a second listed code', () => {
    const error = parseErrorEnvelope(429, { errors: [{ code: 'launch.RESOURCE.LIMIT_REACHED', message: 'too many' }] }, MESSAGES);

    expect(error.message).toBe('That limit has been reached.');
    expect(error.code).toBe('launch.RESOURCE.LIMIT_REACHED');
    expect(error.status).toBe(429);
    expect(error.errors).toEqual([{ code: 'launch.RESOURCE.LIMIT_REACHED', message: 'too many' }]);
  });

  it('falls back to the status message when the sole error entry carries no code or message', () => {
    const error = parseErrorEnvelope(500, { errors: [{}] }, MESSAGES);

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.status).toBe(500);
    expect(error.errors).toEqual([{}]);
  });

  it.each([[{ errors: 'boom' }], [{ errors: {} }], [{ errors: null }]])(
    'treats a non-array errors field %p as no errors at all',
    (body) => {
      const error = parseErrorEnvelope(400, body, MESSAGES);

      expect(error.errors).toEqual([]);
      expect(error.code).toBe('launch.UNKNOWN');
      expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    },
  );

  it('keeps the errors array exactly as the server sent it, beside the readable entries', () => {
    const sent = [{}, 'deployment_uid is required', { error_message: 'x' }];

    const error = parseErrorEnvelope(400, { errors: sent }, MESSAGES);

    expect(error.errors).toEqual([{}, {}, {}]);
    expect(error.rawErrors).toEqual(sent);
    expect(parseErrorEnvelope(400, { status: 400 }, MESSAGES).rawErrors).toEqual([]);
  });

  it('records whether the body carried an errors array', () => {
    expect(parseErrorEnvelope(403, { errors: [] }, MESSAGES).enveloped).toBe(true);
    expect(parseErrorEnvelope(403, { status: 403 }, MESSAGES).enveloped).toBe(false);
    expect(new LaunchApiError(403, []).enveloped).toBe(true);
    expect(new LaunchApiError(403, [], {}, [], false).enveloped).toBe(false);
  });

  it('treats the entries of a hand-built error as what was sent', () => {
    expect(new LaunchApiError(400, [{ code: 'x' }]).rawErrors).toEqual([{ code: 'x' }]);
  });

  it('names the error LaunchApiError so it is recognisable once serialised', () => {
    const error = parseErrorEnvelope(404, { errors: [{ code: 'launch.RESOURCE.NOT_FOUND', message: 'x' }] }, MESSAGES);

    expect(error.name).toBe('LaunchApiError');
    expect(error).toBeInstanceOf(Error);
    expect(new LaunchApiError(500, []).name).toBe('LaunchApiError');
  });

  it('falls back to status when body is null or undefined', () => {
    const errorNull = parseErrorEnvelope(500, null, MESSAGES);
    const errorUndefined = parseErrorEnvelope(500, undefined, MESSAGES);

    expect(errorNull.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(errorNull.code).toBe('launch.UNKNOWN');
    expect(errorNull.status).toBe(500);
    expect(errorNull.errors).toEqual([]);

    expect(errorUndefined.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
    expect(errorUndefined.code).toBe('launch.UNKNOWN');
    expect(errorUndefined.status).toBe(500);
    expect(errorUndefined.errors).toEqual([]);
  });
});

describe('LaunchApiError exit code', () => {
  it('is a LaunchError that maps itself to the runtime exit code', () => {
    const error = parseErrorEnvelope(500, { errors: [] });

    expect(error).toBeInstanceOf(LaunchError);
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });
});

describe('diagnoseTransportError', () => {
  const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const key of PROXY_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of PROXY_ENV_KEYS) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
    jest.restoreAllMocks();
  });

  function withProxy(value: unknown) {
    return jest.spyOn(configHandler, 'get').mockImplementation((key: string) => (key === 'proxy' ? value : undefined));
  }

  it.each(PROXY_ERROR_CODES.map((code) => [code]))(
    'explains %s as a proxy failure when a proxy is configured',
    (code) => {
      withProxy({ protocol: 'http', host: 'corp.internal', port: 3128 });
      const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3128'), { code });

      const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

      expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
      expect(diagnosed).toBeInstanceOf(LaunchError);
      expect(diagnosed.name).toBe('LaunchNetworkError');
      expect(diagnosed.exitCode).toBe(EXIT_RUNTIME);
      expect(diagnosed.cause).toBe(cause);
      expect(diagnosed.message).toBe(
        'Proxy error: Unable to connect to proxy server at http://corp.internal:3128. Please verify your proxy configuration.',
      );
    },
  );

  it('explains an ERR_BAD_RESPONSE message even when the error carries no code', () => {
    withProxy(undefined);
    process.env.HTTPS_PROXY = 'http://corp.internal:3128';
    const cause = new Error('Request failed: ERR_BAD_RESPONSE');

    const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

    expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
    expect(diagnosed.message).toBe(
      'Proxy error: Unable to connect to proxy server at http://corp.internal:3128. Please verify your proxy configuration.',
    );
  });

  it('never puts proxy credentials into the message a user sees', () => {
    withProxy(undefined);
    const phrase = randomBytes(12).toString('hex');
    process.env.HTTPS_PROXY = `http://ops:${phrase}@corp.internal:3128`;
    const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3128'), { code: 'ECONNREFUSED' });

    const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

    expect(diagnosed.message).not.toContain(phrase);
    expect(diagnosed.message).not.toContain('ops:');
    expect(diagnosed.message).toBe(
      'Proxy error: Unable to connect to proxy server at http://corp.internal:3128. Please verify your proxy configuration.',
    );
  });

  it('marks a proxy diagnostic as not worth retrying', () => {
    withProxy({ protocol: 'http', host: 'corp.internal', port: 3128 });
    const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3128'), { code: 'ECONNREFUSED' });

    const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

    expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
    expect(diagnosed.retryable).toBe(false);
  });

  it.each(NETWORK_ERROR_CODES.map((code) => [code]))(
    'explains %s as an unreachable API when no proxy is configured',
    (code) => {
      withProxy(undefined);
      const cause = Object.assign(new Error('boom'), { code });

      const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

      expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
      expect(diagnosed).toBeInstanceOf(LaunchError);
      expect(diagnosed.name).toBe('LaunchNetworkError');
      expect(diagnosed.exitCode).toBe(EXIT_RUNTIME);
      expect(diagnosed.cause).toBe(cause);
      expect(diagnosed.retryable).toBe(true);
      expect(diagnosed.message).toBe(
        `Could not reach Launch. Check your network connection and try again.`,
      );
    },
  );

  it.each([['socket hang up'], ['timeout of 2000ms exceeded'], ['Network Error'], ['getaddrinfo EAI_AGAIN host']])(
    'explains the codeless failure %j by its message',
    (message) => {
      withProxy(undefined);
      const cause = new Error(message);

      const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

      expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
      expect(diagnosed.cause).toBe(cause);
      expect(diagnosed.retryable).toBe(true);
      expect(diagnosed.message).toBe('Could not reach Launch. Check your network connection and try again.');
    },
  );

  it('explains a reset socket as unreachable even when a proxy is configured but the failure is not proxy shaped', () => {
    withProxy({ protocol: 'http', host: 'corp.internal', port: 3128 });
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

    const diagnosed = diagnoseTransportError(cause) as LaunchNetworkError;

    expect(diagnosed).toBeInstanceOf(LaunchNetworkError);
    expect(diagnosed.retryable).toBe(true);
    expect(diagnosed.message).toBe(
      'Could not reach Launch. Check your network connection and try again.',
    );
  });

  it('returns a Launch error it was handed rather than wrapping it twice', () => {
    withProxy(undefined);
    const cause = new LaunchNetworkError('already explained', new Error('root'), true);

    expect(diagnoseTransportError(cause)).toBe(cause);
  });

  it.each([[null], [undefined], ['boom'], [{ code: 404 }], [new Error('Unexpected token < in JSON')]])(
    'passes a %p rejection through unchanged',
    (cause) => {
      withProxy({ protocol: 'http', host: 'corp.internal', port: 3128 });

      expect(diagnoseTransportError(cause)).toBe(cause);
    },
  );
});

describe('refusalError', () => {
  it('keeps a 403 expired-token body a LaunchApiError with its status and entries, worded as the session timeout', () => {
    const error = refusalError(403, { error_message: 'access token is invalid or expired' }, MESSAGES);

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(403);
    expect(error.errors).toEqual([]);
    expect(error.code).toBe('launch.UNKNOWN');
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe('The session has timed out. Run csdx auth:login to continue.');
  });

  it('words an enveloped 403 that is not an expired token as a permission failure', () => {
    const error = refusalError(403, { errors: [{ code: 'launch.FORBIDDEN_RESOURCE', message: 'Forbidden Resource' }] }, MESSAGES);

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.message).toBe('Permission denied. Ask an organization admin for access.');
  });

  it.each([401, 404, 500])('words a %i carrying the expired-token body as the generic failure, not a session timeout', (status) => {
    const error = refusalError(status, { error_message: 'access token is invalid or expired' }, MESSAGES);

    expect(error.message).toBe('The request failed. Try again; if it keeps happening, contact support.');
  });
});

describe('isForbiddenOrMissing', () => {
  it.each([403, 404])('is true for a %i the API answered', (status) => {
    expect(isForbiddenOrMissing(parseErrorEnvelope(status, { errors: [{ code: 'launch.X', message: 'text' }] }, {}))).toBe(true);
  });

  it.each([400, 401, 409, 429, 500, 503])('is false for a %i', (status) => {
    expect(isForbiddenOrMissing(parseErrorEnvelope(status, {}, {}))).toBe(false);
  });

  it('is false for a session-expired 403, so the user is told to log in', () => {
    const expired = refusalError(403, { error_message: 'The access token is invalid or expired' }, {});

    expect(expired.message).toBe(SESSION_TIMED_OUT_MESSAGE);
    expect(isForbiddenOrMissing(expired)).toBe(false);
  });

  it('is false for a failure that is not an API answer', () => {
    expect(isForbiddenOrMissing(new LaunchNetworkError('down', undefined, true))).toBe(false);
    expect(isForbiddenOrMissing(new Error('boom'))).toBe(false);
    expect(isForbiddenOrMissing(undefined)).toBe(false);
  });
});
