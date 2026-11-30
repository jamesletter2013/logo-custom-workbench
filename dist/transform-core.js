/**
 * Resize a rotated rectangle in world-pixel coordinates.
 *
 * The point is the intended handle location, after the caller removes its
 * pointer-grab offset. Positive angles are clockwise in screen coordinates.
 * The opposite corner (corner handles) or opposite edge centre (edge handles)
 * stays fixed. Edges resize one axis even when lockRatio is true.
 *
 * For locked corners, the pointer is projected onto the original diagonal.
 * Crossing either local anchor axis clamps to the smallest permitted positive
 * proportional size instead of changing the handle or mirroring the rectangle.
 */
export function resizeBox(options = {}) {
  requireRecord(options, 'options');
  const { box, handle, point, lockRatio = false, minWidth = 1, minHeight = 1 } = options;
  requireRecord(box, 'box');
  requireRecord(handle, 'handle');
  requireRecord(point, 'point');

  for (const field of ['cx', 'cy', 'angle']) requireFinite(box[field], `box.${field}`);
  for (const field of ['width', 'height']) requirePositive(box[field], `box.${field}`);
  requireFinite(point.x, 'point.x');
  requireFinite(point.y, 'point.y');
  requirePositive(minWidth, 'minWidth');
  requirePositive(minHeight, 'minHeight');
  if (typeof lockRatio !== 'boolean') {
    throw new TypeError('resizeBox: lockRatio must be a boolean.');
  }
  for (const axis of ['x', 'y']) {
    if (![-1, 0, 1].includes(handle[axis])) {
      throw new RangeError(`resizeBox: handle.${axis} must be -1, 0 or 1.`);
    }
  }
  if (handle.x === 0 && handle.y === 0) {
    throw new RangeError('resizeBox: handle must select an edge or corner.');
  }

  const { cx, cy, width, height, angle } = box;
  const hx = handle.x;
  const hy = handle.y;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  // The anchor is a point on the original rectangle, expressed in world space.
  const anchorX = cx - cos * hx * width / 2 + sin * hy * height / 2;
  const anchorY = cy - sin * hx * width / 2 - cos * hy * height / 2;
  const dx = point.x - anchorX;
  const dy = point.y - anchorY;
  requireRepresentable([anchorX, anchorY, dx, dy]);

  // Inverse rotation puts the pointer into the anchor's local coordinate frame.
  const localX = cos * dx + sin * dy;
  const localY = -sin * dx + cos * dy;
  const signedWidth = hx * localX;
  const signedHeight = hy * localY;
  let nextWidth = width;
  let nextHeight = height;

  if (hx !== 0 && hy !== 0 && lockRatio) {
    const diagonal = Math.hypot(width, height);
    const minimumScale = Math.max(minWidth / width, minHeight / height);
    let scale = (signedWidth * (width / diagonal) + signedHeight * (height / diagonal)) / diagonal;
    if (signedWidth <= 0 || signedHeight <= 0) scale = 0;
    scale = Math.max(minimumScale, scale);
    nextWidth = width * scale;
    nextHeight = height * scale;
  } else {
    // Do not change the inactive dimension of an edge, even if it is below a
    // supplied minimum: a one-axis resize must not move its other two edges.
    if (hx !== 0) nextWidth = Math.max(minWidth, signedWidth);
    if (hy !== 0) nextHeight = Math.max(minHeight, signedHeight);
  }

  const offsetX = hx * nextWidth / 2;
  const offsetY = hy * nextHeight / 2;
  const result = {
    cx: anchorX + cos * offsetX - sin * offsetY,
    cy: anchorY + sin * offsetX + cos * offsetY,
    width: nextWidth,
    height: nextHeight,
    angle,
  };
  requireRepresentable(Object.values(result));
  if (result.width <= 0 || result.height <= 0) {
    throw new RangeError('resizeBox: the resulting rectangle must have positive dimensions.');
  }
  return result;
}

function requireRecord(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`resizeBox: ${field} must be an object.`);
  }
}

function requireFinite(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`resizeBox: ${field} must be a finite number.`);
  }
}

function requirePositive(value, field) {
  requireFinite(value, field);
  if (value <= 0) throw new RangeError(`resizeBox: ${field} must be greater than zero.`);
}

function requireRepresentable(values) {
  if (values.some(value => !Number.isFinite(value))) {
    throw new RangeError('resizeBox: coordinates or dimensions exceed the supported numeric range.');
  }
}
