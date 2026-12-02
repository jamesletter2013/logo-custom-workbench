/**
 * Browser/worker-safe raster outline tracing and standard HPGL export.
 * No DOM or external dependency is used. Raster rings use original image pixels,
 * with image y increasing down. SVG uses even-odd filling. Production export
 * independently maps the flat artwork to millimetres, with a lower-left origin.
 */

export class TraceError extends Error {
  constructor(message, code = 'TRACE_ERROR') {
    super(message);
    this.name = 'TraceError';
    this.code = code;
  }
}

const MAX_SEGMENTS = 250000;
const EPSILON = 1e-9;

function finite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function area(ring) {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    sum += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  }
  return sum / 2;
}

function distanceSquaredToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const den = dx * dx + dy * dy;
  const t = den ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / den)) : 0;
  const px = p[0] - a[0] - t * dx, py = p[1] - a[1] - t * dy;
  return px * px + py * py;
}

function simplifyOpen(points, tolerance) {
  if (points.length <= 2 || tolerance <= 0) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]], limit = tolerance * tolerance;
  while (stack.length) {
    const [start, end] = stack.pop();
    let max = limit, at = -1;
    for (let i = start + 1; i < end; i++) {
      const d = distanceSquaredToSegment(points[i], points[start], points[end]);
      if (d > max) { max = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([start, at], [at, end]); }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyClosed(ring, tolerance) {
  if (ring.length <= 5 || tolerance <= 0) return ring;
  let farthest = 1, max = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const dx = ring[i][0] - ring[0][0], dy = ring[i][1] - ring[0][1];
    const d = dx * dx + dy * dy;
    if (d > max) { max = d; farthest = i; }
  }
  const a = simplifyOpen(ring.slice(0, farthest + 1), tolerance);
  const b = simplifyOpen(ring.slice(farthest), tolerance);
  const result = a.slice(0, -1).concat(b);
  if (result.length < 4 || Math.abs(area(result)) < EPSILON) return ring;
  return result;
}

function removeSmallForeground(mask, width, height, minimum) {
  if (minimum <= 1) return { droppedComponents: 0, droppedPixels: 0 };
  const queue = new Int32Array(mask.length);
  let droppedComponents = 0, droppedPixels = 0;
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    let read = 0, size = 1;
    queue[0] = start; mask[start] = 2;
    while (read < size) {
      const p = queue[read++], x = p % width;
      if (x > 0 && mask[p - 1] === 1) { mask[p - 1] = 2; queue[size++] = p - 1; }
      if (x + 1 < width && mask[p + 1] === 1) { mask[p + 1] = 2; queue[size++] = p + 1; }
      if (p >= width && mask[p - width] === 1) { mask[p - width] = 2; queue[size++] = p - width; }
      if (p + width < mask.length && mask[p + width] === 1) { mask[p + width] = 2; queue[size++] = p + width; }
    }
    if (size < minimum) {
      droppedComponents++; droppedPixels += size;
      for (let i = 0; i < size; i++) mask[queue[i]] = 0;
    } else {
      for (let i = 0; i < size; i++) mask[queue[i]] = 3;
    }
  }
  for (let i = 0; i < mask.length; i++) if (mask[i] === 3) mask[i] = 1;
  return { droppedComponents, droppedPixels };
}

/**
 * @param {{width:number,height:number,data:ArrayLike<number>}} imageData
 * @returns {{rings:number[][][],bounds:object,stats:object,ringInfo:object[]}}
 * maxSize controls processing resolution; returned coordinates always map back
 * to the original image. Speckle is a processing-pixel foreground area threshold.
 * Simplification is capped at 0.35 processing px to preserve narrow separations.
 * Subpixel placement is opt-in: it interpolates gray-level crossings without
 * changing the existing marching-square connections or legacy midpoint output.
 */
export function traceRaster(imageData, {
  threshold = 200, invert = false, speckle = 2, simplify = 0.25, maxSize = 1200, subpixel = false,
} = {}) {
  const sourceWidth = Number(imageData?.width), sourceHeight = Number(imageData?.height);
  if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1 ||
      !imageData?.data || imageData.data.length < sourceWidth * sourceHeight * 4) {
    throw new TraceError('图片为空或尺寸无效，请重新选择图片。', 'INVALID_IMAGE');
  }
  threshold = Math.max(0, Math.min(255, finite(threshold, 200)));
  speckle = Math.max(0, Math.floor(finite(speckle, 2)));
  const requestedSimplify = Math.max(0, finite(simplify, 0.25));
  const effectiveSimplify = Math.min(requestedSimplify, 0.35);
  maxSize = Math.max(1, Math.floor(finite(maxSize, 1200)));
  const ratio = Math.min(1, maxSize / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * ratio));
  const height = Math.max(1, Math.round(sourceHeight * ratio));
  const scaleX = sourceWidth / width, scaleY = sourceHeight / height;
  const mask = new Uint8Array(width * height), field = new Float32Array(width * height), data = imageData.data;
  let firstGray = -1, secondGray = -1, grayToneEdges = false;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(sourceHeight - 1, Math.floor((y + 0.5) * scaleY));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sourceWidth - 1, Math.floor((x + 0.5) * scaleX));
      const at = (sy * sourceWidth + sx) * 4;
      const alpha = data[at + 3] / 255;
      const gray = Math.round((data[at] * 0.299 + data[at + 1] * 0.587 + data[at + 2] * 0.114) * alpha + 255 * (1 - alpha));
      if (firstGray < 0) firstGray = gray;
      else if (gray !== firstGray && secondGray < 0) secondGray = gray;
      else if (gray !== firstGray && gray !== secondGray) grayToneEdges = true;
      const pixel = y * width + x;
      mask[pixel] = (invert ? gray > threshold : gray < threshold) ? 1 : 0;
      field[pixel] = invert ? gray - threshold - 0.5 : threshold - gray - 0.5;
    }
  }
  const removal = removeSmallForeground(mask, width, height, speckle);
  const clearedField = invert ? -threshold - 0.5 : threshold - 255.5;
  for (let i = 0; i < mask.length; i++) if (!mask[i] && field[i] > 0) field[i] = clearedField;
  let foregroundPixels = 0;
  for (const value of mask) foregroundPixels += value;
  if (!foregroundPixels) {
    throw new TraceError('没有找到可用轮廓，请调整黑白阈值、反色或裁切范围。', 'EMPTY_FOREGROUND');
  }

  // Each marching-square node lies on a shared cell edge. Ambiguous saddle
  // cases have two separate edge connections, producing degree-two graphs
  // instead of self-touching corner junctions. Hard two-tone masks use explicit
  // four-connected foreground. Antialiased images use the original gray-level
  // asymptotic decider so diagonal white details are not arbitrarily closed.
  const graph = new Map();
  const stride = 2 * width + 3;
  let segments = 0;
  const key = (x2, y2) => (y2 + 1) * stride + (x2 + 1);
  const decode = value => [((value % stride) - 1) / 2, (Math.floor(value / stride) - 1) / 2];
  const edge = (a, b) => {
    if (++segments > MAX_SEGMENTS) throw new TraceError('轮廓过于复杂，请先裁切LOGO、去背景或增加杂点清理。', 'TOO_COMPLEX');
    if (!graph.has(a)) graph.set(a, []);
    if (!graph.has(b)) graph.set(b, []);
    graph.get(a).push(b); graph.get(b).push(a);
  };
  const sample = (x, y) => x >= 0 && x < width && y >= 0 && y < height ? mask[y * width + x] : 0;
  const scalar = (x, y) => x >= 0 && x < width && y >= 0 && y < height ? field[y * width + x] : -255;
  // Integer gray values are selected with strict < / > comparisons. Their
  // crossing lies halfway between the last excluded and first included value,
  // including when the supplied threshold is fractional (e.g. 127.5 for alpha).
  // Keep the original field untouched for saddle topology and old projects.
  const interpolationShift = invert ? threshold - Math.floor(threshold)
    : Math.ceil(threshold) - threshold;
  const edgeScalar = (x, y) => {
    const at = y * width + x, value = field[at] + interpolationShift;
    // Speckle removal may have changed a pixel's membership after sampling.
    return mask[at] ? Math.max(0.5, value) : Math.min(-0.5, value);
  };
  const decodeSubpixel = value => {
    const [x, y] = decode(value);
    if (Number.isInteger(x)) {
      // This shared edge connects two horizontally adjacent pixel centres.
      // At image borders the virtual exterior is mirrored, pinning the crossing
      // to the image edge rather than shrinking or extending a clipped stroke.
      if (x <= 0 || x >= width) return [x, y];
      const row = Math.floor(y), a = edgeScalar(x - 1, row), b = edgeScalar(x, row);
      return [x - 0.5 + a / (a - b), y];
    }
    if (y <= 0 || y >= height) return [x, y];
    const column = Math.floor(x), a = edgeScalar(column, y - 1), b = edgeScalar(column, y);
    return [x, y - 0.5 + a / (a - b)];
  };
  let grayscaleSaddleBridges = 0;
  for (let gy = 0; gy <= height; gy++) {
    for (let gx = 0; gx <= width; gx++) {
      const c = sample(gx - 1, gy - 1) + sample(gx, gy - 1) * 2 + sample(gx, gy) * 4 + sample(gx - 1, gy) * 8;
      if (c === 0 || c === 15) continue;
      const t = key(2 * gx, 2 * gy - 1), r = key(2 * gx + 1, 2 * gy);
      const b = key(2 * gx, 2 * gy + 1), l = key(2 * gx - 1, 2 * gy);
      switch (c) {
        case 1: case 14: edge(t, l); break;
        case 2: case 13: edge(t, r); break;
        case 3: case 12: edge(l, r); break;
        case 4: case 11: edge(r, b); break;
        case 5: {
          const q = scalar(gx - 1, gy - 1) * scalar(gx, gy) - scalar(gx, gy - 1) * scalar(gx - 1, gy);
          if (grayToneEdges && q > 0) { edge(t, r); edge(b, l); grayscaleSaddleBridges++; }
          else { edge(t, l); edge(r, b); }
          break;
        }
        case 6: case 9: edge(t, b); break;
        case 7: case 8: edge(l, b); break;
        case 10: {
          const q = scalar(gx - 1, gy - 1) * scalar(gx, gy) - scalar(gx, gy - 1) * scalar(gx - 1, gy);
          if (grayToneEdges && q < 0) { edge(t, l); edge(r, b); grayscaleSaddleBridges++; }
          else { edge(t, r); edge(b, l); }
          break;
        }
      }
    }
  }
  const rings = [], ringInfo = [];
  while (graph.size) {
    const start = graph.keys().next().value;
    let current = start, previous = -1;
    const ring = [], nodes = [];
    do {
      const neighbours = graph.get(current);
      if (!neighbours || neighbours.length !== 2) throw new TraceError('轮廓连接异常，请重新调整图片。', 'OPEN_CONTOUR');
      ring.push(decode(current));
      if (subpixel) nodes.push(current);
      graph.delete(current);
      const next = neighbours[0] === previous ? neighbours[1] : neighbours[0];
      previous = current; current = next;
    } while (current !== start);
    ring.push(ring[0].slice());
    const signed = area(ring);
    if (Math.abs(signed) < EPSILON) continue;
    // Sample just inside the geometric ring. Outer shapes enclose foreground;
    // holes enclose background. This avoids an O(path-count squared) nesting test.
    const a = ring[0], b = ring[1], dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.hypot(dx, dy), side = signed > 0 ? 1 : -1;
    const ix = Math.floor((a[0] + b[0]) / 2 - side * dy / length * 0.125);
    const iy = Math.floor((a[1] + b[1]) / 2 + side * dx / length * 0.125);
    const isHole = sample(ix, iy) === 0;
    // Classify the original topological ring before moving any vertices. A
    // shifted edge's nearby pixel need not belong to its geometric interior.
    const positioned = subpixel ? nodes.map(decodeSubpixel) : ring;
    if (subpixel) positioned.push(positioned[0].slice());
    let simple = simplifyClosed(positioned, effectiveSimplify);
    // Normalize winding: positive outer rings and negative holes in image y-down
    // coordinates. Even-odd fill remains authoritative for all nested islands.
    if ((area(simple) > 0) === isHole) simple = simple.slice().reverse();
    const output = simple.map(([x, y]) => [x * scaleX, y * scaleY]);
    rings.push(output);
    ringInfo.push({ isHole, areaPixels: Math.abs(area(output)) });
  }
  if (!rings.length) throw new TraceError('没有找到可用的闭合轮廓，请更换图片或调整参数。', 'EMPTY_FOREGROUND');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let points = 0;
  for (const ring of rings) for (const [x, y] of ring) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); points++;
  }
  const holes = ringInfo.reduce((n, r) => n + Number(r.isHole), 0);
  return {
    rings, ringInfo,
    bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
    stats: {
      paths: rings.length, points, holes, foregroundComponents: rings.length - holes,
      foregroundPixels, sourceWidth, sourceHeight, processingWidth: width, processingHeight: height,
      resized: width !== sourceWidth || height !== sourceHeight, scaleX, scaleY,
      threshold, invert: Boolean(invert), speckle, requestedSimplify, effectiveSimplify, subpixel: Boolean(subpixel),
      saddleRule: grayToneEdges ? 'grayscale-asymptotic' : 'binary-foreground-4', grayscaleSaddleBridges,
      ...removal,
    },
  };
}

function checkedTrace(trace) {
  if (!trace || !Array.isArray(trace.rings) || !trace.rings.length) throw new TraceError('请先生成并检查LOGO轮廓。', 'NO_TRACE');
  const b = trace.bounds;
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0) {
    throw new TraceError('轮廓尺寸无效，请重新提取。', 'INVALID_BOUNDS');
  }
  for (const ring of trace.rings) {
    if (!Array.isArray(ring) || ring.length < 4 || ring.some(p => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) {
      throw new TraceError('轮廓数据不完整，请重新提取。', 'INVALID_RING');
    }
    const a = ring[0], z = ring[ring.length - 1];
    if (a[0] !== z[0] || a[1] !== z[1]) throw new TraceError('存在未闭合轮廓，请重新提取。', 'OPEN_CONTOUR');
  }
  return b;
}

function positiveMm(value, fallback, label) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new TraceError(`${label}必须是大于0的毫米数。`, 'INVALID_SIZE');
  return n;
}

function cleanQuantizedRing(ring) {
  const result = [];
  for (const p of ring) if (!result.length || p[0] !== result[result.length - 1][0] || p[1] !== result[result.length - 1][1]) result.push(p);
  if (result.length && (result[0][0] !== result[result.length - 1][0] || result[0][1] !== result[result.length - 1][1])) result.push(result[0].slice());
  if (result.length < 4 || Math.abs(area(result)) < EPSILON) return null;
  return result;
}

function ringBounds(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function insideRing(point, ring) {
  const [x, y] = point;
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1], [bx, by] = ring[i];
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (Math.abs(cross) <= EPSILON && x >= Math.min(ax, bx) - EPSILON && x <= Math.max(ax, bx) + EPSILON &&
        y >= Math.min(ay, by) - EPSILON && y <= Math.max(ay, by) + EPSILON) return true;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function smallDetailError(entries, reason = '') {
  const largest = entries.reduce((a, b) => Math.max(b.bounds.width, b.bounds.height) > Math.max(a.bounds.width, a.bounds.height) ? b : a);
  const mm = value => String(Math.round(value / 40 * 1000000) / 1000000);
  return new TraceError(`当前尺寸下有${entries.length}个轮廓无法落到0.025 mm精度网格，最大约${mm(largest.bounds.width)} × ${mm(largest.bounds.height)} mm。${reason}请适当增加图案尺寸后重试。`, 'DETAIL_TOO_SMALL');
}

// Auto cleanup only removes a whole feature that already has no area on the
// device grid AND fits within one grid cell in both axes. In particular, a long
// narrow stroke must never be treated as a speck. Keep the original grid origin
// and carry the source classification alongside every retained ring.
function quantizeProductionRings(physical, ringInfo, minX, minY, smallDetail) {
  const entries = physical.map((ring, sourceIndex) => {
    const units = ring.map(([x, y]) => [(x - minX) * 40, (y - minY) * 40]);
    const hole = ringInfo?.[sourceIndex]?.isHole;
    return { sourceIndex, units, hole, bounds: ringBounds(units), magnitude: Math.abs(area(units)),
      ring: cleanQuantizedRing(units.map(([x, y]) => [Math.round(x), Math.round(y)])) };
  });
  const collapsed = entries.filter(entry => !entry.ring);
  const cleanup = { filledHoles: 0, removedSpecks: 0, removedNestedRings: 0, total: 0, gridMm: 1 / 40 };
  if (!collapsed.length) return { entries, cleanup };
  if (smallDetail !== 'auto') throw smallDetailError(collapsed);

  const candidates = collapsed.filter(({ bounds, hole }) => typeof hole === 'boolean' &&
    bounds.width <= 1 + EPSILON && bounds.height <= 1 + EPSILON);
  const candidateIndices = new Set(candidates.map(entry => entry.sourceIndex));
  // A tiny parent can contain nested islands or counters. Remove these with it,
  // including children whose independently rounded vertices happen to survive.
  // Each candidate covers at most a few unit cells, avoiding an all-pairs search
  // when a large raster has thousands of independent microholes.
  const cells = new Map();
  for (const candidate of candidates) {
    const b = candidate.bounds;
    const startX = Math.floor(b.minX), startY = Math.floor(b.minY);
    for (let dx = 0; dx <= Math.min(2, Math.floor(b.maxX) - startX); dx++) {
      for (let dy = 0; dy <= Math.min(2, Math.floor(b.maxY) - startY); dy++) {
        const x = startX + dx, y = startY + dy;
        const key = `${x},${y}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(candidate);
      }
    }
  }
  const removed = new Set(candidateIndices), nested = new Set();
  for (const entry of entries) {
    const possibleParents = cells.get(`${Math.floor(entry.bounds.minX)},${Math.floor(entry.bounds.minY)}`) || [];
    for (const parent of possibleParents) {
      if (parent === entry || parent.magnitude < entry.magnitude ||
          (parent.magnitude === entry.magnitude && parent.sourceIndex > entry.sourceIndex)) continue;
      const a = entry.bounds, b = parent.bounds;
      if (a.minX < b.minX - EPSILON || a.maxX > b.maxX + EPSILON ||
          a.minY < b.minY - EPSILON || a.maxY > b.maxY + EPSILON) continue;
      if (!entry.units.every(point => insideRing(point, parent.units))) continue;
      removed.add(entry.sourceIndex); nested.add(entry.sourceIndex); break;
    }
  }
  const unresolved = collapsed.filter(entry => !removed.has(entry.sourceIndex));
  if (unresolved.length) {
    const unclassified = unresolved.some(entry => typeof entry.hole !== 'boolean');
    throw smallDetailError(unresolved, unclassified ? '细小轮廓的孔洞/笔画信息缺失，请重新提取轮廓；' : '细长笔画已保留，');
  }
  const retained = entries.filter(entry => !removed.has(entry.sourceIndex));
  if (!retained.length || retained.every(entry => entry.hole === true)) {
    throw smallDetailError(collapsed, '当前图案的有效笔画小于输出精度，');
  }
  for (const entry of entries) {
    if (!removed.has(entry.sourceIndex)) continue;
    if (nested.has(entry.sourceIndex)) cleanup.removedNestedRings++;
    else if (entry.hole) cleanup.filledHoles++;
    else cleanup.removedSpecks++;
    cleanup.total++;
  }
  return { entries: retained, cleanup };
}

/** Export the flat production geometry, never a product-photo perspective warp.
 * rotation is counterclockwise in the production x-right/y-up plane.
 * Returned dimensions describe the rotated, integer-quantized ink bounding box.
 * smallDetail defaults to strict rejection. Explicit auto cleanup removes only
 * already-collapsed features no larger than one 0.025 mm grid cell in both axes;
 * it requires known hole/foreground classification and reports every removal.
 */
export function toHPGL(trace, { widthMm = 50, heightMm, rotation = 0, mirror = false, smallDetail = 'strict' } = {}) {
  if (smallDetail !== 'strict' && smallDetail !== 'auto') throw new TraceError('细小轮廓处理方式无效。', 'INVALID_DETAIL_POLICY');
  const bounds = checkedTrace(trace);
  const requestedWidthMm = positiveMm(widthMm, 50, '宽度');
  const requestedHeightMm = positiveMm(heightMm, requestedWidthMm * bounds.height / bounds.width, '高度');
  const angle = finite(rotation, 0) * Math.PI / 180;
  let cos = Math.cos(angle), sin = Math.sin(angle);
  if (Math.abs(cos) < 1e-12) cos = 0;
  if (Math.abs(sin) < 1e-12) sin = 0;
  let minX = Infinity, minY = Infinity;
  const physical = trace.rings.map(ring => ring.map(([x, y]) => {
    let px = (x - bounds.minX) / bounds.width * requestedWidthMm;
    const py = (bounds.maxY - y) / bounds.height * requestedHeightMm;
    if (mirror) px = requestedWidthMm - px;
    const point = [px * cos - py * sin, px * sin + py * cos];
    minX = Math.min(minX, point[0]); minY = Math.min(minY, point[1]);
    return point;
  }));
  const { entries, cleanup } = quantizeProductionRings(physical, trace.ringInfo, minX, minY, smallDetail);
  const quantizedRings = entries.map(entry => entry.ring);
  let maxX = 0, maxY = 0, points = 0;
  const commands = ['IN;', 'SP1;', 'PA;'];
  // Internal openings first. Each path is explicitly closed before lifting.
  const order = entries.slice().sort((a, b) => Number(Boolean(b.hole)) - Number(Boolean(a.hole)));
  for (const { ring } of order) {
    commands.push(`PU${ring[0][0]},${ring[0][1]};`);
    for (let i = 1; i < ring.length; i += 60) commands.push(`PD${ring.slice(i, i + 60).map(p => `${p[0]},${p[1]}`).join(',')};`);
    commands.push('PU;');
    for (const [x, y] of ring) { maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); points++; }
  }
  commands.push('PU0,0;', 'SP0;');
  return {
    text: commands.join('\n') + '\n', widthMm: maxX / 40, heightMm: maxY / 40,
    paths: quantizedRings.length, points, unitsPerMm: 40, quantizedRings,
    requestedWidthMm, requestedHeightMm, rotation: finite(rotation, 0), mirror: Boolean(mirror), cleanup,
  };
}

function xml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[c]));
}

function number(value) {
  return String(Math.round(value * 10000) / 10000);
}

/** Match the exact flat geometry, independent dimensions and rotation exported
 * to HPGL. The y-up plotter coordinates are flipped only for SVG's y-down view.
 * Thus the SVG and PLT have identical quantized dimensions and inner contours.
 */
export function toSVG(trace, { widthMm = 50, heightMm, rotation = 0, mirror = false, fill = '#111', smallDetail = 'strict' } = {}) {
  const production = toHPGL(trace, { widthMm, heightMm, rotation, mirror, smallDetail });
  const widthUnits = Math.round(production.widthMm * production.unitsPerMm);
  const heightUnits = Math.round(production.heightMm * production.unitsPerMm);
  const d = production.quantizedRings.map(ring => 'M' + ring.slice(0, -1).map(([x, y]) => `${x},${heightUnits - y}`).join(' L') + ' Z').join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${number(production.widthMm)}mm" height="${number(production.heightMm)}mm" viewBox="0 0 ${widthUnits} ${heightUnits}"><title>LOGO闭合矢量轮廓</title><path fill="${xml(fill)}" fill-rule="evenodd" d="${d}"/></svg>`;
}
