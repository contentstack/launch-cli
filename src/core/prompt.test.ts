import { CancelledError, MissingInputError } from './errors';
import { MORE_CHOICES_HINT, PROMPT_PAGE_SIZE, askChoices, askOption, askSecret, askText, needInput } from './prompt';
import type { UxLike } from './prompt';
import type { ServiceContext } from './service-context';
import { promptLibrary } from './search-list';
import { colourTerminal, plain, throughRegistry } from '../../test/support/terminal';

const HINT = '\u001b[2m(Use ↑/↓ to see more options)\u001b[22m';

function numbered(count: number): { name: string; value: string }[] {
  return Array.from({ length: count }, (_, index) => ({ name: `Row ${index}`, value: `r${index}` }));
}

function lines(frame: string): string[] {
  return plain(frame).split('\n');
}

function rowsOf(frame: string): string[] {
  return lines(frame).filter((line) => /Row \d+$/.test(line));
}

function nameOf(row: string): string {
  return row.slice(row.lastIndexOf('Row '));
}

function cursorRows(rows: string[]): string[] {
  return rows.filter((row) => !row.startsWith(' '));
}

function scriptedUx(answers: unknown[]) {
  const asked: unknown[] = [];
  let index = 0;

  const ux: UxLike = {
    print: () => undefined,
    inquire: async (payload: unknown) => {
      asked.push(payload);
      const answer = answers[index];
      index += 1;
      return answer as never;
    },
  };

  return { ux, asked };
}

describe('prompt helpers', () => {
  let restoreColour: () => void;

  beforeEach(() => {
    restoreColour = colourTerminal({ tty: true });
  });

  afterEach(() => restoreColour());

  it('asks for free text and returns what was typed', async () => {
    const { asked, ux } = scriptedUx(['My Site']);

    await expect(askText(ux, 'Project name', 'suggested')).resolves.toBe('My Site');
    expect(asked).toEqual([
      { type: 'input', name: 'value', message: 'Project name', default: 'suggested', validate: expect.any(Function) },
    ]);
  });

  it('returns the answer without the spaces typed around it', async () => {
    const { ux } = scriptedUx(['  My Site  ']);

    await expect(askText(ux, 'Project name')).resolves.toBe('My Site');
  });

  it('refuses a blank answer at the prompt, so it is asked again rather than sent', async () => {
    const { asked, ux } = scriptedUx(['My Site']);

    await askText(ux, 'Project name');
    const { validate } = asked[0] as { validate: (value: string) => true | string };

    expect(validate('   ')).toBe('Project name can\'t be empty.');
  });

  it('words a blank answer with the empty message it is given instead of repeating the prompt', async () => {
    const { asked, ux } = scriptedUx(['A=1']);

    await askText(ux, 'Enter variables', undefined, undefined, 'Enter at least one variable.');
    const { validate } = asked[0] as { validate: (value: string) => true | string };

    expect(validate('   ')).toBe('Enter at least one variable.');
    expect(validate('A=1')).toBe(true);
  });

  it('lets real text through the prompt, and still holds it to the length limit when there is one', async () => {
    const { asked, ux } = scriptedUx(['abc', 'abc']);

    await askText(ux, 'Project name');
    await askText(ux, 'Project name', undefined, 3);
    const [unlimited, limited] = asked.map((payload) => (payload as { validate: (value: string) => true | string }).validate);

    expect(unlimited('My Site')).toBe(true);
    expect(limited('abc')).toBe(true);
    expect(limited('abcd')).toBe('Project name is too long. Enter 3 characters or fewer.');
  });

  it('cancels rather than accepting nothing at a text prompt', async () => {
    for (const answer of [undefined, null, '']) {
      const { ux } = scriptedUx([answer]);

      await expect(askText(ux, 'Project name')).rejects.toThrow(CancelledError);
    }
  });

  it('asks a fixed set of options as a list, which takes no typed text, and returns the one picked', async () => {
    const { asked, ux } = scriptedUx(['FileUpload']);
    const choices = [
      { name: 'GitHub', value: 'GitHub' },
      { name: 'FileUpload', value: 'FileUpload' },
    ];

    await expect(askOption(ux, 'Project type', choices, 'GitHub')).resolves.toBe('FileUpload');
    expect(asked[0]).toEqual({
      type: 'list',
      name: 'value',
      message: 'Project type',
      choices,
      default: 'GitHub',
      loop: false,
      pageSize: 2,
    });
  });

  it.each([
    [2, 2],
    [3, 3],
    [7, 7],
  ])('asks %i choices as they are, %i rows at a time, with no hint to scroll by', async (count, rows) => {
    const { asked, ux } = scriptedUx(['r0']);
    const choices = numbered(count);

    await askOption(ux, 'Pick one', choices);

    expect(asked[0]).toEqual({ type: 'list', name: 'value', message: 'Pick one', choices, default: undefined, loop: false, pageSize: rows });
    expect(PROMPT_PAGE_SIZE).toBe(7);
  });

  it.each([[8], [100]])(
    'asks %i choices seven rows at a time, each carrying the hint as its description under a dimming theme',
    async (count) => {
      const { asked, ux } = scriptedUx(['r0']);

      await askOption(ux, 'Pick one', numbered(count));

      expect(asked[0]).toEqual({
        type: 'list',
        name: 'value',
        message: 'Pick one',
        choices: numbered(count).map((choice) => ({ ...choice, description: MORE_CHOICES_HINT })),
        default: undefined,
        loop: false,
        pageSize: 7,
        theme: { style: { description: expect.any(Function) } },
      });
    },
  );

  it('dims the hint the way the paged search list does', async () => {
    const { asked, ux } = scriptedUx(['r0']);

    await askOption(ux, 'Pick one', numbered(8));
    const { theme } = asked[0] as { theme: { style: { description(text: string): string } } };

    expect(theme.style.description(MORE_CHOICES_HINT)).toBe(HINT);
  });

  it('cancels rather than accepting nothing at a list of options', async () => {
    const { ux } = scriptedUx([undefined]);

    await expect(askOption(ux, 'Project type', [{ name: 'a', value: 'a' }])).rejects.toThrow(CancelledError);
  });

  it('opens a long list on its first seven rows with the cursor on the first, the dimmed hint under them and inquirer\'s own tip kept', async () => {
    const { answer, first } = await throughRegistry((ux) => askOption(ux, 'Pick one', numbered(11)));

    const drawn = lines(first);
    const rows = rowsOf(first);
    expect(rows.map(nameOf)).toEqual(numbered(7).map((choice) => choice.name));
    expect(cursorRows(rows)).toEqual([rows[0]]);
    expect(first).not.toContain('Row 7');
    expect(first).toContain(HINT);
    expect(drawn.indexOf(MORE_CHOICES_HINT)).toBeGreaterThan(drawn.indexOf(rows[6]));
    expect(drawn.at(-1)).toContain('↑↓ navigate');
    expect(answer).toBe('r0');
  });

  it.each([
    ['list', (ux: UxLike): Promise<unknown> => askOption(ux, 'Pick', numbered(3))],
    ['checklist', (ux: UxLike): Promise<unknown> => askChoices(ux, 'Pick', numbered(3), { requireOne: false })],
  ])('shows every row of a three-choice %s and no hint', async (_, ask) => {
    const { first } = await throughRegistry(ask);

    expect(rowsOf(first)).toHaveLength(3);
    expect(first).not.toContain(MORE_CHOICES_HINT);
  });

  it.each([
    ['list', (ux: UxLike): Promise<unknown> => askOption(ux, 'Pick', numbered(7))],
    ['checklist', (ux: UxLike): Promise<unknown> => askChoices(ux, 'Pick', numbered(7), { requireOne: false })],
  ])('shows every row of a seven-choice %s and no hint', async (_, ask) => {
    const { first } = await throughRegistry(ask);

    expect(rowsOf(first)).toHaveLength(7);
    expect(first).not.toContain(MORE_CHOICES_HINT);
  });

  it.each([
    ['list', (ux: UxLike): Promise<unknown> => askOption(ux, 'Pick', numbered(8))],
    ['checklist', (ux: UxLike): Promise<unknown> => askChoices(ux, 'Pick', numbered(8), { requireOne: false })],
  ])('shows seven rows and the hint for an eight-choice %s', async (_, ask) => {
    const { first } = await throughRegistry(ask);

    expect(rowsOf(first)).toHaveLength(7);
    expect(first).not.toContain('Row 7');
    expect(first).toContain(HINT);
  });

  it('opens a long list on the last page with the cursor on the last row when that is the initial choice', async () => {
    const { answer, first } = await throughRegistry((ux) => askOption(ux, 'Pick', numbered(11), 'r10'));

    const rows = rowsOf(first);
    expect(rows.map(nameOf)).toEqual(numbered(11).slice(4).map((choice) => choice.name));
    expect(cursorRows(rows)).toEqual([rows[6]]);
    expect(nameOf(rows[6])).toBe('Row 10');
    expect(first).toContain(HINT);
    expect(answer).toBe('r10');
  });

  it.each([
    ['list', (ux: UxLike): Promise<unknown> => askOption(ux, 'Pick', numbered(11))],
    ['checklist', (ux: UxLike): Promise<unknown> => askChoices(ux, 'Pick', numbered(11), { requireOne: false })],
  ])('leaves only the question and the answer on screen once a %s is answered', async (_, ask) => {
    const { rest } = await throughRegistry(ask);

    const done = plain(rest).split('\n').filter((line) => line.trim() !== '').at(-1);
    expect(done).toMatch(/^\S+ Pick/);
    expect(rest).not.toContain(MORE_CHOICES_HINT);
    expect(done).not.toContain('Row 1');
  });

  it('takes the first frame only once the message has been drawn and the output has gone quiet, however the prompt splits its drawing', async () => {
    const prompts = promptLibrary().prompt.prompts as Record<string, unknown>;
    prompts.chunked = (_config: unknown, { input, output }: { input: NodeJS.EventEmitter; output: NodeJS.WritableStream }) =>
      new Promise((resolve) => {
        output.write('\u001b[?25l');
        setTimeout(() => output.write('? Pick one\n'), 5);
        setTimeout(() => output.write('> Row 0\n  Row 1'), 15);
        input.once('data', () => resolve('done'));
      });

    const { answer, first } = await throughRegistry((ux) =>
      ux.inquire<string>({ type: 'chunked', name: 'value', message: 'Pick one' }),
    ).finally(() => delete prompts.chunked);

    expect(plain(first)).toBe('? Pick one\n> Row 0\n  Row 1');
    expect(answer).toBe('done');
  });

  it('rejects with the frames drawn so far when the prompt never draws its message', async () => {
    const prompts = promptLibrary().prompt.prompts as Record<string, unknown>;
    prompts.silent = (_config: unknown, { output }: { output: NodeJS.WritableStream }) =>
      new Promise(() => output.write('\u001b[?25l'));

    const failure = throughRegistry((ux) => ux.inquire({ type: 'silent', name: 'value', message: 'Pick one' }), ['\r'], 50)
      .finally(() => delete prompts.silent);

    await expect(failure).rejects.toThrow('did not draw "Pick one" within 50ms; drawn so far: ["\\u001b[?25l"]');
  });

  it.each([
    ['NO_COLOR is set', { tty: true, noColor: '1' }],
    ['the output is not a terminal', { tty: false }],
  ])('draws the hint without colour codes when %s', async (_, colour) => {
    restoreColour();
    restoreColour = colourTerminal(colour);

    const { first } = await throughRegistry((ux) => askOption(ux, 'Pick one', numbered(11)));

    expect(plain(first)).toContain(MORE_CHOICES_HINT);
    expect(first).not.toContain(`\u001b[2m${MORE_CHOICES_HINT}`);
    expect(first).not.toContain(`${MORE_CHOICES_HINT}\u001b[22m`);
  });

  it('rejects with the prompt\'s own error rather than waiting for a frame when it fails before drawing anything', async () => {
    await expect(throughRegistry((ux) => askOption(ux, 'Pick', []))).rejects.toThrow('No selectable choices');
  });
});

describe('askSecret', () => {
  it('asks with a masked password prompt and returns exactly what was typed, spaces included', async () => {
    const { asked, ux } = scriptedUx([' s3cret ']);

    await expect(askSecret(ux, 'Password')).resolves.toBe(' s3cret ');
    expect(asked).toEqual([
      { type: 'password', name: 'value', message: 'Password', mask: '*', validate: expect.any(Function) },
    ]);
  });

  it('refuses a blank answer at the prompt without echoing anything typed', async () => {
    const { asked, ux } = scriptedUx(['s3cret']);

    await askSecret(ux, 'Password');
    const validate = (asked[0] as { validate(value: string): true | string }).validate;

    expect(validate('   ')).toBe("Password can't be empty.");
    expect(validate('')).toBe("Password can't be empty.");
    expect(validate('x')).toBe(true);
  });

  it('cancels when the prompt is dismissed without an answer', async () => {
    const { ux } = scriptedUx([undefined]);

    await expect(askSecret(ux, 'Password')).rejects.toBeInstanceOf(CancelledError);
  });
});

const ON_TERMINAL = { isTTY: true } as ServiceContext;
const OFF_TERMINAL = { isTTY: false } as ServiceContext;

describe('needInput', () => {
  it('returns the supplied value without asking, terminal or not', async () => {
    const ask = jest.fn(async () => 'asked');

    await expect(needInput(ON_TERMINAL, 'name', 'given', ask)).resolves.toBe('given');
    await expect(needInput(OFF_TERMINAL, 'name', 'given', ask)).resolves.toBe('given');
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks on a terminal when nothing was supplied', async () => {
    await expect(needInput(ON_TERMINAL, 'name', undefined, async () => 'asked')).resolves.toBe('asked');
  });

  it('refuses with a missing-input error naming only the terminal remedy when nothing was supplied off a terminal', async () => {
    const ask = jest.fn(async () => 'asked');

    const failure = await needInput(OFF_TERMINAL, 'name', undefined, ask).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MissingInputError);
    expect(failure).toEqual(new MissingInputError('name', { config: false }));
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('askChoices', () => {
  let restoreColour: () => void;

  beforeEach(() => {
    restoreColour = colourTerminal({ tty: true });
  });

  afterEach(() => restoreColour());

  it('asks with a checkbox prompt and returns the values ticked', async () => {
    const { asked, ux } = scriptedUx([['b', 'c']]);
    const choices = [
      { name: 'A', value: 'a' },
      { name: 'B', value: 'b' },
      { name: 'C', value: 'c' },
    ];

    await expect(askChoices(ux, 'Which ones?', choices)).resolves.toEqual(['b', 'c']);
    expect(asked).toEqual([
      {
        type: 'checkbox',
        name: 'value',
        message: 'Which ones?',
        choices,
        loop: false,
        pageSize: 3,
        validate: expect.any(Function),
      },
    ]);
  });

  it('asks a checklist of eight choices seven rows at a time, each carrying the hint as its description under a dimming theme', async () => {
    const { asked, ux } = scriptedUx([['r0']]);

    await askChoices(ux, 'Which ones?', numbered(8));

    expect(asked).toEqual([
      {
        type: 'checkbox',
        name: 'value',
        message: 'Which ones?',
        choices: numbered(8).map((choice) => ({ ...choice, description: MORE_CHOICES_HINT })),
        loop: false,
        pageSize: 7,
        theme: { style: { description: expect.any(Function) } },
        validate: expect.any(Function),
      },
    ]);
  });

  it('refuses to go on with nothing ticked, saying how to tick, and accepts any ticked answer', async () => {
    const { asked, ux } = scriptedUx([['a']]);

    await askChoices(ux, 'Which ones?', [{ name: 'A', value: 'a' }]);
    const validate = (asked[0] as { validate(value: unknown): true | string }).validate;

    expect(validate([])).toBe('Select at least one with <space>, then press <enter>.');
    expect(validate(undefined)).toBe('Select at least one with <space>, then press <enter>.');
    expect(validate(['a'])).toBe(true);
  });

  it('accepts an empty answer when one is not required', async () => {
    const { asked, ux } = scriptedUx([[]]);

    await askChoices(ux, 'Which ones?', [{ name: 'A', value: 'a' }], { requireOne: false });
    const validate = (asked[0] as { validate(value: unknown): true | string }).validate;

    expect(validate([])).toBe(true);
    expect(validate(undefined)).toBe(true);
  });

  it.each([[[]], [undefined], ['b']])('answers no choice at all when the prompt returns %p', async (answer) => {
    const { ux } = scriptedUx([answer]);

    await expect(askChoices(ux, 'Which ones?', [{ name: 'B', value: 'b' }])).resolves.toEqual([]);
  });

  it('shows the dimmed hint under the first seven rows of a long checklist and keeps inquirer\'s own tip', async () => {
    const { first } = await throughRegistry((ux) => askChoices(ux, 'Pick some', numbered(11), { requireOne: false }));

    const drawn = lines(first);
    const rows = rowsOf(first);
    expect(rows).toHaveLength(7);
    expect(first).not.toContain('Row 7');
    expect(first).toContain(HINT);
    expect(drawn.indexOf(MORE_CHOICES_HINT)).toBeGreaterThan(drawn.indexOf(rows[6]));
    expect(drawn.at(-1)).toContain('space select');
  });

  it('opens a checklist on its first page, in order, with the cursor on the first row', async () => {
    const { first } = await throughRegistry((ux) => askChoices(ux, 'Pick some', numbered(11), { requireOne: false }));

    const rows = rowsOf(first);
    expect(rows.map(nameOf)).toEqual(numbered(7).map((choice) => choice.name));
    expect(cursorRows(rows)).toEqual([rows[0]]);
    expect(first).not.toContain('Row 7');
  });
});
