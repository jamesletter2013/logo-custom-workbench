/**
 * Deterministic, browser/worker-safe logo extraction. No DOM or dependencies.
 *
 * crop and eraseRects use ORIGINAL image pixel coordinates. Fractional edges
 * include the touched pixels (floor left/top, ceil right/bottom), clipped to the
 * image. A crop with no pixels returns a 0 x 0 result. Automatic extraction
 * ignores source alpha below alphaThreshold (default 1) and never redraws
 * lettering. Edge/background sampling uses the same cutoff.
 * Optional manualStrokes explicitly add/erase black ink after extraction and
 * eraseRects, including over transparent source pixels. Brush strokes and
 * shape:'rect' erase operations run in array order. They use original-image
 * pixel coordinates, so their recipe survives crop and threshold changes.
 * blankBase starts from a transparent mask for manual tracing over the photo.
 *
 * Modes: alpha retains every pixel meeting alphaThreshold, including white ink.
 * light/dark compare Rec.709 luminance to threshold (default 160).
 * auto chooses the opposite polarity to the visible crop-edge background.
 * On opaque images, multiple inset rings can identify a neutral background
 * inside a narrow decorative frame. This changes polarity, never the crop.
 * When the edge is transparent, auto instead retains the dominant visible ink
 * polarity. color keeps pixels within RGB Euclidean tolerance of color;
 * hue retains its circular HSV hue family across brightness gradients while
 * rejecting pixels below saturationThreshold or above maxLuminance. It
 * requires a chromatic sample; the default maxLuminance of 255 keeps all tones.
 * background keeps pixels OUTSIDE it. background can infer its reference color
 * from the visible crop edge when options.color is omitted.
 * texture is an opt-in local dark-detail aid for texture and uneven lighting:
 * 3x3 median Rec.709 luminance divided by a three-box local background must be
 * below textureContrast. It can lose fine/bright details; it is not semantic
 * lettering extraction and does not automatically close or fill contours.
 *
 * By default the returned RGBA buffer contains black, opaque foreground and
 * transparent background. Opt-in edgeRefinement ('fine' or 'smooth') retains
 * fractional coverage in a narrow band around the selection boundary and
 * respects the source alpha, without blurring neighbouring pixels. Existing
 * recipes lacking this option retain their exact binary extraction. Optional
 * toneEdgeWidth sets only the light/dark half-band; smooth mode doubles it.
 * Omitting it preserves the original fine8/smooth16 transition. Returned
 * mode is the resolved mode, never "auto". The source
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

const MODES = new Set(['auto', 'light', 'dark', 'color', 'background', 'hue', 'alpha', 'texture']);
const EDGE_REFINEMENTS = new Set(['none', 'fine', 'smooth']);
const MAX_PIXELS = 40_000_000;
const MAX_MANUAL_STROKES = 10_000;
const MAX_STROKE_POINTS = 10_000;
const MAX_TOTAL_STROKE_POINTS = 100_000;
const MAX_BRUSH_RADIUS = 10_000;
const MAX_BRUSH_COORDINATE = 1_000_000_000;
const MAX_BRUSH_VISITS = 100_000_000;
const TEXTURE_CACHE_BYTES = 64_000_000;
const TEXTURE_CACHE_ENTRIES = 4;
const textureCache = [];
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

function hsv(r, g, b) {
  const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b), chroma = maximum - minimum;
  if (!chroma) return { hue: 0, saturation: 0, chroma: 0 };
  const sector = maximum === r ? ((g - b) / chroma + 6) % 6
    : maximum === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return { hue: sector * 60, saturation: chroma / maximum, chroma };
}

const hueDistance = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const isChromaticSample = color => color.saturation >= .12 && color.chroma >= 24;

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

function boxBlurField(input, horizontal, output, width, height, radius) {
  const divisor = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += input[row + clamp(x, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      horizontal[row + x] = sum / divisor;
      sum += input[row + Math.min(width - 1, x + radius + 1)] - input[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += horizontal[clamp(y, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      output[y * width + x] = sum / divisor;
      sum += horizontal[Math.min(height - 1, y + radius + 1) * width + x] - horizontal[Math.max(0, y - radius) * width + x];
    }
  }
}

function textureField(image, crop, alphaThreshold, radius) {
  // Original ImageData is immutable during an editor session. The ratio field
  // depends on crop/alpha/radius, but not on contrast, erasures or hand paint.
  const key = JSON.stringify([image.width, image.height, crop, alphaThreshold, radius]);
  const at = textureCache.findIndex(entry => entry.image === image && entry.data === image.data && entry.key === key);
  if (at >= 0) { const [entry] = textureCache.splice(at, 1); textureCache.push(entry); return entry.field; }
  const { width, height } = crop, count = width * height;
  const scratch = new Float32Array(count), median = new Float32Array(count), background = new Float32Array(count);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = ((crop.top + y) * image.width + crop.left + x) * 4;
    scratch[y * width + x] = image.data[source + 3] < alphaThreshold ? 255
      : luminance(image.data[source], image.data[source + 1], image.data[source + 2]);
  }
  const neighbours = new Float32Array(9);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) neighbours[n++] = scratch[clamp(y + dy, 0, height - 1) * width + clamp(x + dx, 0, width - 1)];
    for (let i = 1; i < 9; i++) {
      const value = neighbours[i]; let j = i - 1;
      while (j >= 0 && neighbours[j] > value) { neighbours[j + 1] = neighbours[j]; j--; }
      neighbours[j + 1] = value;
    }
    median[y * width + x] = neighbours[4];
  }
  // Three radius-r separable boxes approximate Gaussian sigma sqrt(r*(r+1)).
  // Each pass uses O(n) clamped sliding windows. Reuse the source-luma buffer
  // as horizontal scratch; later passes can overwrite their background input.
  boxBlurField(median, scratch, background, width, height, radius);
  boxBlurField(background, scratch, background, width, height, radius);
  boxBlurField(background, scratch, background, width, height, radius);
  for (let i = 0; i < count; i++) median[i] /= Math.max(background[i], 1);
  // Charge both the ratio and its retained source buffer. Counting a shared
  // source per cached crop is conservative, and prevents tiny crops from
  // retaining arbitrarily large old images outside the raster budget.
  const bytes = median.byteLength + (image.data.byteLength ?? image.data.length * 8);
  if (bytes <= TEXTURE_CACHE_BYTES) {
    textureCache.push({ image, data: image.data, key, field: median, bytes });
    while (textureCache.length > TEXTURE_CACHE_ENTRIES || textureCache.reduce((sum, entry) => sum + entry.bytes, 0) > TEXTURE_CACHE_BYTES) textureCache.shift();
  }
  return median;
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

function splitToneHistogram(histogram, first, last) {
  let count = 0, sum = 0;
  for (let value = first; value <= last; value++) {
    count += histogram[value]; sum += histogram[value] * value;
  }
  let leftCount = 0, leftSum = 0, bestScore = -1, best = null;
  for (let value = first; value < last; value++) {
    leftCount += histogram[value]; leftSum += histogram[value] * value;
    const rightCount = count - leftCount;
    if (!leftCount || !rightCount || !histogram[value]) continue;
    const lowMean = leftSum / leftCount, highMean = (sum - leftSum) / rightCount;
    const separation = highMean - lowMean;
    // Otsu's between-class variance; the common count denominator is omitted.
    const score = leftCount * rightCount * separation * separation;
    if (score > bestScore) { bestScore = score; best = { split: value, lowMean, highMean, separation }; }
  }
  if (best) {
    best.lowMax = best.split;
    best.highMin = best.split + 1;
    while (!histogram[best.highMin]) best.highMin++;
  }
  return best;
}

/**
 * Suggest initial light/dark settings without changing extraction semantics.
 * Direction uses the existing border/frame and transparent-ink policy at
 * 127.5. A 256-bin Otsu split places the boundary between its class means;
 * up to two further splits on the background side retain bright/dark inks
 * that an initial split might group with the background. Differences below
 * four luma levels are treated as insufficient evidence, not another ink.
 * Uniform/empty images retain the neutral 127.5 fallback. This helper never
 * paints, fills holes or edits a caller's saved/manual settings.
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{crop?:{x:number,y:number,width:number,height:number},alphaThreshold?:number}} options
 * @returns {{threshold:number,toneEdgeWidth:number,autoMode:string,autoModeVersion:2}}
 */
export function suggestLogoAutoSettings(imageData, options = {}) {
  validateImage(imageData);
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('自动深浅参数必须是一个对象', 'INVALID_OPTIONS');
  const alphaThreshold = validateRange(options.alphaThreshold, 1, 1, 255, '透明边缘阈值');
  const crop = normalizeRect(options.crop === undefined ? { x: 0, y: 0, width: imageData.width, height: imageData.height } : options.crop,
    imageData.width, imageData.height, '裁切区域');
  let mode = 'dark';
  const fallback = () => ({ threshold: 127.5, toneEdgeWidth: 8, autoMode: mode, autoModeVersion: 2 });
  if (!crop.width || !crop.height) return fallback();
  const edge = samplePixels(imageData, crop, null, true, alphaThreshold);
  mode = autoMode(imageData, crop, null, edge, alphaThreshold, 127.5);
  const histogram = new Uint32Array(256);
  for (let y = crop.top; y < crop.bottom; y++) for (let x = crop.left; x < crop.right; x++) {
    const at = (y * imageData.width + x) * 4;
    if (imageData.data[at + 3] < alphaThreshold) continue;
    histogram[Math.round(luminance(imageData.data[at], imageData.data[at + 1], imageData.data[at + 2]))]++;
  }
  let first = 0, last = 255, selected = null;
  for (let depth = 0; depth < 3; depth++) {
    const candidate = splitToneHistogram(histogram, first, last);
    if (!candidate || candidate.separation < 4) break;
    selected = candidate;
    if (mode === 'dark') first = candidate.split + 1;
    else last = candidate.split;
  }
  if (!selected) return fallback();
  const threshold = clamp(Math.round((selected.lowMean + selected.highMean)) / 2, .5, 254.5);
  // Smooth mode doubles this base width. Account for the half-level threshold
  // rounding and the nearest background bin as well, so the wider band cannot
  // give the faintest background noise fractional foreground coverage.
  const backgroundDistance = mode === 'dark' ? selected.highMin - threshold : threshold - selected.lowMax;
  const toneEdgeWidth = Math.max(.125, Math.min(8, selected.separation / 4,
    (threshold - selected.lowMean) / 2, (selected.highMean - threshold) / 2,
    backgroundDistance > 0 ? backgroundDistance / 2 : 8));
  return { threshold, toneEdgeWidth, autoMode: mode, autoModeVersion: 2 };
}

/**
 * Suggest the dominant chromatic family inside a crop, never a guessed color
 * for grayscale input. Saturation and alpha weight the evidence; reduced edge
 * weights keep narrow picture frames from outweighing the interior artwork.
 * The returned RGB is a representative sample, not an extraction decision.
 * Callers explicitly opt into hue mode and can replace it with a picked color.
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{crop?:{x:number,y:number,width:number,height:number},alphaThreshold?:number}} options
 * @returns {number[]}
 */
export function suggestLogoColor(imageData, options = {}) {
  validateImage(imageData);
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('取色参数必须是一个对象', 'INVALID_OPTIONS');
  const alphaThreshold = validateRange(options.alphaThreshold, 1, 1, 255, '透明边缘阈值');
  const crop = normalizeRect(options.crop === undefined ? { x: 0, y: 0, width: imageData.width, height: imageData.height } : options.crop,
    imageData.width, imageData.height, '裁切区域');
  const bins = Array.from({ length: 72 }, () => ({ weight: 0, r: 0, g: 0, b: 0, sample: null, sampleWeight: 0 }));
  for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
    const at = ((crop.top + y) * imageData.width + crop.left + x) * 4, alpha = imageData.data[at + 3];
    if (alpha < alphaThreshold) continue;
    const r = imageData.data[at], g = imageData.data[at + 1], b = imageData.data[at + 2], color = hsv(r, g, b);
    if (!isChromaticSample(color)) continue;
    const u = (x + .5) / crop.width, v = (y + .5) / crop.height;
    const interior = Math.min(1, Math.min(u, 1 - u, v, 1 - v) / .18);
    const weight = (.05 + .95 * interior * interior) * (.5 + .5 * color.saturation) * alpha / 255;
    const bin = bins[Math.floor(color.hue / 5)];
    bin.weight += weight; bin.r += r * weight; bin.g += g * weight; bin.b += b * weight;
    if (weight > bin.sampleWeight) { bin.sample = [r, g, b]; bin.sampleWeight = weight; }
  }
  let best = -1, bestScore = 0;
  for (let i = 0; i < bins.length; i++) {
    const score = bins.reduce((sum, bin, j) => sum + bin.weight * Math.max(0, 1 - hueDistance(i * 5 + 2.5, j * 5 + 2.5) / 60), 0);
    if (score > bestScore) { best = i; bestScore = score; }
  }
  if (best < 0) fail('保留范围内没有明显彩色图案，请取样彩色笔画，或改用深浅模式。', 'NO_CHROMATIC_COLOR');
  const family = bins.filter((_, i) => hueDistance(best * 5 + 2.5, i * 5 + 2.5) <= 65);
  const weight = family.reduce((sum, bin) => sum + bin.weight, 0);
  const representative = ['r', 'g', 'b'].map(channel => Math.round(family.reduce((sum, bin) => sum + bin[channel], 0) / weight));
  // Averaging pale adjacent hues can become less chromatic than either input.
  // Always return a sample that hue mode itself can accept.
  return isChromaticSample(hsv(...representative)) ? representative
    : family.reduce((strongest, bin) => bin.weight > strongest.weight ? bin : strongest).sample.slice();
}

/**
 * Suggest a tunable brightness ceiling for a selected hue family. The 85th
 * percentile removes its palest tones as an initial detail setting, without
 * sharpening, redrawing, or changing any source pixel. Ceil luminance bins
 * keep an exactly flat color when its Rec.709 luminance is fractional.
 * Manual strokes, blankBase and an existing maxLuminance do not influence the
 * suggestion; callers must still inspect the resulting transparent preview.
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{color:number[],hueTolerance?:number,saturationThreshold?:number,
 * crop?:{x:number,y:number,width:number,height:number},alphaThreshold?:number}} options
 * @returns {number}
 */
export function suggestLogoToneThreshold(imageData, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('浅色纹路参数必须是一个对象', 'INVALID_OPTIONS');
  const candidate = extractLogoPixels(imageData, { ...options, mode: 'hue', maxLuminance: 255, manualStrokes: [], blankBase: false });
  if (!candidate.foregroundCount) fail('当前范围内没有匹配的彩色像素，请重新取色或调整同色系范围。', 'NO_HUE_PIXELS');
  const crop = normalizeRect(options.crop === undefined ? { x: 0, y: 0, width: imageData.width, height: imageData.height } : options.crop,
    imageData.width, imageData.height, '裁切区域');
  const histogram = new Uint32Array(256);
  for (let y = 0; y < candidate.height; y++) for (let x = 0; x < candidate.width; x++) {
    if (!candidate.data[(y * candidate.width + x) * 4 + 3]) continue;
    const at = ((crop.top + y) * imageData.width + crop.left + x) * 4;
    histogram[Math.ceil(luminance(imageData.data[at], imageData.data[at + 1], imageData.data[at + 2]))]++;
  }
  const rank = Math.ceil(candidate.foregroundCount * .85);
  let cumulative = 0;
  for (let value = 0; value < histogram.length; value++) {
    cumulative += histogram[value];
    if (cumulative >= rank) return value;
  }
  return 255;
}

/**
 * Freeze original RGB through an already finalized mask. Mask alpha is the
 * sole coverage source: multiplying source alpha again would erase explicit
 * hand-painted additions. Transparent-source additions and a blank tracing
 * base use paintColor (black by default). Inputs are never modified.
 * @param {{width:number,height:number,data:ArrayLike<number>}} sourcePixels
 * @param {{width:number,height:number,data:ArrayLike<number>}} maskPixels
 * @param {{crop?:{x:number,y:number,width:number,height:number},paintColor?:number[],blankBase?:boolean}} options
 * @returns {{width:number,height:number,data:Uint8ClampedArray}}
 */
export function colorizeLogoMask(sourcePixels, maskPixels, options = {}) {
  validateImage(sourcePixels); validateImage(maskPixels);
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail('彩标参数必须是一个对象', 'INVALID_OPTIONS');
  const paintColor = options.paintColor === undefined ? [0, 0, 0] : validateColor(options.paintColor);
  const blankBase = options.blankBase === undefined ? false : options.blankBase;
  if (typeof blankBase !== 'boolean') fail('空白底稿选项必须是布尔值', 'INVALID_OPTIONS');
  const crop = normalizeRect(options.crop === undefined ? { x: 0, y: 0, width: sourcePixels.width, height: sourcePixels.height } : options.crop,
    sourcePixels.width, sourcePixels.height, '彩标裁切区域');
  if (crop.width !== maskPixels.width || crop.height !== maskPixels.height) fail('彩标裁切范围必须与最终蒙版尺寸一致', 'MASK_SIZE_MISMATCH');
  const output = new Uint8ClampedArray(maskPixels.width * maskPixels.height * 4);
  for (let y = 0; y < maskPixels.height; y++) for (let x = 0; x < maskPixels.width; x++) {
    const at = (y * maskPixels.width + x) * 4, alpha = maskPixels.data[at + 3];
    if (!alpha) continue;
    const sourceAt = ((crop.top + y) * sourcePixels.width + crop.left + x) * 4;
    const painted = blankBase || !sourcePixels.data[sourceAt + 3];
    output[at] = painted ? paintColor[0] : sourcePixels.data[sourceAt];
    output[at + 1] = painted ? paintColor[1] : sourcePixels.data[sourceAt + 1];
    output[at + 2] = painted ? paintColor[2] : sourcePixels.data[sourceAt + 2];
    output[at + 3] = alpha;
  }
  return { width: maskPixels.width, height: maskPixels.height, data: output };
}

/**
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @param {{crop?:{x:number,y:number,width:number,height:number},mode?:string,
 * threshold?:number,color?:number[],tolerance?:number,alphaThreshold?:number,
 * hueTolerance?:number,saturationThreshold?:number,maxLuminance?:number,
 * textureContrast?:number,textureRadius?:number,edgeRefinement?:'none'|'fine'|'smooth',toneEdgeWidth?:number,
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
  if (!MODES.has(requestedMode)) fail('请选择自动、透明图案、亮字、暗字、取色、同色系、木纹辅助或去背景模式', 'INVALID_MODE');
  const edgeRefinement = options.edgeRefinement === undefined ? 'none' : options.edgeRefinement;
  if (!EDGE_REFINEMENTS.has(edgeRefinement)) fail('轮廓精修请选择原始、细节优先或平滑模式', 'INVALID_OPTIONS');
  const refine = edgeRefinement !== 'none', transition = edgeRefinement === 'smooth' ? 16 : 8;
  const toneEdgeWidth = validateRange(options.toneEdgeWidth, 8, .125, 16, '深浅边缘过渡宽度');
  const toneTransition = toneEdgeWidth * (edgeRefinement === 'smooth' ? 2 : 1);
  // Signed distances stay in each selector's own units. A zero distance is
  // half coverage; a small finite band preserves the original 50% boundary.
  // This is pointwise coverage estimation, never a spatial blur or closing.
  const coverageAt = (distance, band = transition) => clamp(.5 + distance / (2 * band), 0, 1);
  const blankBase = options.blankBase === undefined ? false : options.blankBase;
  if (typeof blankBase !== 'boolean') fail('空白底稿选项必须是布尔值', 'INVALID_OPTIONS');
  const manualStrokes = validateStrokes(options.manualStrokes);
  const threshold = validateRange(options.threshold, 160, 0, 255, '亮度阈值');
  const alphaThreshold = validateRange(options.alphaThreshold, 1, 1, 255, '透明边缘阈值');
  const tolerance = validateRange(options.tolerance, 80, 0, 442, '颜色容差');
  const hueTolerance = validateRange(options.hueTolerance, 65, 1, 180, '色相容差');
  const saturationThreshold = validateRange(options.saturationThreshold, .12, 0, 1, '最低饱和度');
  const maxLuminance = validateRange(options.maxLuminance, 255, 0, 255, '浅色纹路分界');
  const textureContrast = validateRange(options.textureContrast, .70, .2, 1, '笔画对比分界');
  const textureRadiusOption = options.textureRadius === undefined ? null : validateRange(options.textureRadius, 18, 1, 80, '纹理背景半径');
  if (options.paintColor !== undefined) validateColor(options.paintColor);
  let referenceColor = options.color === undefined ? null : validateColor(options.color);
  if (!blankBase && requestedMode === 'color' && !referenceColor) fail('请先选择要保留的图案颜色', 'INVALID_COLOR');
  let referenceHue;
  if (requestedMode === 'hue') {
    if (!referenceColor || !isChromaticSample(hsv(...referenceColor))) {
      fail('请取样有明显色彩的图案；灰黑白图案请使用深浅模式。', 'INVALID_COLOR');
    }
    referenceHue = hsv(...referenceColor).hue;
  }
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
  const texture = !blankBase && mode === 'texture' ? textureField(imageData, crop, alphaThreshold,
    textureRadiusOption === null ? clamp(Math.round(Math.min(crop.width, crop.height) * .053), 3, 60) : Math.round(textureRadiusOption)) : null;
  let foregroundCount = 0;
  if (!blankBase) for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
    const p = y * crop.width + x;
    const i = ((crop.top + y) * imageData.width + crop.left + x) * 4;
    if ((erased && erased[p]) || imageData.data[i + 3] < alphaThreshold) continue;
    const r = imageData.data[i], g = imageData.data[i + 1], b = imageData.data[i + 2];
    let foreground, coverage = 1;
    if (mode === 'alpha') foreground = true;
    else if (mode === 'texture') {
      foreground = texture[p] < textureContrast;
      if (refine) coverage = coverageAt(textureContrast - texture[p], transition / 255);
    }
    else if (mode === 'light') {
      const distance = luminance(r, g, b) - threshold;
      foreground = distance >= 0;
      if (refine) coverage = coverageAt(distance, toneTransition);
    }
    else if (mode === 'dark') {
      const distance = threshold - luminance(r, g, b);
      foreground = distance >= 0;
      if (refine) coverage = coverageAt(distance, toneTransition);
    }
    else if (mode === 'hue') {
      const color = hsv(r, g, b);
      foreground = color.chroma > 0 && color.saturation >= saturationThreshold && hueDistance(color.hue, referenceHue) <= hueTolerance && luminance(r, g, b) <= maxLuminance;
      if (refine) coverage = color.chroma <= 0 ? 0 : Math.min(
        hueTolerance === 180 ? 1 : coverageAt(hueTolerance - hueDistance(color.hue, referenceHue), transition / 2),
        saturationThreshold === 0 ? 1 : coverageAt(color.saturation - saturationThreshold, transition / 320),
        maxLuminance === 255 ? 1 : coverageAt(maxLuminance - luminance(r, g, b)));
    }
    else {
      const dr = r - referenceColor[0], dg = g - referenceColor[1], db = b - referenceColor[2];
      const distanceSquared = dr * dr + dg * dg + db * db;
      foreground = mode === 'color' ? distanceSquared <= toleranceSquared : distanceSquared > toleranceSquared;
      if (refine) {
        const distance = Math.sqrt(distanceSquared) - tolerance;
        coverage = coverageAt(mode === 'color' ? -distance : distance);
      }
    }
    if (refine) {
      // Preserve inclusive/exclusive threshold ties when opaque coverage is
      // sampled at 50%. Source alpha is applied once, including alpha mode;
      // faint rejected source pixels never become opaque foreground.
      if (coverage === .5) coverage = (foreground ? 128 : 127) / 255;
      const alpha = Math.round(coverage * imageData.data[i + 3]);
      if (alpha) { output[p * 4 + 3] = alpha; foregroundCount++; }
    } else if (foreground) { output[p * 4 + 3] = 255; foregroundCount++; }
  }
  if (manualStrokes.length) {
    applyManualStrokes(output, crop, manualStrokes);
    foregroundCount = 0;
    for (let i = 3; i < output.length; i += 4) if (output[i]) foregroundCount++;
  }
  return { width: crop.width, height: crop.height, data: output, foregroundCount, mode };
}
