import {traceRaster, TraceError} from './trace-core.js';

const MAX_PIXELS = 16 * 1024 * 1024, MAX_SIDE = 16384, MAX_POINTS = 250000;
const fail = (message, code) => {throw new TraceError(message, code);};

function checkedRings(trace) {
  if (!trace || !Array.isArray(trace.rings) || !trace.rings.length) fail('没有可导出的原图轮廓。', 'NO_TRACE');
  let points = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const areas = [];
  for (const ring of trace.rings) {
    if (!Array.isArray(ring) || ring.length < 4 || (points += ring.length) > MAX_POINTS) fail('原图轮廓无效或超过250000个点。', 'INVALID_RING');
    for (const point of ring) {
      if (!Array.isArray(point) || point.length !== 2 || !point.every(value => Number.isFinite(value) && Math.abs(value) <= 1e9)) fail('原图轮廓坐标无效。', 'INVALID_RING');
      minX = Math.min(minX, point[0]); minY = Math.min(minY, point[1]); maxX = Math.max(maxX, point[0]); maxY = Math.max(maxY, point[1]);
    }
    const first = ring[0], last = ring.at(-1);
    if (first[0] !== last[0] || first[1] !== last[1]) fail('原图包含未闭合轮廓。', 'OPEN_CONTOUR');
    let area = 0;
    for (let i = 1; i < ring.length; i++) area += (ring[i - 1][0] - first[0]) * (ring[i][1] - first[1]) - (ring[i][0] - first[0]) * (ring[i - 1][1] - first[1]);
    if (!Number.isFinite(area) || area === 0) fail('原图包含零面积或异常轮廓。', 'INVALID_RING');
    areas.push(area / 2);
  }
  const actual = {minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY}, b = trace.bounds;
  const tolerance = Math.max(actual.width, actual.height, 1) * 1e-9;
  if (!b || actual.width <= 0 || actual.height <= 0 || !Object.keys(actual).every(key => Number.isFinite(b[key]) && Math.abs(b[key] - actual[key]) <= tolerance)) fail('原图轮廓边界无效或与坐标不符。', 'INVALID_BOUNDS');
  return {bounds: actual, areas};
}

/** Trace the supplied raster deterministically, without denoising or downsampling. */
export function traceOriginalLogo(imageData, traceOptions = {}) {
  const width = imageData?.width, height = imageData?.height, data = imageData?.data;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS || !data || data.length !== width * height * 4) fail('原图为空、格式无效或超过16MP/16384像素限制。', 'INVALID_IMAGE');
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) for (let i = 0; i < data.length; i++) if (!Number.isInteger(data[i]) || data[i] < 0 || data[i] > 255) fail('原图像素数据无效。', 'INVALID_IMAGE');
  if (!traceOptions || typeof traceOptions !== 'object' || Array.isArray(traceOptions) || (traceOptions.threshold !== undefined && (!Number.isFinite(traceOptions.threshold) || traceOptions.threshold < 0 || traceOptions.threshold > 255)) || (traceOptions.invert !== undefined && typeof traceOptions.invert !== 'boolean')) fail('原图描摹的阈值或反色设置无效。', 'INVALID_TRACE_OPTIONS');
  const trace = traceRaster(imageData, {...traceOptions, speckle: 0, simplify: 0, subpixel: true, maxSize: Math.max(width, height)});
  checkedRings(trace);
  return trace;
}

function mm(value, fallback, label) {
  const number = value === undefined ? fallback : ['number','string'].includes(typeof value) ? Number(value) : NaN;
  if (!Number.isFinite(number) || number <= 0) fail(`${label}必须是大于0的毫米数。`, 'INVALID_SIZE');
  return number;
}

/**
 * Editable original contours, independent of the PLT grid and production SVG.
 * Source coordinates keep their full JS precision; a matrix supplies mm scale,
 * horizontal mirror, then CCW rotation in x-right/y-up, matching toHPGL/toSVG.
 * Only the final SVG display flips the physical y axis back down.
 */
export function toEditableSVG(trace, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('原图SVG导出设置无效。', 'INVALID_OPTIONS');
  const {widthMm = 50, heightMm, rotation = 0, mirror = false, fill = '#000000'} = options;
  const {bounds: b, areas} = checkedRings(trace);
  const width = mm(widthMm, 50, '宽度'), height = mm(heightMm, width * b.height / b.width, '高度');
  if (!['number','string'].includes(typeof rotation) || !Number.isFinite(Number(rotation)) || typeof mirror !== 'boolean') fail('原图旋转或镜像设置无效。', 'INVALID_PLACEMENT');
  if (typeof fill !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(fill)) fail('原图SVG颜色必须是纯色十六进制颜色。', 'INVALID_COLOR');
  const angle = (Number(rotation) % 360) * Math.PI / 180;
  let cos = Math.cos(angle), sin = Math.sin(angle);
  if (Math.abs(cos) < 1e-12) cos = 0;
  if (Math.abs(sin) < 1e-12) sin = 0;
  const sx = width / b.width, sy = height / b.height, direction = mirror ? -1 : 1;
  if (![sx, sy].every(value => Number.isFinite(value) && value > 0) || areas.some(area => !Number.isFinite(area * sx * sy) || area * sx * sy === 0)) fail('当前尺寸无法保留原图的非零面积轮廓。', 'INVALID_SIZE');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const ring of trace.rings) for (const [x, y] of ring) {
    const px = mirror ? width - (x - b.minX) * sx : (x - b.minX) * sx, py = (b.maxY - y) * sy;
    const rx = px * cos - py * sin, ry = px * sin + py * cos;
    if (![rx, ry].every(Number.isFinite)) fail('当前尺寸生成了无效坐标。', 'INVALID_SIZE');
    minX = Math.min(minX, rx); minY = Math.min(minY, ry); maxX = Math.max(maxX, rx); maxY = Math.max(maxY, ry);
  }
  const outputWidth = maxX - minX, outputHeight = maxY - minY;
  if (!Number.isFinite(outputWidth) || !Number.isFinite(outputHeight) || outputWidth <= 0 || outputHeight <= 0) fail('当前尺寸的SVG面积无效。', 'INVALID_SIZE');
  const ox = mirror ? width + sx * b.minX : -sx * b.minX, oy = sy * b.maxY;
  const matrix = [direction * sx * cos, -direction * sx * sin, sy * sin, sy * cos, cos * ox - sin * oy - minX, maxY - sin * ox - cos * oy];
  if (!matrix.every(Number.isFinite)) fail('当前尺寸生成了无效变换。', 'INVALID_SIZE');
  const d = trace.rings.map(ring => 'M' + ring.slice(0, -1).map(([x, y]) => `${x},${y}`).join(' L') + ' Z').join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${outputWidth}mm" height="${outputHeight}mm" viewBox="0 0 ${outputWidth} ${outputHeight}"><title>原图可编辑矢量轮廓</title><path fill="${fill}" fill-rule="evenodd" transform="matrix(${matrix.join(' ')})" d="${d}"/></svg>`;
}
