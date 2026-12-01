import test from 'node:test';
import assert from 'node:assert/strict';
import {FOOD_MOTIFS,foodMotifTrace} from '../web/food-motifs.js';
import {createFoodMotifAsset,validateFoodMotifAsset,getFoodMotifAssetTrace} from '../web/food-motif-artwork.js';
import {toHPGL} from '../web/trace-core.js';
import {composeArtwork} from '../web/artwork-core.js';

const asset=()=>createFoodMotifAsset(FOOD_MOTIFS[0].id);
const artwork=()=>({foodMotif:asset(),logoSource:'image',appearanceMode:'mono',logoData:'data:image/png;base64,AA==',logoEdit:null,logoNeedsCleanup:false});
const hpgl=trace=>toHPGL(trace,{widthMm:24,heightMm:24*trace.bounds.height/trace.bounds.width}).text;

test('every catalog motif creates an independently owned, valid frozen production snapshot',()=>{
  for(const motif of FOOD_MOTIFS){
    const a=createFoodMotifAsset(motif.id),b=createFoodMotifAsset(motif.id);
    assert.equal(validateFoodMotifAsset(a),a);assert.deepEqual(a.trace,foodMotifTrace(motif.id));
    assert.notEqual(a.trace,b.trace);assert.notEqual(a.trace.rings[0][0],b.trace.rings[0][0]);
    a.trace.rings[0][0][0]=-333;
    assert.deepEqual(b.trace,foodMotifTrace(motif.id));
  }
});

test('serialized snapshots preserve exact PLT data without depending on current catalog contents',()=>{
  const original=asset(),restored=JSON.parse(JSON.stringify(original));
  restored.id='future-archived-motif-v7';
  assert.equal(validateFoodMotifAsset(restored),restored,'old valid geometry can survive catalog removal');
  assert.equal(hpgl(restored.trace),hpgl(original.trace));
});

test('a native image exposes its same validated trace and ordinary artwork remains unaffected',()=>{
  const a=artwork();assert.equal(getFoodMotifAssetTrace(a),a.foodMotif.trace);
  assert.equal(getFoodMotifAssetTrace({logoSource:'text'}),null);
  assert.equal(getFoodMotifAssetTrace({foodMotif:null}),null);
  for(const patch of [{logoSource:'text'},{appearanceMode:'color'},{logoEdit:{}},{logoNeedsCleanup:true},{logoData:null},{logoData:'https://example.com/a.png'}]){
    assert.throws(()=>getFoodMotifAssetTrace({...a,...patch}),/餐饮图案数据无效/);
  }
});

test('malformed identity, missing geometry and inconsistent bounds are rejected',()=>{
  for(const patch of [{id:'../unsafe'},{id:''},{id:'a'.repeat(129)},{version:2},{trace:null}])assert.throws(()=>validateFoodMotifAsset({...asset(),...patch}),/餐饮图案数据无效/);
  for(const patch of [{width:0},{height:Infinity},{minX:NaN},{minX:500},{width:3}]){
    const a=asset();Object.assign(a.trace.bounds,patch);assert.throws(()=>validateFoodMotifAsset(a),/餐饮图案数据无效/);
  }
});

test('open, collapsed, nonfinite, oversized and mismatched ring records are rejected',()=>{
  const mutations=[
    a=>{a.trace.rings[0].pop();},
    a=>{a.trace.rings=[[[0,0],[1,1],[2,2],[0,0]]];},
    a=>{a.trace.rings[0][1][0]=Infinity;},
    a=>{a.trace.rings[0][1][0]='3';},
    a=>{a.trace.rings[0][1][0]=4096.1;},
    a=>{a.trace.rings[0][1].push(4);},
    a=>{a.trace.rings=Array.from({length:513},()=>[[0,0],[1,0],[1,1],[0,0]]);},
    a=>{a.trace.rings=[Array.from({length:30001},()=>[1,1])];},
    a=>{a.trace.ringInfo=[];},
    a=>{a.trace.ringInfo[0].isHole=1;},
  ];
  for(const mutate of mutations){const a=asset();mutate(a);assert.throws(()=>validateFoodMotifAsset(a),/餐饮图案数据无效/);}
});

test('two restored native motifs compose and export through the existing production pipeline',()=>{
  const objects=[artwork(),{...artwork(),foodMotif:createFoodMotifAsset(FOOD_MOTIFS[3].id)}];
  const serialized=JSON.parse(JSON.stringify(objects));
  const items=serialized.map((object,i)=>({trace:getFoodMotifAssetTrace(object),placement:{widthMm:24,heightMm:24*object.foodMotif.trace.bounds.height/object.foodMotif.trace.bounds.width,x:i*30,y:0,rotation:i*12}}));
  const combined=composeArtwork(items);
  const result=toHPGL(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height});
  assert.equal(combined.stats.sourceItems,2);assert.ok(combined.rings.length);assert.match(result.text,/^IN;\nSP1;/);assert.ok(result.text.includes('PD'));
  for(const ring of combined.rings)assert.deepEqual(ring[0],ring.at(-1));
});
