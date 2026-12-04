import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAudioQueue } from '../minutes/public/audio-queue.mjs';
import { appendAudio, createMeeting, meetingDir } from '../minutes/store.mjs';

test('failed audio is retried in order before proceeding to the next chunk', async () => {
  const sent = [];
  const warnings = [];
  const queue = createAudioQueue(async (seq, blob) => {
    sent.push([seq, await blob.text()]);
    if (sent.length === 1) throw new Error('simulated upload failure');
  }, pending => warnings.push(pending));
  queue.add(new Blob(['a']));
  queue.add(new Blob(['b']));
  assert.equal(await queue.flush(), false);
  assert.equal(queue.pending, 2);
  assert.equal(await queue.flush(), true);
  assert.equal(queue.pending, 0);
  assert.deepEqual(sent, [[0, 'a'], [0, 'a'], [1, 'b']]);
  assert.deepEqual(warnings, [2, 0, 0]);
});

test('a recovery download contains both uploaded and unsent audio', async () => {
  const queue = createAudioQueue(async seq => {
    if (seq === 1) throw new Error('simulated outage');
  });
  queue.add(new Blob(['header and audio']));
  queue.add(new Blob(['unsent']));
  assert.equal(await queue.flush(), false);
  assert.equal(queue.pending, 1);
  const recording = queue.recording('audio/webm');
  assert.equal(recording.type, 'audio/webm');
  assert.equal(await recording.text(), 'header and audiounsent');
});

test('numbered audio rejects gaps, deduplicates retries, and replaces a partial write', t => {
  const root = mkdtempSync(join(tmpdir(), 'rl-audio-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { id } = createMeeting(root, 'x');
  const file = join(meetingDir(root, id), 'audio.webm');
  assert.throws(() => appendAudio(root, id, 1, Buffer.from('b')), /0/);
  appendAudio(root, id, 0, Buffer.from('a'));
  assert.equal(appendAudio(root, id, 0, Buffer.from('a')).audioBytes, 1);
  appendFileSync(file, 'uncommitted');
  assert.equal(appendAudio(root, id, 1, Buffer.from('b')).audioBytes, 2);
  assert.equal(readFileSync(file, 'utf8'), 'ab');
});
