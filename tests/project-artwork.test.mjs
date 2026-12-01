import test from 'node:test';
import assert from 'node:assert/strict';
import { ARTWORK_FIELDS, MAX_ARTWORKS, createArtwork, activeArtwork, hydrateProject } from '../web/project-artwork.js';

const legacy = () => ({
  schema: 'logo-workbench/1', id: 'project-old', orderNo: 'ORDER-1', customerName: '客户',
  productId: 'catalog-0015b-white', productViewId: 'view2',
  templateSnapshot: { id: 'catalog-0015b-white', image: 'data:image/jpeg;base64,AA==', calibrated: false },
  logoData: 'data:image/png;base64,AA==', logoOriginalData: 'data:image/png;base64,AQ==',
  logoName: '旧店名', logoSource: 'text', textLogo: { content: '聚宝盆柴火桩', fontVersion: 'a'.repeat(64) },
  logoEdit: { crop: { x: 1, y: 2, width: 40, height: 10 } }, logoNeedsCleanup: false,
  traceOptions: { threshold: 196, invert: false, speckle: 0, maxSize: 2400 },
  placement: { widthMm: 50, heightMm: 10.125, x: -17.75, y: 8.5, rotation: 37, color: '#888888', opacity: .65, lockRatio: false, freePosition: false },
  viewPlacements: { view1: { x: 4.2, y: -3 }, view2: { x: -17.75, y: 8.5 } },
  revision: 18, confirmed: { revision: 18, person: '经办人', sizeReviewed: true, at: '2026-11-30T00:00:00Z' },
  createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z',
});

test('legacy migration retains exact artwork data, confirmation, and photo snapshot', () => {
  const input = legacy(), before = structuredClone(input), project = hydrateProject(input), object = activeArtwork(project);
  assert.equal(project.schema, 'logo-workbench/2');
  assert.equal(project.objects.length, 1);
  assert.equal(project.activeObjectId, object.id);
  const addedDefaults = { appearanceMode: 'mono', logoColorData: null, foodMotif: null };
  for (const field of ARTWORK_FIELDS) assert.deepEqual(object[field], Object.hasOwn(input, field) ? input[field] : addedDefaults[field], field);
  for (const field of ['id', 'orderNo', 'customerName', 'productId', 'productViewId', 'templateSnapshot', 'revision', 'confirmed', 'createdAt', 'updatedAt']) {
    assert.deepEqual(project[field], input[field], field);
  }
  assert.deepEqual(input, before);
  object.placement.x = 90; object.textLogo.content = '修改后'; project.templateSnapshot.calibrated = true;
  assert.deepEqual(input, before, 'nested records must not share ownership with the input');
});

test('active facade reads and writes the selected object without divergent top-level copies', () => {
  const a = createArtwork({ id: 'a', logoName: '文字' }), b = createArtwork({ id: 'b', logoName: '饺子图标' });
  const project = hydrateProject({ schema: 'logo-workbench/2', objects: [a, b], activeObjectId: 'a' });
  assert.equal(project.logoName, '文字');
  project.logoName = '第一件'; project.placement.x = 12;
  assert.equal(project.objects[0].logoName, '第一件'); assert.equal(project.objects[0].placement.x, 12);
  project.activeObjectId = 'b';
  assert.equal(project.logoName, '饺子图标');
  project.logoName = '第二件'; project.placement = { widthMm: 8, heightMm: 6, x: -2, y: 3 };
  assert.equal(project.objects[1].logoName, '第二件'); assert.equal(project.objects[1].placement.x, -2);
  assert.equal(project.objects[0].logoName, '第一件'); assert.equal(project.objects[0].placement.x, 12);
});

test('JSON and structuredClone serialize canonical objects only and rehydrate losslessly', () => {
  const project = hydrateProject(legacy());
  project.objects.push(createArtwork({ id: 'dumpling-icon', logoName: '饺子' }));
  project.activeObjectId = 'dumpling-icon'; project.logoData = 'data:image/png;base64,Ag==';
  for (const field of ARTWORK_FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(project, field);
    assert.equal(descriptor.enumerable, false); assert.equal(descriptor.configurable, true);
    assert.equal(typeof descriptor.get, 'function'); assert.equal(typeof descriptor.set, 'function');
  }
  const copied = structuredClone(project), json = JSON.parse(JSON.stringify(project));
  assert.deepEqual(copied, json);
  for (const field of ARTWORK_FIELDS) { assert.equal(Object.hasOwn(copied, field), false); assert.equal(Object.hasOwn(json, field), false); }
  assert.equal(json.objects.length, 2); assert.equal(json.objects[1].logoData, project.logoData);
  const restored = hydrateProject(json);
  assert.equal(restored.logoName, '饺子'); assert.equal(restored.logoData, 'data:image/png;base64,Ag==');
  assert.deepEqual(structuredClone(restored), copied);
});

test('old empty projects receive one usable empty placeholder with independent defaults', () => {
  const project = hydrateProject({ schema: 'logo-workbench/1', id: 'blank', revision: 1, confirmed: null });
  assert.equal(project.objects.length, 1); assert.equal(project.logoData, null); assert.equal(project.logoSource, 'image');
  assert.equal(project.appearanceMode, 'mono'); assert.equal(project.logoColorData, null);
  assert.deepEqual(project.traceOptions, { threshold: 200, invert: false, speckle: 0, maxSize: 2400 });
  assert.deepEqual(project.placement, { widthMm: 40, heightMm: 10, x: 0, y: 0, rotation: 0, color: '#7b7b7b', opacity: .8, lockRatio: true, freePosition: true });
  assert.deepEqual(project.viewPlacements, {});
  const other = createArtwork(); other.placement.x = 5; other.traceOptions.threshold = 1; other.viewPlacements.view1 = { x: 2, y: 3 };
  assert.equal(project.placement.x, 0); assert.equal(project.traceOptions.threshold, 200); assert.deepEqual(project.viewPlacements, {});
  assert.notEqual(project.activeObjectId, other.id);
});

test('each object retains its frozen original-color asset and appearance mode through JSON and legacy migration', () => {
  const colored = createArtwork({ id: 'color-logo', logoData: 'data:image/png;base64,AA==', logoColorData: 'data:image/png;base64,AQ==', appearanceMode: 'color' });
  const mono = createArtwork({ id: 'mono-logo', logoData: 'data:image/png;base64,Ag==' });
  const project = hydrateProject({ schema: 'logo-workbench/2', objects: [colored, mono], activeObjectId: colored.id });
  assert.equal(project.appearanceMode, 'color'); assert.equal(project.logoColorData, colored.logoColorData);
  project.activeObjectId = mono.id;
  assert.equal(project.appearanceMode, 'mono'); assert.equal(project.logoColorData, null);
  project.logoColorData = 'data:image/png;base64,Aw==';
  assert.equal(project.objects[0].logoColorData, colored.logoColorData);
  const packet = JSON.parse(JSON.stringify(project)), restored = hydrateProject(packet);
  assert.equal(Object.hasOwn(packet, 'appearanceMode'), false);
  assert.equal(Object.hasOwn(packet, 'logoColorData'), false);
  assert.deepEqual(structuredClone(restored), structuredClone(project));
  assert.equal(restored.objects[0].appearanceMode, 'color');
  const legacyColor = hydrateProject({ ...legacy(), logoSource: 'image', textLogo: null, appearanceMode: 'color', logoColorData: colored.logoColorData });
  assert.equal(legacyColor.appearanceMode, 'color'); assert.equal(legacyColor.logoColorData, colored.logoColorData);
  const oldCanonical = hydrateProject({ schema: 'logo-workbench/2', objects: [{ id: 'old', logoData: mono.logoData }], activeObjectId: 'old' });
  assert.equal(oldCanonical.appearanceMode, 'mono'); assert.equal(oldCanonical.logoColorData, null);
});

test('supplied nested placement is preserved exactly instead of silently merging defaults', () => {
  const placement = { widthMm: 50, heightMm: 10, x: 0, y: -1, rotation: 9 };
  const object = createArtwork({ id: 'exact', placement });
  assert.deepEqual(object.placement, placement);
  assert.notEqual(object.placement, placement);
  assert.equal(Object.hasOwn(object.placement, 'freePosition'), false);
});

test('canonical records retain valid selection and safely select the first object when missing', () => {
  const objects = [createArtwork({ id: 'first' }), createArtwork({ id: 'second' })];
  const selected = hydrateProject({ schema: 'logo-workbench/2', objects, activeObjectId: 'second', confirmed: { revision: 4 } });
  assert.equal(activeArtwork(selected).id, 'second'); assert.deepEqual(selected.confirmed, { revision: 4 });
  for (const activeObjectId of [undefined, null, 'deleted']) {
    const restored = hydrateProject({ schema: 'logo-workbench/2', objects, activeObjectId });
    assert.equal(restored.activeObjectId, 'first'); assert.equal(activeArtwork(restored).id, 'first');
  }
  assert.equal(activeArtwork(null), null); assert.equal(activeArtwork({ objects: [] }), null);
});

test('unknown schema and malformed canonical objects are rejected rather than dropping content', () => {
  for (const input of [null, [], {}, { schema: 'logo-workbench/3' }, { schema: 'logo-workbench/2' },
    { schema: 'logo-workbench/2', objects: [] }, { schema: 'logo-workbench/2', objects: {} },
    { schema: 'logo-workbench/2', objects: [null] }, { schema: 'logo-workbench/2', objects: [[]] },
    { schema: 'logo-workbench/2', objects: [{}] }, { schema: 'logo-workbench/2', objects: [{ id: '' }] },
    { schema: 'logo-workbench/2', objects: [{ id: 'with spaces' }] },
    { schema: 'logo-workbench/2', objects: [{ id: '<script>' }] },
    { schema: 'logo-workbench/2', objects: [{ id: 'same' }, { id: 'same' }] },
    { schema: 'logo-workbench/2', objects: Array.from({ length: MAX_ARTWORKS + 1 }, (_, i) => ({ id: 'object-' + i })) },
  ]) assert.throws(() => hydrateProject(input));
  assert.equal(hydrateProject({ schema: 'logo-workbench/2', objects: Array.from({ length: MAX_ARTWORKS }, (_, i) => ({ id: 'object-' + i })) }).objects.length, MAX_ARTWORKS);
  for (const overrides of [null, [], { id: null }, { id: '' }, { id: 'a'.repeat(129) }]) assert.throws(() => createArtwork(overrides));
});

test('canonical objects override stale legacy fields and repeated hydration stays canonical', () => {
  const source = { schema: 'logo-workbench/2', objects: [createArtwork({ id: 'current', logoName: '保留', placement: { x: 3, y: 4 } })], activeObjectId: 'current', logoName: '旧副本', placement: { x: 100, y: 200 } };
  const first = hydrateProject(source), second = hydrateProject(first);
  assert.equal(first.logoName, '保留'); assert.deepEqual(first.placement, { x: 3, y: 4 });
  assert.deepEqual(structuredClone(first), structuredClone(second));
  second.logoName = '独立'; assert.equal(first.logoName, '保留');
});
