/**
 * Deterministic, browser/worker-safe logo extraction. No DOM or dependencies.
 *
 * crop and eraseRects use ORIGINAL image pixel coordinates. Fractional edges
 * include the touched pixels (floor left/top, ceil right/bottom), clipped to the
 * image. A crop with no pixels returns a 0 x 0 result. Alpha-zero source pixels
 * are always ignored. Nothing is filled, connected, smoothed, or relettered.
 *
 * Modes: light/dark compare Rec.709 luminance to threshold (default 160).
 * auto chooses the opposite polarity to the visible crop-edge background.
 * When the edge is transparent, auto instead retains the dominant visible ink
 * polarity. color keeps pixels within RGB Euclidean tolerance of color;
 * background keeps pixels OUTSIDE it. background can infer its reference color
 * from the visible crop edge when options.color is omitted.
 *
 * The returned RGBA buffer contains black, opaque foreground and transparent
 * background. Returned mode is the resolved mode, never "auto". The source
 * buffer is not modified, and holes/erased pixels stay transparent.
 */

export class CutoutError extends Error {
  constructor(message, code = 'CUTOUT_ERROR') {
    super(message);
    this.name = 'CutoutError';
    this.code = code;
  }
}

const MODES = new Set(['auto', 'light', 'dark', 'color', 'background']);
const MAX_PIXELS = 40_000_000;
const isNumber = n => typeof n === 'number' && Number.isFinite(n);
const luminance = (r, g, b) => (2126 * r + 7152 * g + 722 * b) / 10000;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

function fail(message, code) { throw new CutoutError(message, code); }

function validateImage(image) {
  if (!image || typeof image !== 'object') fail('请提供有效的 RGBA 图片数据', 'INVALID_IMAGE');
  const { width, height, data } = image;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0) {
    fail('图片宽高必须是非负整数', 'INVALID_IMAGE');
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > MAX_PIXELS) {
    fail('图片像素过多，请先缩小图片再处理', 'IMAGE_TOO_LARGE');
  }
  if ((!ArrayBuffer.isView(data) && !Array.isArray(data)) || data.length !== pixels * 4) {
    fail('图片 RGBA 数据长度与宽高不一致', 'INVALID_IMAGE');
  }
  // Native ImageData and byte buffers are already bounded. Validate custom
  // numeric arrays as well, rather than silently turning NaN into foreground.
  if (!(data instanceof Uint8ClampedArray) && !(data instanceof Uint8Array)) {
    for (let i = 0; i < data.length; i++) {
      if (!isNumber(data[i]) || data[i] < 0 || data[i] > 255) {
        fail('图片通道值必须在 0 到 255 之间', 'INVALID_IMAGE');
      }
    }
  }
}

function validateRange(value, fallback, low, high, label) {
  const result = value === undefined ? fallback : value;
  if (!isNumber(result) || result < low || result > high) {
    fail(`${label}必须在 ${low} 到 ${high} 之间`, 'INVALID_OPTIONS');
  }
  return result;
}

function validateColor(value) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 3 ||
      !Array.from(value).every(n => isNumber(n) && n >= 0 && n <= 255)) {
    fail('取样颜色需要三个 0 到 255 之间的 RGB 数值', 'INVALID_COLOR');
  }
  return Array.from(value);
}

function normalizeRect(rect, imageWidth, imageHeight, label) {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect) ||
      !['x', 'y', 'width', 'height'].every(k => isNumber(rect[k])) ||
      rect.width < 0 || rect.height < 0 ||
      !Number.isFinite(rect.x + rect.width) || !Number.isFinite(rect.y + rect.height)) {
    fail(`${label}需要有效的 x、y、width、height，宽高不能为负数`, 'INVALID_RECT');
  }
  const left = clamp(Math.floor(rect.x), 0, imageWidth);
  const top = clamp(Math.floor(rect.y), 0, imageHeight);
  const right = rect.width === 0 ? left : clamp(Math.ceil(rect.x + rect.width), 0, imageWidth);
  const bottom = rect.height === 0 ? top : clamp(Math.ceil(rect.y + rect.height), 0, imageHeight);
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function median(histogram, count) {
  if (!count) return 0;
  const middle = Math.floor((count - 1) / 2);
  let total = 0;
  for (let i = 0; i < histogram.length; i++) {
    total += histogram[i];
    if (total > middle) return i;
  }
  return 255;
}

function samplePixels(image, crop, erased, edgeOnly) {
  const histograms = Array.from({ length: 4 }, () => new Uint32Array(256));
  let count = 0;
  const add = (x, y) => {
    const outputIndex = y * crop.width + x;
    const sourceIndex = ((crop.top + y) * image.width + crop.left + x) * 4;
    if ((erased && erased[outputIndex]) || image.data[sourceIndex + 3] === 0) return;
    const r = image.data[sourceIndex], g = image.data[sourceIndex + 1], b = image.data[sourceIndex + 2];
    histograms[0][Math.round(luminance(r, g, b))]++;
    histograms[1][Math.round(r)]++; histograms[2][Math.round(g)]++; histograms[3][Math.round(b)]++;
    count++;
  };
  if (edgeOnly) {
    for (let x = 0; x < crop.width; x++) {
      add(x, 0);
      if (crop.height > 1) add(x, crop.height - 1);
    }
    for (let y = 1; y < crop.height - 1; y++) {
      add(0, y);
      if (crop.width > 1) add(crop.width - 1, y);
    }
  } else {
    for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) add(x, y);
  }
  return {
    count,
    lightness: median(histograms[0], count),
    color: histograms.slice(1).map(histogram => median(histogram, count)),
  };
}

/**
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{crop?:{x:number,y:number,width:number,height:number},mode?:string,
 * threshold?:number,color?:number[],tolerance?:number,
 * eraseRects?:Array<{x:number,y:number,width:number,height:number}>}} options
 * @returns {{width:number,height:number,data:Uint8ClampedArray,foregroundCount:number,mode:string}}
 */
export function extractLogoPixels(imageData, options = {}) {
  validateImage(imageData);
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail('抠图参数必须是一个对象', 'INVALID_OPTIONS');
  }
  const requestedMode = options.mode === undefined ? 'auto' : options.mode;
  if (!MODES.has(requestedMode)) fail('请选择自动、亮字、暗字、取色或去背景模式', 'INVALID_MODE');
  const threshold = validateRange(options.threshold, 160, 0, 255, '亮度阈值');
  const tolerance = validateRange(options.tolerance, 80, 0, 442, '颜色容差');
  let referenceColor = options.color === undefined ? null : validateColor(options.color);
  if (requestedMode === 'color' && !referenceColor) fail('请先选择要保留的图案颜色', 'INVALID_COLOR');
  if (options.eraseRects !== undefined && !Array.isArray(options.eraseRects)) {
    fail('擦除区域需要使用矩形数组', 'INVALID_OPTIONS');
  }
  const crop = normalizeRect(options.crop === undefined ? { x: 0, y: 0, width: imageData.width, height: imageData.height } : options.crop,
    imageData.width, imageData.height, '裁切区域');
  const eraseRects = (options.eraseRects || []).map(rect => normalizeRect(rect, imageData.width, imageData.height, '擦除区域'));
  let mode = requestedMode === 'auto' ? 'dark' : requestedMode;
  if (!crop.width || !crop.height) {
    return { width: 0, height: 0, data: new Uint8ClampedArray(0), foregroundCount: 0, mode };
  }
  let erased = null;
  if (eraseRects.length) {
    erased = new Uint8Array(crop.width * crop.height);
    for (const rect of eraseRects) {
      const left = Math.max(crop.left, rect.left) - crop.left;
      const right = Math.min(crop.right, rect.right) - crop.left;
      const top = Math.max(crop.top, rect.top) - crop.top;
      const bottom = Math.min(crop.bottom, rect.bottom) - crop.top;
      if (right <= left || bottom <= top) continue;
      for (let y = top; y < bottom; y++) erased.fill(1, y * crop.width + left, y * crop.width + right);
    }
  }
  if (requestedMode === 'auto' || (requestedMode === 'background' && !referenceColor)) {
    const edge = samplePixels(imageData, crop, erased, true);
    if (requestedMode === 'auto') {
      if (edge.count) mode = edge.lightness < threshold ? 'light' : 'dark';
      else {
        const content = samplePixels(imageData, crop, erased, false);
        mode = content.count && content.lightness >= threshold ? 'light' : 'dark';
      }
    } else {
      const sample = edge.count ? edge : samplePixels(imageData, crop, erased, false);
      referenceColor = sample.color;
    }
  }
  const output = new Uint8ClampedArray(crop.width * crop.height * 4);
  const toleranceSquared = tolerance * tolerance;
  let foregroundCount = 0;
  for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
    const p = y * crop.width + x;
    const i = ((crop.top + y) * imageData.width + crop.left + x) * 4;
    if ((erased && erased[p]) || imageData.data[i + 3] === 0) continue;
    const r = imageData.data[i], g = imageData.data[i + 1], b = imageData.data[i + 2];
    let foreground;
    if (mode === 'light') foreground = luminance(r, g, b) >= threshold;
    else if (mode === 'dark') foreground = luminance(r, g, b) <= threshold;
    else {
      const dr = r - referenceColor[0], dg = g - referenceColor[1], db = b - referenceColor[2];
      const distanceSquared = dr * dr + dg * dg + db * db;
      foreground = mode === 'color' ? distanceSquared <= toleranceSquared : distanceSquared > toleranceSquared;
    }
    if (foreground) { output[p * 4 + 3] = 255; foregroundCount++; }
  }
  return { width: crop.width, height: crop.height, data: output, foregroundCount, mode };
}
