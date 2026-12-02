import test from 'node:test';
import assert from 'node:assert/strict';
import {traceOriginalLogo, toEditableSVG} from '../web/original-svg.js';
import {traceRaster, toHPGL, toSVG, TraceError} from '../web/trace-core.js';

const black = [0,0,0,255], white = [255,255,255,255];
function image(width,height,draw) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) data.set(draw(x,y), (y*width+x)*4);
  return {width,height,data};
}
const rect = (x,y,w,h) => [[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
function traceOf(rings) {
  const points=rings.flat(),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  const minX=Math.min(...xs),minY=Math.min(...ys),maxX=Math.max(...xs),maxY=Math.max(...ys);
  return {rings,bounds:{minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY}};
}
function svgGeometry(svg) {
  const matrix=svg.match(/transform="matrix\(([^)]+)\)"/)[1].split(/\s+/).map(Number);
  const rings=svg.match(/ d="([^"]+)"/)[1].split('Z').map(s=>s.trim()).filter(Boolean).map(s=>[...s.matchAll(/[ML]([^,\s]+),([^\s]+)/g)].map(m=>[Number(m[1]),Number(m[2])]));
  const [a,b,c,d,e,f]=matrix;
  return {rings,matrix,physical:rings.map(r=>r.map(([x,y])=>[a*x+c*y+e,b*x+d*y+f])),size:svg.match(/width="([^"]+)mm" height="([^"]+)mm"/).slice(1).map(Number)};
}
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);

test('original icon, large letters, English-like components and counters remain editable paths',()=>{
  const pixels=image(120,60,(x,y)=>{
    const icon=x>=3&&x<18&&y>=5&&y<34;
    const word=x>=28&&x<95&&y>=5&&y<34&&!(x>=37&&x<86&&y>=13&&y<26);
    const english=y>=44&&y<51&&x>=28&&x<110&&Math.floor((x-28)/8)%2===0;
    return icon||word||english?black:[0,0,0,0];
  });
  const options={threshold:128,invert:false,speckle:100,simplify:3,maxSize:20,subpixel:false},before=structuredClone(pixels),savedOptions=structuredClone(options);
  const trace=traceOriginalLogo(pixels,options),svg=toEditableSVG(trace,{widthMm:70,heightMm:30});
  assert.equal(trace.stats.processingWidth,120);assert.equal(trace.stats.processingHeight,60);assert.equal(trace.stats.resized,false);
  assert.equal(trace.stats.speckle,0);assert.equal(trace.stats.effectiveSimplify,0);assert.equal(trace.stats.subpixel,true);assert.equal(trace.stats.threshold,128);
  assert.ok(trace.stats.foregroundComponents>=6);assert.equal(trace.stats.holes,1);
  assert.equal((svg.match(/ Z/g)||[]).length,trace.rings.length);assert.match(svg,/fill-rule="evenodd"/);
  assert.doesNotMatch(svg,/<(?:image|text|foreignObject|use)\b|font|href=|url\(/i);
  assert.deepEqual(svgGeometry(svg).rings,trace.rings.map(r=>r.slice(0,-1)));
  assert.deepEqual(pixels,before);assert.deepEqual(options,savedOptions);
});

test('threshold and explicit inversion are retained without guessing or network requests',()=>{
  const pixels=image(20,12,(x,y)=>x>=4&&x<15&&y>=3&&y<9?white:black);
  const oldFetch=globalThis.fetch;globalThis.fetch=()=>{throw new Error('network must not be used');};
  try {
    const traced=traceOriginalLogo(pixels,{threshold:110,invert:true});
    assert.equal(traced.stats.threshold,110);assert.equal(traced.stats.invert,true);
    assert.deepEqual(traced,traceRaster(pixels,{threshold:110,invert:true,speckle:0,simplify:0,subpixel:true,maxSize:20}));
    assert.match(toEditableSVG(traced),/<path /);
  } finally {globalThis.fetch=oldFetch;}
});

test('sub-PLT long strokes and microholes export unchanged even when production exports reject them',()=>{
  const trace=traceOf([rect(0,0,100,60),rect(10.123456789,10.123456789,.000001,.000002),rect(110,10,.001,20)]),before=structuredClone(trace);
  assert.throws(()=>toHPGL(trace,{widthMm:1,heightMm:.5}),error=>error.code==='DETAIL_TOO_SMALL');
  assert.throws(()=>toSVG(trace,{widthMm:1,heightMm:.5}),error=>error.code==='DETAIL_TOO_SMALL');
  const svg=toEditableSVG(trace,{widthMm:1,heightMm:.5}),geometry=svgGeometry(svg);
  assert.equal(geometry.rings.length,3);assert.deepEqual(geometry.rings,trace.rings.map(r=>r.slice(0,-1)));
  assert.ok(Math.max(...geometry.physical[1].map(p=>p[0]))-Math.min(...geometry.physical[1].map(p=>p[0]))>0);
  assert.ok(Math.max(...geometry.physical[2].map(p=>p[0]))-Math.min(...geometry.physical[2].map(p=>p[0]))<.025);
  assert.deepEqual(trace,before);
});

test('independent millimetre sizes, rotation and horizontal mirror match the production plane before its grid rounding',()=>{
  const trace=traceOf([[[2,3],[6,3],[6,5],[4,5],[4,9],[2,9],[2,3]]]);
  for(const rotation of [0,30,-45,90,180])for(const mirror of [false,true]){
    const widthMm=50,heightMm=12,svg=toEditableSVG(trace,{widthMm,heightMm,rotation,mirror}),geometry=svgGeometry(svg);
    const angle=rotation*Math.PI/180,cos=Math.abs(Math.cos(angle))<1e-12?0:Math.cos(angle),sin=Math.abs(Math.sin(angle))<1e-12?0:Math.sin(angle);
    const points=trace.rings[0].slice(0,-1).map(([x,y])=>{let px=(x-2)/4*widthMm;const py=(9-y)/6*heightMm;if(mirror)px=widthMm-px;return [px*cos-py*sin,px*sin+py*cos];});
    const minX=Math.min(...points.map(p=>p[0])),maxX=Math.max(...points.map(p=>p[0])),minY=Math.min(...points.map(p=>p[1])),maxY=Math.max(...points.map(p=>p[1]));
    geometry.physical[0].forEach((p,i)=>{close(p[0],points[i][0]-minX);close(p[1],maxY-points[i][1]);});
    close(geometry.size[0],maxX-minX);close(geometry.size[1],maxY-minY);
    const plt=toHPGL(trace,{widthMm,heightMm,rotation,mirror});
    geometry.physical[0].forEach((p,i)=>{close(Math.round(p[0]*40),plt.quantizedRings[0][i][0]);close(Math.round((geometry.size[1]-p[1])*40),plt.quantizedRings[0][i][1]);});
  }
});

test('empty, malformed, oversized and zero-area inputs fail without substitute artwork',()=>{
  const pixels=image(4,4,()=>black),valid=traceOf([rect(0,0,5,3)]);
  for(const bad of [null,{...pixels,width:0},{...pixels,width:16385},{...pixels,width:5000,height:5000},{...pixels,data:[]},{width:1,height:1,data:[0,NaN,0,255]},{width:1,height:1,data:{length:4}}])assert.throws(()=>traceOriginalLogo(bad),TraceError);
  assert.throws(()=>traceOriginalLogo(image(4,4,()=>white)),error=>error.code==='EMPTY_FOREGROUND');
  for(const options of [null,{threshold:NaN},{threshold:256},{invert:'true'}])assert.throws(()=>traceOriginalLogo(pixels,options),error=>error.code==='INVALID_TRACE_OPTIONS');
  const open=structuredClone(valid);open.rings[0].pop();
  const nonfinite=structuredClone(valid);nonfinite.rings[0][1][0]=Infinity;
  const zero=traceOf([[[0,0],[1,0],[2,0],[0,0]]]);
  const tooMany={...valid,rings:[Array.from({length:250001},()=>[0,0])]};
  for(const bad of [null,{},open,nonfinite,zero,tooMany,{...valid,bounds:{...valid.bounds,width:2}}])assert.throws(()=>toEditableSVG(bad),TraceError);
  for(const options of [null,[],{widthMm:0},{widthMm:Symbol('invalid')},{heightMm:Infinity},{rotation:NaN},{rotation:Symbol('invalid')},{mirror:'yes'},{fill:'url(https://example.com/paint)'},{fill:'red" onload="bad'},{widthMm:Number.MIN_VALUE,heightMm:Number.MIN_VALUE}])assert.throws(()=>toEditableSVG(valid,options),TraceError);
});
