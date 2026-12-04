// 顔の追跡と話者の選び方。macos/FaceTracker.swift と RoomLink.swift の tick() をブラウザ用に移したもの。
// 座標は画像全体を 0〜1 とし、y は下向き。
// Face tracking and speaker selection, ported from the macOS app. Coordinates are 0-1, y pointing down.

export const MOTION_THRESHOLD = 0.009;

// MediaPipe Face Landmarker の点の番号 / Landmark indices
const LIPS = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
const LEFT_EYE = [33, 133, 160, 144, 158, 153];
const RIGHT_EYE = [362, 263, 385, 380, 387, 373];

const center = points => points.length
  ? { x: points.reduce((s, p) => s + p.x, 0) / points.length, y: points.reduce((s, p) => s + p.y, 0) / points.length }
  : null;

// 目の傾きに直角な向きで口の開きを測る / Mouth opening measured perpendicular to the eye line
export function aperture(lips, leftEye, rightEye) {
  if (!lips.length) return null;
  let normal = { x: 0, y: 1 };
  const left = center(leftEye), right = center(rightEye);
  if (left && right) {
    const dx = right.x - left.x, dy = right.y - left.y, length = Math.hypot(dx, dy);
    if (length > 0.01) normal = { x: -dy / length, y: dx / length };
  }
  const projected = lips.map(p => p.x * normal.x + p.y * normal.y);
  return Math.max(...projected) - Math.min(...projected);
}

// 顔の点の集まりから、枠と口の開き（枠に対する比）を作る / Box and mouth opening relative to the box
export function faceFromLandmarks(points) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  const box = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  if (!(box.width >= 0.035 && box.height > 0)) return null;
  const pick = ids => ids.filter(i => points[i]).map(i => ({ x: (points[i].x - x) / box.width, y: (points[i].y - y) / box.height }));
  return { box, aperture: aperture(pick(LIPS), pick(LEFT_EYE), pick(RIGHT_EYE)) };
}

const middle = box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

let nextId = 1;

export class FaceTracker {
  previous = [];
  lastUpdate = null;

  // time は秒。maxGap より間があくと別の顔として扱う / time in seconds
  update(observations, time, maxGap = 0.85) {
    const unmatched = this.lastUpdate !== null && time - this.lastUpdate < maxGap ? [...this.previous] : [];
    const updated = observations.map(observation => {
      const face = { id: nextId++, box: observation.box, aperture: observation.aperture, motion: 0, crop: observation.box };
      const here = middle(face.box);
      let best = -1, distance = Infinity;
      unmatched.forEach((other, index) => {
        const there = middle(other.box);
        const d = Math.hypot(here.x - there.x, here.y - there.y);
        if (d < distance) { distance = d; best = index; }
      });
      if (best >= 0 && distance < Math.max(0.10, face.box.width * 0.64)) {
        const [prior] = unmatched.splice(best, 1);
        face.id = prior.id;
        if (face.aperture !== null && prior.aperture !== null) {
          face.motion = prior.motion * 0.63 + Math.min(Math.abs(face.aperture - prior.aperture), 0.2) * 0.37;
        }
        const mix = key => prior.crop[key] * 0.36 + face.box[key] * 0.64;
        face.crop = { x: mix('x'), y: mix('y'), width: mix('width'), height: mix('height') };
      }
      return face;
    });
    this.previous = updated;
    this.lastUpdate = time;
    return updated;
  }
}

const same = (a, b) => a && b && a.camera === b.camera && a.face === b.face;

// 自動表示：口の動きが約 1 秒続いた顔を選び、4 秒静かなら全体に戻す
// Auto view: pick a face after about 1 s of mouth motion, return to overview after 4 s of quiet
export class Director {
  focus = null;
  candidate = null;
  since = 0;
  lastMotion = 0;

  reset() { this.focus = null; this.candidate = null; }

  // faces: [{ camera, face, motion }]
  tick(faces, time, { threshold = MOTION_THRESHOLD, audible = true } = {}) {
    const best = [...faces].sort((a, b) => b.motion - a.motion)[0];
    if (!audible || !best || !(best.motion > threshold)) {
      this.candidate = null;
      if (this.focus && time - this.lastMotion > 4) this.focus = null;
      return this.focus;
    }
    const target = { camera: best.camera, face: best.face };
    if (!this.focus || same(this.focus, target)) this.lastMotion = time;
    if (!same(this.candidate, target)) { this.candidate = target; this.since = time; }
    if (time - this.since >= 1.0 && !same(this.focus, target)) {
      this.focus = target;
      this.lastMotion = time;
    }
    return this.focus;
  }
}

// 顔を拡大する範囲（ピクセル） / Crop rectangle around a face, in pixels
export function cropFor(box, width, height) {
  const w = Math.min(width, Math.max(width * 0.37, box.width * width * 3.1));
  const h = Math.min(height, Math.max(height * 0.47, box.height * height * 2.45));
  const mid = middle(box);
  return {
    x: Math.min(width - w, Math.max(0, mid.x * width - w / 2)),
    y: Math.min(height - h, Math.max(0, mid.y * height - h * 0.40)),
    width: w,
    height: h,
  };
}
