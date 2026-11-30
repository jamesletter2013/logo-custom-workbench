import polygonClipping from './vendor/polygon-clipping.js';
import { TraceError } from './trace-core.js';

const BATCH_SIZE = 128;

function area(ring) {
  let result = 0;
  for (let i = 1; i < ring.length; i++) result += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  return result / 2;
}

// Bound argument counts while retaining the library's polygon operations at
// every level. XOR within one item matches its Canvas even-odd fill; union
// between items matches separate normal Canvas fills, with no duplicate cuts.
function combine(operation, geometries) {
  let level = geometries;
  do {
    const next = [];
    for (let i = 0; i < level.length; i += BATCH_SIZE) {
      next.push(polygonClipping[operation](...level.slice(i, i + BATCH_SIZE)));
    }
    level = next;
  } while (level.length > 1);
  return level[0] || [];
}

function transformItem(item, index) {
  const label = `第${index + 1}个对象`;
  const trace = item?.trace, placement = item?.placement;
  if (!trace || !Array.isArray(trace.rings) || !trace.rings.length) {
    throw new TraceError(`${label}缺少可用轮廓。`, 'NO_TRACE');
  }
  const bounds = trace.bounds;
  if (!bounds || ![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, bounds.width, bounds.height].every(Number.isFinite) ||
      bounds.width <= 0 || bounds.height <= 0 || bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY) {
    throw new TraceError(`${label}轮廓尺寸无效。`, 'INVALID_BOUNDS');
  }
  if (!placement || ![placement.widthMm, placement.heightMm].every(n => Number.isFinite(n) && n > 0)) {
    throw new TraceError(`${label}的宽高必须是大于0的毫米数。`, 'INVALID_SIZE');
  }
  const x = placement.x ?? 0, y = placement.y ?? 0, rotation = placement.rotation ?? 0;
  if (![x, y, rotation].every(Number.isFinite)) {
    throw new TraceError(`${label}的位置和旋转角度必须是有限数值。`, 'INVALID_PLACEMENT');
  }
  const angle = (rotation % 360) * Math.PI / 180;
  let cos = Math.cos(angle), sin = Math.sin(angle);
  if (Math.abs(cos) < 1e-12) cos = 0;
  if (Math.abs(sin) < 1e-12) sin = 0;
  const scaleX = placement.widthMm / bounds.width, scaleY = placement.heightMm / bounds.height;
  const centerX = bounds.minX + bounds.width / 2, centerY = bounds.minY + bounds.height / 2;
  return trace.rings.map(ring => {
    if (!Array.isArray(ring) || ring.length < 4 || ring.some(p => !Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) {
      throw new TraceError(`${label}轮廓数据不完整。`, 'INVALID_RING');
    }
    const first = ring[0], last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      throw new TraceError(`${label}存在未闭合轮廓。`, 'OPEN_CONTOUR');
    }
    const physical = ring.map(([px, py]) => {
      const localX = (px - centerX) * scaleX, localY = (py - centerY) * scaleY;
      const point = [x + localX * cos - localY * sin, y + localX * sin + localY * cos];
      if (!point.every(Number.isFinite)) throw new TraceError(`${label}坐标超出数值范围。`, 'INVALID_PLACEMENT');
      return point;
    });
    return [physical];
  });
}

/**
 * Compose separate filled artwork objects in a common physical millimetre
 * plane: x right, y down, placement x/y at each ink bounding-box centre, and
 * rotation clockwise in degrees. Every item's dimensions scale its actual ink
 * bounds, independently of source image padding. Inputs are never mutated.
 *
 * Output is a trace compatible with trace-core, retaining world-space bounds
 * and holes. Export with widthMm=out.bounds.width, heightMm=out.bounds.height,
 * rotation=0; toHPGL then moves the combined ink origin only once.
 */
export function composeArtwork(items) {
  if (!Array.isArray(items) || !items.length) throw new TraceError('请先添加至少一个图案或文字对象。', 'NO_ARTWORK');
  const transformed = items.map(transformItem);
  let polygons;
  try {
    const objects = transformed.map(rings => combine('xor', rings)).filter(object => object.length);
    polygons = objects.length ? combine('union', objects) : [];
  } catch (cause) {
    const error = new TraceError('图案轮廓合并失败，请检查过于复杂或异常的对象。', 'COMPOSITION_FAILED');
    error.cause = cause;
    throw error;
  }
  if (!polygons.length) throw new TraceError('这些对象没有可用的填充图案。', 'EMPTY_ARTWORK');
  const rings = [], ringInfo = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, points = 0;
  for (const polygon of polygons) {
    polygon.forEach((ring, index) => {
      rings.push(ring);
      ringInfo.push({ isHole: index > 0, areaMm2: Math.abs(area(ring)) });
      for (const [x, y] of ring) {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); points++;
      }
    });
  }
  const holes = ringInfo.reduce((count, info) => count + Number(info.isHole), 0);
  return {
    rings, ringInfo, units: 'mm',
    bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
    stats: { paths: rings.length, points, holes, foregroundComponents: polygons.length, sourceItems: items.length, coordinateUnits: 'mm' },
  };
}
