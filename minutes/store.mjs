// 会議録の保存先と、会議フォルダの読み書き。依存パッケージなし。
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, statSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export function dataRoot(env = process.env) {
  if (env.ROOMLINK_MEETINGS_DIR) return env.ROOMLINK_MEETINGS_DIR;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'RoomLink', 'meetings');
  if (process.platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'RoomLink', 'meetings');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'roomlink', 'meetings');
}

export const idPattern = /^\d{8}-\d{6}-[a-f0-9]{6}$/;

export function createMeeting(root, title, now = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const id = `${stamp}-${randomBytes(3).toString('hex')}`;
  const dir = join(root, id);
  mkdirSync(join(dir, 'slides'), { recursive: true, mode: 0o700 });
  const meta = { id, title: String(title || '').slice(0, 80) || '会議', started: now.toISOString(), ended: null, status: 'recording', consent: true, audioBytes: 0, slides: 0 };
  writeMeta(root, id, meta);
  writeFileSync(join(dir, 'slides.json'), '[]', { mode: 0o600 });
  return meta;
}

export const meetingDir = (root, id) => {
  if (!idPattern.test(id)) throw new Error('会議の ID が正しくありません。');
  return join(root, id);
};

export function readMeta(root, id) {
  const file = join(meetingDir(root, id), 'meeting.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function writeMeta(root, id, meta) {
  writeFileSync(join(meetingDir(root, id), 'meeting.json'), JSON.stringify(meta, null, 2), { mode: 0o600 });
}

export function updateMeta(root, id, patch) {
  const meta = { ...readMeta(root, id), ...patch };
  writeMeta(root, id, meta);
  return meta;
}

export function listMeetings(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root).filter(n => idPattern.test(n)).map(n => readMeta(root, n)).filter(Boolean)
    .sort((a, b) => b.started.localeCompare(a.started));
}

export function appendAudio(root, id, buffer) {
  const meta = readMeta(root, id);
  if (!meta || meta.status !== 'recording') throw new Error('この会議は録音中ではありません。');
  appendFileSync(join(meetingDir(root, id), 'audio.webm'), buffer, { mode: 0o600 });
  return updateMeta(root, id, { audioBytes: meta.audioBytes + buffer.length });
}

export function readSlides(root, id) {
  const file = join(meetingDir(root, id), 'slides.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
}

export function addSlide(root, id, ms, buffer) {
  const meta = readMeta(root, id);
  if (!meta || meta.status !== 'recording') throw new Error('この会議は録音中ではありません。');
  const slides = readSlides(root, id);
  if (slides.length >= 500) throw new Error('スライドの枚数が上限（500）に達しました。');
  const name = 's-' + String(slides.length + 1).padStart(4, '0');
  writeFileSync(join(meetingDir(root, id), 'slides', name + '.jpg'), buffer, { mode: 0o600 });
  slides.push({ id: name, t: Math.max(0, Math.round(ms)) });
  writeFileSync(join(meetingDir(root, id), 'slides.json'), JSON.stringify(slides), { mode: 0o600 });
  updateMeta(root, id, { slides: slides.length });
  return slides[slides.length - 1];
}

export function removeMeeting(root, id) {
  rmSync(meetingDir(root, id), { recursive: true, force: true });
}

// 保存期限（日）を過ぎた音声だけを消す。要約・スライドは残す。
export function purgeOldAudio(root, days) {
  if (!(days > 0) || !existsSync(root)) return [];
  const cutoff = Date.now() - days * 86_400_000;
  const removed = [];
  for (const meta of listMeetings(root)) {
    const audio = join(meetingDir(root, meta.id), 'audio.webm');
    if (meta.status !== 'recording' && existsSync(audio) && statSync(audio).mtimeMs < cutoff) {
      rmSync(audio, { force: true });
      removed.push(meta.id);
    }
  }
  return removed;
}
