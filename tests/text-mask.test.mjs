import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTextMask } from '../dist/text-mask.js';
import { traceRaster, toHPGL } from '../dist/trace-core.js';
import { composeArtwork } from '../dist/artwork-core.js';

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

test('solid text microholes are cleaned before freezing without dropping ink or a genuine counter at 50mm', () => {
  // Reproduce the 2400px solid handwritten text mask's physical ink bounds and
  // three one-pixel counters. No font or private customer project is required.
  const source = { width: 2400, height: 375, data: new Uint8ClampedArray(2400 * 375 * 4) };
  for (let y = 4; y < 370; y++) for (let x = 4; x < 2396; x++) source.data[(y * source.width + x) * 4 + 3] = 255;
  for (let y = 100; y < 120; y++) for (let x = 500; x < 520; x++) source.data[(y * source.width + x) * 4 + 3] = 0;
  for (const [x, y] of [[1361, 251], [1770, 158], [2337, 232]]) {
    source.data[(y * source.width + x) * 4 + 3] = 0;
    source.data[(y * source.width + x + 1) * 4 + 3] = 128;
  }
  const options = { threshold: 200, speckle: 0, maxSize: 2400 };
  const placement = { widthMm: 50, heightMm: 7.65, x: 0, y: 0, rotation: 0 };
  const compose = pixels => composeArtwork([{ trace: traceRaster(pixels, options), placement }]);
  const exportTrace = artwork => toHPGL(artwork, { widthMm: artwork.bounds.width, heightMm: artwork.bounds.height, rotation: 0 });
  const before = compose(source);
  assert.equal(before.stats.holes, 4);
  assert.throws(() => exportTrace(before), error => error.code === 'DETAIL_TOO_SMALL');

  const cleaned = cleanTextMask(source);
  assert.equal(cleaned.filledHoles, 3);
  // Explicitly retain every existing stroke, including its antialiased edge.
  for (let i = 0; i < source.data.length; i += 4) {
    if (source.data[i + 3] >= 56) assert.equal(cleaned.data[i + 3], source.data[i + 3]);
  }
  assert.equal(rgba(cleaned, 510, 110)[3], 0);
  const after = compose(cleaned), hpgl = exportTrace(after);
  assert.equal(after.stats.holes, 1);
  assert.equal(hpgl.paths, 2);
  assert.equal(hpgl.widthMm, 50);
  assert.equal(hpgl.heightMm, 7.65);
  assert.equal(rgba(source, 1361, 251)[3], 0, 'the frozen source input remains unchanged');
});
