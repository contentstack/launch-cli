import { UsageError } from '../core/errors';
import { detectEnvFile, readEnvFiles, refuseFolders } from './variable.files';

function deps(files: Record<string, string>, stdin = '') {
  const read: string[] = [];
  const stdinReads: number[] = [];

  return {
    read,
    stdinReads,
    reader: {
      readFile: async (path: string) => {
        read.push(path);

        if (!(path in files)) {
          throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
        }

        return files[path];
      },
      readStdin: async () => {
        stdinReads.push(1);
        return stdin;
      },
    },
  };
}

describe('variable files', () => {
  it('reads the named file as one source labelled with the path it was given', async () => {
    const { reader, read } = deps({ 'prod.env': 'B=2\nEMPTY=' });

    const sources = await readEnvFiles(['prod.env'], reader);

    expect(read).toEqual(['prod.env']);
    expect(sources).toEqual([{ label: 'prod.env', variables: [{ key: 'B', value: '2' }], skipped: ['EMPTY'] }]);
  });

  it('refuses more than one file before reading any', async () => {
    const { reader, read } = deps({ '.env': 'A=1', 'prod.env': 'B=2' });

    await expect(readEnvFiles(['.env', 'prod.env'], reader)).rejects.toThrow(UsageError);
    await expect(readEnvFiles(['.env', 'prod.env'], reader)).rejects.toThrow(
      'Multiple paths were passed to --dotenv. Pass a single path.',
    );
    expect(read).toEqual([]);
  });

  it('treats a dash as a file path like any other, never reading stdin', async () => {
    const { reader, stdinReads } = deps({}, 'A=1\nB=2');

    await expect(readEnvFiles(['-'], reader)).rejects.toThrow('--dotenv - was not found.');
    expect(stdinReads).toEqual([]);
  });

  it('names the path of a file that does not exist as a usage error', async () => {
    const { reader } = deps({});

    await expect(readEnvFiles(['missing.env'], reader)).rejects.toThrow(UsageError);
    await expect(readEnvFiles(['missing.env'], reader)).rejects.toThrow('--dotenv missing.env was not found.');
  });

  it('names a folder passed as the path as a usage error without the runtime error text', async () => {
    const folder = Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' });
    const reader = { readFile: async () => Promise.reject(folder) };

    const failure = await readEnvFiles(['site-folder'], reader).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('--dotenv site-folder is a folder. Pass the path to a dotenv file.');
    expect((failure as UsageError).message).not.toContain('EISDIR');
  });

  it.each([[['bad.env'], 'The dotenv file bad.env has an invalid format. Check that each line is KEY=value.']])('refuses a malformed line as a usage error naming where it is (%p)', async (paths, message) => {
    const { reader } = deps({ 'bad.env': 'A=1\nAPI_URL https://x' }, 'A=1\nAPI_URL https://x');

    await expect(readEnvFiles(paths, reader)).rejects.toThrow(UsageError);
    await expect(readEnvFiles(paths, reader)).rejects.toThrow(message);
  });

  it('labels a source with the name its reader gives the path, and keeps the path when the reader gives none', async () => {
    const reader = {
      readFile: async () => 'A=1\nB=',
      labelOf: (path: string) => (path === '-' ? 'standard input' : undefined),
    };

    const [fromStdin] = await readEnvFiles(['-'], reader);
    const [fromFile] = await readEnvFiles(['x.env'], reader);

    expect(fromStdin.label).toBe('standard input');
    expect(fromStdin.skipped).toEqual(['B']);
    expect(fromFile.label).toBe('x.env');
  });

  it('words a malformed line of the text on standard input as text, not as a file', async () => {
    const reader = { readFile: async () => 'API_URL https://x', labelOf: () => 'standard input' };

    await expect(readEnvFiles(['-'], reader)).rejects.toThrow(
      new UsageError('The dotenv text on standard input has an invalid format. Check that each line is KEY=value.'),
    );
  });

  it('lets a parse failure that is not a malformed line propagate unchanged', async () => {
    const reader = { readFile: async () => undefined as unknown as string };

    await expect(readEnvFiles(['.env'], reader)).rejects.toThrow(TypeError);
  });

  it('lets any other read failure propagate unchanged', async () => {
    const failure = Object.assign(new Error('EACCES'), { code: 'EACCES' });

    await expect(
      readEnvFiles(['.env'], { readFile: async () => Promise.reject(failure) }),
    ).rejects.toBe(failure);
  });

  it('refuses a path its reader reports as a folder, naming it, without reading any file', () => {
    const asked: string[] = [];
    const io = {
      isFolder: (path: string) => {
        asked.push(path);
        return path === 'site-folder';
      },
    };

    expect(() => refuseFolders(['site-folder'], io)).toThrow(
      new UsageError('--dotenv site-folder is a folder. Pass the path to a dotenv file.'),
    );
    expect(asked).toEqual(['site-folder']);
  });

  it('never treats a dash as a folder, because it names standard input', () => {
    const asked: string[] = [];
    const io = {
      isFolder: (path: string) => {
        asked.push(path);
        return true;
      },
    };

    expect(() => refuseFolders(['-'], io)).not.toThrow();
    expect(asked).toEqual([]);
  });

  it('lets a path that is not a folder pass, and passes every path when the reader cannot tell', () => {
    expect(() => refuseFolders(['prod.env'], { isFolder: () => false })).not.toThrow();
    expect(() => refuseFolders(['site-folder'], {})).not.toThrow();
    expect(() => refuseFolders([], { isFolder: () => true })).not.toThrow();
  });

  it('returns no sources for no paths', async () => {
    expect(await readEnvFiles([], deps({}).reader)).toEqual([]);
  });

  it('detects .env.local before .env under the data directory', () => {
    const asked: string[] = [];
    const exists = (path: string) => {
      asked.push(path);
      return true;
    };

    expect(detectEnvFile('/work', exists)).toBe('/work/.env.local');
    expect(asked).toEqual(['/work/.env.local']);
  });

  it('falls back to .env when there is no .env.local', () => {
    expect(detectEnvFile('/work', (path) => path === '/work/.env')).toBe('/work/.env');
  });

  it('skips a folder when it is told which paths are folders', () => {
    const exists = () => true;

    expect(detectEnvFile('/work', exists, (path) => path === '/work/.env.local')).toBe('/work/.env');
    expect(detectEnvFile('/work', exists, () => true)).toBeUndefined();
  });

  it('finds nothing when neither file is there', () => {
    expect(detectEnvFile('/work', () => false)).toBeUndefined();
  });
});
