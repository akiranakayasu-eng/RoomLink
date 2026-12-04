import { $, delay, prepare, request } from './common.js';

const form = $('form');
const status = $('#status');
const start = $('#start');
const stop = $('#stop');
const preview = $('video');
let current;

if (!navigator.mediaDevices?.getDisplayMedia) {
  start.disabled = true;
  status.textContent = '画面共有には、Chrome または Edge で会議室の HTTPS ページを開いてください。';
}

function end(session, message) {
  if (session.id) {
    const path = '/api/shares/' + session.id;
    fetch(path, { method: 'DELETE', headers: { Authorization: 'Bearer ' + session.key }, keepalive: true })
      .catch(() => {});
  }
  session.peer?.close();
  session.stream?.getTracks().forEach(track => track.stop());
  if (current !== session) return;
  current = undefined;
  preview.srcObject = null;
  preview.hidden = true;
  status.textContent = message;
  form.hidden = false;
  start.disabled = false;
  stop.hidden = true;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (current) return;
  const session = {};
  current = session;
  start.disabled = true;
  const name = $('#name').value.trim();
  const pin = $('#pin').value.trim();
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15, max: 20 } },
      audio: false,
    });
    session.stream = stream;
    const track = stream.getVideoTracks()[0];
    track.contentHint = 'detail';
    track.addEventListener('ended', () => end(session, '画面共有を終了しました。'), { once: true });
    preview.srcObject = stream;
    preview.hidden = false;
    form.hidden = true;
    stop.hidden = false;
    status.textContent = '会議室に共有をリクエストしています。';

    const { iceServers } = await request('/api/ice-servers', { method: 'POST', data: { pin } });
    if (current !== session) return;
    const peer = new RTCPeerConnection({ iceServers });
    session.peer = peer;
    peer.addTrack(track, stream);
    const offer = await prepare(peer, await peer.createOffer());
    if (current !== session) return;
    Object.assign(session, await request('/api/shares', { method: 'POST', data: { name, pin, offer } }));
    if (current !== session) return end(session, '');
    status.textContent = '会議室側で表示を許可するまでお待ちください。';
    let connectingSince;
    while (current === session) {
      const { answer } = await request('/api/shares/' + session.id, { key: session.key });
      if (current !== session) return;
      if (answer && !peer.remoteDescription) {
        await peer.setRemoteDescription(answer);
        connectingSince = Date.now();
        status.textContent = '会議室に接続しています。';
      }
      if (peer.connectionState === 'connected') {
        connectingSince = undefined;
        status.textContent = '会議室に画面を共有しています。';
      } else if (answer) {
        connectingSince ??= Date.now();
        if (peer.connectionState === 'failed' || Date.now() - connectingSince > 15_000) {
          throw new Error('映像を送信できません。同じ Wi-Fi に入り、端末間の通信が可能か確認してください。');
        }
      }
      await delay(1200);
    }
  } catch (error) {
    if (current !== session) return;
    const message = error.name === 'NotAllowedError'
      ? '画面の選択が取り消されたか、許可されていません。'
      : error.message;
    end(session, message);
  }
});

stop.addEventListener('click', () => { if (current) end(current, '画面共有を終了しました。'); });
window.addEventListener('pagehide', () => { if (current) end(current, '画面共有を終了しました。'); });
