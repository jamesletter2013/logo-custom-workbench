/**
 * Canonical cleanup for generated transparent text masks. Only tiny enclosed
 * background components are filled; genuine counters and existing ink remain
 * byte-for-byte unchanged. Run before previewing/freezing the generated mask.
 */
export function cleanTextMask(imageData, { maxHolePixels = 4, alphaCutoff = 56 } = {}) {
  const width = imageData?.width, height = imageData?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new TypeError('imageData width and height must be positive integers');
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > 0x7fffffff) {
    throw new RangeError('imageData dimensions exceed the supported numeric range');
  }
  if (!(imageData.data instanceof Uint8ClampedArray || imageData.data instanceof Uint8Array) ||
      imageData.data.length !== pixels * 4) {
    throw new TypeError('imageData data must contain exactly width × height RGBA bytes');
  }
  if (!Number.isInteger(maxHolePixels) || maxHolePixels < 0) {
    throw new RangeError('maxHolePixels must be a non-negative integer');
  }
  if (!Number.isInteger(alphaCutoff) || alphaCutoff < 0 || alphaCutoff > 255) {
    throw new RangeError('alphaCutoff must be an integer between 0 and 255');
  }

  const data = new Uint8ClampedArray(imageData.data);
  if (maxHolePixels === 0 || alphaCutoff === 0) return { data, width, height, filledHoles: 0 };

  // 1 means unvisited background. Mark on enqueue so every pixel is visited once.
  const background = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) background[p] = data[p * 4 + 3] < alphaCutoff ? 1 : 0;
  const queue = new Int32Array(pixels);
  let filledHoles = 0;
  for (let start = 0; start < pixels; start++) {
    if (background[start] !== 1) continue;
    let read = 0, size = 1, touchesBoundary = false;
    queue[0] = start;
    background[start] = 0;
    while (read < size) {
      const p = queue[read++], x = p % width;
      if (x === 0 || x === width - 1 || p < width || p >= pixels - width) touchesBoundary = true;
      if (x > 0 && background[p - 1] === 1) { background[p - 1] = 0; queue[size++] = p - 1; }
      if (x + 1 < width && background[p + 1] === 1) { background[p + 1] = 0; queue[size++] = p + 1; }
      if (p >= width && background[p - width] === 1) { background[p - width] = 0; queue[size++] = p - width; }
      if (p + width < pixels && background[p + width] === 1) { background[p + width] = 0; queue[size++] = p + width; }
    }
    if (touchesBoundary || size > maxHolePixels) continue;
    filledHoles++;
    for (let i = 0; i < size; i++) {
      const offset = queue[i] * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 0;
      data[offset + 3] = 255;
    }
  }
  return { data, width, height, filledHoles };
}
