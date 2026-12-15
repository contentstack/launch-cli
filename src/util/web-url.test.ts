import { webUrlOf } from './web-url';

describe('webUrlOf', () => {
  it.each([
    ['bare.example.test', 'https://bare.example.test'],
    ['bare.example.test/app/', 'https://bare.example.test/app/'],
    ['  bare.example.test  ', 'https://bare.example.test'],
    ['http-api-ab12.contentstackapps.com', 'https://http-api-ab12.contentstackapps.com'],
  ])('should give a bare host an https scheme: %p', (raw, url) => {
    expect(webUrlOf(raw)).toBe(url);
  });

  it.each([
    ['https://secure.example.test', 'https://secure.example.test'],
    ['https://secure.example.test/app/?next=/', 'https://secure.example.test/app/?next=/'],
    ['  https://secure.example.test  ', 'https://secure.example.test'],
    ['HTTPS://secure.example.test', 'HTTPS://secure.example.test'],
    ['http://plain.example.test', 'http://plain.example.test'],
  ])('should keep a value that already has a web scheme: %p', (raw, url) => {
    expect(webUrlOf(raw)).toBe(url);
  });

  it.each([
    ['https-handler://x'],
    ['httpsx://x'],
    ['file:///etc/hosts'],
    ['vscode://extension/install'],
    ['ftp://files.example.test'],
    ['javascript://secure.example.test/%0Aalert(1)'],
  ])('should give no url for a value with a scheme that is not http or https: %p', (raw) => {
    expect(webUrlOf(raw)).toBeUndefined();
  });

  it.each([
    [undefined],
    [null],
    [42],
    [''],
    ['   '],
    ['/'],
    ['https://'],
    ['javascript:alert(1)'],
    ['https:evil'],
    ['data:text/html,hello'],
    ['bare.example.test --flag'],
  ])('should give no url for a value that is missing or is not a web address: %p', (raw) => {
    expect(webUrlOf(raw as string | undefined)).toBeUndefined();
  });

  it.each([
    ['localhost:3000', 'https:'],
    ['mailto:someone@example.test', 'https:'],
    ['//bare.example.test', 'https:'],
    ['https://secure.example.test', 'https:'],
    ['http://plain.example.test', 'http:'],
  ])('should only ever give a url that parses as http or https: %p', (raw, protocol) => {
    expect(new URL(webUrlOf(raw) as string).protocol).toBe(protocol);
  });
});
