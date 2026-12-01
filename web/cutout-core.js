/**
 * Deterministic, browser/worker-safe logo extraction. No DOM or dependencies.
 *
 * crop and eraseRects use ORIGINAL image pixel coordinates. Fractional edges
 * include the touched pixels (floor left/top, ceil right/bottom), clipped to the
 * image. A crop with no pixels returns a 0 x 0 result. Automatic extraction
 * ignores source alpha below alphaThreshold (default 1) and never fills,
 * smooths, or reletters ink. Edge/background sampling uses the same cutoff.
 * Optional manualStrokes explicitly add/erase black ink after extraction and
 * eraseRects, including over transparent source pixels. Brush strokes and
 * shape:'rect' erase operations run in array order. They use original-image
 * pixel coordinates, so their recipe survives crop and threshold changes.
 * blankBase starts from a transparent mask for manual tracing over the photo.
 *
 * Modes: light/dark compare Rec.709 luminance to threshold (default 160).
 * auto chooses the opposite polarity to the visible crop-edge background.
 * On opaque images, multiple inset rings can identify a neutral background
 * inside a narrow decorative frame. This changes polarity, never the crop.
 * When the edge is transparent, auto instead retains the dominant visible ink
 * polarity. color keeps pixels within RGB Euclidean tolerance of color;
 * background keeps pixels OUTSIDE it. background can infer its reference color
 * from the visible crop edge when options.color is omitted.
 *
 * The returned RGBA buffer contains black, opaque foreground and transparent
 * background. Returned mode is the resolved mode, never "auto". The source
 * buffer is not modified. Holes/erased pixels stay transparent unless a later
 * manual add stroke explicitly paints over them.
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
const MAX_MANUAL_STROKES = 10_000;
const MAX_STROKE_POINTS = 10_000;
const MAX_TOTAL_STROKE_POINTS = 100_000;
const MAX_BRUSH_RADIUS = 10_000;
const MAX_BRUSH_COORDINATE = 1_000_000_000;
const MAX_BRUSH_VISITS = 100_000_000;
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

function validateStrokes(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MANUAL_STROKES) {
    fail(`手工笔画需要数组，最多 ${MAX_MANUAL_STROKES} 笔`, 'INVALID_STROKES');
  }
  let totalPoints = 0;
  for (const stroke of value) {
    if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke)) {
      fail('手工笔画需要有效的操作对象', 'INVALID_STROKES');
    }
    if (stroke.shape === 'rect') {
      if (stroke.mode !== 'erase') fail('手工矩形操作仅支持 erase 擦除', 'INVALID_STROKES');
      normalizeRect(stroke.rect, 0, 0, '手工擦除矩形');
      continue;
    }
    if ((stroke.shape !== undefined && stroke.shape !== 'brush') || !['add', 'erase'].includes(stroke.mode) ||
        !isNumber(stroke.radius) || stroke.radius <= 0 || stroke.radius > MAX_BRUSH_RADIUS ||
        !Array.isArray(stroke.points) || !stroke.points.length || stroke.points.length > MAX_STROKE_POINTS) {
      fail(`手工笔画需要 add/erase、有效半径（大于0且不超过${MAX_BRUSH_RADIUS}）及1到${MAX_STROKE_POINTS}个点`, 'INVALID_STROKES');
    }
    totalPoints += stroke.points.length;
    if (totalPoints > MAX_TOTAL_STROKE_POINTS) fail('手工笔画点数过多，请简化笔画', 'INVALID_STROKES');
    for (const point of stroke.points) {
      if (!Array.isArray(point) || point.length !== 2 ||
          !point.every(n => isNumber(n) && Math.abs(n) <= MAX_BRUSH_COORDINATE)) {
        fail('手工笔画的坐标需要有限的原图像素 x、y', 'INVALID_STROKES');
      }
    }
  }
  return value;
}

function applyManualStrokes(output, crop, strokes) {
  let visits = 0;
  for (const stroke of strokes) {
    if (stroke.shape === 'rect') {
      const rect = normalizeRect(stroke.rect, crop.right, crop.bottom, '手工擦除矩形');
      const left = Math.max(crop.left, rect.left), right = Math.min(crop.right, rect.right);
      const top = Math.max(crop.top, rect.top), bottom = Math.min(crop.bottom, rect.bottom);
      if (right <= left || bottom <= top) continue;
      visits += (right - left) * (bottom - top);
      if (visits > MAX_BRUSH_VISITS) fail('手工笔画覆盖范围过大，请缩小图片或简化笔画', 'STROKES_TOO_COMPLEX');
      for (let y = top; y < bottom; y++) {
        output.fill(0, ((y - crop.top) * crop.width + left - crop.left) * 4,
          ((y - crop.top) * crop.width + right - crop.left) * 4);
      }
      continue;
    }
    const radius = stroke.radius, radiusSquared = radius * radius;
    const alpha = stroke.mode === 'add' ? 255 : 0;
    // A continuous swept circle (capsule) covers each segment, rather than
    // disconnected pointer samples. Pixel-centre distance is inclusive.
    for (let i = 0; i < Math.max(1, stroke.points.length - 1); i++) {
      const a = stroke.points[i], b = stroke.points[Math.min(i + 1, stroke.points.length - 1)];
      const left = Math.max(crop.left, Math.ceil(Math.min(a[0], b[0]) - radius - .5));
      const right = Math.min(crop.right - 1, Math.floor(Math.max(a[0], b[0]) + radius - .5));
      const top = Math.max(crop.top, Math.ceil(Math.min(a[1], b[1]) - radius - .5));
      const bottom = Math.min(crop.bottom - 1, Math.floor(Math.max(a[1], b[1]) + radius - .5));
      if (right < left || bottom < top) continue;
      visits += (right - left + 1) * (bottom - top + 1);
      if (visits > MAX_BRUSH_VISITS) fail('手工笔画覆盖范围过大，请缩小图片或简化笔画', 'STROKES_TOO_COMPLEX');
      const dx = b[0] - a[0], dy = b[1] - a[1], lengthSquared = dx * dx + dy * dy;
      for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
        const px = x + .5 - a[0], py = y + .5 - a[1];
        const t = lengthSquared ? clamp((px * dx + py * dy) / lengthSquared, 0, 1) : 0;
        const distanceX = px - t * dx, distanceY = py - t * dy;
        if (distanceX * distanceX + distanceY * distanceY <= radiusSquared) {
          output[((y - crop.top) * crop.width + x - crop.left) * 4 + 3] = alpha;
        }
      }
    }
  }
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

function samplePixels(image, crop, erased, edgeOnly, alphaThreshold, inset = 0) {
  const histograms = Array.from({ length: 4 }, () => new Uint32Array(256));
  let count = 0;
  const add = (x, y) => {
    const outputIndex = y * crop.width + x;
    const sourceIndex = ((crop.top + y) * image.width + crop.left + x) * 4;
    if ((erased && erased[outputIndex]) || image.data[sourceIndex + 3] < alphaThreshold) return;
    const r = image.data[sourceIndex], g = image.data[sourceIndex + 1], b = image.data[sourceIndex + 2];
    histograms[0][Math.round(luminance(r, g, b))]++;
    histograms[1][Math.round(r)]++; histograms[2][Math.round(g)]++; histograms[3][Math.round(b)]++;
    count++;
  };
  if (edgeOnly) {
    for (let x = inset; x < crop.width - inset; x++) {
      add(x, inset);
      if (crop.height - inset * 2 > 1) add(x, crop.height - inset - 1);
    }
    for (let y = inset + 1; y < crop.height - inset - 1; y++) {
      add(inset, y);
      if (crop.width - inset * 2 > 1) add(crop.width - inset - 1, y);
    }
  } else {
    for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) add(x, y);
  }
  return {
    count,
    lightness: median(histograms[0], count),
    color: histograms.slice(1).map(histogram => median(histogram, count)),
    brightFraction: count ? histograms[0].slice(220).reduce((sum, n) => sum + n, 0) / count : 0,
  };
}

function autoMode(image, crop, erased, edge, alphaThreshold, threshold) {
  if (!edge.count) {
    const content = samplePixels(image, crop, erased, false, alphaThreshold);
    return content.count && content.lightness >= threshold ? 'light' : 'dark';
  }
  const mode = edge.lightness < threshold ? 'light' : 'dark';
  const shortSide = Math.min(crop.width, crop.height);
  const perimeter = inset => 2 * (crop.width + crop.height - 4 * inset) - 4;
  // A transparent or sparsely erased perimeter is not evidence of a frame.
  // Only a colored dark edge with a white inner panel is treated as a frame.
  // A neutral light edge must still preserve a dense dark logo, even when the
  // logo covers several inset rings. No sampling heuristic removes pixels.
  if (mode !== 'light' || Math.max(...edge.color) - Math.min(...edge.color) < 48 || shortSide < 25 || edge.count < perimeter(0) * .9) return mode;
  let agreeing = 0;
  const insets = new Set([.04, .06, .08, .12].map(ratio => Math.max(1, Math.round(shortSide * ratio))));
  for (const inset of insets) {
    const inner = samplePixels(image, crop, erased, true, alphaThreshold, inset);
    if (inner.count >= perimeter(inset) * .9 && inner.brightFraction >= .75 && inner.lightness - edge.lightness >= 48) agreeing++;
  }
  return agreeing >= 2 ? 'dark' : mode;
}

/**
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{crop?:{x:number,y:number,width:number,height:number},mode?:string,
 * threshold?:number,color?:number[],tolerance?:number,alphaThreshold?:number,
 * eraseRects?:Array<{x:number,y:number,width:number,height:number}>,blankBase?:boolean,
 * manualStrokes?:Array<({shape?:'brush',mode:'add'|'erase',radius:number,points:Array<[number,number]>}|
 * {shape:'rect',mode:'erase',rect:{x:number,y:number,width:number,height:number}})>}} options
 * @returns {{width:number,height:number,data:Uint8ClampedArray,foregroundCount:number,mode:string}}
 */
export function extractLogoPixels(imageData, options = {}) {
  validateImage(imageData);
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail('抠图参数必须是一个对象', 'INVALID_OPTIONS');
  }
  const requestedMode = options.mode === undefined ? 'auto' : options.mode;
  if (!MODES.has(requestedMode)) fail('请选择自动、亮字、暗字、取色或去背景模式', 'INVALID_MODE');
  const blankBase = options.blankBase === undefined ? false : options.blankBase;
  if (typeof blankBase !== 'boolean') fail('空白底稿选项必须是布尔值', 'INVALID_OPTIONS');
  const manualStrokes = validateStrokes(options.manualStrokes);
  const threshold = validateRange(options.threshold, 160, 0, 255, '亮度阈值');
  const alphaThreshold = validateRange(options.alphaThreshold, 1, 1, 255, '透明边缘阈值');
  const tolerance = validateRange(options.tolerance, 80, 0, 442, '颜色容差');
  let referenceColor = options.color === undefined ? null : validateColor(options.color);
  if (!blankBase && requestedMode === 'color' && !referenceColor) fail('请先选择要保留的图案颜色', 'INVALID_COLOR');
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
  if (!blankBase && (requestedMode === 'auto' || (requestedMode === 'background' && !referenceColor))) {
    const edge = samplePixels(imageData, crop, erased, true, alphaThreshold);
    if (requestedMode === 'auto') {
      mode = autoMode(imageData, crop, erased, edge, alphaThreshold, threshold);
    } else {
      const sample = edge.count ? edge : samplePixels(imageData, crop, erased, false, alphaThreshold);
      referenceColor = sample.color;
    }
  }
  const output = new Uint8ClampedArray(crop.width * crop.height * 4);
  const toleranceSquared = tolerance * tolerance;
  let foregroundCount = 0;
  if (!blankBase) for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
    const p = y * crop.width + x;
    const i = ((crop.top + y) * imageData.width + crop.left + x) * 4;
    if ((erased && erased[p]) || imageData.data[i + 3] < alphaThreshold) continue;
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
  if (manualStrokes.length) {
    applyManualStrokes(output, crop, manualStrokes);
    foregroundCount = 0;
    for (let i = 3; i < output.length; i += 4) if (output[i]) foregroundCount++;
  }
  return { width: crop.width, height: crop.height, data: output, foregroundCount, mode };
}
