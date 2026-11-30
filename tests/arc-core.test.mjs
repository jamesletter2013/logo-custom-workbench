import test from 'node:test';
import assert from 'node:assert/strict';
import {curveTrace,arcPoint,arcSagitta,angleFromSagitta,arcFrame,placeArcFrame,validateArc,validateArcGlyphs,maxArcAngle} from '../web/arc-core.js';
import {composeArtwork} from '../web/artwork-core.js';
import {toHPGL} from '../web/trace-core.js';

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const source={rings:[rect(0,0,100,20)],bounds:{minX:0,minY:0,maxX:100,maxY:20,width:100,height:20},stats:{paths:1}};
const arc=(angle=80,mode='warp')=>({enabled:true,angle,mode,designRatio:.2});
const near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<e,`${a} != ${b}`);
const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const layout={version:1,width:100,height:20,fontVersion:'a'.repeat(64),glyphs:[{anchorX:25,rings:[rect(10,0,30,20),rect(18,6,14,8)]},{anchorX:75,rings:[rect(60,0,30,20)]}]};

test('fixed chord ends, signed midpoint and inverse angle work in both directions',()=>{
  for(const angle of [-150,-75,-.00001,0,.00001,75,150]){
    const left=arcPoint(-.5,0,angle),right=arcPoint(.5,0,angle),mid=arcPoint(0,0,angle);
    near(left[0],-.5);near(right[0],.5);near(left[1],0);near(right[1],0);near(mid[1],arcSagitta(angle));near(angleFromSagitta(mid[1],.2),angle,1e-7);
  }
});
test('disabled arcs retain the exact source object and zero curvature preserves straight ink',()=>{
  assert.equal(curveTrace(source,null),source);assert.equal(curveTrace(source,{enabled:false}),source);
  assert.deepEqual(curveTrace(source,arc(0)).rings,[rect(-.5,-.1,1,.2)]);
});
test('long image edges become smooth closed curves while holes survive HPGL export',()=>{
  const raw={...source,rings:[rect(0,0,100,20),rect(20,6,60,8)]},before=structuredClone(raw),bent=curveTrace(raw,arc());
  assert.ok(bent.rings[0].length>60);assert.deepEqual(bent.rings[0][0],bent.rings[0].at(-1));assert.deepEqual(raw,before);
  const combined=composeArtwork([{trace:bent,placement:{widthMm:bent.bounds.width*50,heightMm:bent.bounds.height*50,x:10,y:4,rotation:90}}]);
  assert.equal(combined.stats.holes,1);const hpgl=toHPGL(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0});
  assert.equal(hpgl.paths,2);assert.ok(hpgl.quantizedRings.every(r=>r[0][0]===r.at(-1)[0]&&r[0][1]===r.at(-1)[1]));
});
test('each text glyph is rigidly rotated rather than bent or stretched, including counters',()=>{
  const raw={...source,rings:layout.glyphs.flatMap(g=>g.rings)},before=structuredClone(layout),bent=curveTrace(raw,arc(100,'glyphs'),layout);
  const edges=bent.rings.map(r=>r.slice(1).map((p,i)=>length(r[i],p)).sort((a,b)=>a-b)).sort((a,b)=>a.at(-1)-b.at(-1));
  for(const [i,expected]of [[0,[.08,.08,.14,.14]],[1,[.2,.2,.3,.3]],[2,[.2,.2,.3,.3]]])edges[i].forEach((n,j)=>near(n,expected[j]));
  assert.deepEqual(layout,before);
  const composed=composeArtwork([{trace:bent,placement:{widthMm:bent.bounds.width*50,heightMm:bent.bounds.height*50}}]);assert.equal(composed.stats.holes,1);assert.equal(composed.stats.foregroundComponents,2);
});
test('overlapping neighbouring glyphs merge as normal ink instead of punching one another out',()=>{
  const shared={...layout,glyphs:[{anchorX:25,rings:[rect(10,0,30,20)]},{anchorX:35,rings:[rect(20,0,30,20)]}]},bent=curveTrace(source,arc(30,'glyphs'),shared);
  const result=composeArtwork([{trace:bent,placement:{widthMm:bent.bounds.width*50,heightMm:bent.bounds.height*50}}]);
  assert.equal(result.stats.foregroundComponents,1);assert.equal(result.stats.holes,0);
});
test('retargeting curvature keeps the chord reference and original physical glyph scale',()=>{
  const p={widthMm:50,heightMm:10,x:12,y:-8,rotation:37,arc:arc(0)},straight=curveTrace(source,arc(0)),bent=curveTrace(source,arc(110)),frame=arcFrame(p,straight.bounds),next=placeArcFrame(p,frame,bent.bounds);
  const again=arcFrame(next,bent.bounds);for(const k of ['x','y','scaleX','scaleY','rotation'])near(again[k],frame[k]);
  const restored=placeArcFrame(next,again,straight.bounds);for(const k of ['x','y','widthMm','heightMm','rotation'])near(restored[k],p[k]);
});
test('bend cache follows the geometry and exact frozen glyph metadata',()=>{
  const raw={...source,rings:layout.glyphs.flatMap(g=>g.rings)},a=curveTrace(raw,arc(40,'glyphs'),layout);
  assert.equal(curveTrace(raw,arc(40,'glyphs'),layout),a);assert.notEqual(curveTrace(raw,arc(41,'glyphs'),layout),a);
  assert.notEqual(curveTrace(raw,arc(40,'glyphs'),structuredClone(layout)),a);
});
test('serialized arc and glyph records reopen without a font or renderer',()=>{
  const raw={...source,rings:layout.glyphs.flatMap(g=>g.rings)},packet=JSON.parse(JSON.stringify({arc:arc(-65,'glyphs'),layout}));
  assert.deepEqual(curveTrace(raw,packet.arc,packet.layout).rings,curveTrace(raw,arc(-65,'glyphs'),layout).rings);
});
test('invalid, open, nonfinite, excessive and folded geometry is rejected',()=>{
  assert.throws(()=>validateArc({enabled:true,mode:'warp',angle:Infinity,designRatio:1}));assert.throws(()=>validateArc({enabled:true,mode:'warp',angle:140,designRatio:5}));
  assert.ok(maxArcAngle(5)<30);assert.throws(()=>validateArcGlyphs({...layout,width:3000}));assert.throws(()=>validateArcGlyphs({...layout,glyphs:[{anchorX:2,rings:[[[1,1],[3,1],[3,3],[2,4]]]}]}));
  assert.throws(()=>curveTrace(source,arc(30,'glyphs'),null));assert.throws(()=>validateArcGlyphs({...layout,glyphs:[{anchorX:0,rings:[[...rect(0,0,10,10),[NaN,1]]]}]}));
});

test('frozen glyphs require a valid SHA and bind to their text recipe without loading fonts',()=>{
  assert.equal(validateArcGlyphs(layout,layout.fontVersion),layout);
  for(const fontVersion of [undefined,null,'','bad','g'.repeat(64)]){
    assert.throws(()=>validateArcGlyphs({...layout,fontVersion}),error=>error.code==='INVALID_ARC_GLYPHS');
  }
  for(const expected of ['b'.repeat(64),null,'invalid']){
    assert.throws(()=>validateArcGlyphs(layout,expected),error=>error.code==='INVALID_ARC_GLYPHS'&&/字体版本/.test(error.message));
  }
  const offline=JSON.parse(JSON.stringify(layout));
  assert.equal(validateArcGlyphs(offline,offline.fontVersion),offline);
  assert.ok(curveTrace(source,arc(-70,'glyphs'),offline).rings.length>0);
});

test('removing glyph SHA cannot bypass validation through an existing curve cache entry',()=>{
  const glyphs=structuredClone(layout),raw=structuredClone(source);
  curveTrace(raw,arc(35,'glyphs'),glyphs);
  delete glyphs.fontVersion;
  assert.throws(()=>curveTrace(raw,arc(35,'glyphs'),glyphs),error=>error.code==='INVALID_ARC_GLYPHS');
});

test('closed collinear and repeated-point glyph rings are rejected rather than treated as ink',()=>{
  for(const ring of [[[10,2],[20,4],[30,6],[10,2]],[[10,2],[10,2],[10,2],[10,2]],rect(10,2,0,8)]){
    const invalid={...layout,glyphs:[{anchorX:25,rings:[ring]}]};
    assert.throws(()=>validateArcGlyphs(invalid),error=>error.code==='INVALID_ARC_GLYPHS'&&/面积/.test(error.message));
  }
});

test('cancelling glyph contours reject the empty union with a friendly error',()=>{
  const ring=rect(10,0,30,20),empty={...layout,glyphs:[{anchorX:25,rings:[ring,structuredClone(ring)]}]};
  validateArcGlyphs(empty);
  assert.throws(()=>curveTrace(source,arc(35,'glyphs'),empty),error=>error.code==='EMPTY_ARC'&&error.message.length>5);
});

test('invalid curved coordinates and zero-extent output never escape as infinite bounds',()=>{
  const badSource={...source,bounds:{...source.bounds,minX:NaN}};
  assert.throws(()=>curveTrace(badSource,arc()),error=>error.code==='INVALID_ARC_TRACE');
  const flat={...source,rings:[[[1,1],[1,2],[1,3],[1,1]]]};
  assert.throws(()=>curveTrace(flat,arc(0)),error=>error.code==='INVALID_ARC_TRACE');
});
