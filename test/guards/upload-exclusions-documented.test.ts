import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT_ONLY_EXCLUDED_NAMES, UPLOAD_EXCLUDED_NAMES } from '../../src/uploads/upload.archive';

const SECTION_HEADING = '# What a file upload leaves out of the zip';
const KEPT_NAMES = ['.npmrc', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.gitignore'];

function fileUploadSection(): string {
  const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
  const start = readme.indexOf(`\n${SECTION_HEADING}\n`);
  const rest = start === -1 ? '' : readme.slice(start + 1 + SECTION_HEADING.length);
  const next = rest.search(/\n# /);

  return next === -1 ? rest : rest.slice(0, next);
}

describe('guard: the README lists what a file upload leaves out of the zip', () => {
  it('names every entry of the leave-out list, the root-only names and the kept names in the file-upload section', () => {
    const section = fileUploadSection();
    const expected = [...UPLOAD_EXCLUDED_NAMES, ...ROOT_ONLY_EXCLUDED_NAMES, ...KEPT_NAMES];

    const missing = expected.filter((name) => !section.includes(`\`${name}\``));

    expect(section).not.toBe('');
    expect(missing).toEqual([]);
  });

  it('warns that .env.* files are not uploaded and points to Launch environment variables', () => {
    const section = fileUploadSection();

    expect(section).toContain('Launch environment variables');
    expect(section).toContain('`.env.*`');
  });
});
