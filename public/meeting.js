import { $ } from './common.js';
import { cropFor, Director, faceFromLandmarks, FaceTracker } from './tracker.js';
import { startRecording } from './record.js';

// 顔の検出は MediaPipe（版を固定して読み込む。ネット接続が必要）
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MAX_CAMERAS = 6;
const PER_CAMERA = 0.4; // 1 台あたりの顔の確認間隔の目標（秒）

const program = $('#program');
const draw = program.getContext('2d');
const director = new Director();
const message = text => { $('#message').textContent = text; };
const now = () => performance.now() / 1000;

let cameras = [];
let micStream = null;
let audio = null;
let lastSound = -Infinity;
let ticker = null;
let landmarker = null;
let detectorLoading = null;
let detectorDelegate = null;
let detectorFailures = 0;
let manual = null;       // { camera, face }
let folder = null;
let recording = null;
let popup = null;
let fps = 15;
let session = 0;

const mode = () => document.querySelector('input[name=mode]:checked').value;
const threshold = () => Number($('#threshold').value);

$('#threshold').oninput = () => { $('#thresholdValue').textContent = threshold().toFixed(3); };
for (const radio of document.querySelectorAll('input[name=mode]')) radio.onchange = () => director.reset();

$('#find').onclick = async () => {
  try {
    // 一度許可を取らないと機器名が出ない
    (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach(t => t.stop());
    await navigator.mediaDevices.getUserMedia({ audio: true }).then(s => s.getTracks().forEach(t => t.stop())).catch(() => {});
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices.filter(d => d.kind === 'videoinput');
    $('#devices').replaceChildren(...videos.map((device, index) => {
      const label = document.createElement('label');
      label.className = 'check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = device.deviceId;
      box.checked = index < 4;
      box.dataset.label = device.label || `カメラ ${index + 1}`;
      label.append(box, box.dataset.label);
      return label;
    }));
    const mics = devices.filter(d => d.kind === 'audioinput');
    $('#mic').replaceChildren(new Option('なし', ''), ...mics.map((d, i) => new Option(d.label || `マイク ${i + 1}`, d.deviceId)));
    if (mics.length) $('#mic').selectedIndex = 1;
    $('#start').disabled = !videos.length;
    message(`カメラが ${videos.length} 台見つかりました。`);
  } catch (error) {
    message('カメラを使えません。ブラウザのカメラ許可を確認してください。（' + error.name + '）');
  }
};

function stopAll() {
  session += 1;
  ticker?.terminate();
  ticker = null;
  for (const camera of cameras) camera.stream?.getTracks().forEach(t => t.stop());
  micStream?.getTracks().forEach(t => t.stop());
  audio?.context.close();
  cameras = [];
  micStream = audio = manual = null;
  director.reset();
  $('#feeds').replaceChildren();
  draw.clearRect(0, 0, program.width, program.height);
  $('#stop').disabled = $('#record').disabled = true;
}

function feedElement(camera, index) {
  const root = document.createElement('div');
  root.className = 'feed';
  const name = Object.assign(document.createElement('div'), { className: 'name', textContent: `${index + 1}. ${camera.label}` });
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
  const values = Object.assign(document.createElement('div'), { className: 'values' });
  const pins = Object.assign(document.createElement('div'), { className: 'pins' });
  root.append(name, canvas, values, pins);
  camera.view = { canvas, values, pins, ids: null };
  return root;
}

$('#start').onclick = async () => {
  $('#start').disabled = true;
  stopAll();
  const mine = session;
  const [width, height] = $('#size').value.split('x').map(Number);
  fps = Number($('#fps').value);
  [program.width, program.height] = height >= 720 ? [1280, 720] : [854, 480];
  const picked = [...$('#devices').querySelectorAll('input:checked')].slice(0, MAX_CAMERAS);
  const failed = [];
  for (const box of picked) {
    const camera = { id: box.value, label: box.dataset.label, tracker: new FaceTracker(), faces: [], analyzed: 0, interval: 0 };
    try {
      camera.stream = await navigator.mediaDevices.getUserMedia({ video: {
        deviceId: { exact: box.value }, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: fps } } });
      camera.video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: camera.stream });
      await camera.video.play();
      camera.stream.getVideoTracks()[0].onended = () => {
        camera.ended = true;
        camera.faces = [];
        message('映像が途切れました: ' + camera.label);
        recording?.add('camera-lost', { camera: camera.label });
      };
      cameras.push(camera);
    } catch (error) {
      failed.push(`${camera.label}（${error.name}）`);
    }
  }
  $('#feeds').replaceChildren(...cameras.map(feedElement));
  if ($('#mic').value) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: $('#mic').value } } });
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      context.createMediaStreamSource(micStream).connect(analyser);
      audio = { context, analyser, samples: new Float32Array(analyser.fftSize) };
    } catch (error) {
      failed.push(`マイク（${error.name}）`);
    }
  }
  $('#start').disabled = false;
  $('#stop').disabled = false;
  $('#record').disabled = !cameras.length;
  message(failed.length ? '開けませんでした: ' + failed.join('、') : `${cameras.length} 台を表示しています。`);
  if (!cameras.length) return;
  runClock();
  await loadLandmarker();
  if (mine === session) analyzeLoop(mine);
};

$('#stop').onclick = async () => {
  if (recording) await toggleRecording();
  stopAll();
  message('停止しました。');
};

function loadLandmarker(cpuOnly = false) {
  if (detectorLoading) return detectorLoading;
  if (landmarker && !cpuOnly) return Promise.resolve();
  detectorLoading = (async () => {
    const previous = landmarker;
    landmarker = null;
    detectorDelegate = null;
    $('#status').textContent = cpuOnly ? '顔検出を CPU に切替中…' : '顔の検出を読み込み中…';
    try { previous?.close(); } catch (error) { console.warn(error); }
    try {
      const { FaceLandmarker, FilesetResolver } = await import(`${MP}/vision_bundle.mjs`);
      const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
      const create = delegate => FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'IMAGE', numFaces: 4,
      });
      if (!cpuOnly) {
        try {
          landmarker = await create('GPU');
          detectorDelegate = 'GPU';
        } catch (error) {
          console.warn('GPU face detection unavailable', error);
        }
      }
      if (!landmarker) {
        landmarker = await create('CPU');
        detectorDelegate = 'CPU';
      }
      detectorFailures = 0;
      $('#status').textContent = '顔検出: ' + detectorDelegate;
    } catch (error) {
      $('#status').textContent = '顔の検出を読み込めません。全体表示と固定は使えます。';
      console.error(error);
    }
  })().finally(() => { detectorLoading = null; });
  return detectorLoading;
}

async function detectFace(video) {
  try {
    const result = landmarker.detect(video);
    detectorFailures = 0;
    return result;
  } catch (error) {
    detectorFailures += 1;
    console.warn(error);
    if (detectorDelegate === 'GPU' && detectorFailures >= 3) await loadLandmarker(true);
    return null;
  }
}

// 1 台ずつ順番に確認する。処理にかかった時間と同じだけ休み、描画と録画の余裕を残す
async function analyzeLoop(mine) {
  let turn = 0;
  while (mine === session && landmarker) {
    const live = cameras.filter(c => !c.ended && c.video.readyState >= 2);
    let cost = 0;
    if (live.length) {
      const camera = live[turn++ % live.length];
      const began = performance.now();
      const result = await detectFace(camera.video);
      if (mine !== session) break;
      if (result) {
        const time = now();
        camera.interval = camera.analyzed ? time - camera.analyzed : 0;
        camera.analyzed = time;
        const faces = result.faceLandmarks.map(faceFromLandmarks).filter(Boolean);
        // 確認が遅い PC でも同じ顔をつなげられるように、許す間隔を広げる（上限 2.5 秒）
        camera.faces = camera.tracker.update(faces, time, Math.min(2.5, Math.max(0.85, camera.interval * 1.5)))
          .sort((a, b) => a.box.x - b.box.x);
      }
      cost = performance.now() - began;
    }
    const pause = Math.max(cost, PER_CAMERA * 1000 / Math.max(1, live.length) - cost, 20);
    await new Promise(resolve => setTimeout(resolve, pause));
  }
}

// 描画の時計は Worker で回し、タブが裏でも録画を続ける
function runClock() {
  ticker = new Worker('/clock.js');
  ticker.postMessage(1000 / fps);
  let directed = 0;
  let shown = '';
  ticker.onmessage = () => {
    const time = now();
    if (time - directed >= 0.25) {
      directed = time;
      direct(time);
      const key = JSON.stringify(currentFocus());
      if (key !== shown) {
        shown = key;
        const focus = currentFocus();
        recording?.add('view', { camera: cameras.find(c => c.id === focus?.camera)?.label ?? 'overview' });
      }
      updateFeeds(time);
    }
    render();
  };
}

function direct(time) {
  let audible = false;
  if (audio) {
    audio.analyser.getFloatTimeDomainData(audio.samples);
    const energy = audio.samples.reduce((s, v) => s + v * v, 0) / audio.samples.length;
    if (energy > 0.00009) lastSound = time;
    audible = time - lastSound < 0.7;
  }
  for (const camera of cameras) {
    if (camera.faces.length && time - camera.analyzed > 3) camera.faces = [];
  }
  const faces = cameras.flatMap(c => c.faces.map(f => ({ camera: c.id, face: f.id, motion: f.motion })));
  director.tick(faces, time, { threshold: threshold(), audible: !$('#useAudio').checked || audible });
  $('#status').textContent = landmarker
    ? `顔検出: ${detectorDelegate}・確認間隔 ${Math.max(0, ...cameras.map(c => c.interval)).toFixed(1)} 秒${audio ? (audible ? '・音声あり' : '・音声待ち') : ''}`
    : $('#status').textContent;
}

const currentFocus = () => mode() === 'auto' ? director.focus : mode() === 'manual' ? manual : null;

// 縦横比を保って枠に収める
function fit(context, video, source, x, y, width, height) {
  const scale = Math.min(width / source.width, height / source.height);
  const w = source.width * scale, h = source.height * scale;
  context.drawImage(video, source.x, source.y, source.width, source.height, x + (width - w) / 2, y + (height - h) / 2, w, h);
}

const whole = video => ({ x: 0, y: 0, width: video.videoWidth, height: video.videoHeight });

function tile(camera, x, y, width, height, source) {
  if (!camera.ended && camera.video.videoWidth) fit(draw, camera.video, source ?? whole(camera.video), x, y, width, height);
  draw.font = '14px system-ui';
  const text = camera.ended ? camera.label + '（途切れ）' : camera.label;
  draw.fillStyle = '#000b';
  draw.fillRect(x + 4, y + height - 24, Math.min(width - 8, draw.measureText(text).width + 12), 20);
  draw.fillStyle = '#fff';
  draw.fillText(text, x + 10, y + height - 9, width - 20);
}

function render() {
  const { width, height } = program;
  draw.fillStyle = '#000';
  draw.fillRect(0, 0, width, height);
  if (!cameras.length) return;
  const focus = currentFocus();
  const main = focus && cameras.find(c => c.id === focus.camera);
  if (main && !main.ended) {
    const strip = Math.round(height * 0.22);
    cameras.forEach((c, i) => tile(c, i * width / cameras.length, 0, width / cameras.length - 2, strip));
    const face = main.faces.find(f => f.id === focus.face);
    tile(main, 0, strip + 3, width, height - strip - 3,
      face ? cropFor(face.crop, main.video.videoWidth, main.video.videoHeight) : undefined);
  } else {
    const columns = cameras.length > 4 ? 3 : cameras.length > 1 ? 2 : 1;
    const rows = Math.ceil(cameras.length / columns);
    cameras.forEach((c, i) => tile(c, (i % columns) * width / columns, Math.floor(i / columns) * height / rows,
      width / columns - 2, height / rows - 2));
  }
}

function pin(camera, face) {
  document.querySelector('input[name=mode][value=manual]').checked = true;
  manual = { camera: camera.id, face };
}

function updateFeeds() {
  for (const camera of cameras) {
    const { canvas, values, pins } = camera.view;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!camera.ended && camera.video.videoWidth) {
      const source = whole(camera.video);
      fit(context, camera.video, source, 0, 0, canvas.width, canvas.height);
      const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
      const left = (canvas.width - source.width * scale) / 2, top = (canvas.height - source.height * scale) / 2;
      camera.faces.forEach((face, i) => {
        context.strokeStyle = context.fillStyle = face.motion > threshold() ? '#ffa21f' : '#4ade80';
        context.lineWidth = 2;
        const x = left + face.box.x * source.width * scale, y = top + face.box.y * source.height * scale;
        context.strokeRect(x, y, face.box.width * source.width * scale, face.box.height * source.height * scale);
        context.font = 'bold 14px system-ui';
        context.fillText(String(i + 1), x + 3, y + 14);
      });
    }
    values.textContent = camera.ended ? '映像が途切れました' : camera.faces.length
      ? camera.faces.map((f, i) => `${i + 1}  開き ${f.aperture === null ? '–' : f.aperture.toFixed(3)}  動き ${f.motion.toFixed(3)}`).join('\n')
      : '顔を検出していません';
    // 固定ボタンは顔の数が変わったときだけ作り直す
    const ids = camera.faces.map(f => f.id).join();
    if (ids !== camera.view.ids) {
      camera.view.ids = ids;
      const button = (text, face) => Object.assign(document.createElement('button'),
        { className: 'secondary', textContent: text, onclick: () => pin(camera, face) });
      pins.replaceChildren(button('全体を固定', null), ...camera.faces.map((f, i) => button(`${i + 1} 人目を固定`, f.id)));
    }
  }
}

$('#popout').onclick = () => {
  popup = window.open('', 'roomlink-program', 'width=960,height=540');
  if (!popup) return message('ポップアップを許可してください。');
  const video = popup.document.createElement('video');
  video.autoplay = video.muted = video.playsInline = true;
  video.style.cssText = 'width:100%;height:100%;object-fit:contain';
  video.srcObject = program.captureStream(fps);
  popup.document.title = 'RoomLink 会議映像';
  popup.document.body.style.cssText = 'margin:0;background:#000;height:100vh';
  popup.document.body.replaceChildren(video);
  video.play().catch(() => {});
};

$('#folder').onclick = async () => {
  if (!window.showDirectoryPicker) return message('このブラウザは保存先を選べません。ダウンロードに保存します。');
  try {
    folder = await window.showDirectoryPicker({ mode: 'readwrite' });
    message('保存先: ' + folder.name);
  } catch { /* 取り消し */ }
};

async function toggleRecording() {
  $('#record').disabled = true;
  try {
    if (recording) {
      const done = recording;
      recording = null;
      const markers = done.count('slide');
      await done.stop();
      message(`録画を保存しました（区切り ${markers} 個）。`);
    } else {
      recording = await startRecording({ canvas: program, fps, audioTracks: micStream?.getAudioTracks() ?? [], folder,
        info: { cameras: cameras.map(c => c.label) }, onError: message });
      message(folder ? '録画中です。' : '録画中です。保存先を選んでいないので、停止したときにダウンロードします。長い会議は先に保存先を選んでください。');
    }
  } catch (error) {
    message('録画に失敗しました: ' + error.message);
  }
  const on = Boolean(recording);
  $('#record').textContent = on ? '録画を止める' : '録画する';
  $('#record').disabled = !cameras.length;
  $('#marker').disabled = !on;
  for (const selector of ['#start', '#find', '#folder', '#size', '#fps', '#mic']) $(selector).disabled = on;
}

$('#record').onclick = toggleRecording;
$('#marker').onclick = () => {
  recording.add('slide');
  message(`区切り ${recording.count('slide')} を記録しました。`);
};

addEventListener('beforeunload', event => { if (recording) event.preventDefault(); });
addEventListener('pagehide', () => popup?.close());
