import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect, createServer as tcp, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { defaults } from '../src/config.ts';
import { openDoor } from '../src/door.ts';

async function setup(over = {}, held: { n: number | null } = { n: 0 }) {
  const seen: string[] = [];
  const node = tcp((s) => { s.on('error', () => {}); s.on('data', (d) => { seen.push(d.toString()); s.write(seen.length === 1 || d.toString().startsWith('GET') ? 'HTTP/1.1 101 Switching Protocols\r\n\r\n' : 'echo:' + d); }); });
  node.listen(0, '127.0.0.1'); await once(node, 'listening');
  const server = createServer();
  const door = openDoor(server, { ...defaults, ...over }, { node: { host: '127.0.0.1', port: (node.address() as AddressInfo).port }, trustProxy: true, outsideChannels: () => held.n });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const all: ReturnType<typeof connect>[] = [];
  const knock = async (ip = '9.9.9.9', path = '/node') => {
    const c = connect((server.address() as AddressInfo).port, '127.0.0.1'); all.push(c); c.on('error', () => {});
    c.write(`GET ${path} HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-key: abc\r\ncookie: private\r\nx-forwarded-for: 1.1.1.1, ${ip}\r\n\r\n`);
    const [d] = await once(c, 'data');
    return { c, code: Number(String(d).split(' ')[1]) };
  };
  return { door, knock, seen, held, stop: () => { for (const c of all) c.destroy(); server.close(); node.close(); } };
}

test('door: passes a browser wallet through, both ways, without its other headers', async () => {
  const s = await setup();
  try {
    const { c, code } = await s.knock();
    assert.equal(code, 101);
    assert.match(s.seen[0]!, /^GET \/ HTTP/);
    assert.doesNotMatch(s.seen[0]!, /cookie|forwarded/);
    c.write('hi');
    assert.equal(String((await once(c, 'data'))[0]), 'echo:hi');
  } finally { s.stop(); }
});

test('door: any other path is refused', async () => {
  const s = await setup();
  try { assert.equal((await s.knock('9.9.9.9', '/stats')).code, 404); } finally { s.stop(); }
});

test('door: limits connections per address, and frees the place afterwards', async () => {
  const s = await setup({ doorPerIp: 1 });
  try {
    const a = await s.knock();
    assert.equal((await s.knock()).code, 429);
    assert.equal((await s.knock('8.8.8.8')).code, 101);
    a.c.destroy();
    while (s.door.connections() > 1) await new Promise((r) => setTimeout(r, 5));
    assert.equal((await s.knock()).code, 101);
  } finally { s.stop(); }
});

test('door: limits total connections and connections per hour', async () => {
  const s = await setup({ doorTotal: 1 });
  const t = await setup({ doorPerIpHour: 1, doorPerIp: 9 });
  try {
    await s.knock(); assert.equal((await s.knock('8.8.8.8')).code, 503);
    await t.knock(); assert.equal((await t.knock()).code, 429);
  } finally { s.stop(); t.stop(); }
});

test('door: shut when strangers hold too many channels, or the count is unknown; lets all go at the hard limit', async () => {
  const s = await setup({ outsideChannels: 2, outsideChannelsHard: 3 });
  try {
    const { c } = await s.knock();
    for (const n of [2, null]) { s.held.n = n; assert.equal((await s.knock()).code, 503); }
    s.door.enforce(); assert.equal(s.door.connections(), 1);
    s.held.n = 3; s.door.enforce();
    await once(c, 'close');
    assert.equal(s.door.connections(), 0);
  } finally { s.stop(); }
});
