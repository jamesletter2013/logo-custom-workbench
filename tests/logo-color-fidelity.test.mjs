import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLogoColors} from '../web/logo-color-fidelity.js';

function image(width,height,draw) {
  const data = new Uint8ClampedArray(width * height * 4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)data.set(draw(x,y),(y*width+x)*4);
  return {width,height,data};
}
function mark(x,y) {
  if(x<10||x>=70||y<5||y>=35)return [88,24,199,0];
  const alpha=x===10||x===69||y===5||y===34?150:255;
  if(x>=21&&x<31&&y>=13&&y<24)return [22,70,230,alpha];
  return x<40?[16,164,60,alpha]:[255,255,255,alpha];
}
const original = () => image(80,40,mark);

test('identical color, transparent padding and resolution changes pass without mutating either input',()=>{
  const source=original(),before=structuredClone(source);
  for(const candidate of [source,image(120,70,(x,y)=>mark(x-20,y-15)),image(160,80,(x,y)=>mark(Math.floor(x/2),Math.floor(y/2)))]){
    const candidateBefore=structuredClone(candidate),result=compareLogoColors(source,candidate);
    assert.equal(result.accepted,true,JSON.stringify(result.metrics));assert.match(result.message,/仍需对照原图/);
    assert.deepEqual(candidate,candidateBefore);
  }
  assert.deepEqual(source,before);
});

test('small RGB and antialias changes remain within neighboring palette colors',()=>{
  const softened=image(80,40,(x,y)=>{const [r,g,b,a]=mark(x,y);return [Math.min(255,r+4),Math.min(255,g+3),Math.min(255,b+5),a===150?135:a];});
  assert.equal(compareLogoColors(original(),softened).accepted,true);
});

test('the same alpha shape turned black or changed to a different main hue is rejected',()=>{
  for(const change of [
    (r,g,b,a)=>[0,0,0,a],
    (r,g,b,a)=>g>r&&g>b?[220,30,45,a]:[r,g,b,a],
  ]){
    const candidate=image(80,40,(x,y)=>change(...mark(x,y))),result=compareLogoColors(original(),candidate);
    assert.equal(result.accepted,false,JSON.stringify(result.metrics));assert.match(result.message,/主色或白色笔画/);
  }
});

test('significant real white strokes count as foreground and cannot silently disappear',()=>{
  const candidate=image(80,40,(x,y)=>{const rgba=mark(x,y);return rgba[0]===255?[0,0,0,0]:rgba;});
  const result=compareLogoColors(original(),candidate);
  assert.equal(result.accepted,false);assert.ok(result.metrics.sourceWhiteFraction>.4);assert.equal(result.metrics.candidateWhiteFraction,0);assert.equal(result.metrics.whiteChanged,true);
});

test('transparent background RGB is ignored and fully transparent images fail closed',()=>{
  const changed=image(80,40,(x,y)=>{const rgba=mark(x,y);return rgba[3]?rgba:[255,255,255,0];});
  const result=compareLogoColors(original(),changed);assert.equal(result.accepted,true);assert.equal(result.metrics.distributionDifference,0);
  const empty=image(20,20,()=>[255,255,255,0]);assert.equal(compareLogoColors(empty,empty).accepted,false);
});

test('sampling has a combined upper bound and remains stable for scaled foreground colors',()=>{
  const source=image(1024,512,(x,y)=>x<512?[20,160,65,255]:[255,255,255,255]);
  const candidate=image(1536,768,(x,y)=>x<768?[23,162,67,255]:[255,255,255,255]);
  const result=compareLogoColors(source,candidate);assert.equal(result.accepted,true,JSON.stringify(result.metrics));
  assert.ok(result.metrics.sampledPixels<=65536);assert.ok(result.metrics.sourceForegroundSamples>0);
});

test('equal alpha and equal palette cannot hide different internal white lettering',()=>{
  const circle=(x,y)=>(x-48)**2+(y-48)**2<36**2;
  const source=image(96,96,(x,y)=>!circle(x,y)?[0,0,0,0]:((x>=34&&x<38||x>=54&&x<58)&&y>=24&&y<72)?[255,255,255,255]:[16,164,60,255]);
  const candidate=image(96,96,(x,y)=>!circle(x,y)?[0,0,0,0]:((y>=34&&y<38||y>=54&&y<58)&&x>=24&&x<72)?[255,255,255,255]:[16,164,60,255]);
  for(let i=3;i<source.data.length;i+=4)assert.equal(source.data[i],candidate.data[i]);
  const result=compareLogoColors(source,candidate);assert.equal(result.metrics.sourceRetention,1);assert.equal(result.metrics.candidateRetention,1);
  assert.equal(result.accepted,false);assert.ok(result.metrics.spatialSignificantRetention<.8);
});

test('spatial color matching tolerates ordinary edge alpha and slight RGB clarification',()=>{
  const source=image(96,96,(x,y)=>(x-48)**2+(y-48)**2>=36**2?[0,0,0,0]:x>=34&&x<40&&y>=24&&y<72?[255,255,255,x===34?150:255]:[16,164,60,255]);
  const candidate=image(192,192,(x,y)=>{
    const sx=Math.floor(x/2),sy=Math.floor(y/2),at=(sy*96+sx)*4,rgba=[...source.data.slice(at,at+4)];
    return [Math.min(255,rgba[0]+3),Math.min(255,rgba[1]+3),Math.min(255,rgba[2]+3),rgba[3]===150?145:rgba[3]];
  });
  const result=compareLogoColors(source,candidate);assert.equal(result.accepted,true,JSON.stringify(result.metrics));
});

test('bad image sizes, non-byte data and malformed sources or candidates fail closed',()=>{
  const source=original();
  for(const bad of [null,{}, {width:0,height:1,data:new Uint8ClampedArray(0)}, {width:1,height:1,data:[0,0,0,255]}, {width:1,height:1,data:new Uint8ClampedArray(3)}, {width:16385,height:1,data:new Uint8ClampedArray(4)}, {width:5000,height:5000,data:new Uint8ClampedArray(4)}]){
    assert.equal(compareLogoColors(bad,source).accepted,false);assert.equal(compareLogoColors(source,bad).accepted,false);
  }
});
