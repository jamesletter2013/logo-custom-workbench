import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTextMask } from '../dist/text-mask.js';

function image(rows) {
  const width = rows[0].length, height = rows.length;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => [...row].forEach((cell, x) => {
    const offset = (y * width + x) * 4;
    data.set(cell === '#' ? [0, 0, 0, 255] : [180, 90, 30, 0], offset);
  }));
  return { data, width, height };
}
const rgba = (mask, x, y) => [...mask.data.slice((y * mask.width + x) * 4, (y * mask.width + x) * 4 + 4)];

test('fills an enclosed four-pixel hole with opaque black and counts components', () => {
  const source = image(['######', '#..###', '#..###', '####.#', '######']);
  const result = cleanTextMask(source);
  assert.equal(result.filledHoles, 2);
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2], [4, 3]]) {
    assert.deepEqual(rgba(result, x, y), [0, 0, 0, 255]);
  }
});

test('retains even tiny boundary-connected background and an open narrow channel', () => {
  const source = image(['#.#####', '#.#####', '#..####', '#######', '######.']);
  const result = cleanTextMask(source);
  assert.equal(result.filledHoles, 0);
  assert.deepEqual(result.data, source.data);
});

test('retains a large genuine glyph counter', () => {
  const source = image(['#####', '#...#', '#...#', '#...#', '#####']);
  const result = cleanTextMask(source);
  assert.equal(result.filledHoles, 0);
  assert.deepEqual(result.data, source.data);
});

test('uses four-connectivity rather than joining diagonal background pixels', () => {
  const source = image(['.##', '#.#', '###']);
  const result = cleanTextMask(source);
  assert.equal(result.filledHoles, 1);
  assert.deepEqual(rgba(result, 0, 0), rgba(source, 0, 0));
  assert.deepEqual(rgba(result, 1, 1), [0, 0, 0, 255]);
});

test('default cutoff fills alpha55 but preserves alpha56 and all existing ink bytes', () => {
  const source = image(['#####', '#####', '#####']);
  source.data.set([11, 22, 33, 55], (1 * source.width + 1) * 4);
  source.data.set([44, 66, 88, 56], (1 * source.width + 3) * 4);
  source.data.set([80, 90, 100, 180], 0);
  const before = source.data.slice();
  const result = cleanTextMask(source);
  assert.equal(result.filledHoles, 1);
  assert.deepEqual(rgba(result, 1, 1), [0, 0, 0, 255]);
  assert.deepEqual(rgba(result, 3, 1), [44, 66, 88, 56]);
  assert.deepEqual(rgba(result, 0, 0), [80, 90, 100, 180]);
  assert.deepEqual(source.data, before);
  assert.ok(result.data instanceof Uint8ClampedArray);
  assert.notEqual(result.data, source.data);
  assert.equal(result.width, source.width);
  assert.equal(result.height, source.height);
});

test('honors hole size and cutoff options without mutating the input', () => {
  const source = image(['####', '#..#', '####']);
  assert.equal(cleanTextMask(source, { maxHolePixels: 1 }).filledHoles, 0);
  assert.equal(cleanTextMask(source, { maxHolePixels: 2 }).filledHoles, 1);
  for (const options of [{ maxHolePixels: 0 }, { alphaCutoff: 0 }]) {
    const result = cleanTextMask(source, options);
    assert.equal(result.filledHoles, 0);
    assert.deepEqual(result.data, source.data);
    assert.notEqual(result.data, source.data);
  }
  const antialiased = image(['###', '#.#', '###']);
  antialiased.data[(1 * 3 + 1) * 4 + 3] = 55;
  assert.equal(cleanTextMask(antialiased, { alphaCutoff: 55 }).filledHoles, 0);
});

test('rejects malformed dimensions, RGBA data and options clearly', () => {
  const valid = image(['###', '#.#', '###']);
  for (const input of [null, { ...valid, width: 0 }, { ...valid, height: 1.5 }]) {
    assert.throws(() => cleanTextMask(input), /width and height/);
  }
  assert.throws(() => cleanTextMask({ ...valid, data: new Uint8ClampedArray(1) }), /RGBA bytes/);
  for (const maxHolePixels of [-1, 1.5, NaN]) {
    assert.throws(() => cleanTextMask(valid, { maxHolePixels }), /maxHolePixels/);
  }
  for (const alphaCutoff of [-1, 256, NaN, 55.5]) {
    assert.throws(() => cleanTextMask(valid, { alphaCutoff }), /alphaCutoff/);
  }
});
