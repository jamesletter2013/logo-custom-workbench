// A conservative shape guard, not OCR or a promise of identical wording.
const SIDE = 256, PAD = 2, POINT_LIMIT = 250000, CROSSING_LIMIT = 1000000;
const FAILURE = 'AI整理后的图案与原图差异较大，可能改动了文字、图标或字孔，原图已保留。';
const INVALID = '无法可靠核对AI结果与原图的形状，原图已保留。';

function boundsOf(rings) {
  const b = {minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity};
  for (const ring of rings) for (const [x, y] of ring) {
    b.minX = Math.min(b.minX, x); b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x); b.maxY = Math.max(b.maxY, y);
  }
  return {...b, width: b.maxX - b.minX, height: b.maxY - b.minY};
}

function checked(trace) {
  if (!trace || !Array.isArray(trace.rings) || !trace.rings.length || !Array.isArray(trace.ringInfo) || trace.ringInfo.length !== trace.rings.length) return null;
  let points = 0, positiveArea = 0;
  const outer = [];
  for (let i = 0; i < trace.rings.length; i++) {
    const ring = trace.rings[i], info = trace.ringInfo[i];
    if (!Array.isArray(ring) || ring.length < 4 || (points += ring.length) > POINT_LIMIT || typeof info?.isHole !== 'boolean') return null;
    if (ring.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(n => Number.isFinite(n) && Math.abs(n) <= 1e9))) return null;
    const first = ring[0], last = ring.at(-1);
    if (first[0] !== last[0] || first[1] !== last[1]) return null;
    let area = 0;
    for (let j = 1; j < ring.length; j++) area += (ring[j - 1][0] - first[0]) * (ring[j][1] - first[1]) - (ring[j][0] - first[0]) * (ring[j - 1][1] - first[1]);
    if (!Number.isFinite(area) || !area || (area < 0) !== info.isHole) return null;
    if (!info.isHole) {outer.push({ring, area: area / 2}); positiveArea += area / 2;}
  }
  const actual = boundsOf(trace.rings), declared = trace.bounds;
  const tolerance = Math.max(actual.width, actual.height, 1) * 1e-7;
  if (!declared || actual.width <= 0 || actual.height <= 0 || !Object.keys(actual).every(key => Number.isFinite(declared[key]) && Math.abs(declared[key] - actual[key]) <= tolerance)) return null;
  // Removing a microscopic, distant speck must not rescale the entire mark.
  // Its original ring remains in the fill; only its influence on alignment ends.
  const substantial = outer.filter(item => item.area > positiveArea * .001).map(item => item.ring);
  if (!substantial.length) return null;
  const core = boundsOf(substantial);
  return {rings: trace.rings, core, aspect: core.width / core.height};
}

function rasterize(trace) {
  const scale = (SIDE - PAD * 2) / Math.max(trace.core.width, trace.core.height);
  const left = (SIDE - trace.core.width * scale) / 2, top = (SIDE - trace.core.height * scale) / 2;
  const rows = Array.from({length: SIDE}, () => []);
  let crossings = 0;
  for (const ring of trace.rings) for (let i = 1; i < ring.length; i++) {
    const ax = (ring[i - 1][0] - trace.core.minX) * scale + left, ay = (ring[i - 1][1] - trace.core.minY) * scale + top;
    const bx = (ring[i][0] - trace.core.minX) * scale + left, by = (ring[i][1] - trace.core.minY) * scale + top;
    if (ay === by) continue;
    const from = Math.max(0, Math.ceil(Math.min(ay, by) - .5)), to = Math.min(SIDE, Math.ceil(Math.max(ay, by) - .5));
    if ((crossings += Math.max(0, to - from)) > CROSSING_LIMIT) return null;
    for (let y = from; y < to; y++) rows[y].push(ax + (y + .5 - ay) / (by - ay) * (bx - ax));
  }
  const mask = new Uint8Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++) {
    const xs = rows[y].sort((a, b) => a - b);
    if (xs.length % 2) return null;
    for (let i = 0; i < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] - .5)), to = Math.min(SIDE, Math.ceil(xs[i + 1] - .5));
      if (to > from) mask.fill(1, y * SIDE + from, y * SIDE + to);
    }
  }
  return {mask, left: Math.max(0, Math.floor(left)), top: Math.max(0, Math.floor(top)), right: Math.min(SIDE, Math.ceil(SIDE - left)), bottom: Math.min(SIDE, Math.ceil(SIDE - top)), crossings};
}

function nearby(mask, value) {
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) if (mask[y * SIDE + x] === value) {
    for (let yy = Math.max(0, y - 1); yy <= Math.min(SIDE - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(SIDE - 1, x + 1); xx++) result[yy * SIDE + xx] = 1;
  }
  return result;
}

function componentRetention(mask, otherNear, value, minimum, region) {
  const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
  let worst = 1;
  for (let y = region.top; y < region.bottom; y++) for (let x = region.left; x < region.right; x++) {
    const start = y * SIDE + x;
    if (seen[start] || mask[start] !== value) continue;
    let read = 0, size = 1, matched = 0, border = false, minX = x, maxX = x, minY = y, maxY = y;
    seen[start] = 1; queue[0] = start;
    while (read < size) {
      const p = queue[read++], px = p % SIDE, py = Math.floor(p / SIDE); matched += otherNear[p];
      minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      if (px === region.left || px === region.right - 1 || py === region.top || py === region.bottom - 1) border = true;
      for (const [dx, dy] of [[-1,0],[1,0],[0,-1],[0,1]]) {
        const nx = px + dx, ny = py + dy, q = ny * SIDE + nx;
        if (nx < region.left || nx >= region.right || ny < region.top || ny >= region.bottom || seen[q] || mask[q] !== value) continue;
        seen[q] = 1; queue[size++] = q;
      }
    }
    if (size < minimum || (!value && border) || (value && Math.min(maxX - minX + 1, maxY - minY + 1) <= 2)) continue;
    worst = Math.min(worst, matched / size);
  }
  return worst;
}

/** Conservative, bounded geometric evidence only; accepted does not verify text semantics. */
export function compareAILogoFidelity(input) {
  const {sourceTrace, candidateTrace} = input && typeof input === 'object' ? input : {};
  const source = checked(sourceTrace), candidate = checked(candidateTrace);
  if (!source || !candidate) return {accepted: false, message: INVALID, metrics: {valid: false}};
  const a = rasterize(source), b = rasterize(candidate);
  if (!a || !b) return {accepted: false, message: INVALID, metrics: {valid: false}};
  const region = {left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom)};
  const an = [nearby(a.mask, 0), nearby(a.mask, 1)], bn = [nearby(b.mask, 0), nearby(b.mask, 1)];
  const counts = [0,0], other = [0,0], intersection = [0,0], retained = [0,0], precision = [0,0];
  const tiles = Array.from({length: 64}, () => ({counts: [0,0], other: [0,0], retained: [0,0], precision: [0,0]}));
  for (let y = region.top; y < region.bottom; y++) for (let x = region.left; x < region.right; x++) {
    const p = y * SIDE + x, av = a.mask[p], bv = b.mask[p];
    const tile = tiles[Math.min(7, Math.floor((y - region.top) * 8 / (region.bottom - region.top))) * 8 + Math.min(7, Math.floor((x - region.left) * 8 / (region.right - region.left)))];
    counts[av]++; other[bv]++; tile.counts[av]++; tile.other[bv]++;
    if (av === bv) intersection[av]++;
    const sourceMatch = bn[av][p], candidateMatch = an[bv][p];
    retained[av] += sourceMatch; precision[bv] += candidateMatch;
    tile.retained[av] += sourceMatch; tile.precision[bv] += candidateMatch;
  }
  if (!counts[1] || !other[1]) return {accepted: false, message: INVALID, metrics: {valid: false}};
  const ratio = (n, d) => d ? n / d : 1, iou = value => ratio(intersection[value], counts[value] + other[value] - intersection[value]);
  const local = [1,1];
  for (const tile of tiles) for (let v = 0; v <= 1; v++) {
    if (tile.counts[v] >= Math.max(12, counts[v] * .003)) local[v] = Math.min(local[v], tile.retained[v] / tile.counts[v]);
    if (tile.other[v] >= Math.max(12, other[v] * .003)) local[v] = Math.min(local[v], tile.precision[v] / tile.other[v]);
  }
  const component = Math.min(componentRetention(a.mask, bn[1], 1, Math.max(4, counts[1] * .001), region), componentRetention(b.mask, an[1], 1, Math.max(4, other[1] * .001), region));
  const counter = Math.min(componentRetention(a.mask, bn[0], 0, 4, region), componentRetention(b.mask, an[0], 0, 4, region));
  const metrics = {valid: true, resolution: SIDE, aspectSimilarity: Math.min(source.aspect, candidate.aspect) / Math.max(source.aspect, candidate.aspect), foregroundIoU: iou(1), negativeIoU: iou(0), foregroundRetention: ratio(retained[1], counts[1]), foregroundPrecision: ratio(precision[1], other[1]), negativeRetention: ratio(retained[0], counts[0]), negativePrecision: ratio(precision[0], other[0]), localForegroundRetention: local[1], localNegativeRetention: local[0], componentRetention: component, counterRetention: counter, rasterCrossings: a.crossings + b.crossings};
  const accepted = metrics.aspectSimilarity >= .90 && metrics.foregroundIoU >= .78 && metrics.negativeIoU >= .72 && metrics.foregroundRetention >= .94 && metrics.foregroundPrecision >= .92 && metrics.negativeRetention >= .94 && metrics.negativePrecision >= .92 && local[1] >= .70 && local[0] >= .70 && component >= .85 && counter >= .80;
  return {accepted, message: accepted ? '形状一致性检查通过，仍需核对文字与图案细节。' : FAILURE, metrics};
}
