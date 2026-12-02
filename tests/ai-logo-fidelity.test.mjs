import test from 'node:test';
import assert from 'node:assert/strict';
import {traceRaster} from '../web/trace-core.js';
import {compareAILogoFidelity} from '../web/ai-logo-fidelity.js';

const options = {threshold: 200, speckle: 0, maxSize: 1600, subpixel: true, simplify: .08};
function trace(width, height, draw) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(draw(x, y) ? [0,0,0,255] : [255,255,255,255], (y * width + x) * 4);
  return traceRaster({width, height, data}, options);
}
const rect = (x,y,left,top,width,height) => x >= left && x < left + width && y >= top && y < top + height;
function mark(x, y, {icon = true, english = true, texture = false} = {}) {
  const circle = (x - 24) ** 2 + (y - 31) ** 2;
  if (icon && circle >= 36 && circle < 144) return true;
  for (let i = 0; i < 4; i++) {
    const left = 53 + i * 40;
    if (rect(x,y,left,12,5,42) || rect(x,y,left,12,27,5) || rect(x,y,left,49,27,5) || rect(x,y,left + 22,25,5,29) || (i % 2 === 0 && rect(x,y,left + 5,30,17,4))) return true;
  }
  if (english) for (let i = 0; i < 9; i++) {
    const left = 57 + i * 17;
    if (rect(x,y,left,67,1,8) || rect(x,y,left,67,5,1) || rect(x,y,left,71,4,1) || rect(x,y,left,74,5,1)) return true;
  }
  if (texture && rect(x,y,182,58,7,1)) return true;
  return rect(x,y,8,82,221,1);
}
const normal = () => trace(240,100,(x,y) => mark(x,y));
const compare = (sourceTrace, candidateTrace) => compareAILogoFidelity({sourceTrace,candidateTrace});

test('identical contours and equivalent padding or source resolution pass without mutating inputs', () => {
  const source = normal(), before = structuredClone(source);
  assert.equal(compare(source, source).accepted, true);
  const padded = trace(290,130,(x,y) => mark(x-23,y-14));
  const doubled = trace(480,200,(x,y) => mark(Math.floor(x/2),Math.floor(y/2)));
  for (const candidate of [padded,doubled]) {
    const result = compare(source,candidate);assert.equal(result.accepted,true,JSON.stringify(result.metrics));
    assert.match(result.message,/仍需核对文字/);
  }
  assert.deepEqual(source,before);
});

test('cleaning a distant one-pixel speck or a tiny thin texture is allowed', () => {
  const source = trace(270,110,(x,y) => mark(x,y) || x === 265 && y === 3);
  assert.equal(compare(source,normal()).accepted,true);
  const textured = trace(240,100,(x,y) => mark(x,y,{texture:true}));
  const result = compare(textured,normal());assert.equal(result.accepted,true,JSON.stringify(result.metrics));
});

test('a different word shape is rejected rather than treated as a verified semantic match', () => {
  const other = trace(240,100,(x,y) => rect(x,y,8,82,221,1) || rect(x,y,20,20,195,6) || rect(x,y,20,48,195,6) || rect(x,y,110,20,6,55));
  const result = compare(normal(),other);assert.equal(result.accepted,false);assert.match(result.message,/文字、图标或字孔/);
});

test('removing the English row or icon is rejected even when the underline preserves the ink bounds', () => {
  const source = normal();
  for (const change of [{english:false},{icon:false}]) {
    const candidate = trace(240,100,(x,y) => mark(x,y,change));
    assert.deepEqual(candidate.bounds,source.bounds);
    const result = compare(source,candidate);assert.equal(result.accepted,false,JSON.stringify(result.metrics));
  }
});

test('negative artwork cannot hide changed text or filled counters behind its black rectangle', () => {
  const frame = (x,y) => rect(x,y,4,4,232,92);
  const source = trace(240,100,(x,y) => frame(x,y) && !mark(x,y));
  const changed = trace(240,100,(x,y) => frame(x,y) && !(rect(x,y,24,20,185,8) || rect(x,y,24,54,185,8)));
  const filled = trace(240,100,(x,y) => frame(x,y));
  assert.equal(compare(source,source).accepted,true);
  for (const candidate of [changed,filled]) {
    const result = compare(source,candidate);assert.equal(result.accepted,false,JSON.stringify(result.metrics));
    assert.ok(result.metrics.negativeIoU < .72 || result.metrics.counterRetention < .8);
  }
});

test('filling a genuine positive-letter counter is rejected', () => {
  const source = trace(100,60,(x,y) => rect(x,y,8,8,84,44) && !rect(x,y,30,22,40,15));
  const filled = trace(100,60,(x,y) => rect(x,y,8,8,84,44));
  assert.equal(compare(source,filled).accepted,false);
});

test('empty, malformed, inconsistent and excessive contour inputs fail closed', () => {
  const valid = normal();
  for (const input of [undefined,null,42,'invalid']) assert.equal(compareAILogoFidelity(input).accepted,false);
  const malformed = [null,{}, {rings:[],ringInfo:[],bounds:{}}, {...valid,bounds:{...valid.bounds,width:NaN}}, {...valid,bounds:{...valid.bounds,width:valid.bounds.width+10}}, {...valid,ringInfo:[]}];
  const open = structuredClone(valid);open.rings[0].pop();malformed.push(open);
  const nonfinite = structuredClone(valid);nonfinite.rings[0][1][0]=Infinity;malformed.push(nonfinite);
  const tooMany = {...valid,rings:[Array.from({length:250001},()=>[0,0])],ringInfo:[{isHole:false}]};malformed.push(tooMany);
  for (const sourceTrace of malformed) {
    const result = compare(sourceTrace,valid);assert.equal(result.accepted,false);assert.equal(result.metrics.valid,false);
  }
});
