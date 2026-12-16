import { withoutControlCharacters } from './terminal-text';

describe('withoutControlCharacters', () => {
  it.each([
    ['plain text', 'fix: update the landing page', 'fix: update the landing page'],
    ['an empty string', '', ''],
    ['unicode and emoji', 'déploiement … — \u{1f680}', 'déploiement … — \u{1f680}'],
    ['a non-breaking space next to the C1 range', 'a b', 'a b'],
    ['a colour sequence', 'a\u001b[31mb\u001b[39m', 'ab'],
    ['a CSI erase-line sequence', 'a\u001b[2Kb', 'ab'],
    ['a CSI cursor-up sequence', 'a\u001b[1Ab', 'ab'],
    ['a CSI sequence with a private marker', 'a\u001b[?25lb', 'ab'],
    ['a C1 CSI sequence', 'a\u009b2Kb', 'ab'],
    ['an OSC 8 hyperlink ended by BEL', '\u001b]8;;https://evil.example\u0007text\u001b]8;;\u0007', 'text'],
    ['an OSC 8 hyperlink ended by ST', '\u001b]8;;https://evil.example\u001b\\text\u001b]8;;\u001b\\', 'text'],
    ['a C1 OSC 8 hyperlink', '\u009d8;;https://evil.example\u0007text\u009d8;;\u009c', 'text'],
    ['an OSC title sequence that never ends', 'a\u001b]0;title', 'a'],
    ['a CSI sequence with an intermediate byte', 'a\u001b[2 qb', 'ab'],
    ['a CSI sequence with a private prefix', 'a\u001b[>0cb', 'ab'],
    ['an APC string', 'a\u001b_payload\u001b\\b', 'ab'],
    ['a PM string', 'a\u001b^payload\u001b\\b', 'ab'],
    ['a lone ESC', 'a\u001bb', 'a b'],
    ['a trailing ESC', 'a\u001b', 'a '],
    ['a bell', 'a\u0007b', 'a b'],
    ['a backspace', 'a\u0008b', 'a b'],
    ['a carriage return', 'a\rb', 'a b'],
    ['a tab', 'a\tb', 'a b'],
    ['a delete', 'a\u007fb', 'a b'],
    ['a lone C1 control', 'a\u0085b', 'a b'],
    ['a run of mixed controls', 'a\u0007\u0008\r\n\t\u007f\u0085b', 'a b'],
  ])('should handle %s', (_name, value, expected) => {
    expect(withoutControlCharacters(value)).toBe(expected);
  });
});
