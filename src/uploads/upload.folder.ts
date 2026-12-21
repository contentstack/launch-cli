import type { Progress } from '../core/progress';
import { silentProgress, terminalProgress } from '../core/progress';
import type { ServiceContext } from '../core/service-context';
import { archiveDirectory } from './upload.archive';
import {
  PREPARING_ARCHIVE,
  UPLOAD_PROGRESS_LABEL,
  excludedPathLines,
  skippedLinkLines,
  tokenWarningLines,
} from './upload.presenter';
import { refuseArchiveOutsideLimits, uploadArchive } from './upload.transfer';
import type { SignedUploadUrl } from './types';
import type { UploadScope } from './uploads.api';

export class FolderUploader {
  constructor(private readonly services: ServiceContext) {}

  async upload(scope: UploadScope, folder: string, excludedFiles: readonly string[] = []): Promise<string> {
    this.services.ux.print(PREPARING_ARCHIVE);
    const archive = archiveDirectory(folder, excludedFiles);

    const lines = [
      ...excludedPathLines(archive.excluded),
      ...skippedLinkLines(archive.skippedLinks),
      ...tokenWarningLines(archive.tokenWarnings),
    ];

    for (const line of lines) {
      this.services.ux.print(line);
    }

    refuseArchiveOutsideLimits(archive.buffer.length);

    const signed = await this.services.api.uploads.signedUploadUrl(scope);
    await this.uploading(signed, archive.buffer);

    return signed.uploadUid;
  }

  private async uploading(signed: SignedUploadUrl, body: Buffer): Promise<void> {
    const progress = this.progress();

    try {
      await uploadArchive(signed, body, {
        onProgress: (sent, total) => {
          progress.start(total);
          progress.advance(sent);
        },
      });
    } finally {
      progress.stop();
    }
  }

  private progress(): Progress {
    return this.services.outputIsTTY === true ? terminalProgress(UPLOAD_PROGRESS_LABEL) : silentProgress;
  }
}
