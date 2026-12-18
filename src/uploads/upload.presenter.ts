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

export function excludedPathLines(excluded: readonly string[]): string[] {
  if (excluded.length === 0) {
    return [];
  }

  const topLevel = [...new Set(excluded.map((path) => path.split('/')[0]))].sort();

  return [`Leaving out ${excluded.length} blocked path(s): ${topLevel.join(', ')}`];
}

const TOKEN_WARNING_ADVICE =
  'Remove it and set the value as a Launch environment variable, then reference it as ${VAR} in the file.';

export function tokenWarningLines(tokenWarnings: readonly string[]): string[] {
  return tokenWarnings.map(
    (path) => `Warning: ${path} holds a literal token and will be uploaded. ${TOKEN_WARNING_ADVICE}`,
  );
}
