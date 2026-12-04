// 録音 → 文字起こし → 要約（議事録）。会議のあとに実行する。
// 使い方: node minutes/process.mjs <会議ID> [--delete-audio]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataRoot, meetingDir, readMeta, readSlides, updateMeta } from './store.mjs';

const run = promisify(execFile);

export const clock = sec => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return (h ? h + ':' : '') + String(m).padStart(h ? 2 : 1, '0') + ':' + String(s % 60).padStart(2, '0');
};

// SRT を [{start, end, text}]（秒）にする。
export function parseSrt(text) {
  const out = [];
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.trim().split('\n');
    const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->').map(t => {
      const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(t.trim());
      return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + Number(m[4].padEnd(3, '0').slice(0, 3)) / 1000 : 0;
    });
    const t = lines.slice(i + 1).join(' ').trim();
    if (t) out.push({ start: a, end: b, text: t });
  }
  return out;
}

// コマンド文字列の {audio} {wav} {out} を置き換え、引数に分けて実行する（シェルを通さない）。
export function splitCommand(template, values) {
  const parts = template.match(/"[^"]*"|\S+/g) || [];
  return parts.map(p => p.replace(/^"|"$/g, '').replace(/\{(audio|wav|out)\}/g, (_, k) => values[k]));
}

async function transcribeLocal(dir, env) {
  const template = env.ROOMLINK_WHISPER_CMD;
  if (!template) throw Object.assign(new Error('ROOMLINK_WHISPER_CMD が未設定です（README の「会議録」を参照）。'), { code: 'no-stt' });
  const audio = join(dir, 'audio.webm');
  const wav = join(dir, 'audio.wav');
  const out = join(dir, 'transcript');
  if (template.includes('{wav}')) {
    await run(env.ROOMLINK_FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', audio, '-ar', '16000', '-ac', '1', wav]);
  }
  const [cmd, ...args] = splitCommand(template, { audio, wav, out });
  await run(cmd, args, { maxBuffer: 1 << 26, timeout: 4 * 3600_000 });
  rmSync(wav, { force: true });
  const srt = out + '.srt';
  if (!existsSync(srt)) throw new Error('文字起こしの結果（transcript.srt）が見つかりません。コマンドに -osrt -of {out} を付けてください。');
  return parseSrt(readFileSync(srt, 'utf8'));
}

async function transcribeOpenAI(dir, env) {
  if (!env.OPENAI_API_KEY) throw Object.assign(new Error('OPENAI_API_KEY が未設定です。'), { code: 'no-stt' });
  const seg = 600;
  mkdirSync(join(dir, 'chunks'), { recursive: true });
  await run(env.ROOMLINK_FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', join(dir, 'audio.webm'), '-ac', '1', '-ar', '16000',
    '-b:a', '32k', '-f', 'segment', '-segment_time', String(seg), join(dir, 'chunks', 'c%03d.mp3')]);
  const out = [];
  const files = readdirSync(join(dir, 'chunks')).filter(f => f.endsWith('.mp3')).sort();
  for (const [i, f] of files.entries()) {
    const form = new FormData();
    form.set('model', 'whisper-1');
    form.set('language', 'ja');
    form.set('response_format', 'verbose_json');
    form.set('file', new Blob([readFileSync(join(dir, 'chunks', f))], { type: 'audio/mpeg' }), f);
    const res = await fetch((env.ROOMLINK_OPENAI_URL || 'https://api.openai.com') + '/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.OPENAI_API_KEY }, body: form,
    });
    if (!res.ok) throw new Error('文字起こし API が失敗しました: ' + res.status);
    for (const s of (await res.json()).segments || []) out.push({ start: s.start + i * seg, end: s.end + i * seg, text: s.text.trim() });
  }
  rmSync(join(dir, 'chunks'), { recursive: true, force: true });
  return out;
}

export function buildPrompt(meta, segments, slides) {
  const text = segments.map(s => `[${clock(s.start)}] ${s.text}`).join('\n');
  const sl = slides.map(s => `- ${s.id} @${clock(s.t / 1000)}`).join('\n') || '（なし）';
  return `あなたは会議の議事録係です。次の会議の文字起こしから、日本語で議事録を作ってください。一言一句の書き起こしではなく、要約中心にします。

# ルール
- 文字起こしに無いことは書かない。聞き取れない・不明な点は「不明」と書く。名前や数字は文字起こしのとおりに使い、推測で直さない。
- 次の見出しをこの順番で使う: ## 要点（3〜7 項目）、## 決定事項、## TODO（担当・期限が分かれば付ける。分からなければ「担当不明」）、## 場面ごとの要約
- 「場面ごとの要約」は話題の切り替わりで区切り、各場面の見出しに開始時刻 [mm:ss] を付ける。その場面で映っていた資料があれば、本文に {{slide:s-0001}} の形で入れる（下の一覧の ID のみ。時刻が近いものを選ぶ）。
- 決定事項やTODOが無ければ「なし」と書く。

# 会議
題名: ${meta.title}
開始: ${meta.started}

# 取り込んだスライド（ID @会議開始からの時刻）
${sl}

# 文字起こし
${text}
`;
}

async function summarize(prompt, env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const res = await fetch((env.ROOMLINK_ANTHROPIC_URL || 'https://api.anthropic.com') + '/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.ROOMLINK_SUMMARY_MODEL || 'claude-sonnet-5-5', max_tokens: 6000, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error('要約 API が失敗しました: ' + res.status);
  const data = await res.json();
  return (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
}

export async function processMeeting(root, id, { env = process.env, deleteAudio = false } = {}) {
  const dir = meetingDir(root, id);
  const meta = readMeta(root, id);
  if (!meta) throw new Error('会議が見つかりません。');
  if (meta.status === 'recording') throw new Error('録音中です。先に停止してください。');
  updateMeta(root, id, { status: 'processing', error: null });
  try {
    if (!existsSync(join(dir, 'audio.webm'))) throw new Error('音声がありません。');
    const segments = env.ROOMLINK_STT === 'openai' ? await transcribeOpenAI(dir, env) : await transcribeLocal(dir, env);
    const slides = readSlides(root, id);
    // 全文は補助。minutes.md とは別ファイルにする。
    writeFileSync(join(dir, 'transcript.md'), `# 文字起こし（全文・補助）: ${meta.title}\n\n` + segments.map(s => `**[${clock(s.start)}]** ${s.text}`).join('\n\n') + '\n', { mode: 0o600 });
    const prompt = buildPrompt(meta, segments, slides);
    writeFileSync(join(dir, 'summary-prompt.md'), prompt, { mode: 0o600 });
    const summary = await summarize(prompt, env);
    if (summary == null) {
      updateMeta(root, id, { status: 'transcribed', note: '要約には ANTHROPIC_API_KEY が必要です。summary-prompt.md を Claude に貼っても作れます。' });
      return readMeta(root, id);
    }
    const known = new Set(slides.map(s => s.id));
    const body = summary.replace(/\{\{slide:(s-\d{4})\}\}/g, (m, sid) => known.has(sid) ? `\n\n![${sid}](slides/${sid}.jpg)\n\n` : '');
    writeFileSync(join(dir, 'minutes.md'), `# 議事録: ${meta.title}\n\n開始: ${meta.started}\n\n${body}\n\n---\n全文の文字起こしは transcript.md にあります。\n`, { mode: 0o600 });
    if (deleteAudio) rmSync(join(dir, 'audio.webm'), { force: true });
    updateMeta(root, id, { status: 'done', note: null, audioDeleted: Boolean(deleteAudio) });
  } catch (error) {
    updateMeta(root, id, { status: 'error', error: String(error.message || error).slice(0, 300) });
  }
  return readMeta(root, id);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [id] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  if (!id) { console.error('使い方: node minutes/process.mjs <会議ID> [--delete-audio]'); process.exit(2); }
  const meta = await processMeeting(dataRoot(), id, { deleteAudio: process.argv.includes('--delete-audio') || process.env.ROOMLINK_DELETE_AUDIO === '1' });
  console.log(meta.status, meta.error || meta.note || '');
  process.exit(meta.status === 'error' ? 1 : 0);
}
