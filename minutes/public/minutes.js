import { $, delay, request } from './common.js';

const key = window.location.hash.slice(1);
const api = (path, options = {}) => request('/api/minutes/' + path, { ...options, key });
const message = $('#message');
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
      const response = await fetch('/api/minutes/' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': type }, body, cache: 'no-store' });
      if (response.ok) return response.json();
    } catch {}
    await delay(1000 * (attempt + 1));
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
    rec = { id: meeting.id, t0: Date.now(), recorder, mic, display: null, timers: [], queue: Promise.resolve(), lastSlide: -1e9 };
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      rec.queue = rec.queue.then(async () => upload(rec.id + '/audio', event.data, 'application/octet-stream'))
        .catch(error => { message.textContent = '音声の保存に失敗: ' + error.message; });
    };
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
  const display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
  rec.display = display;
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
  rec.timers.push(setInterval(async () => {
    if (!video.videoWidth) return;
    const d = diff();
    if (d > 12) { pending = true; stable = 0; return; } // 変化中（動画再生・切り替え中）
    if (pending || rec.lastSlide < 0) stable += 1;
    if ((pending && stable >= 2) || rec.lastSlide < 0) {
      const t = Date.now() - rec.t0;
      if (t - rec.lastSlide < 3000 && rec.lastSlide >= 0) return;
      pending = false; stable = 0; rec.lastSlide = Math.max(0, t);
      const scale = Math.min(1, 1600 / video.videoWidth);
      const big = document.createElement('canvas');
      big.width = Math.round(video.videoWidth * scale); big.height = Math.round(video.videoHeight * scale);
      big.getContext('2d').drawImage(video, 0, 0, big.width, big.height);
      const blob = await new Promise(resolve => big.toBlob(resolve, 'image/jpeg', 0.8));
      rec.queue = rec.queue.then(() => upload(rec.id + '/slide?t=' + t, blob, 'image/jpeg')).catch(() => {});
    }
  }, 1000));
  display.getVideoTracks()[0].addEventListener('ended', () => { message.textContent = '画面の取り込みが止まりました。録音は続いています。'; });
}

async function stop() {
  const current = rec;
  $('#stop').disabled = true;
  await new Promise(resolve => { current.recorder.onstop = resolve; current.recorder.stop(); });
  current.timers.forEach(clearInterval);
  current.mic.getTracks().forEach(t => t.stop());
  current.display?.getTracks().forEach(t => t.stop());
  await current.queue;
  await api(current.id + '/stop', { method: 'POST' });
  rec = null;
  document.body.classList.remove('recording');
  $('#banner').hidden = true;
  document.title = '会議録 | RoomLink';
  $('#stop').hidden = true; $('#stop').disabled = false;
  $('#start').hidden = false; $('#start').disabled = !$('#consent').checked;
  message.textContent = '録音を保存しました。一覧の「議事録を作る」を押してください。';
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
      if (['stopped', 'error', 'transcribed', 'done'].includes(m.status)) add(m.status === 'done' ? 'やり直す' : '議事録を作る', async () => { await api(m.id + '/process', { method: 'POST' }); refresh(); }, m.status === 'done');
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
