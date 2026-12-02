import test from 'node:test';
import assert from 'node:assert/strict';
import { toHPGL, toSVG } from '../web/trace-core.js';

const rect = (x, y, width, height) => [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]];
const trace = (rings, holes, bounds = { minX: 0, minY: 0, maxX: 40, maxY: 40, width: 40, height: 40 }) => ({
  rings, ringInfo: holes.map(isHole => ({ isHole })), bounds,
});
const physicalOptions = source => ({ widthMm: source.bounds.width, heightMm: source.bounds.height, smallDetail: 'auto' });
const zeroCleanup = { filledHoles: 0, removedSpecks: 0, removedNestedRings: 0, total: 0, gridMm: .025 };
const hpglPaths = text => {
  const paths = [];
  let current = null;
  for (const token of text.split(';').map(value => value.trim())) {
    if (token.startsWith('PU')) {
      if (current?.length > 1) paths.push(current);
      const coordinates = token.slice(2).split(',').map(Number);
      current = token.length > 2 ? [coordinates] : null;
    } else if (token.startsWith('PD')) {
      const coordinates = token.slice(2).split(',').map(Number);
      for (let i = 0; i < coordinates.length; i += 2) current.push(coordinates.slice(i, i + 2));
    }
  }
  return paths;
};

test('auto resolves 652 collapsed microholes and specks without changing the source or visible contours', () => {
  const rings = [rect(0, 0, 40, 40), rect(9, 9, 22, 22)], holes = [false, true];
  for (let i = 0; i < 326; i++) {
    const x = (i % 25) * .05 + .003, y = Math.floor(i / 25) * .05 + .003;
    rings.push(rect(1 + x, 1 + y, .004, .004)); holes.push(true);
    rings.push(rect(10 + x, 10 + y, .004, .004)); holes.push(false);
  }
  const source = trace(rings, holes), original = structuredClone(source);
  const result = toHPGL(source, physicalOptions(source));
  assert.deepEqual(result.cleanup, { filledHoles: 326, removedSpecks: 326, removedNestedRings: 0, total: 652, gridMm: .025 });
  assert.equal(result.paths, 2);
  assert.equal(result.widthMm, 40); assert.equal(result.heightMm, 40);
  assert.equal(result.text, toHPGL(trace(rings.slice(0, 2), holes.slice(0, 2)), { widthMm: 40 }).text);
  assert.deepEqual(source, original);
  assert.deepEqual(toHPGL(source, physicalOptions(source)), result, 'repeat exports are deterministic');
});

test('strict remains the default and reports the physical size rather than asking for a designer', () => {
  const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, .004, .004)], [false, true]);
  for (const smallDetail of [undefined, 'strict']) {
    assert.throws(() => toHPGL(source, { widthMm: 40, smallDetail }), error => {
      assert.equal(error.code, 'DETAIL_TOO_SMALL');
      assert.match(error.message, /0\.025 mm/);
      assert.match(error.message, /0\.004 × 0\.004 mm/);
      assert.doesNotMatch(error.message, /设计/);
      return true;
    });
  }
  assert.throws(() => toSVG(source, { widthMm: 40 }), error => error.code === 'DETAIL_TOO_SMALL');
  assert.throws(() => toHPGL(source, { smallDetail: 'ignore' }), error => error.code === 'INVALID_DETAIL_POLICY');
});

test('representable real counters and even sub-cell details remain byte-identical', () => {
  const source = trace([rect(0, 0, 40, 40), rect(2, 2, .2, .2), rect(4.004, 4.004, .02, .02)], [false, true, true]);
  const strict = toHPGL(source, { widthMm: 40 }), automatic = toHPGL(source, physicalOptions(source));
  assert.equal(automatic.paths, 3);
  assert.equal(automatic.text, strict.text);
  assert.deepEqual(automatic.quantizedRings, strict.quantizedRings);
  assert.deepEqual(automatic.cleanup, zeroCleanup);
});

test('removing an intermediate microhole retains source hole classification and cuts counters first', () => {
  const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, .004, .004), rect(2, 2, .2, .2)], [false, true, true]);
  const result = toHPGL(source, physicalOptions(source)), paths = hpglPaths(result.text);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0], result.quantizedRings[1]);
  assert.deepEqual(paths[1], result.quantizedRings[0]);
});

test('long narrow collapsed ink and counters remain blocked rather than being deleted', () => {
  for (const hole of [false, true]) {
    const source = trace([rect(0, 0, 40, 40), rect(2.003, 2, .004, 2)], [false, hole]);
    const before = structuredClone(source);
    assert.throws(() => toHPGL(source, physicalOptions(source)), error => {
      assert.equal(error.code, 'DETAIL_TOO_SMALL');
      assert.match(error.message, /0\.004 × 2 mm/);
      assert.match(error.message, /细长笔画已保留/);
      return true;
    });
    assert.deepEqual(source, before);
  }
});

test('auto cleanup is limited to one actual grid unit in each axis', () => {
  for (const [width, height] of [[.025, .004], [.004, .025]]) {
    const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, width, height)], [false, true]);
    assert.equal(toHPGL(source, physicalOptions(source)).cleanup.filledHoles, 1);
  }
  for (const [width, height] of [[.0250001, .004], [.004, .0250001]]) {
    const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, width, height)], [false, true]);
    assert.throws(() => toHPGL(source, physicalOptions(source)), error => error.code === 'DETAIL_TOO_SMALL');
  }
});

test('a collapsed microhole removes its nested island even if that island rounds to a valid triangle', () => {
  // The hole's three vertices round onto one diagonal. A strictly contained
  // island straddles the rounding boundary and rounds to three distinct points.
  const hole = [[.49, .49], [1.49, 1.49], [1.49, 1.47], [.49, .49]];
  const island = [[.4999, .499899], [.50005, .4999], [.5002, .5001], [.4999, .499899]];
  const source = trace([rect(0, 0, 10, 10), hole, island], [false, true, false],
    { minX: 0, minY: 0, maxX: 10, maxY: 10, width: 10, height: 10 });
  const result = toHPGL(source, { widthMm: .25, heightMm: .25, smallDetail: 'auto' });
  assert.equal(result.paths, 1);
  assert.deepEqual(result.cleanup, { filledHoles: 1, removedSpecks: 0, removedNestedRings: 1, total: 2, gridMm: .025 });
});

test('nested collapsed candidates are counted once under their outer removed feature', () => {
  const source = trace([rect(0, 0, 40, 40), rect(1.001, 1.001, .01, .01), rect(1.004, 1.004, .002, .002)], [false, true, false]);
  const result = toHPGL(source, physicalOptions(source));
  assert.equal(result.paths, 1);
  assert.deepEqual(result.cleanup, { filledHoles: 1, removedSpecks: 0, removedNestedRings: 1, total: 2, gridMm: .025 });
});

test('auto refuses unclassified collapsed contours and refuses to erase all foreground', () => {
  const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, .004, .004)], [false, true]);
  for (const missing of [undefined, [], [{ isHole: false }, {}]]) {
    assert.throws(() => toHPGL({ ...source, ringInfo: missing }, physicalOptions(source)), error => {
      assert.equal(error.code, 'DETAIL_TOO_SMALL');
      assert.match(error.message, /信息缺失/);
      return true;
    });
  }
  const onlySpeck = trace([rect(0, 0, 1, 1)], [false], { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 });
  assert.throws(() => toHPGL(onlySpeck, { widthMm: .004, heightMm: .004, smallDetail: 'auto' }), error => {
    assert.equal(error.code, 'DETAIL_TOO_SMALL'); assert.match(error.message, /有效笔画/); return true;
  });
});

test('removed boundary specks do not move the original quantization origin or rescale retained artwork', () => {
  const source = trace([rect(0, 0, .004, .004), rect(.014, .014, 10, 10)], [false, false],
    { minX: 0, minY: 0, maxX: 10.014, maxY: 10.014, width: 10.014, height: 10.014 });
  const result = toHPGL(source, physicalOptions(source));
  assert.equal(result.cleanup.removedSpecks, 1);
  assert.equal(Math.min(...result.quantizedRings[0].map(([x]) => x)), 1);
  assert.equal(result.widthMm, 10.025);
});

test('auto SVG and PLT share exact quantized contours under mirror and rotation', () => {
  const source = trace([rect(0, 0, 40, 40), rect(1.003, 1.003, .004, .004), rect(2, 2, .2, .2)], [false, true, true]);
  for (const mirror of [false, true]) for (const rotation of [0, 37, 90, -90]) {
    const options = { ...physicalOptions(source), mirror, rotation };
    const plt = toHPGL(source, options), svg = toSVG(source, options);
    const height = Math.round(plt.heightMm * 40);
    assert.match(svg, new RegExp(`viewBox="0 0 ${Math.round(plt.widthMm * 40)} ${height}"`));
    const path = svg.match(/ d="([^"]+)"/)[1];
    const rings = path.split('Z').map(value => value.trim()).filter(Boolean).map(value =>
      [...value.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(match => [Number(match[1]), Number(match[2])]));
    assert.deepEqual(rings, plt.quantizedRings.map(ring => ring.slice(0, -1).map(([x, y]) => [x, height - y])));
    assert.equal(svg, toSVG(source, options));
  }
});
