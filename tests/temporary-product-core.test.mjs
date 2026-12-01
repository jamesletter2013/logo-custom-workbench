import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareTemporaryProductPixels,TemporaryProductError} from '../web/temporary-product-core.js';

const white=[255,255,255,255],wood=[190,132,65,255],gray=[160,165,170,255];
const image=(width,height,pixel)=>({width,height,data:Uint8ClampedArray.from(Array.from({length:width*height},(_,i)=>pixel(i%width,Math.floor(i/width))).flat())});
const pixel=(result,x,y)=>[...result.data.slice((y*result.width+x)*4,(y*result.width+x+1)*4)];

test('ordinary crop preserves exact source RGB and alpha and never mutates the original',()=>{
  const source=image(6,5,(x,y)=>[x*30,y*40,77,(x+y)*20]),original=source.data.slice();
  const out=prepareTemporaryProductPixels(source,{crop:{x:1.2,y:.8,width:3.4,height:2.4}});
  assert.equal(out.width,4);assert.equal(out.height,4);
  for(let y=0;y<out.height;y++)for(let x=0;x<out.width;x++)assert.deepEqual(pixel(out,x,y),pixel(source,x+1,y));
  assert.deepEqual(source.data,original);assert.equal(out.stats.removedPixels,0);assert.equal(out.stats.foregroundPixels,16);
});

test('uniform edge-connected background is removed without recoloring the product or filling holes',()=>{
  const source=image(11,11,(x,y)=>x>=3&&x<=7&&y>=3&&y<=7&&!(x===5&&y===5)?wood:white),before=source.data.slice();
  const out=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:10});
  assert.deepEqual(pixel(out,4,4),wood);assert.equal(pixel(out,0,0)[3],0);
  assert.deepEqual(pixel(out,5,5),white,'an enclosed white area is not edge-connected and must not be guessed away');
  assert.equal(out.stats.foregroundPixels,25);assert.equal(out.stats.removedPixels,96);assert.equal(out.stats.backgroundRemovalApplied,true);
  assert.deepEqual(source.data,before);
});

test('opening a background-colored cavity to the edge removes it, while enclosed matching regions remain',()=>{
  const source=image(13,13,(x,y)=>x>=2&&x<=10&&y>=2&&y<=10?wood:gray);
  for(let y=0;y<=6;y++)source.data.set(gray,(y*13+6)*4);
  source.data.set(gray,(7*13+4)*4);
  const out=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:5});
  assert.equal(pixel(out,6,6)[3],0);assert.deepEqual(pixel(out,4,7),gray);assert.deepEqual(pixel(out,8,7),wood);
});

test('existing transparency and partial alpha are preserved; hidden transparent RGB is not sampled as background',()=>{
  const source=image(9,9,(x,y)=>x>=2&&x<=6&&y>=2&&y<=6?[120,40,80,x===2?55:255]:[0,255,0,0]),before=source.data.slice();
  const out=prepareTemporaryProductPixels(source,{removeBackground:true});
  assert.deepEqual(out.data,before);assert.equal(out.stats.backgroundColor,null);assert.equal(out.stats.backgroundRemovalApplied,false);
  assert.equal(out.stats.foregroundPixels,25);assert.match(out.stats.warning,/透明/);
});

test('RGB tolerance changes only connected background eligibility and a too-broad tolerance falls back safely',()=>{
  const source=image(9,9,(x,y)=>x>=3&&x<=5&&y>=3&&y<=5?wood:x===2?[235,235,235,255]:white);
  const exact=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:0});
  const broad=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:40});
  assert.equal(pixel(exact,2,4)[3],255);assert.equal(pixel(broad,2,4)[3],0);assert.deepEqual(pixel(broad,4,4),wood);
  const unsafe=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:442});
  assert.deepEqual(unsafe.data,source.data);assert.equal(unsafe.stats.lowConfidence,true);assert.equal(unsafe.stats.backgroundRemovalApplied,false);assert.match(unsafe.stats.warning,/回退/);
});

test('erase and restore rectangles use original coordinates, apply in order, and restore source alpha without invented pixels',()=>{
  const source=image(8,7,(x,y)=>[50+x,70+y,100,x===4&&y===3?96:255]),before=source.data.slice();
  const options={crop:{x:2,y:1,width:4,height:4},edits:[{mode:'erase',rect:{x:2,y:1,width:4,height:4}},{mode:'restore',rect:{x:4,y:3,width:1,height:1}}]};
  const out=prepareTemporaryProductPixels(source,JSON.parse(JSON.stringify(options)));
  assert.equal(out.stats.foregroundPixels,1);assert.deepEqual(pixel(out,2,2),pixel(source,4,3));assert.equal(pixel(out,0,0)[3],0);
  const restored=prepareTemporaryProductPixels(source,{...options,edits:[...options.edits,{mode:'erase',rect:{x:4,y:3,width:1,height:1}}]});
  assert.equal(restored.stats.foregroundPixels,0);assert.deepEqual(source.data,before);
});

test('restore can bring back an automatically removed original region and out-of-crop edits do nothing',()=>{
  const source=image(9,9,(x,y)=>x>=3&&x<=5&&y>=3&&y<=5?wood:white);
  const out=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:10,edits:[{mode:'restore',rect:{x:0,y:0,width:1,height:1}},{mode:'erase',rect:{x:50,y:50,width:2,height:2}}]});
  assert.deepEqual(pixel(out,0,0),white);assert.deepEqual(pixel(out,4,4),wood);
});

test('multiple retained objects and advertisement-like foreground produce an honest review warning',()=>{
  const source=image(60,40,(x,y)=>x>=5&&x<18&&y>=12&&y<28?wood:x>=35&&x<55&&y>=4&&y<10?[190,15,35,255]:white);
  const out=prepareTemporaryProductPixels(source,{removeBackground:true});
  assert.deepEqual(pixel(out,10,15),wood);assert.deepEqual(pixel(out,40,6),[190,15,35,255]);
  assert.equal(out.stats.largeComponentCount,2);assert.equal(out.stats.lowConfidence,true);assert.match(out.stats.warning,/多个|宣传/);
});

test('mixed edge colors do not claim semantic separation and preserve the crop on low confidence',()=>{
  const palette=[[0,0,0,255],[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,0,255],[0,255,255,255]];
  const source=image(30,30,(x,y)=>palette[(x+y)%palette.length]);
  const out=prepareTemporaryProductPixels(source,{removeBackground:true,tolerance:10});
  assert.equal(out.stats.lowConfidence,true);assert.equal(out.stats.backgroundRemovalApplied,false);assert.deepEqual(out.data,source.data);assert.match(out.stats.warning,/复杂/);
});

test('invalid image, options, rectangles, edit types, and oversized inputs are rejected predictably',()=>{
  const good=image(2,2,()=>white);
  for(const source of [null,{width:0,height:1,data:[]},{width:5000,height:4000,data:[]},{width:2,height:2,data:[]},{width:1,height:1,data:[0,0,0,NaN]}])assert.throws(()=>prepareTemporaryProductPixels(source),TemporaryProductError);
  for(const options of [null,[],{removeBackground:'true'},{tolerance:-1},{tolerance:443},{tolerance:NaN},{crop:{x:0,y:0,width:-1,height:2}},{edits:{}},{edits:[{mode:'paint',rect:{x:0,y:0,width:1,height:1}}]},{edits:[{mode:'erase',rect:{x:Infinity,y:0,width:1,height:1}}]},{edits:Array(1001).fill({mode:'erase',rect:{x:0,y:0,width:1,height:1}})}])assert.throws(()=>prepareTemporaryProductPixels(good,options),TemporaryProductError);
  const empty=prepareTemporaryProductPixels(good,{crop:{x:10,y:10,width:1,height:1}});assert.equal(empty.width,0);assert.equal(empty.height,0);assert.equal(empty.stats.foregroundPixels,0);assert.equal(empty.stats.lowConfidence,true);
});
