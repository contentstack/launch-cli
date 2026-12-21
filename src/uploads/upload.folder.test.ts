import { randomBytes, randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ServiceContext } from '../core/service-context';
import type { ApiSurface } from '../resources';

jest.mock('./upload.transfer', () => ({
  ...jest.requireActual('./upload.transfer'),
  uploadArchive: jest.fn(async () => undefined),
}));

import * as archiveModule from './upload.archive';
import { FolderUploader } from './upload.folder';
import { MAX_UPLOAD_BYTES, uploadArchive } from './upload.transfer';

const SIGNED = { uploadUrl: 'https://uploads.example.test/x', uploadUid: 'upload-uid' };

let folder: string;
let outside: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'launch-upload-folder-'));
  outside = mkdtempSync(join(tmpdir(), 'launch-upload-folder-outside-'));
  writeFileSync(join(folder, 'index.html'), `<h1>site</h1><!-- ${randomBytes(2048).toString('hex')} -->`);
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function uploader() {
  const asked: unknown[] = [];
  const printed: string[] = [];
  const api = {
    uploads: {
      signedUploadUrl: async (scope: unknown) => {
        asked.push(scope);
        return SIGNED;
      },
    },
  } as unknown as ApiSurface;
  const services: ServiceContext = {
    api,
    ux: { print: (line: string) => printed.push(line), inquire: async () => undefined as never },
    isTTY: false,
    outputIsTTY: false,
  };

  return { uploader: new FolderUploader(services), asked, printed };
}

describe('FolderUploader', () => {
  it.each([
    [{ org: 'org1' }],
    [{ org: 'org1', project: 'p1' }],
    [{ org: 'org1', project: 'p1', environment: 'e1' }],
  ])('asks for the upload url in the scope %j and hands back its upload uid', async (scope) => {
    const { uploader: folderUploader, asked } = uploader();

    const uploadUid = await folderUploader.upload(scope, folder);

    expect(asked).toEqual([scope]);
    expect(uploadUid).toBe('upload-uid');
    expect(uploadArchive).toHaveBeenCalledWith(SIGNED, expect.any(Buffer), expect.anything());
  });

  it('prints one line per reason for the links it skipped, after the preparing line and before it uploads', async () => {
    symlinkSync(outside, join(folder, 'shared'), 'dir');
    symlinkSync('missing.html', join(folder, 'old.html'), 'file');
    symlinkSync('.', join(folder, 'self'), 'dir');
    const { uploader: folderUploader, printed } = uploader();
    let printedBeforeUpload: string[] = [];
    (uploadArchive as jest.Mock).mockImplementationOnce(async () => {
      printedBeforeUpload = [...printed];
    });

    await folderUploader.upload({ org: 'org1' }, folder);

    const expected = [
      'Preparing zip file...',
      'Skipping 1 symbolic link(s) that point outside the project folder: shared',
      'Skipping 1 symbolic link(s) that point to a folder containing them: self',
      'Skipping 1 broken symbolic link(s): old.html',
    ];
    expect(printed).toEqual(expected);
    expect(printedBeforeUpload).toEqual(expected);
    expect(uploadArchive).toHaveBeenCalledWith(SIGNED, expect.any(Buffer), expect.anything());
  });

  it('prints what it left out, then the skipped links, then the token warnings, in that order and before it uploads, without the token', async () => {
    const token = randomUUID();
    writeFileSync(join(folder, '.env.production'), 'x');
    mkdirSync(join(folder, 'node_modules/x'), { recursive: true });
    writeFileSync(join(folder, 'node_modules/x/index.js'), 'x');
    symlinkSync(outside, join(folder, 'shared'), 'dir');
    writeFileSync(join(folder, '.npmrc'), `//registry.npmjs.org/:_authToken=${token}\n`);
    const { uploader: folderUploader, printed } = uploader();
    let printedBeforeUpload: string[] = [];
    (uploadArchive as jest.Mock).mockImplementationOnce(async () => {
      printedBeforeUpload = [...printed];
    });

    await folderUploader.upload({ org: 'org1' }, folder);

    const expected = [
      'Preparing zip file...',
      'Leaving out 2 blocked path(s): .env.production, node_modules',
      'Skipping 1 symbolic link(s) that point outside the project folder: shared',
      'Warning: .npmrc holds a literal token and will be uploaded. Remove it and set the value as a Launch environment variable, then reference it as ${VAR} in the file.',
    ];
    expect(printed).toEqual(expected);
    expect(printedBeforeUpload).toEqual(expected);
    expect(printed.join('\n')).not.toContain(token);
  });

  it('prints only the preparing line, and uploads the link, when every link it found points inside the project', async () => {
    symlinkSync('index.html', join(folder, 'home.html'), 'file');
    const { uploader: folderUploader, printed } = uploader();

    await folderUploader.upload({ org: 'org1' }, folder);

    const uploaded = (uploadArchive as jest.Mock).mock.calls.at(-1)?.[1] as Buffer;
    expect(printed).toEqual(['Preparing zip file...']);
    expect(
      new AdmZip(uploaded)
        .getEntries()
        .map((entry) => entry.entryName)
        .sort(),
    ).toEqual(['home.html', 'index.html']);
  });

  it('still says what it left out, which links it skipped and which files hold a token when the archive is refused for its size, and asks for no upload url', async () => {
    (uploadArchive as jest.Mock).mockClear();
    const archived = jest.spyOn(archiveModule, 'archiveDirectory').mockReturnValue({
      buffer: { length: MAX_UPLOAD_BYTES + 1 } as Buffer,
      entries: ['index.html'],
      skippedLinks: [{ path: 'shared', reason: 'outside' }],
      excluded: ['.env'],
      tokenWarnings: ['.npmrc'],
    });
    const { uploader: folderUploader, printed, asked } = uploader();

    const failure = await folderUploader.upload({ org: 'org1' }, folder).catch((error: Error) => error);

    expect(archived).toHaveBeenCalledWith(folder, []);
    expect((failure as Error).message).toContain('above the 100 MB maximum for an upload');
    expect(printed).toEqual([
      'Preparing zip file...',
      'Leaving out 1 blocked path(s): .env',
      'Skipping 1 symbolic link(s) that point outside the project folder: shared',
      'Warning: .npmrc holds a literal token and will be uploaded. Remove it and set the value as a Launch environment variable, then reference it as ${VAR} in the file.',
    ]);
    expect(asked).toEqual([]);
    expect(uploadArchive).not.toHaveBeenCalled();
  });
});
