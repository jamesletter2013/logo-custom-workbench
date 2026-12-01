// View-only camera and bowl-photo projection. Production traces stay unchanged.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const positive = value => Number.isFinite(value) && value > 0;
export const SURFACE_DEFAULTS = Object.freeze({enabled: true, curve: .3, compression: .72, perspective: .16});

export function cameraScene(viewport, image, {zoom = 1, center = null} = {}) {
  if (![viewport.width, viewport.height, image.width, image.height].every(positive)) throw new Error('预览尺寸无效');
  const baseScale = Math.max(.001, Math.min(Math.max(1, viewport.width - 54) / image.width, Math.max(1, viewport.height - 54) / image.height));
  zoom = clamp(Number.isFinite(zoom) ? zoom : 1, .5, 12);
  center = center && Number.isFinite(center.x) && Number.isFinite(center.y) ? {...center} : {x: image.width / 2, y: image.height / 2};
  const scale = baseScale * zoom;
  return {width: viewport.width, height: viewport.height, baseScale, zoom, scale, center, ox: viewport.width / 2 - center.x * scale, oy: viewport.height / 2 - center.y * scale};
}

export function zoomCamera(scene, factor, anchor = {x: scene.width / 2, y: scene.height / 2}) {
  if (!positive(factor) || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) throw new Error('缩放参数无效');
  const zoom = clamp(scene.zoom * factor, .5, 12), scale = scene.baseScale * zoom;
  const point = {x: (anchor.x - scene.ox) / scene.scale, y: (anchor.y - scene.oy) / scene.scale};
  return {zoom, center: {x: point.x - (anchor.x - scene.width / 2) / scale, y: point.y - (anchor.y - scene.height / 2) / scale}};
}

export function focusCamera(scene, bounds) {
  if (![bounds.width, bounds.height].every(positive) || !Number.isFinite(bounds.cx) || !Number.isFinite(bounds.cy)) throw new Error('图案预览范围无效');
  const c = Math.cos(bounds.angle || 0), s = Math.sin(bounds.angle || 0);
  const width = Math.abs(bounds.width * c) + Math.abs(bounds.height * s), height = Math.abs(bounds.width * s) + Math.abs(bounds.height * c);
  const zoom = Math.min(Math.max(1, scene.width - 112) / width, Math.max(1, scene.height - 112) / height) / scene.baseScale;
  return {zoom: clamp(zoom, .5, 12), center: {x: bounds.cx, y: bounds.cy}};
}

export function panCamera(scene, dx, dy) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('移动预览参数无效');
  return {zoom: scene.zoom, center: {x: scene.center.x - dx / scene.scale, y: scene.center.y - dy / scene.scale}};
}

export function validateSurfacePreview(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || typeof value.enabled !== 'boolean') throw new Error('碗内贴合设置无效');
  const s = {...SURFACE_DEFAULTS, ...value};
  for (const [name, low, high] of [['curve', -.55, .55], ['compression', .45, 1], ['perspective', -.25, .25]]) {
    if (!Number.isFinite(s[name]) || s[name] < low || s[name] > high) throw new Error('碗内贴合参数超出可用范围');
  }
  return s;
}

export function surfaceBounds(geometry, settings) {
  if (!geometry) return null;
  const s = validateSurfacePreview(settings);
  return !s?.enabled ? geometry : {...geometry, width: geometry.width * (1 + Math.abs(s.perspective) / 2), height: geometry.height * (s.compression + Math.abs(s.curve))};
}

export function warpSurfaceRing(ring, bounds, settings) {
  const s = validateSurfacePreview(settings);
  if (!positive(bounds.width) || !positive(bounds.height)) throw new Error('图案轮廓范围无效');
  const output = [], map = ([x, y]) => {
    const u = (x - bounds.minX) / bounds.width - .5, v = (y - bounds.minY) / bounds.height - .5;
    return s?.enabled ? [u * (1 + v * s.perspective), v * s.compression + (4 * u * u - .5) * s.curve] : [u, v];
  };
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i], steps = s?.enabled ? Math.max(1, Math.ceil(Math.abs(b[0] - a[0]) / bounds.width * 32)) : 1;
    for (let j = 0; j < steps; j++) output.push(map([a[0] + (b[0] - a[0]) * j / steps, a[1] + (b[1] - a[1]) * j / steps]));
  }
  if (ring.length) output.push(map(ring.at(-1)));
  return output;
}
