import { EXIT_RUNTIME } from '../core/constants';
import { SecretInputTimeoutError, createPipeExample } from './secrets.errors';

describe('SecretInputTimeoutError', () => {
  it('uses the singular for one second', () => {
    expect(new SecretInputTimeoutError(1).message).toContain('within 1 second, so');
  });

  it('says how long it waited and that nothing changed, exiting 1, and names no command when none is given', () => {
    const error = new SecretInputTimeoutError(30);

    expect(error.name).toBe('SecretInputTimeoutError');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.message).toBe(
      'No value arrived on standard input within 30 seconds, so nothing was changed. Pipe the value in on standard input.',
    );
    expect(error.message).not.toContain('csdx');
    expect(error.message).not.toContain('launch:secrets');
  });
});

describe('SecretInputTimeoutError from a create command', () => {
  it.each(['launch:env:create', 'launch:projects:create'])(
    'says to pipe the value into the same %s command with --secret <KEY>',
    (command) => {
      const error = new SecretInputTimeoutError(30, createPipeExample(command));

      expect(error.message).toBe(
        'No value arrived on standard input within 30 seconds, so nothing was changed. ' +
          `Pipe the value in, for example: printf '%s' "$TOKEN" | csdx ${command} <same flags> --secret <KEY>`,
      );
      expect(error.message).not.toContain('launch:secrets');
      expect(error.message).not.toContain('--yes');
    },
  );
});
