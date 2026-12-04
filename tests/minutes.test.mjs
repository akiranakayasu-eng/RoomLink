import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSrt, splitCommand, clock, buildPrompt } from '../minutes/process.mjs';
import { createMeeting, purgeOldAudio, listMeetings, readMeta, updateMeta } from '../minutes/store.mjs';
import { createMinutes } from '../minutes/server.mjs';

test('parseSrt / clock / splitCommand', () => {
  const srt = '1\n00:00:01,500 --> 00:00:04,000\nこんにちは\n\n2\n00:01:05,000 --> 00:01:08,000\n決めましょう\nはい\n';
  const s = parseSrt(srt);
  assert.equal(s.length, 2);
  assert.equal(s[0].start, 1.5);
  assert.equal(s[1].text, '決めましょう はい');
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
  assert.deepEqual(splitCommand('w -f "{audio}" -of {out}', { audio: '/a b/x.webm', out: '/o' }), ['w', '-f', '/a b/x.webm', '-of', '/o']);
});

test('prompt carries timestamps, slides and the no-invention rule', () => {
  const p = buildPrompt({ title: 'T', started: 'S' }, [{ start: 61, text: 'やります' }], [{ id: 's-0001', t: 5000 }]);
  assert.match(p, /\[1:01\] やります/);
  assert.match(p, /s-0001 @0:05/);
  assert.match(p, /書かない/);
});

test('purgeOldAudio removes only old audio', t => {
  const root = mkdtempSync(join(tmpdir(), 'rl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const m = createMeeting(root, 'x');
  const audio = join(root, m.id, 'audio.webm');
  writeFileSync(audio, 'a');
  const meta = JSON.parse(readFileSync(join(root, m.id, 'meeting.json')));
  writeFileSync(join(root, m.id, 'meeting.json'), JSON.stringify({ ...meta, status: 'done' }));
  assert.deepEqual(purgeOldAudio(root, 30), []);
  const old = new Date(Date.now() - 40 * 86_400_000);
  utimesSync(audio, old, old);
  assert.deepEqual(purgeOldAudio(root, 30), [m.id]);
  assert.equal(existsSync(audio), false);
  assert.equal(listMeetings(root).length, 1);
});

test('a meeting left in processing can be run again after a restart', t => {
  const root = mkdtempSync(join(tmpdir(), 'rl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const m = createMeeting(root, 'x');
  updateMeta(root, m.id, { status: 'processing' });
  createMinutes({ hostKey: 'k', reply() {}, env: { ROOMLINK_MEETINGS_DIR: root } });
  assert.equal(readMeta(root, m.id).status, 'error');
});

test('the minutes CLI processes a recording in a directory with spaces', t => {
  const root = mkdtempSync(join(tmpdir(), 'roomlink cli '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { id } = createMeeting(root, 'CLI test');
  writeFileSync(join(root, id, 'audio.webm'), 'fixture');
  updateMeta(root, id, { status: 'stopped' });
  const fake = join(root, 'fake whisper.mjs');
  writeFileSync(fake, `import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[2] + '.srt', '1\\n00:00:00,000 --> 00:00:01,000\\nHello from CLI\\n');`);
  const script = fileURLToPath(new URL('../minutes/process.mjs', import.meta.url));
  execFileSync(process.execPath, [script, id], {
    cwd: root,
    timeout: 15_000,
    env: { ...process.env, ROOMLINK_MEETINGS_DIR: root, ROOMLINK_STT: 'local',
      ROOMLINK_DELETE_AUDIO: '0', ANTHROPIC_API_KEY: '',
      ROOMLINK_WHISPER_CMD: `"${process.execPath}" "${fake}" {out}` },
  });
  assert.equal(readMeta(root, id).status, 'transcribed');
  assert.match(readFileSync(join(root, id, 'transcript.md'), 'utf8'), /Hello from CLI/);
});

test('end to end: record, slide, process, minutes.md; non-local and no-key are refused', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rl e2e '));
  const fake = join(dir, 'fake-whisper.mjs');
  writeFileSync(fake, `import {writeFileSync} from 'node:fs'; const out = process.argv[2];
writeFileSync(out + '.srt', '1\\n00:00:02,000 --> 00:00:05,000\\n来週までに資料を作ります\\n\\n2\\n00:01:00,000 --> 00:01:04,000\\n予算は承認されました\\n');`);
  const api = createServer((req, res) => {
    let b = ''; req.on('data', c => b += c);
    req.on('end', () => {
      const prompt = JSON.parse(b).messages[0].content;
      assert.match(prompt, /来週までに資料を作ります/);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: '## 要点\n- 資料\n\n## 場面ごとの要約\n### [0:02] 資料\n{{slide:s-0001}}\n{{slide:s-0099}}' }] }));
    });
  });
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  const port = 18700 + Math.floor(Math.random() * 500);
  const env = { ...process.env, ROOMLINK_LOCAL_PORT: String(port), ROOMLINK_MEETINGS_DIR: join(dir, 'm'),
    ROOMLINK_URL: '', ROOMLINK_STT: 'local', ROOMLINK_DELETE_AUDIO: '0',
    ROOMLINK_WHISPER_CMD: `"${process.execPath}" "${fake}" {out}`, ANTHROPIC_API_KEY: 'test', ROOMLINK_ANTHROPIC_URL: 'http://127.0.0.1:' + api.address().port };
  const server = spawn(process.execPath, ['server.mjs'], { env, cwd: new URL('..', import.meta.url) });
  const stopped = new Promise(resolve => server.once('close', resolve));
  t.after(async () => { await stopped; rmSync(dir, { recursive: true, force: true }); });
  try {
    const line = await new Promise((resolve, reject) => { server.stdout.once('data', d => resolve(d.toString())); server.once('exit', () => reject(new Error('exit'))); });
    const key = JSON.parse(line).room.split('#')[1];
    const base = 'http://127.0.0.1:' + port;
    const call = (path, init = {}) => fetch(base + path, { ...init, headers: { Authorization: 'Bearer ' + key, 'Sec-Fetch-Site': 'same-origin', ...init.headers } });
    assert.equal((await fetch(base + '/api/minutes/list')).status, 403);
    assert.equal((await call('/minutes')).status, 200);
    assert.equal((await call('/api/minutes/start', { method: 'POST', body: '{"title":"t"}' })).status, 400); // 同意なし
    const meeting = await (await call('/api/minutes/start', { method: 'POST', body: JSON.stringify({ title: '週次', consent: true }) })).json();
    assert.equal((await call(`/api/minutes/${meeting.id}/audio?seq=0`, { method: 'POST', body: Buffer.from('OGGDATA') })).status, 200);
    assert.equal((await call(`/api/minutes/${meeting.id}/audio?seq=2`, { method: 'POST', body: Buffer.from('gap') })).status, 400);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await call(`/api/minutes/${meeting.id}/audio?seq=1`, { method: 'POST', body: Buffer.from('x') });
      assert.equal(result.status, 200);
      assert.equal((await result.json()).bytes, 8);
    }
    assert.equal((await call(`/api/minutes/${meeting.id}/slide?t=5000`, { method: 'POST', body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) })).status, 200);
    assert.equal((await call(`/api/minutes/${meeting.id}/slide?t=6000`, { method: 'POST', body: Buffer.from('notjpeg') })).status, 400);
    assert.equal((await call(`/api/minutes/${meeting.id}/process`, { method: 'POST' })).status, 409); // 録音中
    await call(`/api/minutes/${meeting.id}/stop`, { method: 'POST', body: '{"audioChunks":2}' });
    assert.equal((await call(`/api/minutes/${meeting.id}/audio?seq=0`, { method: 'POST', body: Buffer.from('x') })).status, 200); // 保存済みの断片は停止後も重複しない
    assert.equal((await call(`/api/minutes/${meeting.id}/process`, { method: 'POST' })).status, 202);
    let status;
    for (let i = 0; i < 50; i++) { status = (await (await call('/api/minutes/' + meeting.id)).json()).status; if (status !== 'processing' && status !== 'stopped') break; await new Promise(r => setTimeout(r, 200)); }
    assert.equal(status, 'done');
    const minutes = await (await call(`/api/minutes/${meeting.id}/file/minutes.md`)).text();
    assert.match(minutes, /!\[s-0001\]\(slides\/s-0001\.jpg\)/);
    assert.doesNotMatch(minutes, /s-0099/);
    const transcript = await (await call(`/api/minutes/${meeting.id}/file/transcript.md`)).text();
    assert.match(transcript, /\*\*\[1:00\]\*\* 予算は承認されました/);
    assert.equal((await call(`/api/minutes/${meeting.id}/file/..%2Fmeeting.json`)).status, 404);
    assert.equal((await call('/api/minutes/' + meeting.id, { method: 'DELETE' })).status, 200);
    const incomplete = await (await call('/api/minutes/start', { method: 'POST', body: '{"consent":true}' })).json();
    const stopped = await (await call(`/api/minutes/${incomplete.id}/stop`, { method: 'POST', body: '{"audioChunks":1}' })).json();
    assert.equal(stopped.audioIncomplete, true);
    assert.equal((await call(`/api/minutes/${incomplete.id}/process`, { method: 'POST' })).status, 409);
  } finally { server.kill(); api.close(); }
});
