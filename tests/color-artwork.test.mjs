import test from 'node:test';
import assert from 'node:assert/strict';
import { arcPoint, curveTrace } from '../web/arc-core.js';
import { SURFACE_DEFAULTS, surfaceBounds, warpSurfaceRing } from '../web/preview-core.js';
import { ColorArtworkError, getColorArtworkImage, warpColorPixels, warpSurfaceColorPixels } from '../web/color-artwork.js';

const rect = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]];
function trace(x = 16, y = 12, width = 96, height = 56) {
  return { rings: [rect(x, y, width, height)], bounds: { minX: x, minY: y, maxX: x + width, maxY: y + height, width, height }, stats: {} };
}
function bitmap(width, height, draw) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(draw(x, y), (y * width + x) * 4);
  return { width, height, data };
}
function artwork() {
  return bitmap(128, 80, (x, y) => {
    if (x < 16 || x >= 112 || y < 12 || y >= 68) return [255, 0, 255, 0];
    if (Math.abs(x - 29) <= 5 && Math.abs(y - 24) <= 5) return [240, 20, 30, 255];
    if (Math.abs(x - 65) <= 5 && Math.abs(y - 35) <= 5) return [255, 255, 255, 255];
    if (Math.abs(x - 91) <= 5 && Math.abs(y - 48) <= 5) return [255, 0, 0, 0];
    if (Math.abs(x - 46) <= 5 && Math.abs(y - 53) <= 5) return [10, 210, 55, 255];
    return [10, 60, 220, 255];
  });
}
const placement = (angle, designRatio = .6) => ({ arc: { enabled: true, mode: 'warp', angle, designRatio } });
const rgba = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x + 1) * 4));
function mappedSample(output, source, p, x, y) {
  const b = source.bounds, u = (x + .5 - b.minX - b.width / 2) / b.width;
  const v = (y + .5 - b.minY - b.height / 2) / b.height * p.arc.designRatio;
  const [wx, wy] = arcPoint(u, v, p.arc.angle), r = output.drawRect;
  const px = Math.floor((wx - r.x) / r.width * output.width), py = Math.floor((wy - r.y) / r.height * output.height);
  assert.ok(px >= 0 && px < output.width && py >= 0 && py < output.height, 'forward-mapped point belongs in the output descriptor');
  return rgba(output, px, py);
}

function surfaceSample(output, source, curved, p, x, y) {
  let point = [x + .5, y + .5];
  if (p.arc?.enabled) {
    const b = source.bounds;
    point = arcPoint((point[0] - b.minX - b.width / 2) / b.width,
      (point[1] - b.minY - b.height / 2) / b.height * p.arc.designRatio, p.arc.angle);
  }
  const [U, V] = warpSurfaceRing([point, point], curved.bounds, p.surfacePreview)[0], r = output.drawRect;
  const px = Math.floor((U - r.x) / r.width * output.width), py = Math.floor((V - r.y) / r.height * output.height);
  assert.ok(px >= 0 && py >= 0 && px < output.width && py < output.height);
  return rgba(output, px, py);
}

test('positive, negative, tiny and zero arcs retain RGB, white ink and transparent holes at arcPoint positions', () => {
  for (const angle of [0, 45, -45, 1e-7, -1e-7]) for (const ratio of [.35, 1.15]) {
    const image = artwork(), source = trace(), p = placement(angle, ratio), curved = curveTrace(source, p.arc);
    const before = structuredClone({ image, source, curved, p }), output = warpColorPixels(image, source, curved, p);
    for (const [x, y, expected] of [[29, 24, [240, 20, 30, 255]], [65, 35, [255, 255, 255, 255]], [46, 53, [10, 210, 55, 255]]]) {
      assert.deepEqual(mappedSample(output, source, p, x, y), expected, `angle ${angle}, ratio ${ratio}, marker ${x},${y}`);
    }
    assert.equal(mappedSample(output, source, p, 91, 48)[3], 0, 'a transparent hole must remain transparent');
    assert.deepEqual(output.drawRect, { x: curved.bounds.minX, y: curved.bounds.minY, width: curved.bounds.width, height: curved.bounds.height });
    assert.deepEqual({ image, source, curved, p }, before);
  }
});

test('an enabled zero-angle warp performs normalized linear mapping and correctly removes image padding', () => {
  const image = bitmap(10, 6, (x, y) => [x * 20, y * 30, 80, 255]), source = trace(2, 1, 6, 4), p = placement(0, 4 / 6);
  const curved = curveTrace(source, p.arc), output = warpColorPixels(image, source, curved, p);
  assert.equal(output.width, 6); assert.equal(output.height, 4);
  assert.deepEqual(output.drawRect, { x: -.5, y: -1 / 3, width: 1, height: 2 / 3 });
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) assert.deepEqual(rgba(output, x, y), rgba(image, x + 2, y + 1));
});

test('negative curvature mirrors the complete positive-curvature raster when the source is vertically reflected', () => {
  const image = artwork(), flipped = bitmap(image.width, image.height, (x, y) => rgba(image, x, image.height - y - 1)), source = trace();
  const positive = placement(50, .7), negative = placement(-50, .7);
  const a = warpColorPixels(image, source, curveTrace(source, positive.arc), positive);
  const b = warpColorPixels(flipped, source, curveTrace(source, negative.arc), negative);
  assert.equal(a.width, b.width); assert.equal(a.height, b.height);
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const top = rgba(a, x, y), bottom = rgba(b, x, b.height - y - 1);
    assert.ok(top.every((value, i) => Math.abs(value - bottom[i]) <= 1), `mismatched mirrored pixel ${x},${y}`);
  }
});

test('premultiplied interpolation prevents hidden red RGB from bleeding into translucent blue edges', () => {
  const image = bitmap(2, 2, (_, y) => y ? [0, 0, 255, 255] : [255, 0, 0, 0]), source = trace(0, 0, 2, 2), p = placement(0, 2);
  const output = warpColorPixels(image, source, curveTrace(source, p.arc), p);
  assert.equal(output.height, 4);
  let translucent = 0;
  for (let y = 0; y < output.height; y++) for (let x = 0; x < output.width; x++) {
    const pixel = rgba(output, x, y);
    if (pixel[3] > 0 && pixel[3] < 255) { translucent++; assert.deepEqual(pixel.slice(0, 3), [0, 0, 255]); }
  }
  assert.ok(translucent > 0);
});

test('raster dimensions retain source detail until the longest output edge reaches the 2400px cap', () => {
  const image = bitmap(3000, 2, () => [0, 160, 50, 255]), source = trace(0, 0, 3000, 2), p = placement(40, .01);
  const output = warpColorPixels(image, source, curveTrace(source, p.arc), p);
  assert.equal(Math.max(output.width, output.height), 2400);
  assert.ok(output.data.some((value, i) => i % 4 === 3 && value > 0));
});

test('invalid pixels, bounds, image/trace mismatches and unsupported arc modes fail explicitly', () => {
  const image = artwork(), source = trace(), p = placement(35), curved = curveTrace(source, p.arc);
  const invalid = [
    () => warpColorPixels({ ...image, data: new Uint8Array(3) }, source, curved, p),
    () => warpColorPixels({ ...image, data: Array(image.data.length).fill(NaN) }, source, curved, p),
    () => warpColorPixels({ ...image, width: 0 }, source, curved, p),
    () => warpColorPixels(image, trace(-3, 0, 90, 40), curved, p),
    () => warpColorPixels(image, { ...source, stats: { sourceWidth: 64, sourceHeight: 40 } }, curved, p),
    () => warpColorPixels(image, { bounds: { ...source.bounds, width: NaN } }, curved, p),
    () => warpColorPixels(image, source, { bounds: { ...curved.bounds, width: 0 } }, p),
    () => warpColorPixels(image, source, curved, null),
    () => warpColorPixels(image, source, curved, {}),
    () => warpColorPixels(image, source, curved, { arc: { ...p.arc, mode: 'glyphs' } }),
  ];
  for (const run of invalid) assert.throws(run, error => error instanceof ColorArtworkError && !!error.message);
  assert.throws(() => warpColorPixels(image, source, curved, placement(180)), /弧度|原稿比例/);
});

function browser(t, { unreadable = false, noContext = false } = {}) {
  const original = globalThis.document, stats = { reads: 0, canvases: 0 };
  t.after(() => { if (original === undefined) delete globalThis.document; else globalThis.document = original; });
  globalThis.document = { createElement(tag) {
    assert.equal(tag, 'canvas'); stats.canvases++;
    const canvas = { width: 0, height: 0, getContext() {
      if (noContext) return null;
      return { drawImage(image) { this.source = image; }, getImageData() {
        stats.reads++; if (unreadable) throw new Error('tainted canvas');
        return { width: canvas.width, height: canvas.height, data: this.source.data.slice() };
      }, createImageData(width, height) { return { width, height, data: new Uint8ClampedArray(width * height * 4) }; },
      putImageData(pixels) { canvas.bitmap = pixels; } };
    } };
    return canvas;
  } };
  return stats;
}

test('ordinary layouts return the original image in raw PNG coordinates without needing Canvas', () => {
  const image = { naturalWidth: 128, naturalHeight: 80 }, source = trace();
  assert.deepEqual(getColorArtworkImage(image, source, source, {}), { image, x: 0, y: 0, width: 128, height: 80 });
  assert.deepEqual(getColorArtworkImage(image, source, source, { arc: { enabled: false } }), { image, x: 0, y: 0, width: 128, height: 80 });
  assert.throws(() => getColorArtworkImage({ naturalWidth: 0, naturalHeight: 0, width: 128, height: 80 }, source, source, {}), /尚未加载/);
});

test('the browser getter returns normalized curved coordinates and caches by image, source, settings and curved bounds', t => {
  const stats = browser(t), pixels = artwork(), image = { naturalWidth: pixels.width, naturalHeight: pixels.height, data: pixels.data, src: 'asset-A' }, source = trace(), p = placement(30);
  const curved = curveTrace(source, p.arc), first = getColorArtworkImage(image, source, curved, p);
  assert.notEqual(first.image, image);
  assert.deepEqual({ x: first.x, y: first.y, width: first.width, height: first.height }, { x: curved.bounds.minX, y: curved.bounds.minY, width: curved.bounds.width, height: curved.bounds.height });
  assert.ok(first.image.bitmap.data.some((value, i) => i % 4 !== 3 && value > 0));
  assert.equal(getColorArtworkImage(image, source, curved, p), first); assert.equal(stats.reads, 1);
  getColorArtworkImage({ ...image }, source, curved, p); assert.equal(stats.reads, 2);
  getColorArtworkImage(image, structuredClone(source), curved, p); assert.equal(stats.reads, 3);
  const inset = { ...curved, bounds: { ...curved.bounds, minX: curved.bounds.minX + .001, width: curved.bounds.width - .001 } };
  assert.notEqual(getColorArtworkImage(image, source, inset, p), first); assert.equal(stats.reads, 4);
  image.src = 'asset-B'; assert.notEqual(getColorArtworkImage(image, source, curved, p), first); assert.equal(stats.reads, 5);
});

test('browser cache evicts old slider positions instead of retaining an unbounded canvas history', t => {
  const stats = browser(t), image = artwork(), source = trace(), p = placement(10), curved = curveTrace(source, p.arc);
  const first = getColorArtworkImage(image, source, curved, p);
  for (const angle of [20, 30, 40, 50, 60, 70, 80]) {
    const next = placement(angle); getColorArtworkImage(image, source, curveTrace(source, next.arc), next);
  }
  const reads = stats.reads;
  assert.notEqual(getColorArtworkImage(image, source, curved, p), first); assert.equal(stats.reads, reads + 1);
});

test('a project with 24 small colored objects can repaint without repeatedly rebuilding their warped canvases', t => {
  const stats = browser(t), source = trace(), p = placement(30), curved = curveTrace(source, p.arc);
  const objects = Array.from({ length: 24 }, () => ({ image: artwork() }));
  for (const object of objects) object.descriptor = getColorArtworkImage(object.image, source, curved, p);
  const reads = stats.reads;
  for (const object of objects) assert.equal(getColorArtworkImage(object.image, source, curved, p), object.descriptor);
  assert.equal(stats.reads, reads);
});

test('unreadable images and missing Canvas contexts never silently fall back to a straight color image', t => {
  browser(t, { unreadable: true });
  const image = artwork(), source = trace(), p = placement(30), curved = curveTrace(source, p.arc);
  assert.throws(() => getColorArtworkImage(image, source, curved, p), error => error instanceof ColorArtworkError && error.code === 'IMAGE_READ_FAILED');
});

test('missing browser Canvas support is reported for an enabled warp', t => {
  browser(t, { noContext: true });
  const image = artwork(), source = trace(), p = placement(30), curved = curveTrace(source, p.arc);
  assert.throws(() => getColorArtworkImage(image, source, curved, p), error => error instanceof ColorArtworkError && error.code === 'NO_CANVAS');
});

test('surface-only and combined arc/surface warps align RGB, white and holes with warpSurfaceRing at signed parameter extremes', () => {
  const image = artwork(), source = trace(), original = structuredClone({ image, source });
  for (const curve of [-.55, 0, .55]) for (const compression of [.45, 1]) for (const perspective of [-.25, 0, .25]) {
    for (const angle of [null, 0, 50, -50]) {
      const p = { ...(angle === null ? {} : placement(angle, .9)), surfacePreview: { enabled: true, curve, compression, perspective } };
      const curved = angle === null ? source : curveTrace(source, p.arc), output = warpSurfaceColorPixels(image, source, curved, p);
      for (const [x, y, expected] of [[29, 24, [240, 20, 30, 255]], [65, 35, [255, 255, 255, 255]], [46, 53, [10, 210, 55, 255]]]) {
        assert.deepEqual(surfaceSample(output, source, curved, p, x, y), expected,
          `curve ${curve}, compression ${compression}, perspective ${perspective}, arc ${angle}, marker ${x},${y}`);
      }
      assert.equal(surfaceSample(output, source, curved, p, 91, 48)[3], 0);
      const bounds = surfaceBounds({ width: 1, height: 1 }, p.surfacePreview);
      assert.deepEqual(output.drawRect, { x: -bounds.width / 2, y: -bounds.height / 2, width: bounds.width, height: bounds.height });
    }
  }
  assert.deepEqual({ image, source }, original);
});

test('identity surface projection uses centered UV coordinates and keeps the source ink crop exactly', () => {
  const image = bitmap(10, 6, (x, y) => [x * 20, y * 30, 80, 255]), source = trace(2, 1, 6, 4);
  const p = { surfacePreview: { enabled: true, curve: 0, compression: 1, perspective: 0 } };
  const output = warpSurfaceColorPixels(image, source, source, p);
  assert.deepEqual(output.drawRect, { x: -.5, y: -.5, width: 1, height: 1 });
  assert.equal(output.width, 6); assert.equal(output.height, 4);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) assert.deepEqual(rgba(output, x, y), rgba(image, x + 2, y + 1));
});

test('surface inversion retains position-dependent gradients instead of stretching an unwarped bitmap into a warped clip', () => {
  const image = bitmap(128, 80, (x, y) => [x * 2, y * 3, 80, 255]), source = trace();
  for (const angle of [null, -45, 45]) {
    const p = { ...(angle === null ? {} : placement(angle, .35)), surfacePreview: { enabled: true, curve: -.55, compression: .45, perspective: .25 } };
    const curved = angle === null ? source : curveTrace(source, p.arc), output = warpSurfaceColorPixels(image, source, curved, p);
    for (const [x, y] of [[20, 15], [60, 42], [105, 63]]) {
      const pixel = surfaceSample(output, source, curved, p, x, y), expected = rgba(image, x, y);
      assert.ok(pixel.every((value, i) => Math.abs(value - expected[i]) <= 8), `incorrect projected gradient ${x},${y}: ${pixel}`);
    }
  }
});

test('surface resampling preserves premultiplied alpha and its output stays below the PNG size cap', () => {
  const blue = bitmap(8, 8, (_, y) => y > 2 ? [0, 0, 255, 255] : [255, 0, 0, 0]), source = trace(0, 0, 8, 8);
  const p = { surfacePreview: { ...SURFACE_DEFAULTS } }, output = warpSurfaceColorPixels(blue, source, source, p);
  let partial = 0;
  for (let y = 0; y < output.height; y++) for (let x = 0; x < output.width; x++) {
    const pixel = rgba(output, x, y);
    if (pixel[3]) assert.deepEqual(pixel.slice(0, 3), [0, 0, 255]);
    if (pixel[3] > 0 && pixel[3] < 255) partial++;
  }
  assert.ok(partial > 0);
  const large = bitmap(3000, 2, () => [0, 160, 50, 255]), largeTrace = trace(0, 0, 3000, 2);
  const largePlacement = { ...placement(40, .01), surfacePreview: { enabled: true, curve: .55, compression: 1, perspective: -.25 } };
  const capped = warpSurfaceColorPixels(large, largeTrace, curveTrace(largeTrace, largePlacement.arc), largePlacement);
  assert.equal(Math.max(capped.width, capped.height), 2400);
});

test('surface getter returns UV descriptors and includes every surface parameter in its bounded cache', t => {
  const stats = browser(t), image = artwork(), source = trace(), p = { surfacePreview: { ...SURFACE_DEFAULTS } };
  const first = getColorArtworkImage(image, source, source, p);
  assert.notEqual(first.image, image);
  assert.deepEqual({ x: first.x, y: first.y, width: first.width, height: first.height }, { x: -.54, y: -.51, width: 1.08, height: 1.02 });
  assert.equal(getColorArtworkImage(image, source, source, p), first); assert.equal(stats.reads, 1);
  for (const change of [{ curve: -.3 }, { compression: .9 }, { perspective: -.16 }]) {
    const next = { surfacePreview: { ...p.surfacePreview, ...change } };
    assert.notEqual(getColorArtworkImage(image, source, source, next), first);
  }
  assert.equal(stats.reads, 4);
  const flat = { surfacePreview: { ...SURFACE_DEFAULTS, enabled: false } };
  assert.deepEqual(getColorArtworkImage(image, source, source, flat), { image, x: 0, y: 0, width: 128, height: 80 });
  assert.equal(stats.reads, 4);
});

test('invalid and disabled surface projection requests fail explicitly', () => {
  const image = artwork(), source = trace();
  assert.throws(() => warpSurfaceColorPixels(image, source, source, {}), error => error.code === 'NO_SURFACE');
  for (const surfacePreview of [{ enabled: false }, null, { enabled: true, curve: .551 }, { enabled: true, perspective: -.251 }, { enabled: true, compression: .449 }, { enabled: true, curve: NaN }]) {
    assert.throws(() => warpSurfaceColorPixels(image, source, source, { surfacePreview }), /碗内贴合/);
  }
});
