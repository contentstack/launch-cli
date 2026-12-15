import { stripVTControlCharacters } from 'node:util';

/* eslint-disable no-control-regex */
// stripVTControlCharacters leaves the payload of these sequences behind as visible text
const STRING_SEQUENCE =
  /(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c|$)/g;
const CSI_SEQUENCE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
/* eslint-enable no-control-regex */

const LAST_C0_CONTROL = 0x1f;
const FIRST_DELETE_OR_C1_CONTROL = 0x7f;
const LAST_C1_CONTROL = 0x9f;

function isControl(unit: string): boolean {
  const code = unit.charCodeAt(0);

  return code <= LAST_C0_CONTROL || (code >= FIRST_DELETE_OR_C1_CONTROL && code <= LAST_C1_CONTROL);
}

export function withoutControlCharacters(value: string): string {
  let text = '';
  let inRun = false;

  const withoutSequences = stripVTControlCharacters(value.replace(STRING_SEQUENCE, '').replace(CSI_SEQUENCE, ''));

  for (const unit of withoutSequences) {
    if (isControl(unit)) {
      text += inRun ? '' : ' ';
      inRun = true;
    } else {
      text += unit;
      inRun = false;
    }
  }

  return text;
}
