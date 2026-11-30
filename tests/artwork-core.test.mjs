import test from 'node:test';
import assert from 'node:assert/strict';
import { composeArtwork } from '../dist/artwork-core.js';
import { toHPGL } from '../dist/trace-core.js';

const rect = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]];
const trace = (rings, bounds = { minX: 0, minY: 0, maxX: 10, maxY: 10, width: 10, height: 10 }) => ({ rings, bounds });
const item = (widthMm, heightMm, x = 0, y = 0, rotation = 0, source = trace([rect(0, 0, 10, 10)])) => ({
  trace: source, placement: { widthMm, heightMm, x, y, rotation },
});
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const area = ring => Math.abs(ring.slice(1).reduce((sum, [x, y], i) => sum + ring[i][0] * y - x * ring[i][1], 0) / 2);
const inkArea = result => result.rings.reduce((sum, ring, i) => sum + area(ring) * (result.ringInfo[i].isHole ? -1 : 1), 0);
const exportArtwork = result => toHPGL(result, { widthMm: result.bounds.width, heightMm: result.bounds.height, rotation: 0 });
const pointSet = rings => rings.flatMap(ring => ring.slice(0, -1).map(p => p.join(','))).sort();

test('icon before rotated text keeps individual dimensions, clockwise rotation and physical gap', () => {
  const source = trace([[[10, 20], [110, 20], [110, 40], [30, 40], [30, 70], [10, 70], [10, 20]]],
    { minX: 10, minY: 20, maxX: 110, maxY: 70, width: 100, height: 50 });
  const result = composeArtwork([item(4, 4, -10, 0), item(20, 10, 10, 3, 90, source)]);
  assert.deepEqual(result.bounds, { minX: -12, minY: -7, maxX: 15, maxY: 13, width: 27, height: 20 });
  const text = result.rings.find(ring => ring.some(([x]) => x === 15));
  assert.ok(text.some(([x, y]) => x === 15 && y === -7));
  assert.ok(text.some(([x, y]) => x === 15 && y === 13));
  close(Math.min(...text.map(([x]) => x)) - (-8), 13);
  const output = exportArtwork(result);
  assert.equal(output.widthMm, 27);
  assert.equal(output.heightMm, 20);
  assert.equal(output.paths, 2);
  assert.equal(output.unitsPerMm, 40);
});

test('independently sized objects preserve gaps and their common world-space origin', () => {
  const result = composeArtwork([item(8, 5, -10, -5), item(20, 3, 10, 6)]);
  assert.deepEqual(result.bounds, { minX: -14, minY: -7.5, maxX: 20, maxY: 7.5, width: 34, height: 15 });
  assert.deepEqual(result.rings.map(ring => Math.max(...ring.map(p => p[0])) - Math.min(...ring.map(p => p[0]))).sort((a, b) => a - b), [8, 20]);
  close(inkArea(result), 100);
  const output = exportArtwork(result);
  assert.equal(output.widthMm, 34);
  assert.equal(output.heightMm, 15);
});

test('retains holes and nested islands regardless of ring order or winding', () => {
  const source = trace([rect(2, 2, 6, 6), rect(4, 4, 2, 2).reverse(), rect(0, 0, 10, 10).reverse()]);
  const result = composeArtwork([item(20, 20, 0, 0, 0, source)]);
  assert.equal(result.rings.length, 3);
  assert.equal(result.stats.holes, 1);
  assert.equal(result.stats.foregroundComponents, 2);
  close(inkArea(result), 272);
  assert.equal(exportArtwork(result).paths, 3);
});

test('unions overlap between separate objects without knockout or duplicate internal cuts', () => {
  const result = composeArtwork([item(10, 10), item(10, 10, 4)]);
  assert.equal(result.rings.length, 1);
  assert.equal(result.ringInfo[0].isHole, false);
  close(inkArea(result), 140);
  assert.equal(result.bounds.width, 14);
  assert.equal(exportArtwork(result).paths, 1);
  const duplicate = composeArtwork([item(10, 10), item(10, 10)]);
  assert.equal(duplicate.rings.length, 1);
  close(inkArea(duplicate), 100);
});

test('an overlapping separate object fills another object’s hole normally', () => {
  const donut = trace([rect(0, 0, 10, 10), rect(2.5, 2.5, 5, 5)]);
  const result = composeArtwork([item(20, 20, 0, 0, 0, donut), item(12, 12)]);
  assert.equal(result.rings.length, 1);
  close(inkArea(result), 400);
});

test('preserves Canvas even-odd semantics within each individual object', () => {
  const overlapping = trace([rect(0, 0, 10, 10), rect(4, 0, 10, 10)],
    { minX: 0, minY: 0, maxX: 14, maxY: 10, width: 14, height: 10 });
  const result = composeArtwork([item(14, 10, 0, 0, 0, overlapping)]);
  close(inkArea(result), 80);
  assert.equal(result.rings.length, 2);
});

test('one-object production export matches existing scaling and rotation semantics', () => {
  const source = trace([[[0, 0], [10, 0], [10, 3], [2, 3], [2, 10], [0, 10], [0, 0]]]);
  const placement = { widthMm: 19, heightMm: 6.5, x: 21, y: -17, rotation: 37 };
  const result = composeArtwork([{ trace: source, placement }]);
  const combined = exportArtwork(result);
  const previous = toHPGL(source, { widthMm: placement.widthMm, heightMm: placement.heightMm, rotation: -placement.rotation });
  assert.deepEqual(pointSet(combined.quantizedRings), pointSet(previous.quantizedRings));
  assert.equal(combined.widthMm, previous.widthMm);
  assert.equal(combined.heightMm, previous.heightMm);
});

test('does not mutate source traces or placements and has no global vendor side effects', () => {
  const objects = [item(10, 6, -4, 3, 17), item(3, 2, 8, 1)];
  const before = structuredClone(objects);
  const result = composeArtwork(objects);
  assert.deepEqual(objects, before);
  assert.equal(result.units, 'mm');
  assert.equal(result.stats.sourceItems, 2);
  assert.equal(globalThis.polygonClipping, undefined);
  result.rings[0][0][0] = 500;
  assert.deepEqual(objects, before);
});

test('rejects missing, invalid and unclosed artwork rather than producing invalid geometry', () => {
  assert.throws(() => composeArtwork([]), error => error.code === 'NO_ARTWORK');
  assert.throws(() => composeArtwork(null), error => error.code === 'NO_ARTWORK');
  assert.throws(() => composeArtwork([{}]), error => error.code === 'NO_TRACE');
  assert.throws(() => composeArtwork([item(0, 10)]), error => error.code === 'INVALID_SIZE');
  assert.throws(() => composeArtwork([item(10, 10, NaN)]), error => error.code === 'INVALID_PLACEMENT');
  const badBounds = item(10, 10); badBounds.trace.bounds.width = 0;
  assert.throws(() => composeArtwork([badBounds]), error => error.code === 'INVALID_BOUNDS');
  const unclosed = item(10, 10); unclosed.trace.rings[0].pop();
  assert.throws(() => composeArtwork([unclosed]), error => error.code === 'OPEN_CONTOUR');
  const badRing = item(10, 10); badRing.trace.rings[0][1][0] = Infinity;
  assert.throws(() => composeArtwork([badRing]), error => error.code === 'INVALID_RING');
  const blank = trace([rect(0, 0, 10, 10), rect(0, 0, 10, 10)]);
  assert.throws(() => composeArtwork([item(10, 10, 0, 0, 0, blank)]), error => error.code === 'EMPTY_ARTWORK');
});
