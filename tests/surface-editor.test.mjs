import test from 'node:test';
import assert from 'node:assert/strict';
import { createSurfaceEditor } from '../web/surface-editor.js';
import { warpSurfaceRing } from '../web/preview-core.js';

const IDENTITY = { enabled: true, curve: 0, compression: 1, perspective: 0 };
const CONTROL = { curve: { u: 0, v: -.5, ox: 0, oy: -28 }, compression: { u: 0, v: .5, ox: 0, oy: 28 }, perspective: { u: .5, v: -.5, ox: 28, oy: 0 } };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);

function fixture({ surface, angle = 0, scale = 1, ox = 100, oy = 80 } = {}) {
  const handlers = {}, captured = new Set(), calls = [], changes = [], errors = [];
  let finishes = 0, revision = 7, confirmed = { revision: 7 };
  const state = { object: { id: 'logo-a', placement: surface ? { surfacePreview: structuredClone(surface) } : {} },
    geometry: { cx: 300, cy: 200, width: 200, height: 120, angle },
    scene: { width: 1000, height: 800, scale, ox, oy }, busy: false, dragging: false, selected: true, projectId: 'project-a' };
  const canvas = { style: {}, addEventListener(name, fn, capture) { assert.equal(capture, true); (handlers[name] ||= []).push(fn); },
    getBoundingClientRect() { return { left: 37, top: 29, width: state.scene.width, height: state.scene.height }; },
    focus() { calls.push('focus'); }, setPointerCapture(id) { captured.add(id); }, hasPointerCapture(id) { return captured.has(id); },
    releasePointerCapture(id) { captured.delete(id); calls.push('release'); for (const fn of handlers.lostpointercapture || []) fn(eventFor('lostpointercapture', { x: 0, y: 0 }, { pointerId: id })); } };
  const editor = createSurfaceEditor({ canvas, getState: () => state,
    onChange(settings, reason, mark) { changes.push({ settings: structuredClone(settings), reason, mark }); state.object.placement.surfacePreview = structuredClone(settings); if (mark) { revision++; confirmed = null; } },
    onFinish() { finishes++; }, onError(error) { errors.push(error); } });
  function eventFor(type, p, extra = {}) {
    return { type, button: 0, pointerId: 1, clientX: 37 + state.scene.ox + p.x * state.scene.scale,
      clientY: 29 + state.scene.oy + p.y * state.scene.scale,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
  }
  function pointer(type, p, extra = {}) { const event = eventFor(type, p, extra); for (const fn of handlers[type] || []) fn(event); return event; }
  function pointFor(id, settings = state.object.placement.surfacePreview?.enabled ? state.object.placement.surfacePreview : IDENTITY, grab = { x: 0, y: 0 }) {
    const control = CONTROL[id], g = state.geometry, p = [control.u + .5, control.v + .5];
    const [U, V] = warpSurfaceRing([p, p], { minX: 0, minY: 0, width: 1, height: 1 }, settings)[0];
    const c = Math.cos(g.angle), s = Math.sin(g.angle), x = U * g.width + control.ox / state.scene.scale, y = V * g.height + control.oy / state.scene.scale;
    return { x: g.cx + x * c - y * s + grab.x / state.scene.scale, y: g.cy + x * s + y * c + grab.y / state.scene.scale };
  }
  function drawing() {
    const circles = [], labels = [], connectors = [], ctx = { font: '', save() {}, restore() {}, beginPath() {}, setLineDash() {},
      moveTo(x, y) { connectors.push({ x, y }); }, lineTo() {}, stroke() {}, fill() {}, fillRect() {},
      arc(x, y, radius) { circles.push({ x, y, radius }); }, measureText(text) { return { width: text.length * parseFloat(this.font) * .6 }; },
      fillText(text, x, y) { labels.push({ text, x, y, font: this.font }); } };
    editor.draw(ctx, state.geometry, state.scene.scale); return { circles, labels, connectors };
  }
  return { editor, state, changes, errors, calls, captured, pointer, pointFor, drawing,
    get finishes() { return finishes; }, get revision() { return revision; }, get confirmed() { return confirmed; } };
}

test('activation only enters manual adjustment and preserves absent, configured and disabled artwork state', () => {
  for (const surface of [undefined, { enabled: true, curve: .22, compression: .81, perspective: -.12 }, { enabled: false, curve: .3, compression: .72, perspective: .16 }]) {
    const f = fixture({ surface }), before = structuredClone(f.state.object);
    assert.equal(f.editor.activate(), true); assert.equal(f.editor.active, true); f.editor.sync(); f.drawing();
    assert.deepEqual(f.state.object, before); assert.equal(f.revision, 7); assert.deepEqual(f.confirmed, { revision: 7 }); assert.equal(f.changes.length, 0);
    assert.equal(f.finishes, 1, 'entry can synchronize the UI without creating a revision');
    f.editor.deactivate(); assert.equal(f.editor.active, false); assert.deepEqual(f.state.object, before); assert.deepEqual(f.errors, []);
  }
});

test('each external handle adjusts its own parameter through positive/negative rotations, zoom and pan offsets', () => {
  for (const angle of [-Math.PI / 3, 0, Math.PI / 4]) for (const scale of [.5, 1, 2]) {
    for (const [id, target] of [['curve', .28], ['compression', .68], ['perspective', -.2]]) {
      const f = fixture({ angle, scale, ox: 70, oy: 60 }); f.editor.activate();
      const baseline = { ...IDENTITY }, grab = { x: 3, y: -2 };
      const down = f.pointer('pointerdown', f.pointFor(id, baseline, grab));
      assert.equal(down.stopped, true); assert.equal(down.prevented, true); assert.equal(f.editor.dragging, true); assert.equal(f.captured.has(1), true);
      const next = { ...baseline, [id]: target }, move = f.pointer('pointermove', f.pointFor(id, next, grab));
      assert.equal(move.stopped, true); assert.equal(f.changes.length, 1); assert.equal(f.changes[0].mark, true);
      near(f.state.object.placement.surfacePreview[id], target);
      for (const key of ['curve', 'compression', 'perspective']) if (key !== id) near(f.state.object.placement.surfacePreview[key], baseline[key]);
      f.pointer('pointerup', f.pointFor(id, next, grab));
      assert.equal(f.editor.dragging, false); assert.equal(f.captured.size, 0); assert.equal(f.revision, 8); assert.equal(f.confirmed, null); assert.deepEqual(f.errors, []);
    }
  }
});

test('configured parameters are retained while one gesture marks only its first effective change', () => {
  const surface = { enabled: true, curve: -.2, compression: .74, perspective: .12 }, f = fixture({ surface, angle: -.3, scale: 1.4 });
  f.editor.activate(); f.pointer('pointerdown', f.pointFor('curve', surface));
  f.pointer('pointermove', f.pointFor('curve', surface)); assert.equal(f.changes.length, 0);
  f.pointer('pointermove', f.pointFor('curve', { ...surface, curve: .1 }));
  f.pointer('pointermove', f.pointFor('curve', { ...surface, curve: .3 }));
  assert.deepEqual(f.changes.map(change => change.mark), [true, false]);
  near(f.state.object.placement.surfacePreview.compression, .74); near(f.state.object.placement.surfacePreview.perspective, .12);
  assert.equal(f.revision, 8);
});

test('a clamped no-op keeps the first revision mark available for a later valid drag', () => {
  const surface = { enabled: true, curve: .55, compression: .8, perspective: 0 }, f = fixture({ surface });
  f.editor.activate(); f.pointer('pointerdown', f.pointFor('curve', surface));
  const hit = f.pointFor('curve', surface);
  f.pointer('pointermove', { x: hit.x, y: hit.y - 100 });
  assert.equal(f.changes.length, 0); assert.equal(f.revision, 7); assert.deepEqual(f.confirmed, { revision: 7 });
  f.pointer('pointermove', f.pointFor('curve', { ...surface, curve: .35 }));
  assert.equal(f.changes.length, 1); assert.equal(f.changes[0].mark, true); near(f.changes[0].settings.curve, .35);
});

test('compression and perspective clamp to supported limits without mutating other parameters', () => {
  for (const [id, value, expected] of [['compression', -1, .45], ['compression', 2, 1], ['perspective', -2, -.25], ['perspective', 2, .25]]) {
    const surface = { enabled: true, curve: .1, compression: .7, perspective: 0 }, f = fixture({ surface });
    f.editor.activate(); f.pointer('pointerdown', f.pointFor(id, surface));
    // Build an unclamped control target algebraically, without asking the
    // preview validator to accept an intentionally out-of-range configuration.
    const anchor = f.pointFor(id, surface), g = f.state.geometry;
    const target = id === 'compression' ? { x: anchor.x, y: anchor.y + (value - surface.compression) / 2 * g.height }
      : { x: anchor.x - (value - surface.perspective) / 4 * g.width, y: anchor.y };
    f.pointer('pointermove', target); near(f.state.object.placement.surfacePreview[id], expected);
    near(f.state.object.placement.surfacePreview.curve, .1);
  }
});

test('body movement, pan mode and unrelated pointers are not consumed by surface controls', () => {
  const f = fixture(); f.editor.activate();
  for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
    const event = f.pointer(type, { x: f.state.geometry.cx, y: f.state.geometry.cy }); assert.equal(event.stopped, undefined); assert.equal(event.prevented, undefined);
  }
  for (const flag of ['busy', 'dragging', 'panMode', 'spacePanning']) {
    f.state[flag] = true; const event = f.pointer('pointerdown', f.pointFor('curve')); assert.equal(event.stopped, undefined); assert.equal(f.editor.dragging, false); f.state[flag] = false;
  }
  f.state.editorTool = 'pan'; assert.equal(f.pointer('pointerdown', f.pointFor('curve')).stopped, undefined); delete f.state.editorTool;
  f.pointer('pointerdown', f.pointFor('curve'));
  const second = f.pointer('pointermove', { x: 0, y: 0 }, { pointerId: 2 }); assert.equal(second.stopped, undefined); assert.equal(f.changes.length, 0);
  f.pointer('pointerup', f.pointFor('curve')); assert.deepEqual(f.errors, []);
});

test('busy changes and canceled/lost captures finish once and allow the next gesture', () => {
  for (const cancel of ['pointercancel', 'lostpointercapture', 'busy', 'dragging']) {
    const f = fixture(); f.editor.activate(); f.pointer('pointerdown', f.pointFor('curve'));
    f.pointer('pointermove', f.pointFor('curve', { ...IDENTITY, curve: .2 })); const before = f.finishes;
    if (cancel === 'busy' || cancel === 'dragging') { f.state[cancel] = true; f.editor.sync(); f.state[cancel] = false; }
    else f.pointer(cancel, f.pointFor('curve'));
    assert.equal(f.editor.dragging, false); assert.equal(f.captured.size, 0); assert.equal(f.finishes, before + 1);
    f.pointer('pointerup', f.pointFor('curve')); assert.equal(f.finishes, before + 1);
    f.pointer('pointerdown', f.pointFor('compression')); assert.equal(f.editor.dragging, true); f.editor.deactivate(); assert.equal(f.editor.dragging, false);
    assert.deepEqual(f.errors, []);
  }
});

test('object/project switches and deselection automatically deactivate without editing the next object', () => {
  for (const change of ['object', 'project', 'selected']) {
    const f = fixture(); f.editor.activate(); f.pointer('pointerdown', f.pointFor('curve'));
    if (change === 'object') f.state.object = { id: 'logo-b', placement: {} };
    if (change === 'project') f.state.projectId = 'project-b';
    if (change === 'selected') f.state.selected = false;
    f.editor.sync(); assert.equal(f.editor.active, false); assert.equal(f.editor.dragging, false); assert.equal(f.captured.size, 0);
    f.pointer('pointermove', { x: 0, y: 0 }); assert.equal(f.changes.length, 0); assert.equal(f.revision, 7);
  }
});

test('camera-only changes and fixed CSS-sized handles/labels do not write surface settings', () => {
  const f = fixture(), before = structuredClone(f.state.object); f.editor.activate();
  for (const scale of [.5, 1, 2]) {
    f.state.scene.scale = scale; f.state.scene.ox = 50; f.state.scene.oy = 40;
    const drawing = f.drawing(); assert.equal(drawing.circles.length, 3); assert.equal(drawing.labels.length, 3);
    for (let i = 0; i < drawing.circles.length; i++) {
      const point = f.pointFor(['curve', 'compression', 'perspective'][i]); near(drawing.circles[i].x, point.x); near(drawing.circles[i].y, point.y); near(drawing.circles[i].radius * scale, 6);
      assert.ok(parseFloat(drawing.labels[i].font) * scale >= 14 - 1e-8);
    }
  }
  assert.deepEqual(f.state.object, before); assert.equal(f.changes.length, 0); assert.equal(f.revision, 7);
});

test('a camera change during handle capture ends the gesture without turning view movement into a surface edit', () => {
  for (const change of [{ scale: 1.5 }, { ox: 180, oy: 160 }]) {
    const f = fixture(), before = structuredClone(f.state.object); f.editor.activate();
    f.pointer('pointerdown', f.pointFor('curve')); Object.assign(f.state.scene, change); f.editor.sync();
    assert.equal(f.editor.dragging, false); assert.equal(f.captured.size, 0);
    f.pointer('pointermove', { x: 400, y: 300 }); assert.equal(f.changes.length, 0); assert.equal(f.revision, 7); assert.deepEqual(f.state.object, before);
  }
});

test('offscreen handle relocation remains inside the viewport and does not jump on a stationary drag', () => {
  const f = fixture(); f.state.scene.ox = -290; f.state.scene.oy = -160; f.editor.activate();
  const drawing = f.drawing();
  for (const circle of drawing.circles) {
    const x = circle.x * f.state.scene.scale + f.state.scene.ox, y = circle.y * f.state.scene.scale + f.state.scene.oy;
    assert.ok(x >= 0 && x <= f.state.scene.width && y >= 0 && y <= f.state.scene.height);
  }
  const curve = drawing.circles[0]; f.pointer('pointerdown', curve); f.pointer('pointermove', curve);
  assert.equal(f.changes.length, 0); assert.equal(f.revision, 7);
});

test('invalid existing settings are reported and a blocked activation does not enter editing mode', () => {
  const invalid = fixture({ surface: { enabled: true, curve: 1, compression: .7, perspective: 0 } });
  assert.equal(invalid.editor.activate(), false); assert.equal(invalid.editor.active, false); assert.equal(invalid.errors.length, 1); assert.equal(invalid.changes.length, 0);
  const f = fixture(); f.state.busy = true; assert.equal(f.editor.activate(), false); assert.equal(f.editor.active, false); assert.equal(f.finishes, 0);
});
