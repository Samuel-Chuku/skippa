// Lets wallets that run inside a browser reach the game node, which itself listens only on 127.0.0.1.
// The node accepts WebSocket on its normal port; this passes the bytes through and limits who gets in,
// because every channel a stranger opens also locks 100 CKB of ours.
import type { IncomingMessage, Server } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Config } from './config.ts';
import { limiter } from './limit.ts';

export const DOOR_PATH = '/node';

export function openDoor(server: Server, cfg: Config, o: {
  node: { host: string; port: number };
  trustProxy: boolean;
  /** Channels outsiders hold with the game node, or null when that is not known. */
  outsideChannels: () => number | null;
}) {
  const perHour = limiter(cfg.doorPerIpHour, 3600_000);
  const open = new Map<Duplex, string>();

  const refuse = (socket: Duplex, status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    if (req.url !== DOOR_PATH || req.headers.upgrade?.toLowerCase() !== 'websocket') return refuse(socket, '404 Not Found');

    const forwarded = o.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : '';
    const ip = forwarded || req.socket.remoteAddress || 'unknown';
    const mine = [...open.values()].filter((v) => v === ip).length;
    if (mine >= cfg.doorPerIp || !perHour(ip)) return refuse(socket, '429 Too Many Requests');
    const held = o.outsideChannels();
    if (open.size >= cfg.doorTotal || held === null || held >= cfg.outsideChannels) return refuse(socket, '503 Service Unavailable');

    open.set(socket, ip);
    const node = connect(o.node);
    const stop = () => { open.delete(socket); socket.destroy(); node.destroy(); };
    const slow = setTimeout(stop, 5000);
    node.on('connect', () => {
      clearTimeout(slow);
      const keep = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'];
      const headers = keep.filter((k) => req.headers[k]).map((k) => `${k}: ${req.headers[k]}\r\n`).join('');
      node.write(`GET / HTTP/1.1\r\nhost: ${o.node.host}:${o.node.port}\r\n${headers}\r\n`);
      if (head.length) node.write(head);
      socket.pipe(node).pipe(socket);
    });
    node.setTimeout(cfg.doorIdleMs, stop);
    node.on('error', stop); node.on('close', stop); socket.on('close', stop);
  });

  return {
    connections: () => open.size,
    /** Someone already connected can still open channels, so past the hard limit everyone is let go. */
    enforce() {
      if ((o.outsideChannels() ?? 0) >= cfg.outsideChannelsHard) for (const s of open.keys()) s.destroy();
    },
  };
}
