import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createMinutes, pages as minutePages } from './minutes/server.mjs';

const token = () => randomBytes(24).toString('base64url');
const hostKey = token();
let pin = newPin();
function newPin() { return String(randomInt(100000, 1000000)); }
const localPort = Number(process.env.ROOMLINK_LOCAL_PORT || 8765);
const localOrigin = 'http://127.0.0.1:' + localPort;
const lan = process.env.ROOMLINK_URL ? new URL(process.env.ROOMLINK_URL) : null;
if (lan && (lan.protocol !== 'https:' || lan.username || lan.password || lan.pathname !== '/' || lan.search || lan.hash)) {
  throw new Error('ROOMLINK_URL には https:// で始まるオリジンを指定してください。');
}
function parseIceServers(raw) {
  if (raw === undefined) return [];
  const invalid = () => new Error('ROOMLINK_ICE_SERVERS は urls と任意の username / credential を含む ICE サーバーの JSON 配列にしてください。');
  let entries;
  try { entries = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(entries)) throw invalid();
  const iceUrl = /^(stuns?|turns?):(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::([0-9]+))?(\?transport=(?:udp|tcp))?$/i;
  return entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => !['urls', 'username', 'credential'].includes(key))) throw invalid();
    const { urls, username, credential } = entry;
    const list = Array.isArray(urls) ? urls : [urls];
    if (!list.length || list.some(url => {
      const match = typeof url === 'string' && iceUrl.exec(url);
      if (!match || (match[3] && (Number(match[3]) < 1 || Number(match[3]) > 65535)) ||
          (match[4] && /^stun/i.test(match[1]))) return true;
      try { new URL('http://' + match[2]); } catch { return true; }
      return false;
    })) throw invalid();
    if ([username, credential].some(value => value !== undefined && typeof value !== 'string')) throw invalid();
    return { urls, ...(username !== undefined && { username }), ...(credential !== undefined && { credential }) };
  });
}

const iceServers = parseIceServers(process.env.ROOMLINK_ICE_SERVERS);
const files = new Map([
  ['/', ['student.html', 'text/html']],
  ['/room', ['room.html', 'text/html']],
  ['/student.js', ['student.js', 'text/javascript']],
  ['/room.js', ['room.js', 'text/javascript']],
  ['/common.js', ['common.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/meeting', ['meeting.html', 'text/html']],
  ['/meeting.js', ['meeting.js', 'text/javascript']],
  ['/meeting.css', ['meeting.css', 'text/css']],
  ['/tracker.js', ['tracker.js', 'text/javascript']],
  ['/record.js', ['record.js', 'text/javascript']],
  ['/clock.js', ['clock.js', 'text/javascript']],
].map(([route, [file, type]]) => [route, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));
const minutes = createMinutes({ hostKey, reply });
// 会議室の PC だけで開くページ
const localOnly = ['/room', '/room.js', '/meeting', '/meeting.js', '/meeting.css', '/tracker.js', '/record.js', '/clock.js'];
const basePolicy = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; media-src 'self' blob:; img-src 'self' blob:";
// 会議映像のページだけ、顔の検出（MediaPipe）の読み込み先を許可する
const meetingPolicy = basePolicy +
  "; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; connect-src 'self' https://cdn.jsdelivr.net https://storage.googleapis.com";
const shares = new Map();
const limits = new Map();
const pendingTTL = 100_000;
const heartbeatTTL = 20_000;
const maxPending = 12;
const maxActive = 4;
let hostSeen = 0;

function prune() {
  const now = Date.now();
  for (const [id, share] of shares) {
    if (now - share.seen > heartbeatTTL ||
        (share.answer ? now - hostSeen > heartbeatTTL : now - share.created > pendingTTL)) {
      shares.delete(id);
    }
  }
  for (const [ip, attempt] of limits) if (attempt.until <= now) limits.delete(ip);
}
setInterval(prune, 5_000).unref();

function reply(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('JSON が必要です。');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65_536) throw new Error('送信データが大きすぎます。');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSON オブジェクトが必要です。');
  return value;
}

function description(sdp, type) {
  return sdp && sdp.type === type && typeof sdp.sdp === 'string' && sdp.sdp.length <= 48_000 &&
    sdp.sdp.startsWith('v=0') ? { type, sdp: sdp.sdp } : null;
}

function withinRateLimit(req, scope) {
  const key = scope + ':' + req.socket.remoteAddress;
  const attempts = limits.get(key) || { count: 0, until: Date.now() + 60_000 };
  attempts.count += 1;
  limits.set(key, attempts);
  return attempts.count <= 12;
}

function router(isLocal) {
  const origin = isLocal ? localOrigin : lan.origin;
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', isLocal && req.url === '/meeting' ? meetingPolicy : basePolicy);
    if (req.headers.host !== new URL(origin).host) return reply(res, 421, { error: '表示された接続先 URL を使ってください。' });
    const path = req.url;
    const method = req.method;
    const file = files.get(path);
    if (file && method === 'GET' && (isLocal || !localOnly.includes(path))) {
      res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' });
      return res.end(file[0]);
    }
    const minutePage = isLocal && method === 'GET' && minutePages.get(path);
    if (minutePage) {
      res.writeHead(200, { 'Content-Type': minutePage[1] + '; charset=utf-8' });
      return res.end(minutePage[0]);
    }
    if (!path.startsWith('/api/')) return reply(res, 404, { error: 'ページが見つかりません。' });
    if (req.headers.origin && req.headers.origin !== origin) return reply(res, 403, { error: '接続元を確認できません。' });
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
      return reply(res, 403, { error: 'このページから操作してください。' });
    }
    prune();
    try {
      if (path.startsWith('/api/minutes')) {
        if (!isLocal) return reply(res, 404, { error: '操作が見つかりません。' });
        if (await minutes(req, res, path, method)) return;
      }
      if (path.startsWith('/api/room/')) {
        if (!isLocal || req.headers.authorization !== 'Bearer ' + hostKey) return reply(res, 403, { error: '受信画面の起動リンクを開いてください。' });
        if (method === 'GET' && path === '/api/room/state') {
          hostSeen = Date.now();
          return reply(res, 200, { pin, sender: (lan?.origin || localOrigin) + '/', local: !lan, maxActive, iceServers,
            shares: [...shares.values()].map(({ id, name, offer, answer }) => ({
              id, name, active: Boolean(answer), ...(!answer && { offer }),
            })) });
        }
        if (method === 'POST' && path === '/api/room/reset') {
          shares.clear();
          const previous = pin;
          do { pin = newPin(); } while (pin === previous);
          return reply(res, 200, {});
        }
        if (method === 'POST' && path === '/api/room/answer') {
          const data = await body(req);
          const share = shares.get(data.id);
          const answer = description(data.answer, 'answer');
          if (!share || share.answer) return reply(res, 409, { error: '共有の受付が終了しました。' });
          if (!answer) return reply(res, 400, { error: '接続情報を確認できません。' });
          if ([...shares.values()].filter(item => item.answer).length >= maxActive) {
            return reply(res, 409, { error: '表示できるのは同時に4画面までです。' });
          }
          share.answer = answer;
          return reply(res, 200, {});
        }
      }
      if (method === 'POST' && path === '/api/ice-servers') {
        if (!withinRateLimit(req, 'ice')) return reply(res, 429, { error: '1分後にもう一度お試しください。' });
        const { pin: submittedPin } = await body(req);
        if (submittedPin !== pin) return reply(res, 403, { error: '会議室の接続コードを確認してください。' });
        return reply(res, 200, { iceServers });
      }
      if (method === 'POST' && path === '/api/shares') {
        if (!withinRateLimit(req, 'shares')) return reply(res, 429, { error: '1分後にもう一度お試しください。' });
        const data = await body(req);
        const offer = description(data.offer, 'offer');
        const name = typeof data.name === 'string' ? data.name.trim() : '';
        if (data.pin !== pin) return reply(res, 403, { error: '会議室の接続コードを確認してください。' });
        if (Date.now() - hostSeen > heartbeatTTL) return reply(res, 409, { error: '会議室の受信画面を開いてください。' });
        if (!name || name.length > 32 || !offer) return reply(res, 400, { error: '表示名と共有画面を確認してください。' });
        if (shares.size >= maxPending) return reply(res, 409, { error: '共有受付が混み合っています。' });
        const id = token();
        const key = token();
        const now = Date.now();
        shares.set(id, { id, key, name, offer, seen: now, created: now, answer: null });
        return reply(res, 201, { id, key });
      }
      const sharePath = /^\/api\/shares\/([\w-]{32})$/.exec(path);
      if (sharePath) {
        const share = shares.get(sharePath[1]);
        const sender = share && req.headers.authorization === 'Bearer ' + share.key;
        const host = isLocal && req.headers.authorization === 'Bearer ' + hostKey;
        if (!share || (!sender && !host)) return reply(res, 404, { error: '共有は終了しました。' });
        if (method === 'GET' && sender) {
          share.seen = Date.now();
          return reply(res, 200, { answer: share.answer });
        }
        if (method === 'DELETE') {
          shares.delete(share.id);
          return reply(res, 200, {});
        }
      }
      reply(res, 404, { error: '操作が見つかりません。' });
    } catch {
      if (!res.headersSent && !res.destroyed) reply(res, 400, { error: '送信データを読み取れませんでした。' });
    }
  };
}

const listeners = [];
if (lan) {
  const tls = { cert: readFileSync(process.env.ROOMLINK_CERT), key: readFileSync(process.env.ROOMLINK_KEY) };
  listeners.push([https(tls, router(false)), Number(lan.port || 443), process.env.ROOMLINK_BIND || '0.0.0.0']);
}
listeners.push([http(router(true)), localPort, '127.0.0.1']);
try {
  await Promise.all(listeners.map(([server, port, host]) => new Promise((resolve, reject) => {
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.on('error', reject);
    server.listen(port, host, resolve);
  })));
  console.log(JSON.stringify({ room: localOrigin + '/room#' + hostKey, sender: (lan?.origin || localOrigin) + '/' }));
} catch (error) {
  console.error('RoomLink を起動できません。', error.message);
  process.exit(1);
}
