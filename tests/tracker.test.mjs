// node --test tests/tracker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aperture, cropFor, Director, FaceTracker, MOTION_THRESHOLD } from '../public/tracker.js';

const face = (x, mouth) => ({ box: { x, y: 0.35, width: 0.18, height: 0.22 }, aperture: mouth });

test('faces keep their identity and only the moving mouth scores', () => {
  const tracker = new FaceTracker();
  const first = tracker.update([face(0.14, 0.010), face(0.70, 0.012)], 1.00);
  const next = tracker.update([face(0.69, 0.012), face(0.22, 0.075)], 1.28);
  assert.equal(first[0].id, next[1].id);
  assert.equal(first[1].id, next[0].id);
  assert.equal(next[0].motion, 0);
  assert.ok(next[1].motion > MOTION_THRESHOLD);
  assert.ok(next[1].crop.x > first[0].box.x && next[1].crop.x < next[1].box.x);
  assert.equal(tracker.update([face(0.24, null)], 1.55)[0].motion, 0);
  assert.deepEqual(tracker.update([], 1.85), []);
  assert.notEqual(tracker.update([face(0.24, 0.012)], 2.15)[0].id, next[1].id);
});

test('a longer gap only matches when maxGap allows it', () => {
  const tracker = new FaceTracker();
  const [a] = tracker.update([face(0.2, 0.01)], 0);
  assert.notEqual(tracker.update([face(0.2, 0.01)], 1.2)[0].id, a.id);
  const [b] = tracker.update([face(0.2, 0.01)], 5);
  assert.equal(tracker.update([face(0.2, 0.05)], 6.2, 2)[0].id, b.id);
});

test('head roll does not change the mouth opening', () => {
  const lips = [{ x: 0.35, y: 0.33 }, { x: 0.65, y: 0.33 }, { x: 0.5, y: 0.36 }, { x: 0.5, y: 0.30 }];
  const eyes = [{ x: 0.32, y: 0.12 }, { x: 0.68, y: 0.12 }];
  const angle = Math.PI / 8;
  const turn = p => ({ x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) });
  const upright = aperture(lips, [eyes[0]], [eyes[1]]);
  const rolled = aperture(lips.map(turn), [turn(eyes[0])], [turn(eyes[1])]);
  assert.ok(Math.abs(upright - 0.06) < 1e-4 && Math.abs(upright - rolled) < 1e-4);
});

test('director switches after one second and releases after four quiet seconds', () => {
  const director = new Director();
  const talking = [{ camera: 'a', face: 1, motion: 0.02 }, { camera: 'b', face: 2, motion: 0 }];
  assert.equal(director.tick(talking, 0), null);
  assert.equal(director.tick(talking, 0.75), null);
  assert.deepEqual(director.tick(talking, 1.0), { camera: 'a', face: 1 });
  assert.deepEqual(director.tick([], 4.9), { camera: 'a', face: 1 });
  assert.equal(director.tick([], 5.1), null);
});

test('director ignores mouth motion without sound when audio gating is on', () => {
  const director = new Director();
  const talking = [{ camera: 'a', face: 1, motion: 0.02 }];
  for (const t of [0, 1, 2]) assert.equal(director.tick(talking, t, { audible: false }), null);
});

test('crop stays inside the picture', () => {
  const crop = cropFor({ x: 0.9, y: 0.0, width: 0.1, height: 0.15 }, 640, 480);
  assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.width <= 640 && crop.y + crop.height <= 480);
});
