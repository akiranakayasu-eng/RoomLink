import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';

async function roomLink(t, options) {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const root = await mkdtemp(join(tmpdir(), 'roomlink-ice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, ROOMLINK_LOCAL_PORT: String(port), ROOMLINK_MEETINGS_DIR: root };
  delete env.ROOMLINK_URL;
  delete env.ROOMLINK_ICE_SERVERS;
  if (options !== undefined) env.ROOMLINK_ICE_SERVERS = options;
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), env });
  const exited = once(child, 'close');
  t.after(async () => { child.kill(); await exited; });
  return { child, exited };
}

async function roomApis(t, configured) {
  const { child, exited } = await roomLink(t, configured);
  const output = await Promise.race([
    once(child.stdout, 'data').then(([data]) => data),
    exited.then(([code]) => { throw new Error('RoomLink exited early: ' + code); }),
  ]);
  const host = new URL(JSON.parse(output).room);
  const request = (endpoint, init) => fetch(new URL(endpoint, host), init);
  return {
    state: (key = host.hash.slice(1)) => request('/api/room/state', { headers: { Authorization: 'Bearer ' + key } }),
    ice: pin => request('/api/ice-servers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
    }),
  };
}

test('default ICE configuration is empty for both peers', async t => {
  const room = await roomApis(t);
  const host = await (await room.state()).json();
  assert.deepEqual(host.iceServers, []);
  assert.deepEqual(await (await room.ice(host.pin)).json(), { iceServers: [] });
});

test('configured ICE requires a host key or the correct join code and limits attempts', async t => {
  const servers = [
    { urls: 'stun:stun.example.invalid:3478' },
    { urls: ['turn:turn.example.invalid:3478?transport=tcp'], username: 'fixture', credential: 'sample' },
  ];
  const room = await roomApis(t, JSON.stringify(servers));
  const denied = await room.state('incorrect');
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).iceServers, undefined);
  const host = await (await room.state()).json();
  assert.deepEqual(host.iceServers, servers);
  const wrong = await room.ice('000000');
  assert.equal(wrong.status, 403);
  assert.equal((await wrong.json()).iceServers, undefined);
  assert.deepEqual(await (await room.ice(host.pin)).json(), { iceServers: servers });
  for (let attempt = 2; attempt < 12; attempt++) {
    assert.equal((await room.ice('000000')).status, 403);
  }
  const limited = await room.ice(host.pin);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).iceServers, undefined);
});

test('malformed ICE configuration fails before serving and omits values from errors', async t => {
  for (const value of ['not JSON', '{"urls":"stun:x"}', '[{"urls":"https://x","credential":"fixture-secret"}]', '[{"urls":[]}]']) {
    const { child, exited } = await roomLink(t, value);
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', data => { errors += data; });
    const [code] = await exited;
    assert.notEqual(code, 0);
    assert.match(errors, /ROOMLINK_ICE_SERVERS/);
    assert.doesNotMatch(errors, /fixture-secret/);
  }
});
