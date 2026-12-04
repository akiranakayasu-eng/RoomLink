// 映像・音声・時刻の記録を分けて保存する。あとで要約とスライド整理に使う。
// Video, audio and timeline are saved separately for later summaries and slides.

export function download(blob, name) {
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// 保存先があれば 2 秒ごとに書き足す。なければ最後にダウンロード
async function track(folder, stream, name, options, onError) {
  const parts = [];
  const file = folder ? await (await folder.getFileHandle(name, { create: true })).createWritable() : null;
  const recorder = new MediaRecorder(stream, options);
  let writes = Promise.resolve();
  recorder.ondataavailable = event => {
    if (file) writes = writes.then(() => file.write(event.data)).catch(error => onError('書き込みに失敗: ' + error.message));
    else parts.push(event.data);
  };
  recorder.onerror = event => onError('録画エラー: ' + event.error?.message);
  recorder.start(2000);
  return async () => {
    if (recorder.state !== 'inactive') {
      await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
    }
    if (file) { await writes; await file.close(); }
    else download(new Blob(parts, { type: recorder.mimeType }), name);
  };
}

export async function startRecording({ canvas, fps, audioTracks, folder, info, onError }) {
  const pad = v => String(v).padStart(2, '0');
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const mixed = new MediaStream([...canvas.captureStream(fps).getVideoTracks(), ...audioTracks]);
  const type = ['video/webm;codecs=vp8,opus', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  const stops = [await track(folder, mixed, `roomlink-${stamp}-video.webm`,
    { mimeType: type, videoBitsPerSecond: canvas.width > 854 ? 4_000_000 : 2_000_000 }, onError)];
  if (audioTracks.length) {
    stops.push(await track(folder, new MediaStream(audioTracks), `roomlink-${stamp}-audio.webm`, { audioBitsPerSecond: 64_000 }, onError));
  }
  const began = performance.now();
  const events = [];
  const at = () => Math.round((performance.now() - began) / 100) / 10;
  return {
    add(type, data = {}) { events.push({ at: at(), type, ...data }); },
    count(type) { return events.filter(e => e.type === type).length; },
    async stop() {
      const seconds = at();
      for (const stop of stops) await stop();
      const text = JSON.stringify({ startedAt: d.toISOString(), seconds, ...info, events }, null, 2);
      const name = `roomlink-${stamp}-timeline.json`;
      if (folder) {
        const file = await (await folder.getFileHandle(name, { create: true })).createWritable();
        await file.write(text);
        await file.close();
      } else download(new Blob([text], { type: 'application/json' }), name);
    },
  };
}
