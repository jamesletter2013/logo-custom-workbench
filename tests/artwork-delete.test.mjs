import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createArtwork, activeArtwork, hydrateProject } from '../web/project-artwork.js';
import { curveTrace } from '../web/arc-core.js';

const source = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
// Exercise the app's actual handlers with browser services replaced at their
// boundary; the tests do not duplicate the deletion or keyboard logic.
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function appFunction(name) {
  const start = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
  assert.ok(start, `missing app function ${name}`);
  const tail = source.slice(start.index), next = /\n(?:(?:async )?function |canvas\.addEventListener\()/g;
  next.lastIndex = 1; const end = next.exec(tail);
  return tail.slice(0, end ? end.index : tail.length);
}
const handlers = [
  appFunction('selectedArtworks'),
  section('async function saveProject(', 'function sourceTracedArtwork('),
  section('function sourceTracedArtwork(', 'function artworkEntries('),
  section('function syncArtworkPreview(', 'function renderArtworkList('),
  section('function appendArtwork(', 'function clearAllArtwork('),
  section('function endDrag(', 'canvas.addEventListener('),
].join('\n');
const rawTrace = { rings: [[[0, 0], [20, 0], [20, 10], [0, 10], [0, 0]]], bounds: { minX: 0, minY: 0, maxX: 20, maxY: 10, width: 20, height: 10 } };

function fixture({ ids = ['a', 'b', 'c'], active = ids[1] || ids[0] } = {}) {
  const elements = new Map(), timers = new Map(), calls = [], writes = [], errors = [];
  let timerId = 0, dialogOpen = false;
  const element = id => {
    if (!elements.has(id)) elements.set(id, { id, hidden: false, value: 'previous-upload.png', textContent: '', src: 'old-preview', closest: () => null });
    return elements.get(id);
  };
  const objects = ids.map((id, index) => createArtwork({
    id, logoData: `data:image/png;base64,${id}`, logoOriginalData: `original-${id}`,
    logoName: `LOGO ${id}`, viewPlacements: { front: { x: index + 2, y: -index } },
    placement: { ...createArtwork().placement, x: index * 15, rotation: index * 9 },
  }));
  const project = hydrateProject({ schema: 'logo-workbench/2', id: 'order-1', objects, activeObjectId: active, revision: 9, confirmed: { revision: 9, person: '客户' }, updatedAt: '2026-11-30T00:00:00Z' });
  const canvas = element('stageCanvas');
  const context = vm.createContext({
    project, createArtwork, activeArtwork, curveTrace, structuredClone,
    clone: structuredClone, now: () => '2026-12-01T01:00:00.000Z',
    $: element, document: { querySelector: () => dialogOpen ? {} : null }, canvas,
    loading: false, confirmationPending: false, logoPending: false, tracePending: false, productViewPending: false,
    objectSelected: true, selectedArtworkIds: new Set(), objectTransformMode: 'rotate', editorTool: 'select',
    logoUploadGeneration: 5, traceGeneration: 12, logoImage: {}, traceTimer: 88, saveTimer: null,
    storageErrorShown: false, trace: rawTrace,
    drag: { moved: true, mode: 'move', wasSelected: true },
    artworkTraces: new Map(objects.map(object => [object.id, { data: object.logoData, options: JSON.stringify(object.traceOptions), trace: rawTrace }])),
    logoEditor: { close: () => calls.push('close-logo') },
    textLogoEditor: { close: () => calls.push('close-text') },
    arcTool: { active: true, deactivate() { this.active = false; calls.push('deactivate-arc'); } },
    syncInputs: () => calls.push('inputs'), syncStatus: () => calls.push('status'),
    renderStage: () => calls.push('stage'), renderArtworkList: () => calls.push('list'),
    toast: message => calls.push(['toast', message]),
    errorToast: error => errors.push(error),
    setText: (id, text) => { element(id).textContent = text; },
    clearTimeout: id => timers.delete(id),
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    db: async (action, store, value) => writes.push({ action, store, value: structuredClone(value) }),
    runTrace: async () => calls.push('trace'),
  });
  vm.runInContext(handlers, context, { filename: 'app-artwork-delete-handlers.js' });
  return {
    context, calls, writes, errors, element,
    dialog(value) { dialogOpen = value; },
    event(key = 'Delete', overrides = {}) {
      return { key, target: canvas, preventDefault() { this.defaultPrevented = true; }, ...overrides };
    },
    async save() {
      const pending = [...timers.values()]; timers.clear();
      assert.ok(pending.some(timer => timer.delay === 700), 'deletion must schedule its browser draft save');
      for (const timer of pending) await timer.callback();
    },
  };
}

test('Delete removes only the selected object, ends tools, invalidates confirmation, and saves the surviving objects', async () => {
  const f = fixture(), { context: c } = f;
  const surviving = structuredClone(c.project.objects.filter(object => object.id !== 'b'));
  const event = f.event();
  assert.equal(c.deleteArtworkOnKey(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(structuredClone(c.project.objects), surviving);
  assert.equal(c.project.activeObjectId, 'c');
  assert.equal(c.objectSelected, true);
  assert.equal(c.objectTransformMode, 'scale');
  assert.equal(c.drag, null);
  assert.equal(c.arcTool.active, false);
  assert.ok(['close-logo', 'close-text', 'deactivate-arc'].every(call => f.calls.includes(call)));
  assert.equal(c.artworkTraces.has('b'), false);
  assert.equal(c.artworkTraces.has('a'), true);
  assert.equal(c.artworkTraces.has('c'), true);
  assert.equal(c.logoUploadGeneration, 6);
  assert.equal(c.traceGeneration, 13);
  assert.equal(c.project.revision, 10);
  assert.equal(c.project.confirmed, null);
  assert.equal(f.element('logoInput').value, '');
  assert.equal(f.element('logoPreview').src, surviving[1].logoData);
  const repeat = f.event('Delete', { repeat: true });
  assert.equal(c.deleteArtworkOnKey(repeat), false);
  assert.equal(repeat.defaultPrevented, undefined);
  assert.deepEqual(structuredClone(c.project.objects), surviving, 'holding Delete must not cascade through the remaining objects');
  await f.save();
  const saved = f.writes.find(write => write.store === 'projects');
  assert.deepEqual(saved.value.objects, surviving);
  assert.equal(saved.value.revision, 10);
  assert.equal(saved.value.confirmed, null);
  assert.deepEqual(f.errors, []);
});

test('Backspace from an artwork row deletes the last object and leaves a reusable empty placeholder', async () => {
  const f = fixture({ ids: ['only'] }), { context: c } = f;
  const row = { closest: selector => selector === '.artwork-row' ? row : null };
  const event = f.event('Backspace', { target: row });
  assert.equal(c.deleteArtworkOnKey(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(c.project.objects.length, 1);
  assert.notEqual(c.project.activeObjectId, 'only');
  assert.equal(c.project.activeObjectId, c.project.objects[0].id);
  assert.equal(c.project.logoData, null);
  assert.equal(c.project.logoName, '');
  assert.equal(c.trace, null);
  assert.equal(c.logoImage, null);
  assert.equal(c.objectSelected, false);
  assert.equal(c.canRemoveArtwork(), false);
  assert.equal(f.element('logoPreview').hidden, true);
  assert.equal(c.artworkTraces.size, 0);
  const placeholder = c.project.objects[0];
  assert.equal(c.appendArtwork(), placeholder, 'adding again must reuse the empty canonical object');
  assert.equal(c.project.objects.length, 1);
  await f.save();
  const restored = hydrateProject(f.writes.find(write => write.store === 'projects').value);
  assert.equal(restored.objects.length, 1);
  assert.equal(restored.logoData, null);
  assert.deepEqual(f.errors, []);
});

test('editing text or focusing controls never routes Delete or Backspace to artwork removal', () => {
  for (const key of ['Delete', 'Backspace']) {
    for (const target of [
      { tagName: 'INPUT', closest: () => null },
      { tagName: 'TEXTAREA', closest: () => null },
      { tagName: 'SELECT', closest: () => null },
      { tagName: 'DIV', isContentEditable: true, closest: () => null },
      { tagName: 'BUTTON', closest: () => null },
      null,
    ]) {
      const f = fixture(), before = structuredClone(f.context.project);
      const event = f.event(key, { target });
      assert.equal(f.context.deleteArtworkOnKey(event), false);
      assert.equal(event.defaultPrevented, undefined);
      assert.deepEqual(structuredClone(f.context.project), before);
    }
  }
});

test('dialogs, hidden workspace, canceled selection, and each busy state block keyboard and direct removal', async () => {
  const cases = [
    f => f.dialog(true),
    f => { f.element('workspaceView').hidden = true; },
    f => { f.context.objectSelected = false; },
    ...['loading', 'logoPending', 'tracePending', 'productViewPending'].map(flag => f => { f.context[flag] = true; }),
  ];
  for (const configure of cases) {
    const f = fixture(), before = structuredClone(f.context.project);
    configure(f);
    const event = f.event();
    assert.equal(f.context.deleteArtworkOnKey(event), false);
    assert.equal(event.defaultPrevented, undefined);
    assert.deepEqual(structuredClone(f.context.project), before);
    if (!f.element('workspaceView').hidden && !f.context.document.querySelector('dialog[open]')) {
      await f.context.removeArtwork();
      assert.deepEqual(structuredClone(f.context.project), before);
      assert.equal(f.calls.length, 0);
    }
  }
});

test('repeated, composed, modified, consumed, and unrelated key events do not delete', () => {
  const cases = [
    { repeat: true }, { isComposing: true }, { ctrlKey: true }, { metaKey: true },
    { altKey: true }, { defaultPrevented: true }, { key: 'Enter' }, { key: 'ArrowLeft' },
  ];
  for (const overrides of cases) {
    const f = fixture(), before = structuredClone(f.context.project);
    const event = f.event('Delete', overrides);
    assert.equal(f.context.deleteArtworkOnKey(event), false);
    assert.equal(!!event.defaultPrevented, !!overrides.defaultPrevented);
    assert.deepEqual(structuredClone(f.context.project), before);
    assert.equal(f.calls.length, 0);
  }
});

test('a stale active ID or empty active object cannot delete a fallback object', async () => {
  for (const empty of [false, true]) {
    const f = fixture(), { context: c } = f;
    if (empty) c.project.logoData = null;
    else c.project.activeObjectId = 'deleted-id';
    const before = structuredClone(c.project);
    assert.equal(c.canRemoveArtwork(), false);
    assert.equal(c.deleteArtworkOnKey(f.event()), false);
    await c.removeArtwork();
    assert.deepEqual(structuredClone(c.project), before);
    assert.equal(f.calls.length, 0);
  }
});

test('Delete removes every selected artwork in one revision and saves only the untouched survivor', async () => {
  const f = fixture(), { context: c } = f;
  c.selectedArtworkIds = new Set(['a', 'b']);
  const survivor = structuredClone(c.project.objects.find(object => object.id === 'c'));
  const event = f.event();
  assert.equal(c.deleteArtworkOnKey(event), true);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(structuredClone(c.project.objects), [survivor]);
  assert.equal(c.project.activeObjectId, 'c');
  assert.equal(c.project.revision, 10);
  assert.equal(c.project.confirmed, null);
  assert.equal(c.artworkTraces.has('a'), false);
  assert.equal(c.artworkTraces.has('b'), false);
  assert.equal(c.artworkTraces.has('c'), true);
  assert.deepEqual(Array.from(c.selectedArtworks(), object => object.id), ['c']);
  await f.save();
  assert.deepEqual(f.writes.find(write => write.store === 'projects').value.objects, [survivor]);
  assert.deepEqual(f.errors, []);
});

test('deleting a full multi-selection leaves an empty reusable object and clears the export name', async () => {
  const f = fixture(), { context: c } = f;
  c.selectedArtworkIds = new Set(c.project.objects.map(object => object.id));
  c.project.logoExportName = '旧店名';
  assert.equal(c.deleteArtworkOnKey(f.event('Backspace')), true);
  assert.equal(c.project.objects.length, 1);
  assert.equal(c.project.logoData, null);
  assert.equal(c.project.logoExportName, '');
  assert.equal(c.objectSelected, false);
  assert.equal(c.project.revision, 10);
  assert.equal(c.artworkTraces.size, 0);
  assert.deepEqual(Array.from(c.selectedArtworks()), []);
  assert.equal(c.appendArtwork(), c.project.objects[0]);
  await f.save();
  assert.equal(hydrateProject(f.writes.find(write => write.store === 'projects').value).logoData, null);
  assert.deepEqual(f.errors, []);
});
