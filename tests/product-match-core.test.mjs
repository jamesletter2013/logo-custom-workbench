import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogueReferences, rankProductMatches, normalizeProductCrop } from '../web/product-match-core.js';

const product = (id, overrides = {}) => ({
  id, sku: '0015b', name: `商品 ${id}`, variant: '白色', category: '勺',
  image: `assets/${id}.webp`, thumbnail: `assets/${id}-thumb.webp`, ...overrides,
});
const rankedReferences = products => catalogueReferences(products).map((reference, index) => ({ ...reference, id: `hash-${index}` }));

test('all product views are flattened; same SKU variants and shared photos remain distinct', () => {
  const products = [product('white', { views: [
    { id: 'front', label: '正面', image: 'assets/shared.webp', thumbnail: 'assets/front-thumb.webp' },
    { id: 'back', label: '背面', image: 'assets/back.webp' },
  ] }), product('blue', { variant: '青花', views: [{ id: 'front', image: 'assets/shared.webp' }] })];
  const before = structuredClone(products), references = catalogueReferences(products);
  assert.deepEqual(references.map(reference => [reference.productId, reference.viewId, reference.variant]), [
    ['white', 'front', '白色'], ['white', 'back', '白色'], ['blue', 'front', '青花'],
  ]);
  assert.equal(references[0].sku, '0015b');
  assert.equal(references[0].label, '正面');
  assert.equal(references[0].productName, '商品 white');
  assert.equal(references[1].thumbnail, references[1].image);
  assert.equal(references[0].image, references[2].image);
  assert.notEqual(references[0].sourceKey, references[2].sourceKey);
  assert.deepEqual(products, before);
});

test('first valid product/view mapping wins, and default images support templates without views', () => {
  const embedded = 'data:image/png;base64,iVBORw0KGgo=';
  const references = catalogueReferences([
    product('multi', { views: [
      { id: 'front', image: 'javascript:alert(1)' },
      { id: 'front', image: 'assets/valid.webp' },
      { id: 'front', image: 'assets/duplicate.webp' },
    ] }),
    product('multi', { defaultViewId: 'front', image: 'assets/late.webp' }),
    product('template', { defaultViewId: 'local-view', image: embedded, thumbnail: null, views: [] }),
    product('no-view-id'),
  ]);
  assert.deepEqual(references.map(reference => [reference.productId, reference.viewId, reference.image]), [
    ['multi', 'front', 'assets/valid.webp'], ['template', 'local-view', embedded],
    ['no-view-id', 'no-view-id', 'assets/no-view-id.webp'],
  ]);
  assert.equal(references[1].thumbnail, embedded);
  assert.equal(references[1].label, '默认视角');
});

test('invalid catalogue entries and executable image URLs are ignored without accepting malformed views', () => {
  for (const value of [null, undefined, {}, 'catalogue', 7]) assert.deepEqual(catalogueReferences(value), []);
  const unsafe = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\nscript:alert(1)',
    'data:text/html;base64,YQ==', 'data:image/svg+xml;base64,YQ==', 'file:///tmp/photo.png', '\\evil\\photo', 'https://'];
  const input = [null, [], {}, { image: 'photo.png' }, { id: 'x' }, { id: 1, image: 'photo.png' },
    ...unsafe.map((image, index) => product(`unsafe-${index}`, { image })),
    product('valid', { image: 'https://example.com/商品 图.jpg', thumbnail: 'javascript:alert(1)' }),
    product('invalid-views', { views: [null, 1, [], { id: 'v' }, { image: 'photo.png' }] }),
  ];
  const out = catalogueReferences(input);
  assert.deepEqual(out.map(reference => reference.productId), ['valid', 'invalid-views']);
  assert.equal(out[0].thumbnail, out[0].image);
});

test('rank keeps the nearest view per product and ranks variants independently without confidence claims', () => {
  const references = rankedReferences([
    product('white', { views: [{ id: 'front', image: 'front.jpg' }, { id: 'back', image: 'back.jpg' }] }),
    product('blue', { variant: '青花' }), product('bowl', { sku: 'KDLWW80', category: '碗' }),
  ]);
  const matches = [
    { id: 'hash-0', distance: .7 }, { id: 'hash-1', distance: .2 },
    { id: 'hash-2', distance: .3 }, { id: 'hash-3', distance: 2.5 },
  ];
  const before = structuredClone({ references, matches }), out = rankProductMatches(references, matches);
  assert.deepEqual(out.map(candidate => [candidate.productId, candidate.viewId, candidate.distance]), [
    ['white', 'back', .2], ['blue', 'blue', .3], ['bowl', 'bowl', 2.5],
  ]);
  assert.equal(out[0].image, 'back.jpg');
  assert.equal(out[1].variant, '青花');
  assert.equal(out[2].distance, 2.5, 'even a distant candidate stays reviewable; no same-product threshold is invented');
  for (const candidate of out) for (const key of ['accuracy', 'confidence', 'sameProduct', 'order']) assert.equal(key in candidate, false);
  assert.deepEqual({ references, matches }, before);
});

test('one native image hash maps to every product that shares that photo', () => {
  const references = catalogueReferences([
    product('white', { image: 'shared.jpg' }), product('blue', { image: 'shared.jpg', variant: '青花' }),
  ]).map(reference => ({ ...reference, id: 'same-content-hash' }));
  const out = rankProductMatches(references, [{ id: 'same-content-hash', distance: 0 }]);
  assert.deepEqual(out.map(candidate => candidate.productId), ['white', 'blue']);
  assert.deepEqual(out.map(candidate => candidate.distance), [0, 0]);
});

test('invalid native matches are ignored; duplicate matches use their minimum and ties use catalogue order', () => {
  const references = rankedReferences([product('first'), product('second'), product('third')]);
  const out = rankProductMatches([...references, null, {}, { ...references[0], productId: '', id: 'bad' }], [
    null, {}, { id: 'unknown', distance: 0 }, { id: 'hash-0', distance: NaN },
    { id: 'hash-0', distance: Infinity }, { id: 'hash-0', distance: -1 }, { id: 'hash-0', distance: '0' },
    { id: 'hash-2', distance: .5 }, { id: 'hash-1', distance: .5 },
    { id: 'hash-0', distance: .8 }, { id: 'hash-0', distance: .5 }, { id: 'bad', distance: 0 },
  ]);
  assert.deepEqual(out.map(candidate => candidate.productId), ['first', 'second', 'third']);
  assert.deepEqual(rankProductMatches(references, null), []);
  assert.deepEqual(rankProductMatches(null, [{ id: 'hash-0', distance: 0 }]), []);
});

test('result limit applies after product grouping and rejects invalid limits', () => {
  const references = rankedReferences(Array.from({ length: 8 }, (_, index) => product(`p${index}`)));
  const matches = references.map(reference => ({ id: reference.id, distance: 1 }));
  assert.equal(rankProductMatches(references, matches).length, 5);
  assert.equal(rankProductMatches(references, matches, { limit: 2 }).length, 2);
  assert.deepEqual(rankProductMatches(references, matches, { limit: 0 }), []);
  for (const limit of [-1, 1.5, NaN, Infinity, '5']) assert.throws(() => rankProductMatches(references, matches, { limit }), RangeError);
});

test('crops include fractional touched pixels, clamp to the image and do not mutate the selection', () => {
  const crop = { x: -1.2, y: 2.7, width: 8.1, height: 10.5 }, before = structuredClone(crop);
  assert.deepEqual(normalizeProductCrop(crop, 10, 8), { x: 0, y: 2, width: 7, height: 6 });
  assert.deepEqual(normalizeProductCrop({ x: 4.2, y: 1.2, width: .1, height: .1 }, 10, 8), { x: 4, y: 1, width: 1, height: 1 });
  assert.deepEqual(normalizeProductCrop(null, 10, 8), { x: 0, y: 0, width: 10, height: 8 });
  assert.deepEqual(normalizeProductCrop(undefined, 10, 8), { x: 0, y: 0, width: 10, height: 8 });
  assert.deepEqual(crop, before);
});

test('invalid or nonintersecting crops fail before creating an empty canvas', () => {
  const valid = { x: 0, y: 0, width: 1, height: 1 };
  for (const size of [[0, 1], [-1, 4], [1.5, 3], [NaN, 3], [3, Infinity], ['3', 3]]) {
    assert.throws(() => normalizeProductCrop(valid, ...size), RangeError);
  }
  for (const crop of [[], {}, { ...valid, x: NaN }, { ...valid, width: 0 }, { ...valid, height: -1 },
    { ...valid, x: 10 }, { ...valid, y: 8 }, { ...valid, x: -2 }, { ...valid, y: -2 },
    { ...valid, x: Number.MAX_VALUE, width: Number.MAX_VALUE }]) {
    assert.throws(() => normalizeProductCrop(crop, 10, 8), RangeError);
  }
});

test('reference identities and source-photo metadata survive flattening and ranking without trusting invalid hashes',()=>{
  const searchId='ab'.repeat(32),replacement='cd'.repeat(32);
  const products=[product('photos',{catalogEntryKind:'reference-photo',sourceFile:'旧名.jpg',views:[
    {id:'front',image:'photo.jpg',thumbnail:'photo-thumb.webp',searchId:searchId.toUpperCase(),sourceFile:'原始目录/正面.jpg'},
    {id:'back',image:'back.jpg',searchId:'javascript:fake-hash'},
  ]}),product('flat',{searchId,sourceFile:'本地.png',catalogEntryKind:'reference-photo'})];
  const references=catalogueReferences(products);
  assert.equal(references[0].searchId,searchId);assert.equal(references[0].sourceFile,'原始目录/正面.jpg');
  assert.equal(references[0].catalogEntryKind,'reference-photo');assert.equal('searchId' in references[1],false);
  assert.equal(references[1].sourceFile,'旧名.jpg');assert.equal(references[2].searchId,searchId);
  const ranked=rankProductMatches(references.map(ref=>({...ref,id:ref.searchId||'dynamic-id'})),[{id:searchId,distance:.1}]);
  assert.equal(ranked[0].sourceFile,references[0].sourceFile);assert.equal(ranked[0].searchId,searchId);
  products[0].views[0].searchId=replacement;
  assert.notEqual(catalogueReferences(products)[0].sourceKey,references[0].sourceKey,'updated declared bytes invalidate a prior dynamic identity');
  products[0].views[0].searchId=searchId;products[0].views[0].thumbnail='other-thumb.webp';
  assert.notEqual(catalogueReferences(products)[0].sourceKey,references[0].sourceKey,'changed source thumbnail cannot reuse old preparation');
});
