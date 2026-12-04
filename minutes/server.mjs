// 会議録の HTTP 窓口。server.mjs から呼ばれる。会議室の iMac / Windows 機の 127.0.0.1 だけで使える。
import { readFileSync, existsSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { addSlide, appendAudio, createMeeting, dataRoot, idPattern, listMeetings, meetingDir, purgeOldAudio,
  readMeta, readSlides, removeMeeting, updateMeta } from './store.mjs';
import { processMeeting } from './process.mjs';

const pub = name => readFileSync(new URL('./public/' + name, import.meta.url));
export const pages = new Map([
  ['/minutes', [pub('minutes.html'), 'text/html']],
  ['/minutes.js', [pub('minutes.js'), 'text/javascript']],
  ['/audio-queue.mjs', [pub('audio-queue.mjs'), 'text/javascript']],
  ['/minutes.css', [pub('minutes.css'), 'text/css']],
  ['/minutes-link.js', [pub('minutes-link.js'), 'text/javascript']],
]);

async function raw(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('送信データが大きすぎます。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createMinutes({ hostKey, reply, env = process.env }) {
  const root = dataRoot(env);
  const keepDays = Number(env.ROOMLINK_AUDIO_KEEP_DAYS ?? 30);
  const purge = () => { try { purgeOldAudio(root, keepDays); } catch {} };
  purge();
  setInterval(purge, 6 * 3600_000).unref();

  // 起動時に録音中のまま残った会議は「中断」にする。
  for (const m of listMeetings(root)) if (m.status === 'recording') updateMeta(root, m.id, { status: 'stopped', ended: new Date().toISOString() });
  // 処理中のまま残った会議は「失敗」に戻して、やり直せるようにする。
  for (const m of listMeetings(root)) if (m.status === 'processing') updateMeta(root, m.id, { status: 'error', error: '処理の途中で終了しました。もう一度「議事録を作る」を押してください。' });

  return async function handle(req, res, path, method) {
    if (!path.startsWith('/api/minutes')) return false;
    if (req.headers.authorization !== 'Bearer ' + hostKey) { reply(res, 403, { error: '会議録の画面は受信画面のリンクから開いてください。' }); return true; }
    const url = new URL(path, 'http://x');
    const p = url.pathname;
    try {
      if (method === 'GET' && p === '/api/minutes/info') {
        return reply(res, 200, { root, keepDays, stt: env.ROOMLINK_STT === 'openai' ? 'openai' : env.ROOMLINK_WHISPER_CMD ? 'local' : 'none',
          summary: Boolean(env.ANTHROPIC_API_KEY), deleteAudio: env.ROOMLINK_DELETE_AUDIO === '1' }), true;
      }
      if (method === 'GET' && p === '/api/minutes/list') return reply(res, 200, { meetings: listMeetings(root) }), true;
      if (method === 'POST' && p === '/api/minutes/start') {
        const data = JSON.parse((await raw(req, 4096)).toString('utf8') || '{}');
        if (data.consent !== true) return reply(res, 400, { error: '参加者への録音の知らせを確認してください。' }), true;
        return reply(res, 201, createMeeting(root, data.title)), true;
      }
      const m = /^\/api\/minutes\/(\d{8}-\d{6}-[a-f0-9]{6})(?:\/(audio|slide|stop|process|file\/(.+)))?$/.exec(p);
      if (!m || !idPattern.test(m[1])) return reply(res, 404, { error: '操作が見つかりません。' }), true;
      const id = m[1];
      const meta = readMeta(root, id);
      if (!meta) return reply(res, 404, { error: '会議が見つかりません。' }), true;
      const action = m[2]?.split('/')[0];
      if (!action && method === 'GET') return reply(res, 200, { ...meta, slideList: readSlides(root, id) }), true;
      if (!action && method === 'DELETE') { removeMeeting(root, id); return reply(res, 200, {}), true; }
      if (action === 'audio' && method === 'POST') {
        const seq = url.searchParams.get('seq') ?? '';
        if (!/^(0|[1-9]\d*)$/.test(seq) || !Number.isSafeInteger(Number(seq))) {
          return reply(res, 400, { error: '録音断片の番号が正しくありません。' }), true;
        }
        return reply(res, 200, { bytes: appendAudio(root, id, Number(seq), await raw(req, 8 << 20)).audioBytes }), true;
      }
      if (action === 'slide' && method === 'POST') {
        const buffer = await raw(req, 3 << 20);
        if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return reply(res, 400, { error: 'JPEG 画像が必要です。' }), true;
        return reply(res, 200, addSlide(root, id, Number(url.searchParams.get('t')) || 0, buffer)), true;
      }
      if (action === 'stop' && method === 'POST') {
        const data = JSON.parse((await raw(req, 4096)).toString('utf8') || '{}');
        const current = readMeta(root, id);
        if (current?.status === 'recording') {
          const incomplete = data.audioChunks !== undefined && data.audioChunks !== (current.audioChunks ?? 0);
          updateMeta(root, id, {
            status: incomplete ? 'error' : 'stopped', ended: new Date().toISOString(),
            ...(incomplete && { audioIncomplete: true, error: '録音をすべて受信できませんでした。' }),
          });
        }
        return reply(res, 200, readMeta(root, id)), true;
      }
      if (action === 'process' && method === 'POST') {
        if (meta.audioIncomplete || ['recording', 'processing'].includes(meta.status)) return reply(res, 409, { error: '今は処理できません。' }), true;
        processMeeting(root, id, { env, deleteAudio: env.ROOMLINK_DELETE_AUDIO === '1' }).catch(() => {});
        return reply(res, 202, {}), true;
      }
      if (action === 'file' && method === 'GET') {
        const name = m[3];
        if (!/^(minutes\.md|transcript\.md|slides\/s-\d{4}\.jpg)$/.test(name)) return reply(res, 404, { error: 'ファイルが見つかりません。' }), true;
        const file = join(meetingDir(root, id), name);
        if (!existsSync(file)) return reply(res, 404, { error: 'まだありません。' }), true;
        res.writeHead(200, { 'Content-Type': name.endsWith('.jpg') ? 'image/jpeg' : 'text/plain; charset=utf-8' });
        createReadStream(file).pipe(res);
        return true;
      }
      reply(res, 404, { error: '操作が見つかりません。' });
    } catch (error) {
      if (!res.headersSent && !res.destroyed) reply(res, 400, { error: String(error.message || '処理できませんでした。').slice(0, 200) });
    }
    return true;
  };
}
