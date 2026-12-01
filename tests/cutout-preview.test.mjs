import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCutoutPreview } from '../web/cutout-preview.js';
import { traceRaster } from '../web/trace-core.js';

function mask(width, height, draw = () => 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data[(y * width + x) * 4 + 3] = draw(x, y);
  }
  return { width, height, data };
}

function canvas(parentWidth = 100) {
  const calls = [], paths = [];
  let path;
  const ctx = {
    save() { calls.push(['save']); },
    restore() { calls.push(['restore']); },
    scale(x, y) { calls.push(['scale', x, y]); },
    beginPath() { calls.push(['beginPath']); },
    moveTo(x, y) { path = [[x, y]]; paths.push(path); },
    lineTo(x, y) { path.push([x, y]); },
    closePath() { path.push(path[0].slice()); },
    fill(rule) { calls.push(['fill', rule]); },
    drawImage(...args) { calls.push(['drawImage', ...args]); },
  };
  return { width: 0, height: 0, parentElement: { clientWidth: parentWidth }, getContext: () => ctx, calls, paths, ctx };
}

function dpr(t, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value });
  t.after(() => original ? Object.defineProperty(globalThis, 'devicePixelRatio', original) : delete globalThis.devicePixelRatio);
}

test('fine and smooth render precisely the shared subpixel production path with even-odd holes', t => {
  dpr(t, 2);
  const input = mask(24, 24, (x, y) => {
    const radius = Math.hypot(x + .5 - 12, y + .5 - 12);
    return Math.round(255 * Math.max(0, Math.min(1, Math.min(10 - radius, radius - 5) + .5)));
  });
  const before = input.data.slice();
  const expected = traceRaster(input, { threshold: 128, speckle: 0, maxSize: 2400, subpixel: true, simplify: .08 });
  assert.equal(expected.stats.holes, 1);
  assert.ok(expected.rings.flat().some(([x, y]) => !Number.isInteger(x * 2) || !Number.isInteger(y * 2)));
  for (const edgeRefinement of ['fine', 'smooth']) {
    const output = canvas(30);
    const scales = renderCutoutPreview(output, { mask: input, maskCanvas: {}, edgeRefinement, appearanceMode: 'mono' });
    assert.deepEqual(output.paths, expected.rings);
    assert.deepEqual(scales, { scaleX: 2.5, scaleY: 2.5 });
    assert.deepEqual(output.calls.find(call => call[0] === 'scale'), ['scale', 2.5, 2.5]);
    assert.deepEqual(output.calls.find(call => call[0] === 'fill'), ['fill', 'evenodd']);
    assert.equal(output.ctx.fillStyle, '#000000');
    assert.equal(output.calls.some(call => call[0] === 'drawImage'), false);
  }
  assert.deepEqual(input.data, before);
});

test('legacy and color previews retain native dimensions and draw the original canvas', t => {
  dpr(t, 3);
  const input = mask(17, 9), colorCanvas = { rgb: 'unchanged' }, maskCanvas = { alpha: 'unchanged' };
  for (const [appearanceMode, edgeRefinement, source] of [
    ['mono', 'none', maskCanvas], ['color', 'fine', colorCanvas], ['color', 'smooth', colorCanvas],
  ]) {
    const output = canvas(1000);
    const scales = renderCutoutPreview(output, { mask: input, colorCanvas, maskCanvas, appearanceMode, edgeRefinement, zoom: 8 });
    assert.equal(output.width, 17);assert.equal(output.height, 9);
    assert.deepEqual(scales, { scaleX: 1, scaleY: 1 });
    assert.deepEqual(output.calls, [['drawImage', source, 0, 0, 17, 9]]);
  }
});

test('refined backing follows zoom and pixel ratio, caps enlargement, and never shrinks a mask', t => {
  dpr(t, 2);
  for (const [width, height, parentWidth, zoom, outWidth, outHeight] of [
    [100, 50, 60, 1, 120, 60],
    [100, 50, 60, 2, 240, 120],
    [100, 50, 500, 8, 300, 150],
    [1000, 100, 2000, 8, 2400, 240],
    [2500, 2, 2000, 8, 2500, 2],
    [100, 50, 10, 1, 100, 50],
  ]) {
    const output = canvas(parentWidth);
    const scales = renderCutoutPreview(output, { mask: mask(width, height), maskCanvas: {}, appearanceMode: 'mono', edgeRefinement: 'fine', zoom });
    assert.equal(output.width, outWidth);assert.equal(output.height, outHeight);
    assert.deepEqual(scales, { scaleX: outWidth / width, scaleY: outHeight / height });
  }
});

test('weak alpha and empty cutouts fall back to the untouched raw preview', t => {
  dpr(t, 2);
  for (const alpha of [0, 60, 127]) {
    const input = mask(20, 10, () => alpha), before = input.data.slice(), source = { input };
    const output = canvas(200);
    assert.deepEqual(renderCutoutPreview(output, { mask: input, maskCanvas: source, appearanceMode: 'mono', edgeRefinement: 'fine', zoom: 4 }), { scaleX: 1, scaleY: 1 });
    assert.deepEqual(output.calls, [['drawImage', source, 0, 0, 20, 10]]);
    assert.deepEqual(input.data, before);
  }
});

test('immutable mask contours are cached across zoom and refinement changes', t => {
  dpr(t, 1);
  const input = mask(20, 10), data = input.data;
  let reads = 0;
  Object.defineProperty(input, 'data', { get() { reads++;return data; } });
  const output = canvas(20);
  renderCutoutPreview(output, { mask: input, maskCanvas: {}, appearanceMode: 'mono', edgeRefinement: 'fine' });
  const afterTrace = reads;
  assert.ok(afterTrace > 0);
  renderCutoutPreview(output, { mask: input, maskCanvas: {}, appearanceMode: 'mono', edgeRefinement: 'smooth', zoom: 3 });
  assert.equal(reads, afterTrace, 'zoom-only redraw must not inspect or retrace the source pixels');
  assert.equal(output.width, 60);
});
