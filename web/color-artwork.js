import { arcPoint, validateArc } from './arc-core.js';
import { validateSurfacePreview } from './preview-core.js';

const RAD = Math.PI / 180;
const MAX_EDGE = 2400;
const MAX_SOURCE_PIXELS = 40_000_000;
const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_PER_ARTWORK = 2;
const MAX_CACHE_PIXELS = 12_000_000;
const cache = [];
const finite = value => typeof value === 'number' && Number.isFinite(value);

export class ColorArtworkError extends Error {
  constructor(message, code = 'COLOR_ARTWORK_ERROR') {
    super(message); this.name = 'ColorArtworkError'; this.code = code;
  }
}
function fail(message, code) { throw new ColorArtworkError(message, code); }

function imageSize(image) {
  if (!image || typeof image !== 'object') fail('彩标图片无效。', 'INVALID_IMAGE');
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || width * height > MAX_SOURCE_PIXELS) {
    fail('彩标图片尚未加载，或图片尺寸过大。', 'INVALID_IMAGE');
  }
  return { width, height };
}
function boundsOf(trace, label) {
  const b = trace?.bounds;
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY, b.width, b.height].every(finite) || b.width <= 0 || b.height <= 0 ||
      Math.abs(b.maxX - b.minX - b.width) > Math.max(1, b.width) * 1e-8 ||
      Math.abs(b.maxY - b.minY - b.height) > Math.max(1, b.height) * 1e-8) {
    fail(`${label}轮廓范围无效。`, 'INVALID_BOUNDS');
  }
  return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY, width: b.width, height: b.height };
}
function configuration(image, sourceTrace, curvedTrace, placement) {
  const size = imageSize(image), source = boundsOf(sourceTrace, '原始'), curved = boundsOf(curvedTrace, '弧形');
  if (!placement || typeof placement !== 'object' || Array.isArray(placement)) fail('彩标排版配置无效。', 'INVALID_PLACEMENT');
  if (source.minX < -1e-6 || source.minY < -1e-6 || source.maxX > size.width + 1e-6 || source.maxY > size.height + 1e-6) {
    fail('彩标图片与原始轮廓尺寸不一致，请重新应用抠图。', 'IMAGE_TRACE_MISMATCH');
  }
  if ((sourceTrace.stats?.sourceWidth !== undefined && sourceTrace.stats.sourceWidth !== size.width) ||
      (sourceTrace.stats?.sourceHeight !== undefined && sourceTrace.stats.sourceHeight !== size.height)) {
    fail('彩标图片与描摹底稿的裁剪尺寸不同，请重新应用抠图。', 'IMAGE_TRACE_MISMATCH');
  }
  const arc = validateArc(placement.arc);
  if (arc && arc.mode !== 'warp') fail('彩标暂不支持逐字弧形排版，请使用图片弧形排版。', 'UNSUPPORTED_ARC_MODE');
  const surface = validateSurfacePreview(placement.surfacePreview);
  return { ...size, source, curved, arc, surface };
}

function validatePixels(image, size) {
  if ((!ArrayBuffer.isView(image.data) && !Array.isArray(image.data)) || image.data.length !== size.width * size.height * 4) {
    fail('彩标 RGBA 像素数据无效。', 'INVALID_PIXELS');
  }
  if (!(image.data instanceof Uint8Array) && !(image.data instanceof Uint8ClampedArray)) {
    for (const value of image.data) if (!finite(value) || value < 0 || value > 255) fail('彩标像素通道必须在0到255之间。', 'INVALID_PIXELS');
  }
}

function interpolate(source, width, height, x, y, output, at) {
  // Source coordinates locate pixel boundaries; bilinear coordinates locate
  // their centres. Transparent neighbours contribute no RGB, including hidden
  // colored RGB outside a PNG's opaque shape.
  const px = x - .5, py = y - .5, x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  let alpha = 0, red = 0, green = 0, blue = 0;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const sx = x0 + dx, sy = y0 + dy;
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
    const offset = (sy * width + sx) * 4;
    const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * source[offset + 3] / 255;
    alpha += weight; red += source[offset] * weight; green += source[offset + 1] * weight; blue += source[offset + 2] * weight;
  }
  if (alpha > 0) {
    output[at] = Math.round(red / alpha); output[at + 1] = Math.round(green / alpha);
    output[at + 2] = Math.round(blue / alpha); output[at + 3] = Math.round(alpha * 255);
  }
}

/**
 * Bend frozen RGBA artwork through the same normalized design plane as
 * curveTrace. This pure function accepts an enabled image/warp arc, including
 * angle 0; an ordinary non-arc layout uses getColorArtworkImage directly.
 * Returned width/height are raster pixels; drawRect is in curvedTrace units.
 * No input records or pixels are mutated. Longest output edge is <=2400px.
 */
export function warpColorPixels(image, sourceTrace, curvedTrace, placement) {
  const c = configuration(image, sourceTrace, curvedTrace, placement);
  validatePixels(image, c);
  if (!c.arc) fail('彩标像素弯曲需要已开启的图片弧形配置。', 'NO_ARC');
  return renderColorPixels(image, c, false);
}

/**
 * Apply the bowl-photo projection to the current trace, with an optional image
 * arc before it. Its drawRect uses centred surface UV units, not trace pixels;
 * callers multiply those coordinates by the placement geometry width/height.
 * Arc and surface inverses share one premultiplied-alpha resampling pass.
 */
export function warpSurfaceColorPixels(image, sourceTrace, curvedTrace, placement) {
  const c = configuration(image, sourceTrace, curvedTrace, placement);
  validatePixels(image, c);
  if (!c.surface?.enabled) fail('彩标碗内贴合需要已开启的曲面预览配置。', 'NO_SURFACE');
  return renderColorPixels(image, c, true);
}

function inverseSurface(U, V, surface, point) {
  const { curve: k, compression: compression, perspective: p } = surface;
  if (Math.abs(k) < 1e-12 || Math.abs(p) < 1e-12) {
    const u = Math.abs(p) < 1e-12 ? U : U / (1 + p * V / compression);
    const v = (V - (4 * u * u - .5) * k) / compression;
    if (Math.abs(u) > .5 + 1e-9 || Math.abs(v) > .5 + 1e-9) return false;
    point[0] = u; point[1] = v; return true;
  }
  // Substitution gives |U|=q*(1+p*(v0-t*q*q)), q=|u|. Restrict q
  // first to v in [-.5,.5]; on that interval the validated projection has a
  // positive Jacobian, including maximum curve/perspective and compression.
  const v0 = (V + k / 2) / compression, t = 4 * k / compression;
  const q2a = (v0 - .5) / t, q2b = (v0 + .5) / t;
  const low2 = Math.max(0, Math.min(q2a, q2b)), high2 = Math.min(.25, Math.max(q2a, q2b));
  if (high2 < low2 - 1e-12 || high2 < 0 || low2 > .25) return false;
  let low = Math.sqrt(Math.max(0, low2)), high = Math.sqrt(Math.max(0, high2));
  const target = Math.abs(U), A = 1 + p * v0, B = p * t;
  if (target < low * (A - B * low * low) - 1e-9 || target > high * (A - B * high * high) + 1e-9) return false;
  let q = Math.max(low, Math.min(high, target / Math.max(.5, A)));
  for (let step = 0; step < 10; step++) {
    const value = q * (A - B * q * q) - target;
    if (Math.abs(value) < 1e-11) break;
    if (value < 0) low = q; else high = q;
    const derivative = A - 3 * B * q * q;
    const next = q - value / derivative;
    q = finite(next) && next > low && next < high ? next : (low + high) / 2;
  }
  if (Math.abs(q * (A - B * q * q) - target) > 1e-7) return false;
  point[0] = Math.sign(U) * q; point[1] = v0 - t * q * q; return true;
}

function renderColorPixels(image, c, withSurface) {
  const b = c.source, out = c.curved, { angle = 0, designRatio = 1 } = c.arc || {};
  // Keep at least the source sampling density along either normalized axis,
  // subject to the final raster cap. Display opacity is applied by the caller.
  const density = c.arc ? Math.max(b.width, b.height / designRatio) : 1;
  const drawRect = withSurface ? {
    x: -(1 + Math.abs(c.surface.perspective) / 2) / 2,
    y: -(c.surface.compression + Math.abs(c.surface.curve)) / 2,
    width: 1 + Math.abs(c.surface.perspective) / 2,
    height: c.surface.compression + Math.abs(c.surface.curve),
  } : { x: out.minX, y: out.minY, width: out.width, height: out.height };
  const rawWidth = out.width * density * (withSurface ? drawRect.width : 1);
  const rawHeight = out.height * density * (withSurface ? drawRect.height : 1);
  if (![density, rawWidth, rawHeight].every(value => finite(value) && value > 0)) fail('彩标弧形尺寸超出可用范围。', 'INVALID_OUTPUT_SIZE');
  const factor = Math.min(1, MAX_EDGE / Math.max(rawWidth, rawHeight));
  const width = Math.min(MAX_EDGE, Math.max(1, Math.ceil(rawWidth * factor)));
  const height = Math.min(MAX_EDGE, Math.max(1, Math.ceil(rawHeight * factor)));
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = b.minX + b.width / 2, cy = b.minY + b.height / 2;
  const linear = Math.abs(angle) < 1e-8, a = angle * RAD;
  const r = linear ? 0 : 1 / (2 * Math.sin(a / 2)), sign = Math.sign(r);
  // arcPoint(0,0) is numerically stable even at extremely small angles.
  const baseline = linear ? 0 : arcPoint(0, 0, angle)[1];
  const surfacePoint = withSurface ? new Float64Array(2) : null;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let worldX = drawRect.x + (x + .5) * drawRect.width / width;
    let worldY = drawRect.y + (y + .5) * drawRect.height / height;
    if (withSurface) {
      if (!inverseSurface(worldX, worldY, c.surface, surfacePoint)) continue;
      worldX = out.minX + (surfacePoint[0] + .5) * out.width;
      worldY = out.minY + (surfacePoint[1] + .5) * out.height;
    }
    if (!c.arc) {
      interpolate(image.data, c.width, c.height, worldX, worldY, data, (y * width + x) * 4);
      continue;
    }
    let u = worldX, v = worldY;
    if (!linear) {
      // Forward: X=(r+v)sin(a*u), Y=(r+v)cos(a*u)-r*cos(a/2).
      // validateArc ensures r+v has r's sign throughout the source ink box.
      // The signed atan2 selects the correct branch for negative curvature.
      const dy = worldY - baseline, radialY = dy + r;
      const radial = sign * Math.hypot(worldX, radialY);
      u = Math.atan2(sign * worldX, sign * radialY) / a;
      // This difference-of-squares form avoids radial-r cancellation when
      // |r| is large. The denominator cannot vanish on the valid arc branch.
      v = (worldX * worldX + dy * dy + 2 * r * dy) / (radial + r);
    }
    if (!finite(u) || !finite(v) || Math.abs(u) > .5 + 1e-8 || Math.abs(v) > designRatio / 2 + 1e-8) continue;
    const sourceX = cx + u * b.width, sourceY = cy + v * b.height / designRatio;
    interpolate(image.data, c.width, c.height, sourceX, sourceY, data, (y * width + x) * 4);
  }
  return { width, height, data, drawRect };
}

function canvasFor(width, height) {
  if (!globalThis.document?.createElement) fail('彩色弧形预览需要 Canvas 支持。', 'NO_CANVAS');
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) fail('无法创建彩标绘制画布。', 'NO_CANVAS');
  return { canvas, context };
}

/**
 * A drawImage descriptor in active trace coordinates, or centred surface UV
 * units when surfacePreview is enabled. The caller applies placement, opacity
 * and even-odd trace clipping. Frozen images use a bounded global LRU cache.
 */
export function getColorArtworkImage(image, sourceTrace, curvedTrace, placement) {
  const c = configuration(image, sourceTrace, curvedTrace, placement);
  if (!c.arc && !c.surface?.enabled) return { image, x: 0, y: 0, width: c.width, height: c.height };
  const key = JSON.stringify([c.arc, c.surface, c.source, c.curved, c.width, c.height, image.currentSrc || image.src || '']);
  const index = cache.findIndex(entry => entry.image === image && entry.sourceTrace === sourceTrace && entry.key === key);
  if (index >= 0) { const [entry] = cache.splice(index, 1); cache.push(entry); return entry.descriptor; }
  let pixels;
  try {
    const source = canvasFor(c.width, c.height);
    source.context.drawImage(image, 0, 0, c.width, c.height);
    pixels = source.context.getImageData(0, 0, c.width, c.height);
  } catch (cause) {
    if (cause instanceof ColorArtworkError) throw cause;
    const error = new ColorArtworkError('无法读取彩标图片像素，请重新上传图片后再开启弧形。', 'IMAGE_READ_FAILED'); error.cause = cause; throw error;
  }
  const warped = c.surface?.enabled ? warpSurfaceColorPixels(pixels, sourceTrace, curvedTrace, placement)
    : warpColorPixels(pixels, sourceTrace, curvedTrace, placement);
  const output = canvasFor(warped.width, warped.height), bitmap = output.context.createImageData(warped.width, warped.height);
  bitmap.data.set(warped.data); output.context.putImageData(bitmap, 0, 0);
  const descriptor = { image: output.canvas, ...warped.drawRect };
  cache.push({ image, sourceTrace, key, descriptor, pixels: warped.width * warped.height });
  // Retain current/previous slider positions per artwork while allowing all
  // 24 project objects to share the global raster budget without a 6-item
  // repaint cycle continuously evicting one another.
  while (cache.filter(entry => entry.image === image && entry.sourceTrace === sourceTrace).length > MAX_CACHE_PER_ARTWORK) {
    cache.splice(cache.findIndex(entry => entry.image === image && entry.sourceTrace === sourceTrace), 1);
  }
  while (cache.length > MAX_CACHE_ENTRIES || cache.reduce((sum, entry) => sum + entry.pixels, 0) > MAX_CACHE_PIXELS) cache.shift();
  return descriptor;
}
