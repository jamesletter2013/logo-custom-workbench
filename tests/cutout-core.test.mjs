import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const code = await readFile(new URL('../web/cutout-core.js', import.meta.url), 'utf8');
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

test('a narrow red frame does not invert a green logo on its white inner panel',()=>{
  for(const frameWidth of [1,4,7]){
    const source=image(120,100,(x,y)=>{
      if(x<frameWidth||x>=120-frameWidth||y<frameWidth||y>=100-frameWidth)return red;
      if(x>=30&&x<90&&y>=25&&y<75&&!(x>=50&&x<70&&y>=40&&y<60))return [15,145,65,255];
      return white;
    }),before=source.data.slice();
    for(const threshold of [127.5,160,180]){
      const result=extractLogoPixels(source,{threshold,alphaThreshold:128});
      assert.equal(result.mode,'dark',`frame ${frameWidth}px at threshold ${threshold}`);
      assert.equal(pixel(result,35,30)[3],255,'green artwork is retained');
      assert.equal(pixel(result,20,20)[3],0,'white panel is transparent');
      assert.equal(pixel(result,60,50)[3],0,'the genuine logo hole stays transparent');
      assert.equal(pixel(result,0,0)[3],255,'frame detection must not silently crop or delete pixels');
    }
    const cropped=extractLogoPixels(source,{crop:{x:12,y:12,width:96,height:76}});
    assert.equal(cropped.foregroundCount,2600,'cropping excludes only the unwanted frame, retaining the logo and hole');
    assert.deepEqual(source.data,before);
  }
});

test('inset sampling preserves red signs, dense dark logos, and explicit user polarity',()=>{
  const redSign=image(120,100,(x,y)=>x>=8&&x<112&&y>=25&&y<75?white:red);
  const light=extractLogoPixels(redSign);
  assert.equal(light.mode,'light');assert.equal(pixel(light,60,50)[3],255);assert.equal(pixel(light,0,0)[3],0);
  const dense=image(120,100,(x,y)=>x>=3&&x<117&&y>=3&&y<97?black:white);
  const dark=extractLogoPixels(dense);
  assert.equal(dark.mode,'dark');assert.equal(pixel(dark,60,50)[3],255);assert.equal(pixel(dark,0,0)[3],0);
  const framed=image(120,100,(x,y)=>x<4||x>=116||y<4||y>=96?red:white);
  const manual=extractLogoPixels(framed,{mode:'light'});
  assert.equal(manual.mode,'light');assert.equal(pixel(manual,60,50)[3],255);
});

test('large transparent PNGs retain black and white ink regardless of inset brightness',()=>{
  for(const [ink,mode]of [[black,'dark'],[white,'light']]){
    const source=image(120,100,(x,y)=>x>=10&&x<110&&y>=10&&y<90?ink:[200,20,40,0]);
    const result=extractLogoPixels(source,{alphaThreshold:128});
    assert.equal(result.mode,mode);assert.equal(result.foregroundCount,8000);assert.equal(pixel(result,0,0)[3],0);
  }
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

test('blankBase suppresses automatic extraction and can trace without an unused color sample',()=>{
  const source=image(5,5,()=>black);
  const result=extractLogoPixels(source,{blankBase:true});
  assert.equal(result.foregroundCount,0);assert.equal(result.mode,'dark');
  assert.ok(result.data.every(value=>value===0));
  assert.equal(extractLogoPixels(source,{blankBase:true,mode:'color'}).foregroundCount,0);
});

test('one circular add stroke uses inclusive pixel-centre distance and can paint transparent source',()=>{
  const result=extractLogoPixels(image(5,5,()=>[255,20,30,0]),{
    manualStrokes:[{mode:'add',radius:1,points:[[2.5,2.5]]}],
  });
  assert.equal(result.foregroundCount,5);
  for(const [x,y]of [[2,2],[1,2],[3,2],[2,1],[2,3]])assert.deepEqual(pixel(result,x,y),black);
  assert.equal(pixel(result,1,1)[3],0);
});

test('widely separated pointer samples produce one continuous round-ended brush segment',()=>{
  const result=extractLogoPixels(image(10,7,()=>white),{
    blankBase:true,manualStrokes:[{mode:'add',radius:1,points:[[1.5,3.5],[7.5,3.5]]}],
  });
  for(let x=0;x<=8;x++)assert.equal(pixel(result,x,3)[3],255);
  for(let x=1;x<=7;x++)assert.equal(pixel(result,x,2)[3],255);
  assert.equal(pixel(result,0,2)[3],0);assert.equal(pixel(result,9,3)[3],0);
  assert.equal(result.foregroundCount,23);
});

test('manual strokes apply after erase rectangles, in order, and recount foreground after erase/re-add',()=>{
  const result=extractLogoPixels(image(5,5,()=>black),{
    mode:'dark',eraseRects:[{x:0,y:0,width:5,height:5}],
    manualStrokes:[
      {mode:'add',radius:1,points:[[2.5,2.5]]},
      {mode:'erase',radius:.25,points:[[2.5,2.5]]},
      {mode:'add',radius:.25,points:[[2.5,2.5]]},
      {mode:'erase',radius:.25,points:[[3.5,2.5]]},
    ],
  });
  assert.equal(result.foregroundCount,4);
  assert.equal(pixel(result,2,2)[3],255);assert.equal(pixel(result,3,2)[3],0);
});

test('the same persisted brush recipe retains original-image coordinates across crop and threshold changes',()=>{
  const source=image(8,7,()=>white);
  const settings={blankBase:true,manualStrokes:[{mode:'add',radius:1,points:[[4.5,3.5]]}]};
  const persisted=JSON.parse(JSON.stringify(settings));
  const full=extractLogoPixels(source,persisted);
  const cropped=extractLogoPixels(source,{...persisted,threshold:1,crop:{x:3,y:2,width:4,height:4}});
  assert.equal(cropped.foregroundCount,5);
  for(let y=0;y<4;y++)for(let x=0;x<4;x++)assert.deepEqual(pixel(cropped,x,y),pixel(full,x+3,y+2));
  const smaller=extractLogoPixels(source,{...persisted,threshold:254,crop:{x:4,y:3,width:2,height:2}});
  assert.equal(smaller.foregroundCount,3);
  assert.deepEqual(persisted,settings);
});

test('segments crossing the image clip to the crop and duplicate samples remain valid',()=>{
  const result=extractLogoPixels(image(5,5,()=>white),{
    blankBase:true,crop:{x:1,y:1,width:3,height:3},manualStrokes:[
      {mode:'add',radius:.5,points:[[-100,2.5],[100,2.5],[100,2.5]]},
      {mode:'add',radius:.25,points:[[-8,-8]]},
    ],
  });
  assert.equal(result.width,3);assert.equal(result.height,3);assert.equal(result.foregroundCount,3);
  for(let x=0;x<3;x++)assert.equal(pixel(result,x,1)[3],255);
});

test('manual editing does not mutate image data or the persisted stroke/crop recipe',()=>{
  const source=image(7,6,(x,y)=>x===y?black:red),before=source.data.slice();
  const settings={mode:'dark',threshold:80,crop:{x:1,y:1,width:5,height:4},manualStrokes:[
    {mode:'add',radius:1.2,points:[[2.4,2.6],[4.1,3.9]]},
    {mode:'erase',radius:.8,points:[[3.2,3.1]]},
  ]};
  const beforeSettings=structuredClone(settings),result=extractLogoPixels(source,settings);
  assert.deepEqual(source.data,before);assert.deepEqual(settings,beforeSettings);
  assert.notEqual(result.data,source.data);
  for(let i=0;i<result.data.length;i+=4){
    assert.deepEqual(Array.from(result.data.slice(i,i+3)),[0,0,0]);
    assert.ok(result.data[i+3]===0||result.data[i+3]===255);
  }
});

test('manual editing rejects malformed modes, geometry, blank flags and excessive recipe sizes',()=>{
  const source=image(3,3,()=>white),valid={mode:'add',radius:1,points:[[1.5,1.5]]};
  const options=[
    {blankBase:1},{manualStrokes:{}},{manualStrokes:[null]},
    ...['paint','restore'].map(mode=>({manualStrokes:[{...valid,mode}]})),
    ...[0,-1,NaN,Infinity,10001].map(radius=>({manualStrokes:[{...valid,radius}]})),
    ...[[],[[NaN,1]],[[1,Infinity]],[[1]],[[1,2,3]],[[1e10,0]]].map(points=>({manualStrokes:[{...valid,points}]})),
    {manualStrokes:Array(10001).fill(valid)},
    {manualStrokes:[{...valid,points:Array(10001).fill([0,0])}]},
    {manualStrokes:Array(11).fill({...valid,points:Array(10000).fill([0,0])})},
  ];
  for(const option of options)assert.throws(()=>extractLogoPixels(source,option),e=>e instanceof CutoutError&&e.code.startsWith('INVALID_'));
});

test('ordered rectangle erases earlier brush ink and a later brush can add it back',()=>{
  const rect={x:3,y:2,width:3,height:3};
  const result=extractLogoPixels(image(10,7,()=>black),{
    blankBase:true,eraseRects:[rect],manualStrokes:[
      {mode:'add',radius:1,points:[[1.5,3.5],[7.5,3.5]]},
      {shape:'rect',mode:'erase',rect},
      {mode:'add',radius:.25,points:[[4.5,3.5]]},
    ],
  });
  assert.equal(result.foregroundCount,15);
  assert.equal(pixel(result,2,3)[3],255);
  assert.equal(pixel(result,3,3)[3],0);assert.equal(pixel(result,4,3)[3],255);assert.equal(pixel(result,5,3)[3],0);
  assert.equal(pixel(result,4,2)[3],0);assert.equal(pixel(result,4,4)[3],0);
});

test('ordered rectangle uses fractional original-image coordinates and clips to the crop',()=>{
  const source=image(8,7,()=>black);
  const result=extractLogoPixels(source,{
    mode:'dark',crop:{x:2,y:1,width:4,height:4},manualStrokes:[
      {shape:'rect',mode:'erase',rect:{x:3.2,y:2.2,width:1.1,height:1.1}},
      {shape:'rect',mode:'erase',rect:{x:-5,y:-5,width:8,height:8}},
      {shape:'rect',mode:'erase',rect:{x:50,y:50,width:4,height:4}},
      {shape:'rect',mode:'erase',rect:{x:4,y:2,width:0,height:3}},
    ],
  });
  assert.equal(result.foregroundCount,10);
  for(const [x,y]of [[0,0],[0,1],[1,1],[2,1],[1,2],[2,2]])assert.equal(pixel(result,x,y)[3],0);
  assert.equal(pixel(result,3,3)[3],255);assert.equal(pixel(result,1,0)[3],255);
});

test('ordered rectangle recipes persist unchanged and reject invalid shapes, modes or rectangles',()=>{
  const source=image(4,4,()=>white),rect={x:1,y:1,width:2,height:2};
  const recipe={blankBase:true,manualStrokes:[
    {shape:'brush',mode:'add',radius:2,points:[[2,2]]},
    {shape:'rect',mode:'erase',rect},
  ]};
  const before=structuredClone(recipe),roundtrip=JSON.parse(JSON.stringify(recipe));
  assert.deepEqual(extractLogoPixels(source,recipe).data,extractLogoPixels(source,roundtrip).data);
  assert.deepEqual(recipe,before);
  const invalid=[
    {shape:'ellipse',mode:'erase',rect},
    {shape:'rect',mode:'add',rect},
    {shape:'rect',rect},
    ...[null,[],{}, {x:0,y:0,width:-1,height:2}, {x:0,y:0,width:1,height:NaN},
      {x:Infinity,y:0,width:1,height:2}, {x:Number.MAX_VALUE,y:0,width:Number.MAX_VALUE,height:2}]
      .map(rect=>({shape:'rect',mode:'erase',rect})),
  ];
  for(const operation of invalid)assert.throws(()=>extractLogoPixels(source,{manualStrokes:[operation]}),
    e=>e instanceof CutoutError&&e.code.startsWith('INVALID_'));
});

test('alphaThreshold defaults to legacy alpha1 inclusion and filters low-alpha noise in every extraction mode',()=>{
  const alphas=[0,1,15,16,63,64,127,128,254,255];
  for(const mode of ['dark','light','color','background']){
    const ink=mode==='light'?white:black;
    const source=image(alphas.length,1,x=>[...ink.slice(0,3),alphas[x]]);
    const settings={mode,color:mode==='background'?red.slice(0,3):ink.slice(0,3),tolerance:10};
    const before=source.data.slice();
    const legacy=extractLogoPixels(source,settings);
    assert.equal(legacy.foregroundCount,9,mode);
    assert.deepEqual(legacy.data,extractLogoPixels(source,{...settings,alphaThreshold:1}).data);
    for(const [alphaThreshold,count]of [[16,7],[64,5],[128,3]]){
      const result=extractLogoPixels(source,{...settings,alphaThreshold});
      assert.equal(result.foregroundCount,count,`${mode} cutoff ${alphaThreshold}`);
      for(let x=0;x<alphas.length;x++)assert.equal(pixel(result,x,0)[3],alphas[x]>=alphaThreshold?255:0);
    }
    assert.deepEqual(source.data,before);
  }
});

test('alpha-filtered edge samples do not invert automatic polarity of opaque ink',()=>{
  const source=image(5,5,(x,y)=>x===2&&y===2?black:[0,0,0,1]);
  const result=extractLogoPixels(source,{alphaThreshold:128});
  assert.equal(result.mode,'dark');assert.equal(result.foregroundCount,1);
  assert.equal(pixel(result,2,2)[3],255);assert.equal(pixel(result,0,0)[3],0);
  assert.equal(extractLogoPixels(source).mode,'light','legacy low-alpha border retains its prior behavior');
});

test('background reference sampling excludes low-alpha edge noise before falling back to visible content',()=>{
  const source=image(5,5,(x,y)=>{
    if(x===2&&y===2)return red;
    if(x===2&&y===3)return white;
    return x===0||y===0||x===4||y===4?[0,0,0,1]:[0,0,0,0];
  });
  const result=extractLogoPixels(source,{mode:'background',alphaThreshold:128,tolerance:10});
  assert.equal(result.foregroundCount,1);
  assert.equal(pixel(result,2,2)[3],0);assert.equal(pixel(result,2,3)[3],255);
});

test('high alpha filtering never prevents explicit manual add on transparent source or blank base',()=>{
  const source=image(5,5,()=>[255,255,255,0]);
  for(const blankBase of [false,true]){
    const result=extractLogoPixels(source,{blankBase,alphaThreshold:255,
      manualStrokes:[{mode:'add',radius:1,points:[[2.5,2.5]]}],
    });
    assert.equal(result.foregroundCount,5);assert.deepEqual(pixel(result,2,2),black);
  }
});

test('invalid alpha cutoffs are rejected even when a blank mask or empty image is requested',()=>{
  for(const alphaThreshold of [0,-1,256,NaN,Infinity,'128',null]){
    for(const source of [image(2,2),{width:0,height:0,data:new Uint8ClampedArray(0)}]){
      assert.throws(()=>extractLogoPixels(source,{alphaThreshold,blankBase:true}),
        e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
    }
  }
});
