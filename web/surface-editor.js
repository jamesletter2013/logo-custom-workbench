import { validateSurfacePreview, warpSurfaceRing } from './preview-core.js';

const IDENTITY = Object.freeze({ enabled: true, curve: 0, compression: 1, perspective: 0 });
const LIMITS = { curve: [-.55, .55], compression: [.45, 1], perspective: [-.25, .25] };
const CONTROLS = [
  { id: 'curve', label: '曲率', u: 0, v: -.5, ox: 0, oy: -28 },
  { id: 'compression', label: '压缩', u: 0, v: .5, ox: 0, oy: 28 },
  { id: 'perspective', label: '透视', u: .5, v: -.5, ox: 28, oy: 0 },
];
const unitBounds = { minX: 0, minY: 0, width: 1, height: 1 };
const unitRing = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const clone = value => structuredClone(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const same = (a, b) => a.enabled === b.enabled && ['curve', 'compression', 'perspective'].every(key => close(a[key], b[key]));

/**
 * Manual controls for the photo-only bowl projection. Activation never changes
 * artwork or confirmation. Caller owns persistence, revisions and body moves;
 * only the three small external handles consume pointer events.
 * getState.busy must include pan mode/space panning as well as async work.
 */
export function createSurfaceEditor({ canvas, getState, onChange, onFinish, onError }) {
  let active = false, gesture = null, boundObject = null, boundProject = null;
  const report = error => onError?.(error);
  const blocked = state => !!(state.busy || state.dragging || state.panMode || state.editorTool === 'pan' || state.spacePanning);
  const usable = state => !!(state?.object && state.selected && state.scene && state.geometry &&
    [state.geometry.cx, state.geometry.cy, state.geometry.width, state.geometry.height, state.geometry.angle ?? 0,
      state.scene.scale, state.scene.ox, state.scene.oy].every(finite) &&
    state.geometry.width > 0 && state.geometry.height > 0 && state.scene.scale > 0);
  function settings(state) {
    const supplied = validateSurfacePreview(state.object?.placement?.surfacePreview);
    // A disabled projection is visibly flat. Keep its stored values untouched
    // on entry, and start a new explicit gesture from the visible flat shape.
    return supplied?.enabled ? supplied : { ...IDENTITY };
  }
  function release(pointerId) {
    try { if (!canvas.hasPointerCapture || canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture?.(pointerId); } catch { /* A canceled pointer may already have released capture. */ }
  }
  function finish(notify = true) {
    if (!gesture) return;
    const prior = gesture; gesture = null; release(prior.pointerId);
    if (notify) onFinish?.();
  }
  function deactivate(notify = true) {
    const changed = active || !!gesture;
    active = false; boundObject = null; boundProject = null;
    finish(false);
    if (changed && notify) onFinish?.();
  }
  function sync() {
    let state;
    try {
      state = getState();
      if (!active) return state;
      if (!usable(state) || state.object.id !== boundObject || state.projectId !== boundProject) { deactivate(false); return state; }
      settings(state);
      if (gesture && (blocked(state) || ['scale', 'ox', 'oy'].some(key => !close(state.scene[key], gesture.scene[key])))) finish();
    } catch (error) { deactivate(false); report(error); }
    return state;
  }
  function activate() {
    try {
      const state = getState();
      if (!usable(state) || blocked(state)) return false;
      settings(state); finish(false);
      active = true; boundObject = state.object.id; boundProject = state.projectId;
      onFinish?.(); return true;
    } catch (error) { deactivate(false); report(error); return false; }
  }
  function toPhoto(U, V, g) {
    const x = U * g.width, y = V * g.height, c = Math.cos(g.angle || 0), s = Math.sin(g.angle || 0);
    return { x: g.cx + x * c - y * s, y: g.cy + x * s + y * c };
  }
  function pointer(event, state) {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left - state.scene.ox) / state.scene.scale,
      y: (event.clientY - rect.top - state.scene.oy) / state.scene.scale };
  }
  function controls(state, g = state.geometry, scale = state.scene.scale) {
    const surface = settings(state), c = Math.cos(g.angle || 0), s = Math.sin(g.angle || 0);
    return CONTROLS.map(control => {
      const point = [control.u + .5, control.v + .5];
      const [U, V] = warpSurfaceRing([point, point], unitBounds, surface)[0];
      const anchor = toPhoto(U, V, g);
      let x = anchor.x + (control.ox * c - control.oy * s) / scale;
      let y = anchor.y + (control.ox * s + control.oy * c) / scale;
      // Keep handles and their labels reachable when an anchor is just beyond
      // the viewport. Store the full displacement for the drag inverse.
      if (finite(state.scene.width) && state.scene.width > 0) {
        const margin = Math.min(60, state.scene.width / 4);
        x = (clamp(x * scale + state.scene.ox, margin, state.scene.width - margin) - state.scene.ox) / scale;
      }
      if (finite(state.scene.height) && state.scene.height > 0) {
        const margin = Math.min(40, state.scene.height / 4);
        y = (clamp(y * scale + state.scene.oy, margin, state.scene.height - margin) - state.scene.oy) / scale;
      }
      return { ...control, x, y, anchor, offset: { x: x - anchor.x, y: y - anchor.y } };
    });
  }
  function nearest(state, point) {
    return controls(state).map(handle => ({ ...handle, distance: Math.hypot(handle.x - point.x, handle.y - point.y) }))
      .sort((a, b) => a.distance - b.distance)[0];
  }
  function consume(event) { event.preventDefault(); event.stopImmediatePropagation(); }

  canvas.addEventListener('pointerdown', event => {
    const state = sync();
    if (!active || !usable(state) || blocked(state) || gesture || event.button !== 0) return;
    try {
      const point = pointer(event, state), hit = nearest(state, point);
      if (!hit || hit.distance > 10 / state.scene.scale) return;
      gesture = { pointerId: event.pointerId, id: hit.id, objectId: state.object.id, projectId: state.projectId,
        geometry: clone(state.geometry), settings: clone(settings(state)), last: clone(settings(state)),
        scene: { scale: state.scene.scale, ox: state.scene.ox, oy: state.scene.oy },
        offset: hit.offset, grab: { x: point.x - hit.x, y: point.y - hit.y }, changed: false };
      canvas.focus?.({ preventScroll: true }); canvas.setPointerCapture(event.pointerId); consume(event);
    } catch (error) { finish(false); report(error); }
  }, true);

  canvas.addEventListener('pointermove', event => {
    const state = sync();
    if (!active || !usable(state) || blocked(state)) return;
    try {
      const point = pointer(event, state);
      if (!gesture) {
        const hit = nearest(state, point);
        if (hit?.distance <= 10 / state.scene.scale) { canvas.style.cursor = 'crosshair'; event.stopImmediatePropagation(); }
        return;
      }
      if (event.pointerId !== gesture.pointerId) return;
      consume(event);
      const g = gesture.geometry, dx = point.x - gesture.grab.x - gesture.offset.x - g.cx,
        dy = point.y - gesture.grab.y - gesture.offset.y - g.cy, c = Math.cos(g.angle || 0), s = Math.sin(g.angle || 0);
      const U = (dx * c + dy * s) / g.width, V = (-dx * s + dy * c) / g.height;
      const baseline = gesture.settings;
      const value = gesture.id === 'curve' ? -2 * V - baseline.compression
        : gesture.id === 'compression' ? 2 * V + baseline.curve : 2 - 4 * U;
      const [low, high] = LIMITS[gesture.id], next = { ...baseline, enabled: true, [gesture.id]: clamp(value, low, high) };
      if (same(next, gesture.last)) return;
      onChange(next, '碗内贴合预览已调整', !gesture.changed);
      gesture.last = clone(next); gesture.changed = true;
    } catch (error) { finish(); report(error); }
  }, true);

  function end(event) {
    const state = sync();
    if (!gesture || event.pointerId !== gesture.pointerId || !usable(state) || blocked(state)) return;
    consume(event); finish();
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, end, true);

  function draw(ctx, g, sceneScale) {
    const state = sync();
    if (!active || !usable(state) || blocked(state)) return;
    const scale = finite(sceneScale) && sceneScale > 0 ? sceneScale : state.scene.scale;
    try {
      const surface = settings(state), handles = controls(state, g, scale);
      const points = warpSurfaceRing(unitRing, unitBounds, surface).map(([U, V]) => toPhoto(U, V, g));
      ctx.save();
      try {
        ctx.lineWidth = 1.2 / scale; ctx.strokeStyle = '#b94b15'; ctx.setLineDash([5 / scale, 4 / scale]); ctx.beginPath();
        for (let i = 0; i < points.length; i++) if (i) ctx.lineTo(points[i].x, points[i].y); else ctx.moveTo(points[i].x, points[i].y);
        ctx.stroke(); ctx.setLineDash([]);
        for (const handle of handles) {
          ctx.lineWidth = 1 / scale; ctx.strokeStyle = '#b94b15'; ctx.beginPath(); ctx.moveTo(handle.anchor.x, handle.anchor.y); ctx.lineTo(handle.x, handle.y); ctx.stroke();
          ctx.lineWidth = 1.5 / scale; ctx.beginPath(); ctx.arc(handle.x, handle.y, 6 / scale, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.stroke();
          const x = handle.x + (handle.id === 'perspective' ? 24 / scale : 0);
          const y = handle.y + (handle.id === 'curve' ? -18 : handle.id === 'compression' ? 22 : 0) / scale;
          ctx.font = `${14 / scale}px system-ui,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          const width = ctx.measureText(handle.label).width;
          ctx.fillStyle = '#ffffff'; ctx.fillRect(x - width / 2 - 4 / scale, y - 10 / scale, width + 8 / scale, 20 / scale);
          ctx.fillStyle = '#5b2f1b'; ctx.fillText(handle.label, x, y);
        }
      } finally { ctx.restore(); }
    } catch (error) { report(error); }
  }

  return { activate, deactivate, sync, draw, get active() { return active; }, get dragging() { return !!gesture; } };
}
