import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const code = await readFile(new URL('../dist/cutout-core.js', import.meta.url), 'utf8');
const { extractLogoPixels, CutoutError } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const white = [255,255,255,255], black = [0,0,0,255], red = [204,22,34,255];
function image(width, height, draw, background = white) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) data.set(draw?.(x,y) || background,(y*width+x)*4);
  return {width,height,data};
}
const pixel = (result,x,y) => Array.from(result.data.slice((y*result.width+x)*4,(y*result.width+x+1)*4));
const ring = (x,y) => x>=2&&x<=6&&y>=2&&y<=6&&!(x>=3&&x<=5&&y>=3&&y<=5);

test('auto extracts white lettering on a red sign, preserving the red counter as transparent',()=>{
  const result=extractLogoPixels(image(9,9,(x,y)=>ring(x,y)?white:red));
  assert.equal(result.mode,'light'); assert.equal(result.foregroundCount,16);
  assert.deepEqual(pixel(result,2,2),black);
  assert.deepEqual(pixel(result,0,0),[0,0,0,0]);
  assert.deepEqual(pixel(result,4,4),[0,0,0,0]);
});

test('auto extracts dark artwork on a white background without filling its hole',()=>{
  const result=extractLogoPixels(image(9,9,(x,y)=>ring(x,y)?black:white));
  assert.equal(result.mode,'dark'); assert.equal(result.foregroundCount,16);
  assert.equal(pixel(result,4,4)[3],0);
});

test('transparent source RGB never turns into foreground in either brightness mode',()=>{
  for(const [mode,hidden,ink] of [['light',[255,255,255,0],white],['dark',[0,0,0,0],black]]){
    const result=extractLogoPixels(image(5,5,(x,y)=>x===2&&y===2?ink:hidden),{mode});
    assert.equal(result.foregroundCount,1);assert.equal(pixel(result,0,0)[3],0);
  }
});

test('transparent crop edges fall back to visible ink polarity for black and white logos',()=>{
  for(const [ink,expectedMode] of [[black,'dark'],[white,'light']]){
    const result=extractLogoPixels(image(9,9,(x,y)=>ring(x,y)?ink:[123,45,67,0]));
    assert.equal(result.mode,expectedMode);assert.equal(result.foregroundCount,16);
    assert.equal(pixel(result,4,4)[3],0);
  }
});

test('crop and erase rectangles use original-image coordinates, not cropped coordinates',()=>{
  const result=extractLogoPixels(image(8,7,()=>black),{
    mode:'dark',crop:{x:2,y:1,width:4,height:4},
    eraseRects:[{x:3,y:2,width:2,height:2},{x:0,y:0,width:1,height:1}],
  });
  assert.equal(result.width,4);assert.equal(result.height,4);assert.equal(result.foregroundCount,12);
  assert.equal(pixel(result,0,0)[3],255);assert.equal(pixel(result,1,1)[3],0);assert.equal(pixel(result,2,2)[3],0);
  assert.equal(pixel(result,3,3)[3],255);
});

test('crop clamps to the source and includes fractional pixel edges',()=>{
  const result=extractLogoPixels(image(5,5,()=>black),{mode:'dark',crop:{x:-1.2,y:1.2,width:4,height:2.2}});
  assert.equal(result.width,3);assert.equal(result.height,3);assert.equal(result.foregroundCount,9);
});

test('color mode keeps only colors within Euclidean RGB tolerance, inclusively',()=>{
  const colors=[[200,20,30,255],[206,28,30,255],[211,20,30,255],[200,20,30,0]];
  const result=extractLogoPixels(image(4,1,x=>colors[x]),{mode:'color',color:[200,20,30],tolerance:10});
  assert.equal(result.mode,'color');assert.equal(result.foregroundCount,2);
  assert.equal(pixel(result,1,0)[3],255);assert.equal(pixel(result,2,0)[3],0);assert.equal(pixel(result,3,0)[3],0);
});

test('background mode is the inverse color-distance selection, but ignores transparent pixels',()=>{
  const colors=[[200,20,30,255],[206,28,30,255],white,[40,200,20,0]];
  const result=extractLogoPixels(image(4,1,x=>colors[x]),{mode:'background',color:[200,20,30],tolerance:10});
  assert.equal(result.mode,'background');assert.equal(result.foregroundCount,1);
  assert.deepEqual(pixel(result,2,0),black);assert.equal(pixel(result,3,0)[3],0);
});

test('background mode can infer a representative red crop-edge color',()=>{
  const result=extractLogoPixels(image(9,9,(x,y)=>ring(x,y)?white:red),{mode:'background',tolerance:40});
  assert.equal(result.foregroundCount,16);assert.equal(pixel(result,4,4)[3],0);
});

test('an isolated bright edge artifact does not flip a red-background auto selection',()=>{
  const result=extractLogoPixels(image(9,9,(x,y)=>ring(x,y)||(x===0&&y===0)?white:red));
  assert.equal(result.mode,'light');assert.equal(result.foregroundCount,17);
});

test('light and dark modes include pixels exactly at the requested luminance threshold',()=>{
  const source=image(3,1,x=>{const n=[159,160,161][x];return[n,n,n,255];});
  assert.equal(extractLogoPixels(source,{mode:'light',threshold:160}).foregroundCount,2);
  assert.equal(extractLogoPixels(source,{mode:'dark',threshold:160}).foregroundCount,2);
});

test('empty, all-transparent, erased and out-of-image crops return zero foreground',()=>{
  const empty=extractLogoPixels({width:0,height:0,data:new Uint8ClampedArray(0)});
  assert.equal(empty.width,0);assert.equal(empty.height,0);assert.equal(empty.foregroundCount,0);
  assert.equal(extractLogoPixels(image(3,3,()=>[255,255,255,0])).foregroundCount,0);
  assert.equal(extractLogoPixels(image(3,3,()=>black),{mode:'dark',eraseRects:[{x:0,y:0,width:3,height:3}]}).foregroundCount,0);
  const outside=extractLogoPixels(image(3,3,()=>black),{crop:{x:8,y:9,width:3,height:3}});
  assert.equal(outside.width,0);assert.equal(outside.data.length,0);assert.equal(outside.foregroundCount,0);
});

test('input pixels are unchanged, and output contains only opaque black or fully transparent black',()=>{
  const source=image(5,5,(x,y)=>x===2?[240,230,220,120]:red);
  const before=source.data.slice();const result=extractLogoPixels(source,{mode:'light'});
  assert.deepEqual(source.data,before);assert.ok(result.data instanceof Uint8ClampedArray);
  assert.notEqual(result.data,source.data);
  for(let i=0;i<result.data.length;i+=4){
    assert.deepEqual(Array.from(result.data.slice(i,i+3)),[0,0,0]);
    assert.ok(result.data[i+3]===0||result.data[i+3]===255);
  }
});

test('invalid image data and invalid extraction parameters throw friendly typed errors',()=>{
  const source=image(3,3,()=>white);
  const cases=[
    ()=>extractLogoPixels({width:2,height:3,data:new Uint8Array(4)}),
    ()=>extractLogoPixels({width:-1,height:3,data:[]}),
    ()=>extractLogoPixels(source,null),
    ()=>extractLogoPixels(source,{mode:'guess'}),
    ()=>extractLogoPixels(source,{threshold:256}),
    ()=>extractLogoPixels(source,{tolerance:-1}),
    ()=>extractLogoPixels(source,{mode:'color'}),
    ()=>extractLogoPixels(source,{mode:'color',color:[255,0,999]}),
    ()=>extractLogoPixels(source,{crop:{x:0,y:0,width:-2,height:2}}),
    ()=>extractLogoPixels(source,{eraseRects:'rectangle'}),
    ()=>extractLogoPixels(source,{eraseRects:[{x:0,y:0,width:2}]}),
  ];
  for(const fn of cases)assert.throws(fn,e=>e instanceof CutoutError&&e.message.length>5&&e.code.startsWith('INVALID_'));
});
