import { $, delay, prepare, request } from './common.js';

const key = window.location.hash.slice(1);
const displays = new Map();
const queue = $('#queue');
const stage = $('#stage');
const message = $('#message');
const room = (action, options = {}) => request('/api/room/' + action, { ...options, key });
const remove = id => request('/api/shares/' + id, { method: 'DELETE', key });
let connected = false;

function close(id) {
  const item = displays.get(id);
  if (!item) return;
  item.peer.close();
  item.figure.remove();
  displays.delete(id);
  stage.dataset.count = displays.size;
}

async function show(share, iceServers) {
  if (displays.has(share.id)) return;
  const peer = new RTCPeerConnection({ iceServers });
  const figure = document.createElement('figure');
  const video = document.createElement('video');
  video.autoplay = video.playsInline = video.muted = true;
  const caption = document.createElement('figcaption');
  caption.textContent = share.name + ' · 接続中';
  figure.append(video, caption);
  stage.append(figure);
  displays.set(share.id, { figure, peer });
  stage.dataset.count = displays.size;
  peer.ontrack = event => { video.srcObject = new MediaStream([event.track]); };
  peer.onconnectionstatechange = () => {
    caption.textContent = peer.connectionState === 'connected' ? share.name : share.name + ' · 接続中';
    if (peer.connectionState === 'failed') {
      close(share.id);
      remove(share.id).catch(() => {});
      message.textContent = share.name + ' の映像に接続できませんでした。';
    }
  };
  try {
    await peer.setRemoteDescription(share.offer);
    const answer = await prepare(peer, await peer.createAnswer());
    await room('answer', { method: 'POST', data: { id: share.id, answer } });
  } catch (error) {
    close(share.id);
    message.textContent = error.message;
  }
}

function item(share, full, iceServers) {
  const row = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = share.name + (share.active ? ' · 表示中' : ' · 承認待ち');
  row.append(label);
  if (!share.active) {
    const approve = document.createElement('button');
    approve.textContent = '表示する';
    approve.disabled = full || displays.has(share.id);
    approve.onclick = () => { approve.disabled = true; void show(share, iceServers); };
    row.append(approve);
  }
  const stop = document.createElement('button');
  stop.className = 'secondary';
  stop.textContent = share.active ? '停止' : '取り消す';
  stop.onclick = async () => {
    try { await remove(share.id); close(share.id); row.remove(); }
    catch (error) { message.textContent = error.message; }
  };
  row.append(stop);
  return row;
}

$('button#fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch (error) { message.textContent = error.message; }
};
$('button#reset').onclick = async () => {
  try {
    await room('reset', { method: 'POST' });
    for (const id of displays.keys()) close(id);
    queue.replaceChildren();
    message.textContent = '接続コードを更新しました。';
  } catch (error) { message.textContent = error.message; }
};

async function poll() {
  while (true) {
    try {
      const state = await room('state');
      if (!connected) message.textContent = '';
      connected = true;
      const live = new Set(state.shares.map(share => share.id));
      for (const id of displays.keys()) if (!live.has(id)) close(id);
      for (const share of state.shares) {
        // A reload loses the browser's peer connections.
        if (share.active && !displays.has(share.id)) {
          await remove(share.id).catch(() => {});
        }
      }
      const rows = state.shares.filter(share => !share.active || displays.has(share.id));
      const signature = JSON.stringify(rows.map(share => [share.id, share.active, displays.has(share.id)]));
      if (queue.dataset.signature !== signature) {
        queue.dataset.signature = signature;
        queue.replaceChildren(...rows.map(share => item(share, displays.size >= state.maxActive, state.iceServers)));
      }
      $('#pin').textContent = state.pin;
      $('#sender').href = state.sender;
      $('#sender').textContent = state.sender;
      $('#local').hidden = !state.local;
    } catch (error) {
      connected = false;
      message.textContent = error.message;
      for (const id of displays.keys()) close(id);
      queue.replaceChildren();
      queue.dataset.signature = '';
    }
    await delay(900);
  }
}

if (key) void poll();
else message.textContent = 'ターミナルまたはアプリに表示された受信画面のリンクを開いてください。';
