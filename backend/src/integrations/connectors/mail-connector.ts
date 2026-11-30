import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import { connect } from 'node:tls';
import { Injectable } from '@nestjs/common';
import { ToolError } from './tool-error';

/** IMAP over TLS. The port is fixed: a mailbox login can never be pointed at another service. */
export const IMAPS_PORT = 993;
const CONNECT_TIMEOUT_MS = 20_000;

/** Opens the connection to a mail server. Tests replace it with a pretend mail server. */
export abstract class MailConnector {
  abstract open(host: string): Promise<Duplex>;
}

const refused = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  refused.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  refused.addSubnet(net, bits, 'ipv6');
}

/** An address on the public internet (never this machine, a private network or a reserved range). */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return isPublicAddress(mapped);
  if (family === 6 && /^::ffff:/i.test(address)) return false;
  return !refused.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

@Injectable()
export class TlsMailConnector extends MailConnector {
  async open(host: string): Promise<Duplex> {
    let addresses: Array<{ address: string }>;
    try {
      addresses = await lookup(host, { all: true });
    } catch {
      throw new ToolError('unavailable', 'The mail server name was not found');
    }
    // Every address must be public, and the connection goes to the very address checked (not looked up again), while
    // the certificate must still be for the name: a mail server name can never be used to reach the inside network.
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) throw new ToolError('unsafe_host', 'That mail server is not on the public internet');
    return new Promise<Duplex>((resolve, reject) => {
      const socket = connect({ host: addresses[0].address, port: IMAPS_PORT, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
      const fail = () => {
        socket.destroy();
        reject(new ToolError('unavailable', 'A secure connection to the mail server could not be made'));
      };
      socket.setTimeout(CONNECT_TIMEOUT_MS, fail);
      socket.once('error', fail);
      socket.once('secureConnect', () => {
        socket.setTimeout(0);
        socket.removeListener('error', fail);
        socket.on('error', () => socket.destroy());
        resolve(socket);
      });
    });
  }
}
