import { isIP } from 'net';

const HOSTNAME_MAX_LENGTH = 253;
const HOSTNAME_LABEL_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const NUMERIC_LABEL_PATTERN = /^\d+$/;

function isHostname(value: string): boolean {
  if (value.length > HOSTNAME_MAX_LENGTH) {
    return false;
  }
  const labels = value.split('.');
  const lastLabel = labels[labels.length - 1];
  return labels.every((label) => HOSTNAME_LABEL_PATTERN.test(label)) && !NUMERIC_LABEL_PATTERN.test(lastLabel);
}

export function isValidServingHost(value: string): boolean {
  return isIP(value) !== 0 || isHostname(value);
}
