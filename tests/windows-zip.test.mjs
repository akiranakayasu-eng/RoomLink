import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('the Windows ZIP runs from an extracted folder and serves all room pages', { timeout: 45_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'roomlink zip '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const zip = join(root, 'download.zip');
  const extracted = join(root, 'extracted room');
  mkdirSync(extracted);
  execFileSync(process.execPath, ['build-windows.mjs', zip], {
    cwd: new URL('..', import.meta.url), timeout: 15_000,
  });
  const windows = process.platform === 'win32';
  const [unpack, args] = windows ? ['tar.exe', ['-xf', zip]] : ['unzip', ['-q', zip]];
  execFileSync(unpack, args, { cwd: extracted, timeout: 15_000 });

  assert.deepEqual(readdirSync(extracted).sort(), [
    'README.md', 'minutes', 'public', 'server.mjs', 'start-windows.bat', 'start.mjs',
  ].sort());
  assert.match(readFileSync(join(extracted, 'start-windows.bat'), 'utf8'), /Node\.js 22 or later is required/);

  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const app = spawn(process.execPath, ['start.mjs', '--no-open'], {
    cwd: extracted,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, ROOMLINK_URL: '', ROOMLINK_LOCAL_PORT: String(port),
      ROOMLINK_MEETINGS_DIR: join(root, 'meetings') },
  });
  const closed = once(app, 'close');
  const output = createInterface({ input: app.stdout });
  const base = 'http://127.0.0.1:' + port;
  try {
    await Promise.race([
      once(output, 'line'),
      closed.then(([code]) => { throw new Error('RoomLink exited early: ' + code); }),
    ]);
    for (const path of ['/room', '/meeting', '/minutes']) {
      const response = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200, path);
      assert.match(await response.text(), /<title>.*RoomLink|<title>RoomLink/);
    }
  } finally {
    output.close();
    if (windows && app.exitCode === null) {
      const killed = spawnSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
      if (killed.status !== 0) app.kill();
    } else {
      app.kill();
    }
    await closed;
  }
});
