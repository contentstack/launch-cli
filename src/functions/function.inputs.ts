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
      'Use 0.0.0.0 to listen on every IPv4 interface, or :: on every interface.',
  }),
  'data-dir': coreFlags['data-dir'],
  type: Flags.string({
    options: ['cloud'],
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

const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const MAX_HOST_LENGTH = 253;

export function isValidHost(input: string): boolean {
  if (typeof input !== 'string') {
    return false;
  }

  if (isIP(input) !== 0) {
    return true;
  }

  return input.length <= MAX_HOST_LENGTH && input.split('.').every((label) => HOST_LABEL.test(label));
}
