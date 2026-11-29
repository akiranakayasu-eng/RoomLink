export const $ = selector => document.querySelector(selector);
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function request(path, { method = 'GET', key, data } = {}) {
  const headers = {};
  if (key) headers.Authorization = 'Bearer ' + key;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method, headers, body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store', signal: AbortSignal.timeout(6000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

export async function prepare(peer, localDescription) {
  await peer.setLocalDescription(localDescription);
  if (peer.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      const timer = setTimeout(done, 4500);
      function done() {
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
      function check() { if (peer.iceGatheringState === 'complete') done(); }
      peer.addEventListener('icegatheringstatechange', check);
      check();
    });
  }
  if (!peer.localDescription) throw new Error('接続が終了しました。');
  return peer.localDescription.toJSON();
}
