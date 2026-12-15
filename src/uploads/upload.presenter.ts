import type { SkippedLink, SkippedLinkReason } from './upload.archive';

export const PREPARING_ARCHIVE = 'Preparing zip file...';

export const UPLOAD_PROGRESS_LABEL = 'Uploading project.zip';

const SKIPPED_LINK_WORDING: Record<SkippedLinkReason, string> = {
  outside: 'symbolic link(s) that point outside the project folder',
  loop: 'symbolic link(s) that point to a folder containing them',
  broken: 'broken symbolic link(s)',
};

export function skippedLinkLines(skippedLinks: readonly SkippedLink[]): string[] {
  return (Object.keys(SKIPPED_LINK_WORDING) as SkippedLinkReason[]).flatMap((reason) => {
    const paths = skippedLinks.filter((skipped) => skipped.reason === reason).map((skipped) => skipped.path);

    return paths.length === 0 ? [] : [`Skipping ${paths.length} ${SKIPPED_LINK_WORDING[reason]}: ${paths.join(', ')}`];
  });
}
