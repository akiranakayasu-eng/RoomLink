import { $, delay, request } from './common.js';
import { createAudioQueue } from './audio-queue.mjs';

const key = window.location.hash.slice(1);
const api = (path, options = {}) => request('/api/minutes/' + path, { ...options, key });
const message = $('#message');
const audioWarning = document.createElement('p');
audioWarning.setAttribute('role', 'status');
audioWarning.hidden = true;
const downloads = document.createElement('ul');
message.after(audioWarning, downloads);
const fmt = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const stateText = { recording: '録音中', stopped: '録音済み（未処理）', processing: '処理中…', transcribed: '文字起こし済み（要約は未作成）', done: '議事録あり', error: '失敗' };

let rec = null; // { id, t0, recorder, mic, display, timers }

async function boot() {
  try {
    const info = await api('info');
    $('#root').textContent = info.root;
    $('#keep').textContent = info.keepDays || '無期限';
    $('#cloud').hidden = !(info.stt === 'openai' || info.summary);
    const notes = [];
    if (info.stt === 'none') notes.push('文字起こしの設定がありません（README「会議録」の ROOMLINK_WHISPER_CMD）。録音は保存されます。');
    if (!info.summary) notes.push('要約の設定（ANTHROPIC_API_KEY）がありません。文字起こしのあと、Claude に貼る用の文章が作られます。');
    $('#setup').textContent = notes.join(' ');
    $('#setup').hidden = !notes.length;
  } catch (error) { message.textContent = error.message + '（受信画面の「会議録」ボタンから開いてください）'; }
  await devices();
  await refresh();
}

async function devices() {
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach(t => t.stop());
  } catch { message.textContent = 'マイクの使用が許可されていません。'; }
  const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
  $('#mic').replaceChildren(...list.map(d => Object.assign(document.createElement('option'), { value: d.deviceId, textContent: d.label || 'マイク' })));
}

$('#consent').addEventListener('change', () => { $('#start').disabled = !$('#consent').checked || Boolean(rec); });

async function upload(path, body, type) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch('/api/minutes/' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': type }, body, cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (response.ok) return response.json();
    } catch {}
    if (attempt < 4) await delay(1000 * (attempt + 1));
  }
  throw new Error('保存できませんでした');
}

async function start() {
  $('#start').disabled = true;
  message.textContent = '';
  try {
    const meeting = await api('start', { method: 'POST', data: { title: $('#title').value.trim(), consent: $('#consent').checked } });
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('#mic').value ? { exact: $('#mic').value } : undefined } });
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t));
    if (!mime) throw new Error('このブラウザは録音に対応していません（Chrome か Edge を使ってください）。');
    const recorder = new MediaRecorder(mic, { mimeType: mime, audioBitsPerSecond: 48000 });
    const current = { id: meeting.id, t0: Date.now(), recorder, mic, display: null, timers: [],
      slideQueue: Promise.resolve(), lostSlides: 0, lastSlide: -1e9, stopping: false };
    let waitingForAudio = false;
    current.audio = createAudioQueue(
      (seq, chunk) => upload(current.id + '/audio?seq=' + seq, chunk, 'application/octet-stream'),
      pending => {
        if (pending) waitingForAudio = true;
        audioWarning.hidden = !waitingForAudio || !current.audio.pending;
        audioWarning.textContent = `未送信の録音断片が ${current.audio.pending} 件あります。順番に再送します。`;
      },
    );
    rec = current;
    audioWarning.hidden = true;
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      current.audio.add(event.data);
      if (!current.stopping) void current.audio.flush();
    };
    current.timers.push(setInterval(() => {
      if (!current.stopping && current.audio.pending) void current.audio.flush();
    }, 5000));
    recorder.start(5000);
    if ($('#slides').checked) await startSlides().catch(error => { message.textContent = 'スライドの取り込みを始められません: ' + error.message; });
    document.body.classList.add('recording');
    $('#banner').hidden = false;
    document.title = '● 録音中 | RoomLink';
    rec.timers.push(setInterval(() => { $('#elapsed').textContent = fmt(Date.now() - rec.t0); }, 500));
    $('#stop').hidden = false;
    $('#start').hidden = true;
    if ($('#speak').checked && 'speechSynthesis' in window) {
      const say = new SpeechSynthesisUtterance('この会議は録音されています。');
      say.lang = 'ja-JP';
      speechSynthesis.speak(say);
    }
  } catch (error) {
    message.textContent = error.message;
    $('#start').disabled = !$('#consent').checked;
  }
}

async function startSlides() {
  const current = rec;
  const display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
  current.display = display;
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = display;
  await video.play();
  const small = document.createElement('canvas');
  small.width = 64; small.height = 36;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  let previous = null, pending = false, stable = 0;
  const diff = () => {
    sctx.drawImage(video, 0, 0, 64, 36);
    const data = sctx.getImageData(0, 0, 64, 36).data;
    let total = 0;
    if (previous) for (let i = 0; i < data.length; i += 4) total += Math.abs(data[i] - previous[i]) + Math.abs(data[i + 1] - previous[i + 1]) + Math.abs(data[i + 2] - previous[i + 2]);
    const value = previous ? total / (data.length / 4) / 3 : 255;
    previous = data;
    return value;
  };
  current.timers.push(setInterval(() => {
    if (!video.videoWidth) return;
    const d = diff();
    if (d > 12) { pending = true; stable = 0; return; } // 変化中（動画再生・切り替え中）
    if (pending || current.lastSlide < 0) stable += 1;
    if ((pending && stable >= 2) || current.lastSlide < 0) {
      const t = Date.now() - current.t0;
      if (t - current.lastSlide < 3000 && current.lastSlide >= 0) return;
      pending = false; stable = 0; current.lastSlide = Math.max(0, t);
      const scale = Math.min(1, 1600 / video.videoWidth);
      const big = document.createElement('canvas');
      big.width = Math.round(video.videoWidth * scale); big.height = Math.round(video.videoHeight * scale);
      big.getContext('2d').drawImage(video, 0, 0, big.width, big.height);
      const blob = new Promise(resolve => big.toBlob(resolve, 'image/jpeg', 0.8));
      current.slideQueue = current.slideQueue.then(async () => {
        const image = await blob;
        if (!image) throw new Error('JPEG を作成できませんでした');
        await upload(current.id + '/slide?t=' + t, image, 'image/jpeg');
      }).catch(() => { current.lostSlides += 1; });
    }
  }, 1000));
  display.getVideoTracks()[0].addEventListener('ended', () => { message.textContent = '画面の取り込みが止まりました。録音は続いています。'; });
}

async function stop() {
  const current = rec;
  current.stopping = true;
  $('#stop').disabled = true;
  current.timers.forEach(clearInterval);
  await new Promise(resolve => { current.recorder.onstop = resolve; current.recorder.stop(); });
  current.mic.getTracks().forEach(t => t.stop());
  current.display?.getTracks().forEach(t => t.stop());
  await Promise.all([current.audio.flush(), current.slideQueue]);
  if (current.audio.pending) await current.audio.flush();

  let saved = false;
  try {
    const result = await api(current.id + '/stop', { method: 'POST', data: { audioChunks: current.audio.count } });
    saved = !current.audio.pending && !result.audioIncomplete;
  } catch {}

  audioWarning.hidden = true;
  if (!saved) {
    const link = document.createElement('a');
    link.download = `RoomLink-${current.id}.webm`;
    link.href = URL.createObjectURL(current.audio.recording(current.recorder.mimeType));
    link.textContent = '録音全体をダウンロード（' + current.id + '）';
    const item = document.createElement('li');
    item.append(link);
    downloads.append(item);
  }

  rec = null;
  document.body.classList.remove('recording');
  $('#banner').hidden = true;
  document.title = '会議録 | RoomLink';
  $('#stop').hidden = true; $('#stop').disabled = false;
  $('#start').hidden = false; $('#start').disabled = !$('#consent').checked;
  message.textContent = (saved ? '録音を保存しました。一覧の「議事録を作る」を押してください。'
    : '録音の保存を完了できませんでした。このページを閉じる前に録音全体をダウンロードしてください。')
    + (current.lostSlides ? ` 保存できなかったスライドは ${current.lostSlides} 枚です。` : '');
  await refresh();
}

async function refresh() {
  try {
    const { meetings } = await api('list');
    const list = $('#list');
    list.replaceChildren(...meetings.map(m => {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = m.title;
      const small = document.createElement('small');
      small.textContent = `${new Date(m.started).toLocaleString('ja-JP')} · ${stateText[m.status] || m.status} · スライド ${m.slides} 枚${m.error ? ' · ' + m.error : ''}${m.note ? ' · ' + m.note : ''}`;
      label.append(small);
      li.append(label);
      const add = (text, fn, secondary = true) => {
        const b = document.createElement('button');
        b.textContent = text; if (secondary) b.className = 'secondary';
        b.addEventListener('click', fn); li.append(b);
      };
      if (!m.audioIncomplete && ['stopped', 'error', 'transcribed', 'done'].includes(m.status)) add(m.status === 'done' ? 'やり直す' : '議事録を作る', async () => { await api(m.id + '/process', { method: 'POST' }); refresh(); }, m.status === 'done');
      if (['done', 'transcribed'].includes(m.status)) add('開く', () => view(m));
      if (m.status !== 'recording') add('削除', async () => { if (confirm('この会議の録音・画像・議事録をすべて削除します。')) { await api(m.id, { method: 'DELETE' }); $('#viewer').hidden = true; refresh(); } });
      return li;
    }));
    if (meetings.some(m => m.status === 'processing')) setTimeout(refresh, 3000);
  } catch {}
}

async function view(meta, name = 'minutes.md') {
  $('#viewer').hidden = false;
  $('#viewTitle').textContent = meta.title;
  $('#showMinutes').onclick = () => view(meta, 'minutes.md');
  $('#showTranscript').onclick = () => view(meta, 'transcript.md');
  const response = await fetch(`/api/minutes/${meta.id}/file/${name}`, { headers: { Authorization: 'Bearer ' + key } });
  $('#doc').textContent = response.ok ? await response.text() : 'まだありません。';
  const detail = await api(meta.id);
  const thumbs = $('#thumbs');
  thumbs.replaceChildren();
  for (const s of detail.slideList) {
    const image = await fetch(`/api/minutes/${meta.id}/file/slides/${s.id}.jpg`, { headers: { Authorization: 'Bearer ' + key } });
    if (!image.ok) continue;
    const figure = document.createElement('figure');
    const img = document.createElement('img');
    img.src = URL.createObjectURL(await image.blob());
    const caption = document.createElement('figcaption');
    caption.textContent = `${s.id} @${fmt(s.t)}`;
    figure.append(img, caption); thumbs.append(figure);
  }
}

$('#start').addEventListener('click', start);
$('#stop').addEventListener('click', stop);
window.addEventListener('beforeunload', event => { if (rec) { event.preventDefault(); event.returnValue = ''; } });
boot();
