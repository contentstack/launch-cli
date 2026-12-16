import { isValidServingHost } from './serving-host';

describe('isValidServingHost', () => {
  it.each([
    { host: '127.0.0.1' },
    { host: '0.0.0.0' },
    { host: '192.168.1.20' },
    { host: '::1' },
    { host: '::' },
    { host: 'fe80::1' },
  ])('should accept the IP address "$host"', ({ host }) => {
    const isValid = isValidServingHost(host);

    expect(isValid).toBe(true);
  });

  it.each([
    { host: 'localhost' },
    { host: 'my-machine.local' },
    { host: 'host.docker.internal' },
    { host: 'a'.repeat(63) },
    { host: `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}` },
  ])('should accept the hostname "$host"', ({ host }) => {
    const isValid = isValidServingHost(host);

    expect(isValid).toBe(true);
  });

  it.each([
    { host: '' },
    { host: ' ' },
    { host: 'my host' },
    { host: 'http://localhost' },
    { host: 'host:3000' },
    { host: 'localhost/path' },
    { host: '[::1]' },
    { host: '-bad.example' },
    { host: 'bad-.example' },
    { host: 'a..b' },
    { host: 'localhost.' },
    { host: 'my_host' },
    { host: `${'a'.repeat(64)}.example` },
  ])('should reject "$host", which is neither an IP address nor a hostname', ({ host }) => {
    const isValid = isValidServingHost(host);

    expect(isValid).toBe(false);
  });

  it.each([{ host: '999.1.1.1' }, { host: '256.0.0.1' }, { host: '1.2.3' }, { host: 'example.123' }])(
    'should reject "$host", which ends in a number but is not an IP address',
    ({ host }) => {
      const isValid = isValidServingHost(host);

      expect(isValid).toBe(false);
    },
  );

  it('should reject a hostname longer than 253 characters', () => {
    const host = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`;

    const isValid = isValidServingHost(host);

    expect(host).toHaveLength(254);
    expect(isValid).toBe(false);
  });
});
