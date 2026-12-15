const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const WEB_PROTOCOLS = ['https:', 'http:'];

export function webUrlOf(raw: string | undefined): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const url = SCHEME.test(value) ? value : `https://${value}`;

  try {
    return WEB_PROTOCOLS.includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}
