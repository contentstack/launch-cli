import { Flags } from '@oclif/core';
import { isIP } from 'node:net';

import { coreFlags } from '../core/catalog';

export const DEFAULT_SERVE_PORT = '3000';

export const serveFlags = {
  port: Flags.string({
    default: DEFAULT_SERVE_PORT,
    env: 'PORT',
    description: 'Port number',
  }),
  host: Flags.string({
    description:
      'Address to listen on, an IP address or a hostname. Defaults to the loopback addresses 127.0.0.1 and ::1. ' +
      'Use 0.0.0.0 to listen on every IPv4 interface, or :: on every interface. ' +
      'Applies to cloud functions only: --type edge always listens on 127.0.0.1.',
    relationships: [{ type: 'none', flags: [{ name: 'type', when: async (flags) => flags.type === 'edge' }] }],
  }),
  'data-dir': coreFlags['data-dir'],
  type: Flags.string({
    options: ['cloud', 'edge'],
    description: 'Type of functions to serve',
  }),
};

export function isValidPort(input: string): boolean {
  if (typeof input !== 'string' || !/^\d+$/.test(input)) {
    return false;
  }

  const port = Number(input);
  return port <= 65535;
}

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]*)$/i;
const MAX_HOST_LENGTH = 253;

function isHostname(input: string): boolean {
  if (input.length > MAX_HOST_LENGTH) {
    return false;
  }

  const labels = input.split('.');
  return labels.every((label) => HOST_LABEL.test(label)) && !NUMERIC_LABEL.test(labels[labels.length - 1]);
}

export function isValidHost(input: string): boolean {
  return typeof input === 'string' && (isIP(input) !== 0 || isHostname(input));
}
