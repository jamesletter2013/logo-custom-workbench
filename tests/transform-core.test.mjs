import test from 'node:test';
import assert from 'node:assert/strict';
import { resizeBox, resizePickBox } from '../dist/transform-core.js';

const close = (actual, expected, message = '') => {
  assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${message}: ${actual} != ${expected}`);
};
const worldPoint = (box, x, y) => ({
  x: box.cx + Math.cos(box.angle) * x - Math.sin(box.angle) * y,
  y: box.cy + Math.sin(box.angle) * x + Math.cos(box.angle) * y,
});
const opposite = (box, handle) => worldPoint(box, -handle.x * box.width / 2, -handle.y * box.height / 2);
const assertAnchor = (before, after, handle) => {
  const a = opposite(before, handle), b = opposite(after, handle);
  close(a.x, b.x, 'fixed anchor x');
  close(a.y, b.y, 'fixed anchor y');
};

test('free corner resize keeps the opposite corner fixed and reaches the pointer', () => {
  const box = { cx: 100, cy: 80, width: 80, height: 40, angle: 0 };
  const handle = { x: 1, y: 1 };
  const result = resizeBox({ box, handle, point: { x: 180, y: 130 }, lockRatio: false });
  assert.deepEqual(result, { cx: 120, cy: 95, width: 120, height: 70, angle: 0 });
  assertAnchor(box, result, handle);
});

test('all four rotated corner handles preserve their respective opposite corners', () => {
  const box = { cx: 340, cy: -28, width: 100, height: 60, angle: .37 };
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const handle = { x, y }, anchor = opposite(box, handle);
    const point = worldPoint({ ...box, cx: anchor.x, cy: anchor.y }, x * 135, y * 77);
    const result = resizeBox({ box, handle, point, lockRatio: false });
    close(result.width, 135);
    close(result.height, 77);
    assert.equal(result.angle, box.angle);
    assertAnchor(box, result, handle);
    const moved = worldPoint(result, x * result.width / 2, y * result.height / 2);
    close(moved.x, point.x);
    close(moved.y, point.y);
  }
});

test('90-degree clockwise rotation uses local axes rather than screen width/height', () => {
  const box = { cx: 100, cy: 100, width: 80, height: 40, angle: Math.PI / 2 };
  const handle = { x: 1, y: 1 };
  const result = resizeBox({ box, handle, point: { x: 50, y: 180 } });
  close(result.cx, 85);
  close(result.cy, 120);
  close(result.width, 120);
  close(result.height, 70);
  assert.equal(result.angle, Math.PI / 2);
  assertAnchor(box, result, handle);
});

test('horizontal edge changes only width, ignores perpendicular pointer movement, and keeps opposite centre', () => {
  const box = { cx: 60, cy: 30, width: 100, height: 40, angle: Math.PI / 6 };
  const handle = { x: 1, y: 0 }, anchor = opposite(box, handle);
  const point = worldPoint({ ...box, cx: anchor.x, cy: anchor.y }, 160, 999);
  const result = resizeBox({ box, handle, point, lockRatio: true });
  close(result.width, 160);
  assert.equal(result.height, 40);
  assertAnchor(box, result, handle);
});

test('vertical edge changes only height at 90 degrees even while ratio locking is enabled', () => {
  const box = { cx: 100, cy: 100, width: 80, height: 40, angle: Math.PI / 2 };
  const handle = { x: 0, y: -1 };
  const result = resizeBox({ box, handle, point: { x: 170, y: -900 }, lockRatio: true });
  close(result.width, 80);
  close(result.height, 90);
  close(result.cx, 125);
  close(result.cy, 100);
  assertAnchor(box, result, handle);
});

test('locked corners retain the original aspect ratio and fixed corner', () => {
  const box = { cx: -20, cy: 300, width: 120, height: 60, angle: -.8 };
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const handle = { x, y }, anchor = opposite(box, handle);
    const point = worldPoint({ ...box, cx: anchor.x, cy: anchor.y }, x * 240, y * 120);
    const result = resizeBox({ box, handle, point, lockRatio: true });
    close(result.width, 240);
    close(result.height, 120);
    close(result.width / result.height, 2);
    assertAnchor(box, result, handle);
  }
});

test('off-diagonal locked drag projects onto the original diagonal consistently', () => {
  const box = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 };
  const result = resizeBox({ box, handle: { x: 1, y: 1 }, point: { x: 200, y: 80 }, lockRatio: true });
  close(result.width, 192);
  close(result.height, 96);
  close(result.cx, 96);
  close(result.cy, 48);
});

test('locked minimum size satisfies both dimension constraints without changing the aspect ratio', () => {
  const box = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 };
  const handle = { x: 1, y: 1 };
  const result = resizeBox({ box, handle, point: { x: 0, y: 0 }, lockRatio: true, minWidth: 30, minHeight: 40 });
  close(result.width, 80);
  close(result.height, 40);
  assertAnchor(box, result, handle);
});

test('crossing an opposite edge clamps the active axis and does not mirror', () => {
  const box = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 };
  const edge = resizeBox({ box, handle: { x: 1, y: 0 }, point: { x: -100, y: 500 }, minWidth: 3 });
  assert.deepEqual(edge, { cx: 1.5, cy: 25, width: 3, height: 50, angle: 0 });
  const corner = resizeBox({ box, handle: { x: 1, y: 1 }, point: { x: -10, y: -20 }, minWidth: 3, minHeight: 5 });
  assert.deepEqual(corner, { cx: 1.5, cy: 2.5, width: 3, height: 5, angle: 0 });
  assertAnchor(box, corner, { x: 1, y: 1 });
});

test('crossing either anchor axis during a locked drag stops at positive proportional minimum', () => {
  const box = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 };
  for (const point of [{ x: -10, y: 400 }, { x: 400, y: -10 }, { x: -10, y: -20 }]) {
    const result = resizeBox({ box, handle: { x: 1, y: 1 }, point, lockRatio: true });
    close(result.width, 2);
    close(result.height, 1);
    assert.ok(Object.values(result).every(Number.isFinite));
    assertAnchor(box, result, { x: 1, y: 1 });
  }
});

test('one-axis resize preserves an inactive dimension smaller than the optional minimum', () => {
  const box = { cx: 10, cy: 10, width: 20, height: .5, angle: 0 };
  const result = resizeBox({ box, handle: { x: -1, y: 0 }, point: { x: -10, y: 999 }, minHeight: 10 });
  assert.equal(result.height, .5);
  assert.equal(result.width, 30);
  assertAnchor(box, result, { x: -1, y: 0 });
});

test('inputs are not mutated and the result is a separate geometry object', () => {
  const box = Object.freeze({ cx: 50, cy: 25, width: 100, height: 50, angle: 0 });
  const handle = Object.freeze({ x: 1, y: 1 });
  const point = Object.freeze({ x: 110, y: 70 });
  const options = Object.freeze({ box, handle, point });
  const result = resizeBox(options);
  assert.notEqual(result, box);
  assert.deepEqual(box, { cx: 50, cy: 25, width: 100, height: 50, angle: 0 });
});

test('invalid input fails with descriptive errors instead of returning NaN', () => {
  const valid = { box: { cx: 50, cy: 25, width: 100, height: 50, angle: 0 }, handle: { x: 1, y: 1 }, point: { x: 110, y: 70 } };
  const cases = [
    [null, /options/],
    [{ ...valid, box: null }, /box/],
    [{ ...valid, point: null }, /point/],
    [{ ...valid, handle: null }, /handle/],
    [{ ...valid, box: { ...valid.box, width: 0 } }, /box.width/],
    [{ ...valid, box: { ...valid.box, height: -3 } }, /box.height/],
    [{ ...valid, box: { ...valid.box, angle: NaN } }, /box.angle/],
    [{ ...valid, box: { ...valid.box, cx: Infinity } }, /box.cx/],
    [{ ...valid, point: { x: '110', y: 70 } }, /point.x/],
    [{ ...valid, point: { x: 110, y: NaN } }, /point.y/],
    [{ ...valid, handle: { x: 0, y: 0 } }, /handle/],
    [{ ...valid, handle: { x: .5, y: 1 } }, /handle.x/],
    [{ ...valid, minWidth: 0 }, /minWidth/],
    [{ ...valid, minHeight: Infinity }, /minHeight/],
    [{ ...valid, lockRatio: 'true' }, /lockRatio/],
  ];
  for (const [options, pattern] of cases) assert.throws(() => resizeBox(options), pattern);
  assert.throws(() => resizeBox({ ...valid, box: { ...valid.box, cx: -Number.MAX_VALUE }, point: { x: Number.MAX_VALUE, y: 70 } }), /numeric range/);
});

test('pick corners preserve the current shape ratio independently of numeric-panel locking', () => {
  const original = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 };
  const stretched = resizePickBox({ box: original, handle: { x: 1, y: 0 }, point: { x: 160, y: 500 }, lockRatio: true });
  close(stretched.width, 160); close(stretched.height, 50);
  const result = resizePickBox({ box: stretched, handle: { x: 1, y: 1 }, point: { x: 320, y: 100 }, lockRatio: false });
  close(result.width, 320); close(result.height, 100); close(result.width / result.height, stretched.width / stretched.height);
  assertAnchor(stretched, result, { x: 1, y: 1 });
});

test('pick corners keep rotated opposite anchors fixed for every corner', () => {
  for (const angle of [0, .37, Math.PI / 2, -.8]) {
    const box = { cx: 340, cy: -28, width: 120, height: 35, angle };
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      const handle = { x, y }, anchor = opposite(box, handle);
      const point = worldPoint({ ...box, cx: anchor.x, cy: anchor.y }, x * 225, y * 65.625);
      const result = resizePickBox({ box, handle, point });
      close(result.width, 225); close(result.height, 65.625);
      close(result.width / result.height, box.width / box.height); assertAnchor(box, result, handle);
    }
  }
});

test('pick side handles change only their active axis and keep the opposite edge fixed', () => {
  const box = { cx: 60, cy: 30, width: 100, height: 40, angle: Math.PI / 6 };
  for (const handle of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]) {
    const anchor = opposite(box, handle);
    const point = worldPoint({ ...box, cx: anchor.x, cy: anchor.y }, handle.x ? handle.x * 160 : 999, handle.y ? handle.y * 90 : 999);
    const result = resizePickBox({ box, handle, point });
    close(result.width, handle.x ? 160 : box.width); close(result.height, handle.y ? 90 : box.height);
    assertAnchor(box, result, handle);
  }
});

test('centre resizing doubles active half-box dimensions and leaves the original centre fixed', () => {
  const box = { cx: 400, cy: 180, width: 100, height: 50, angle: -.4 };
  for (const handle of [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]) {
    const point = worldPoint(box, handle.x ? handle.x * 80 : 999, handle.y ? handle.y * 45 : 999);
    const result = resizePickBox({ box, handle, point, fromCenter: true });
    assert.equal(result.cx, box.cx); assert.equal(result.cy, box.cy); assert.equal(result.angle, box.angle);
    close(result.width, handle.x ? 160 : box.width); close(result.height, handle.y ? 90 : box.height);
  }
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    const result = resizePickBox({ box, handle: { x, y }, point: worldPoint(box, x * 120, y * 60), fromCenter: true });
    assert.equal(result.cx, box.cx); assert.equal(result.cy, box.cy);
    close(result.width, 240); close(result.height, 120);
  }
});

test('centre edge minimum is the full requested minimum and inactive small axes stay unchanged', () => {
  const box = { cx: 10, cy: 20, width: .5, height: 40, angle: Math.PI / 2 };
  const result = resizePickBox({ box, handle: { x: 0, y: -1 }, point: worldPoint(box, 999, 10), fromCenter: true, minWidth: 10, minHeight: 8 });
  assert.equal(result.width, .5); close(result.height, 8); assert.equal(result.cx, 10); assert.equal(result.cy, 20);
  const horizontal = resizePickBox({ box: { ...box, width: 40, height: .5 }, handle: { x: 1, y: 0 }, point: worldPoint(box, -10, 999), fromCenter: true, minWidth: 6, minHeight: 10 });
  close(horizontal.width, 6); assert.equal(horizontal.height, .5);
});

test('centre corners clamp both full-size minima proportionally when crossing either centre axis', () => {
  const box = { cx: 50, cy: 25, width: 100, height: 50, angle: .4 };
  for (const point of [worldPoint(box, -1, 200), worldPoint(box, 200, -1), worldPoint(box, 0, 0)]) {
    const result = resizePickBox({ box, handle: { x: 1, y: 1 }, point, fromCenter: true, minWidth: 30, minHeight: 40 });
    close(result.width, 80); close(result.height, 40); assert.equal(result.cx, box.cx); assert.equal(result.cy, box.cy);
  }
});

test('free corners allow independent proportions and the next ordinary corner uses that new ratio', () => {
  const original = { cx: 50, cy: 25, width: 100, height: 50, angle: 0 }, handle = { x: 1, y: 1 };
  const free = resizePickBox({ box: original, handle, point: { x: 140, y: 90 }, freeCorner: true });
  close(free.width, 140); close(free.height, 90); assertAnchor(original, free, handle);
  const next = resizePickBox({ box: free, handle, point: { x: 280, y: 180 } });
  close(next.width, 280); close(next.height, 180); close(next.width / next.height, free.width / free.height); assertAnchor(free, next, handle);
  const centred = resizePickBox({ box: original, handle, point: worldPoint(original, 80, 45), freeCorner: true, fromCenter: true });
  close(centred.width, 160); close(centred.height, 90); assert.equal(centred.cx, original.cx); assert.equal(centred.cy, original.cy);
});

test('pick wrapper does not mutate inputs and rejects invalid modifier flags', () => {
  const options = Object.freeze({ box: Object.freeze({ cx: 50, cy: 25, width: 100, height: 50, angle: 0 }), handle: Object.freeze({ x: 1, y: 1 }), point: Object.freeze({ x: 120, y: 70 }), fromCenter: true });
  const before = structuredClone(options); resizePickBox(options); assert.deepEqual(options, before);
  assert.throws(() => resizePickBox({ ...options, fromCenter: 'true' }), /fromCenter/);
  assert.throws(() => resizePickBox({ ...options, freeCorner: 1 }), /freeCorner/);
  assert.throws(() => resizePickBox({ ...options, box: { ...options.box, width: '100' } }), /box.width/);
  assert.throws(() => resizePickBox({ ...options, handle: { x: 0, y: 0 } }), /handle/);
});
