import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const code = await readFile(new URL('../web/cutout-core.js', import.meta.url), 'utf8');
const { extractLogoPixels, suggestLogoAutoSettings, suggestLogoColor, suggestLogoToneThreshold, colorizeLogoMask, CutoutError } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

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

test('hue extraction keeps green, cyan highlights and yellow-green gradients while excluding white, gray, red and gold',()=>{
  const colors=[[3,160,55,255],[129,197,199,255],[176,214,115,255],white,[180,180,180,255],red,[214,174,123,255],[245,250,248,255]];
  const source=image(colors.length,1,x=>colors[x]),before=source.data.slice();
  const result=extractLogoPixels(source,{mode:'hue',color:[20,160,55]});
  assert.equal(result.mode,'hue');assert.equal(result.foregroundCount,3);
  for(let x=0;x<colors.length;x++)assert.equal(pixel(result,x,0)[3],x<3?255:0,`sample ${x}`);
  assert.deepEqual(source.data,before);
});

test('circular hue distance joins red samples across zero degrees and obeys the requested tolerance',()=>{
  const source=image(5,1,x=>[[200,20,40,255],[200,40,20,255],[255,4,0,255],[255,0,4,255],[0,200,0,255]][x]);
  const redFamily=extractLogoPixels(source,{mode:'hue',color:[255,0,0],hueTolerance:10});
  assert.equal(redFamily.foregroundCount,4);assert.equal(pixel(redFamily,4,0)[3],0);
  const narrow=extractLogoPixels(source,{mode:'hue',color:[255,0,0],hueTolerance:1});
  assert.equal(narrow.foregroundCount,2);assert.equal(pixel(narrow,2,0)[3],255);assert.equal(pixel(narrow,3,0)[3],255);
});

test('hue extraction applies saturation and alpha cutoffs independently and never assigns a hue to exact gray',()=>{
  const source=image(5,1,x=>[[200,180,180,255],[200,160,160,255],[200,20,20,127],[200,20,20,128],[100,100,100,255]][x]);
  const settings={mode:'hue',color:[200,20,20],hueTolerance:5,alphaThreshold:128};
  const result=extractLogoPixels(source,settings);
  assert.equal(result.foregroundCount,2);assert.equal(pixel(result,0,0)[3],0);assert.equal(pixel(result,1,0)[3],255);
  assert.equal(pixel(result,2,0)[3],0);assert.equal(pixel(result,3,0)[3],255);assert.equal(pixel(result,4,0)[3],0);
  const permissive=extractLogoPixels(source,{...settings,saturationThreshold:0});
  assert.equal(permissive.foregroundCount,3);assert.equal(pixel(permissive,0,0)[3],255);assert.equal(pixel(permissive,4,0)[3],0);
  assert.equal(extractLogoPixels(source,{...settings,saturationThreshold:.5}).foregroundCount,1);
});

test('hue recipes preserve original crop coordinates, ordered manual edits, transparency and JSON round trips',()=>{
  const source=image(8,6,(x,y)=>x===4&&y>=1&&y<=4?[20,160,55,y===1?20:255]:white),before=source.data.slice();
  const settings={mode:'hue',color:[20,160,55],hueTolerance:65,saturationThreshold:.12,alphaThreshold:128,
    crop:{x:2,y:1,width:4,height:4},eraseRects:[{x:4,y:2,width:1,height:1}],manualStrokes:[
      {mode:'add',radius:.25,points:[[3.5,2.5]]},
      {shape:'rect',mode:'erase',rect:{x:4,y:3,width:1,height:1}},
      {mode:'add',radius:.25,points:[[4.5,3.5]]},
    ]},recipe=JSON.parse(JSON.stringify(settings));
  const result=extractLogoPixels(source,settings);
  assert.equal(result.foregroundCount,3);assert.equal(pixel(result,2,0)[3],0,'low-alpha ink remains transparent');
  assert.equal(pixel(result,2,1)[3],0,'rectangle erase removes selected ink');
  assert.equal(pixel(result,1,1)[3],255,'manual add paints over excluded white');
  assert.equal(pixel(result,2,2)[3],255,'later manual add restores an erased pixel');
  assert.deepEqual(extractLogoPixels(source,recipe).data,result.data);assert.deepEqual(settings,recipe);assert.deepEqual(source.data,before);
  assert.equal(extractLogoPixels(source,{...settings,blankBase:true}).foregroundCount,2);
});

test('hue extraction rejects absent or achromatic samples and invalid hue or saturation options',()=>{
  const source=image(2,2),empty={width:0,height:0,data:new Uint8ClampedArray(0)};
  for(const color of [undefined,null,[],[1,2],[256,0,0],[128,128,128],[255,254,254],[10,0,0],[200,185,185]]){
    for(const bitmap of [source,empty])assert.throws(()=>extractLogoPixels(bitmap,{mode:'hue',color}),e=>e instanceof CutoutError&&e.code==='INVALID_COLOR');
  }
  for(const hueTolerance of [0,-1,181,NaN,Infinity,'65',null])assert.throws(()=>extractLogoPixels(source,{mode:'hue',color:[20,160,55],hueTolerance}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  for(const saturationThreshold of [-.01,1.01,NaN,Infinity,'.12',null])assert.throws(()=>extractLogoPixels(source,{mode:'hue',color:[20,160,55],saturationThreshold}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
});

test('suggested colors favor interior artwork over colored frames without hardcoding a color family',()=>{
  for(const ink of [[20,160,55,255],[40,70,210,255],[200,30,175,255]]){
    const source=image(61,51,(x,y)=>x<3||y<3||x>=58||y>=48?red:x>=21&&x<40&&y>=15&&y<36?ink:white),before=source.data.slice();
    const color=suggestLogoColor(source);
    assert.ok(color.every((value,i)=>Math.abs(value-ink[i])<25),`expected the interior ${ink.slice(0,3)} family, got ${color}`);
    const result=extractLogoPixels(source,{mode:'hue',color,hueTolerance:20});
    assert.equal(result.foregroundCount,19*21);assert.equal(pixel(result,0,0)[3],0);assert.equal(pixel(result,25,20)[3],255);
    assert.deepEqual(source.data,before);
  }
});

test('color suggestions honor original crop coordinates and alpha filtering, including red hue wraparound',()=>{
  const source=image(12,8,(x,y)=>x<6?[20,160,55,255]:y<2?[0,0,255,10]:(x+y)%2?[210,20,35,255]:[210,35,20,255]);
  const crop={x:6,y:0,width:6,height:8},color=suggestLogoColor(source,{crop,alphaThreshold:128});
  assert.ok(color[0]>190&&color[1]<40&&color[2]<40,`expected red, got ${color}`);
  const result=extractLogoPixels(source,{mode:'hue',color,crop,alphaThreshold:128,hueTolerance:15});
  assert.equal(result.foregroundCount,36);
});

test('a representative of pale neighboring hue families remains a valid chromatic sample',()=>{
  const source=image(2,1,x=>x?[198,200,176,255]:[200,176,176,255]),color=suggestLogoColor(source);
  assert.ok(extractLogoPixels(source,{mode:'hue',color}).foregroundCount>0);
});

test('suggestions explicitly reject grayscale, transparent, empty and out-of-image crops instead of guessing a color',()=>{
  const sources=[image(5,4,(x,y)=>x%2?black:white),image(3,3,()=>[130,128,129,255]),image(3,3,()=>[20,160,55,0]),{width:0,height:0,data:new Uint8ClampedArray(0)}];
  for(const source of sources)assert.throws(()=>suggestLogoColor(source),e=>e instanceof CutoutError&&e.code==='NO_CHROMATIC_COLOR');
  assert.throws(()=>suggestLogoColor(image(3,3,()=>red),{crop:{x:10,y:10,width:3,height:3}}),e=>e instanceof CutoutError&&e.code==='NO_CHROMATIC_COLOR');
  for(const options of [null,[],{alphaThreshold:0},{crop:{x:0,y:0,width:-1,height:2}}])assert.throws(()=>suggestLogoColor(image(3,3,()=>red),options),e=>e instanceof CutoutError&&e.code.startsWith('INVALID_'));
});

test('a hue luminance ceiling is inclusive, leaves the default unchanged and preserves explicit hand edits',()=>{
  const source=image(4,1,x=>[[0,100,0,255],[0,200,0,255],[0,240,0,255],white][x]),base={mode:'hue',color:[0,200,0]};
  assert.equal(extractLogoPixels(source,base).foregroundCount,3);
  assert.deepEqual(extractLogoPixels(source,{...base,maxLuminance:255}).data,extractLogoPixels(source,base).data);
  const exact=200*.7152;
  assert.equal(extractLogoPixels(source,{...base,maxLuminance:exact}).foregroundCount,2);
  assert.equal(extractLogoPixels(source,{...base,maxLuminance:exact-.001}).foregroundCount,1);
  const settings={...base,maxLuminance:100,manualStrokes:[{mode:'add',radius:.25,points:[[2.5,.5]]}]},before=structuredClone(settings);
  const result=extractLogoPixels(source,settings);assert.equal(result.foregroundCount,2);assert.equal(pixel(result,2,0)[3],255);
  assert.deepEqual(extractLogoPixels(source,JSON.parse(JSON.stringify(settings))).data,result.data);assert.deepEqual(settings,before);
});

test('tone suggestions use the candidate hue-family percentile and retain a flat bright yellow logo',()=>{
  const yellow=[255,255,0,255],flat=image(7,4,()=>yellow),flatSettings={mode:'hue',color:yellow.slice(0,3)};
  const threshold=suggestLogoToneThreshold(flat,flatSettings);
  assert.equal(threshold,237);assert.equal(extractLogoPixels(flat,{...flatSettings,maxLuminance:threshold}).foregroundCount,28);
  const source=image(20,1,x=>x<17?[0,140+x,0,255]:x<19?[160,230,160,255]:red);
  const settings={mode:'hue',color:[0,180,0]},before=source.data.slice();
  const suggested=suggestLogoToneThreshold(source,settings);
  assert.equal(suggested,112,'17th of 19 selected green pixels rounds upward from 111.5712');
  assert.equal(extractLogoPixels(source,{...settings,maxLuminance:suggested}).foregroundCount,17);
  assert.deepEqual(source.data,before);
});

test('tone suggestions honor crop, hue and alpha, while ignoring a previous ceiling, blank base and added strokes',()=>{
  const source=image(8,3,(x,y)=>x<4?red:x===7?[0,250,0,20]:[0,150+y,0,255]);
  const settings={color:[0,180,0],hueTolerance:20,saturationThreshold:.2,crop:{x:4,y:0,width:4,height:3},alphaThreshold:128,maxLuminance:0,blankBase:true,manualStrokes:[{mode:'add',radius:1,points:[[7.5,.5]]}]},before=structuredClone(settings);
  assert.equal(suggestLogoToneThreshold(source,settings),109);
  assert.deepEqual(settings,before);
});

test('invalid luminance limits and empty hue tone candidates are rejected explicitly',()=>{
  const source=image(3,2,()=>red);
  for(const options of [null,[],12])assert.throws(()=>suggestLogoToneThreshold(source,options),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  for(const maxLuminance of [-1,256,NaN,Infinity,'200',null])assert.throws(()=>extractLogoPixels(source,{mode:'hue',color:red.slice(0,3),maxLuminance}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  for(const options of [{color:[0,200,0]},{color:red.slice(0,3),crop:{x:9,y:9,width:2,height:2}},{color:red.slice(0,3),alphaThreshold:255}]){
    const candidate=options.alphaThreshold?image(3,2,()=>[...red.slice(0,3),254]):source;
    assert.throws(()=>suggestLogoToneThreshold(candidate,options),e=>e instanceof CutoutError&&e.code==='NO_HUE_PIXELS');
  }
});

test('alpha extraction retains red, green, blue and white ink by coverage alone',()=>{
  const colors=[red,[0,220,0,255],[0,0,220,255],white,[200,200,200,128],[255,255,255,127],[0,0,0,1],[230,30,30,0]];
  const source=image(colors.length,1,x=>colors[x]),before=source.data.slice();
  for(const threshold of [0,180,255]){
    const result=extractLogoPixels(source,{mode:'alpha',threshold,maxLuminance:0,alphaThreshold:128});
    assert.equal(result.mode,'alpha');assert.equal(result.foregroundCount,5);
    for(let x=0;x<colors.length;x++)assert.equal(pixel(result,x,0)[3],x<5?255:0);
    for(let at=0;at<result.data.length;at+=4)assert.deepEqual(Array.from(result.data.slice(at,at+3)),[0,0,0]);
  }
  assert.deepEqual(source.data,before);
});

test('colorizing the final cropped mask preserves source RGB and mask alpha, including holes and transparent-source additions',()=>{
  const source=image(6,4,(x,y)=>[x*30,y*50,200,x===3&&y===2?0:128]);
  const settings={mode:'alpha',alphaThreshold:128,crop:{x:1,y:1,width:4,height:2},eraseRects:[{x:2,y:1,width:1,height:1}],manualStrokes:[{mode:'add',radius:.25,points:[[3.5,2.5]]}]};
  const mask=extractLogoPixels(source,settings),sourceBefore=source.data.slice(),maskBefore=mask.data.slice();
  const colored=colorizeLogoMask(source,mask,{crop:settings.crop,paintColor:[40,50,60]});
  assert.deepEqual(pixel(colored,0,0),[30,50,200,255]);
  assert.deepEqual(pixel(colored,1,0),[0,0,0,0],'erased pixels remain transparent with no hidden original RGB');
  assert.deepEqual(pixel(colored,2,1),[40,50,60,255],'paint on transparent source must not disappear by multiplying source alpha');
  assert.deepEqual(pixel(colored,3,1),[120,100,200,255]);
  for(let at=3;at<mask.data.length;at+=4)assert.equal(colored.data[at],mask.data[at]);
  const softMask={...mask,data:mask.data.slice()};softMask.data[3]=75;
  assert.equal(colorizeLogoMask(source,softMask,{crop:settings.crop}).data[3],75,'coverage is copied rather than multiplied by the original 128 alpha');
  assert.deepEqual(source.data,sourceBefore);assert.deepEqual(mask.data,maskBefore);
});

test('a blank tracing base uses the explicit paint color even over opaque original pixels',()=>{
  const source=image(5,5,()=>red),options={mode:'alpha',blankBase:true,manualStrokes:[{mode:'add',radius:1,points:[[2.5,2.5]]}]};
  const mask=extractLogoPixels(source,options),colored=colorizeLogoMask(source,mask,{blankBase:true,paintColor:[20,40,220]});
  assert.equal(mask.foregroundCount,5);assert.deepEqual(pixel(colored,2,2),[20,40,220,255]);assert.deepEqual(pixel(colored,0,0),[0,0,0,0]);
  const transparent=image(1,1,()=>[99,88,77,0]),added=extractLogoPixels(transparent,{mode:'alpha',manualStrokes:[{mode:'add',radius:1,points:[[.5,.5]]}]});
  assert.deepEqual(pixel(colorizeLogoMask(transparent,added),0,0),[0,0,0,255],'default manual paint is explicit opaque black');
});

test('colorization uses the same normalized crop coordinates and rejects mismatched masks or invalid colors',()=>{
  const source=image(4,4,(x,y)=>[x*40,y*50,120,255]),crop={x:.5,y:1.2,width:2,height:1.1};
  const mask=extractLogoPixels(source,{mode:'alpha',crop}),colored=colorizeLogoMask(source,mask,{crop});
  assert.deepEqual([colored.width,colored.height],[3,2]);assert.deepEqual(pixel(colored,0,0),[0,50,120,255]);assert.deepEqual(pixel(colored,2,1),[80,100,120,255]);
  for(const options of [{},{crop:{x:0,y:0,width:2,height:2}},{crop:{x:20,y:20,width:3,height:2}}])assert.throws(()=>colorizeLogoMask(source,mask,options),e=>e instanceof CutoutError&&e.code==='MASK_SIZE_MISMATCH');
  for(const paintColor of [null,[],[1,2],[1,2,256],[NaN,2,3]]){
    assert.throws(()=>colorizeLogoMask(source,mask,{crop,paintColor}),e=>e instanceof CutoutError&&e.code==='INVALID_COLOR');
    assert.throws(()=>extractLogoPixels(image(0,0),{paintColor}),e=>e instanceof CutoutError&&e.code==='INVALID_COLOR','empty-image recipe validation must reject malformed persisted paint colors');
  }
  for(const options of [null,[],12,{blankBase:1}])assert.throws(()=>colorizeLogoMask(source,mask,options),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  assert.throws(()=>colorizeLogoMask(null,mask),e=>e instanceof CutoutError&&e.code==='INVALID_IMAGE');
  assert.throws(()=>colorizeLogoMask(source,{...mask,data:[]}),e=>e instanceof CutoutError&&e.code==='INVALID_IMAGE');
  assert.equal(colorizeLogoMask(image(0,0),image(0,0)).data.length,0);
});

test('white-background cutout keeps multiple unrelated colors in the same frozen bitmap',()=>{
  const colors=[red,[0,200,40,255],[30,50,230,255],white,[245,245,245,255],[0,0,0,0]],source=image(colors.length,1,x=>colors[x]);
  const mask=extractLogoPixels(source,{mode:'background',color:[255,255,255],tolerance:40}),colored=colorizeLogoMask(source,mask);
  assert.equal(mask.foregroundCount,3);
  for(let x=0;x<3;x++)assert.deepEqual(pixel(colored,x,0),colors[x]);
  for(let x=3;x<colors.length;x++)assert.deepEqual(pixel(colored,x,0),[0,0,0,0]);
});

function woodFixture(){
  return image(64,32,(x,y)=>{
    if(x>=22&&x<=42&&y>=8&&y<=24&&!(x>=28&&x<=36&&y>=12&&y<=20))return black;
    const n=Math.round(140+80*x/63-(y%10===0?8:0));return[n,n,n,255];
  });
}

test('texture assistance suppresses a gradual wood background while retaining dark strokes and an open counter',()=>{
  const source=woodFixture(),before=source.data.slice(),settings={mode:'texture',textureRadius:6};
  const result=extractLogoPixels(source,settings),global=extractLogoPixels(source,{mode:'dark',threshold:180});
  assert.equal(result.mode,'texture');assert.equal(pixel(result,30,9)[3],255);assert.equal(pixel(result,32,16)[3],0);
  assert.equal(pixel(result,5,15)[3],0);assert.equal(pixel(result,5,10)[3],0,'weak horizontal grain is not foreground');
  let globalWood=0,localWood=0;
  for(let y=0;y<32;y++)for(let x=0;x<64;x++)if(x<20||x>44||y<6||y>26){globalWood+=pixel(global,x,y)[3]>0;localWood+=pixel(result,x,y)[3]>0;}
  assert.ok(globalWood>500);assert.equal(localWood,0);
  assert.deepEqual(source.data,before);assert.deepEqual(settings,{mode:'texture',textureRadius:6});
  assert.deepEqual(extractLogoPixels(source,{mode:'texture'}).data,extractLogoPixels(source,{mode:'texture',textureRadius:3}).data,'default radius is based on the crop short side');
});

test('texture contrast is a monotone detail boundary and its normalized settings survive JSON round trips',()=>{
  const source=image(48,24,(x,y)=>x>=15&&x<30&&y>=7&&y<17?[80,80,80,255]:[190,190,190,255]);
  const low=extractLogoPixels(source,{mode:'texture',textureRadius:6,textureContrast:.4});
  const settings={mode:'texture',textureRadius:6,textureContrast:.85},high=extractLogoPixels(source,settings);
  assert.ok(high.foregroundCount>low.foregroundCount);
  for(let at=3;at<low.data.length;at+=4)if(low.data[at])assert.equal(high.data[at],255);
  assert.deepEqual(extractLogoPixels(source,JSON.parse(JSON.stringify(settings))).data,high.data);
});

test('texture preprocessing treats low-alpha RGB as white, uses crop coordinates and keeps ordered manual corrections',()=>{
  const source=woodFixture();
  for(let y=0;y<32;y++)for(let x=0;x<10;x++)source.data.set([0,0,0,1],(y*64+x)*4);
  const alternate={...source,data:source.data.slice()};
  for(let y=0;y<32;y++)for(let x=0;x<10;x++)alternate.data.set([255,255,255,1],(y*64+x)*4);
  const options={mode:'texture',alphaThreshold:128,textureRadius:6,crop:{x:4,y:2,width:44,height:28},eraseRects:[{x:29,y:8,width:3,height:3}],manualStrokes:[
    {mode:'add',radius:.25,points:[[5.5,5.5]]},
    {shape:'rect',mode:'erase',rect:{x:5,y:5,width:1,height:1}},
    {mode:'add',radius:.25,points:[[5.5,5.5]]},
  ]},before=structuredClone(options),sourceBefore=source.data.slice();
  const result=extractLogoPixels(source,options);
  assert.deepEqual(extractLogoPixels(alternate,options).data,result.data,'hidden RGB cannot bias the local background');
  assert.equal(pixel(result,1,3)[3],255,'manual add restores coverage over low-alpha source');
  assert.equal(pixel(result,26,7)[3],0,'an explicit erase remains transparent');
  assert.equal(pixel(result,28,14)[3],0,'the interior counter remains open after cropping');
  assert.equal(pixel(result,20,12)[3],255,'a vertical letter stroke remains selected');
  const blank=extractLogoPixels(source,{...options,blankBase:true});assert.equal(blank.foregroundCount,1);
  assert.deepEqual(options,before);assert.deepEqual(source.data,sourceBefore);
});

test('texture fields reuse contrast-independent preprocessing and cache eviction never changes pixels',()=>{
  const raw=woodFixture();let reads=0;
  const data=new Proxy(Array.from(raw.data),{get(target,key,receiver){if(typeof key==='string'&&/^\d+$/.test(key))reads++;return Reflect.get(target,key,receiver);}});
  const source={...raw,data},options={mode:'texture',textureRadius:6,textureContrast:.7};
  const first=extractLogoPixels(source,options),firstReads=reads;
  reads=0;const second=extractLogoPixels(source,{...options,textureContrast:.8}),cachedReads=reads;
  assert.ok(firstReads>cachedReads,'contrast changes reuse the preprocessed field');
  assert.deepEqual(second.data,extractLogoPixels({...raw,data:raw.data.slice()},{...options,textureContrast:.8}).data);
  reads=0;extractLogoPixels(source,{...options,alphaThreshold:128});assert.ok(reads>cachedReads,'alpha cutoff participates in the field cache key');
  reads=0;extractLogoPixels(source,{...options,textureRadius:7});assert.ok(reads>cachedReads,'radius participates in the field cache key');
  const cropped={...options,crop:{x:10,y:2,width:40,height:28}};
  assert.deepEqual(extractLogoPixels(source,cropped).data,extractLogoPixels({...raw,data:raw.data.slice()},cropped).data);
  for(let i=0;i<5;i++)extractLogoPixels({...raw,data:raw.data.slice()},options);
  reads=0;const recomputed=extractLogoPixels(source,options);assert.ok(reads>cachedReads,'old cached crops are bounded and can be recomputed');
  assert.deepEqual(recomputed.data,first.data);
});

test('texture boundaries clamp even for one-pixel crops and invalid persisted options are rejected',()=>{
  assert.equal(extractLogoPixels(image(1,1,()=>black),{mode:'texture',textureRadius:80}).foregroundCount,1);
  assert.equal(extractLogoPixels(image(1,1,()=>white),{mode:'texture',textureRadius:80,textureContrast:1}).foregroundCount,0);
  assert.equal(extractLogoPixels(image(0,0),{mode:'texture'}).foregroundCount,0);
  for(const textureContrast of [.19,1.01,NaN,Infinity,'0.7',null])for(const source of [woodFixture(),image(0,0)])assert.throws(()=>extractLogoPixels(source,{mode:'texture',textureContrast}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  for(const textureRadius of [0,81,NaN,Infinity,'18',null])for(const source of [woodFixture(),image(0,0)])assert.throws(()=>extractLogoPixels(source,{mode:'texture',textureRadius}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
});

test('edge refinement retains grayscale coverage around the unchanged selection boundary',()=>{
  const shades=[0,110,119,120,124,128,132,136,137,146,255];
  const source=image(shades.length,1,x=>[shades[x],shades[x],shades[x],255]),before=source.data.slice();
  for(const edgeRefinement of ['fine','smooth'])for(const mode of ['light','dark']){
    const refined=extractLogoPixels(source,{mode,threshold:128,edgeRefinement});
    const legacy=extractLogoPixels(source,{mode,threshold:128});
    for(let x=0;x<shades.length;x++)assert.equal(pixel(refined,x,0)[3]>=128,pixel(legacy,x,0)[3]===255,`${mode}/${edgeRefinement}, shade ${shades[x]}`);
    assert.equal(pixel(refined,5,0)[3],128,'exact inclusive threshold stays at the half-coverage centre');
    assert.ok(pixel(refined,4,0)[3]>0&&pixel(refined,4,0)[3]<255,'a threshold-adjacent pixel has fractional coverage');
  }
  const fine=extractLogoPixels(source,{mode:'dark',threshold:128,edgeRefinement:'fine'});
  const smooth=extractLogoPixels(source,{mode:'dark',threshold:128,edgeRefinement:'smooth'});
  assert.equal(pixel(fine,2,0)[3],255);assert.ok(pixel(smooth,2,0)[3]<255);
  assert.equal(pixel(fine,8,0)[3],0);assert.ok(pixel(smooth,8,0)[3]>0);
  assert.deepEqual(source.data,before);
});

test('refinement retains source alpha and removes rejected faint pixels without promoting noise',()=>{
  const alphas=[0,1,63,127,128,180,254,255],source=image(alphas.length,1,x=>[20,30,40,alphas[x]]);
  for(const mode of ['alpha','dark'])for(const edgeRefinement of ['fine','smooth']){
    const result=extractLogoPixels(source,{mode,alphaThreshold:128,threshold:160,edgeRefinement});
    for(let x=0;x<alphas.length;x++)assert.equal(pixel(result,x,0)[3],alphas[x]<128?0:alphas[x]);
  }
  const soft=extractLogoPixels(image(1,1,()=>[128,128,128,180]),{mode:'dark',threshold:128,edgeRefinement:'fine'});
  assert.equal(soft.data[3],Math.round(128/255*180));
});

test('pointwise refinement preserves one-pixel strokes and counters instead of blurring neighbours',()=>{
  const source=image(9,9,(x,y)=>ring(x,y)?black:white),before=source.data.slice();
  for(const edgeRefinement of ['fine','smooth']){
    const result=extractLogoPixels(source,{mode:'dark',threshold:128,edgeRefinement});
    assert.equal(result.foregroundCount,16);
    for(let y=0;y<9;y++)for(let x=0;x<9;x++)assert.equal(pixel(result,x,y)[3],ring(x,y)?255:0);
    assert.equal(pixel(result,3,3)[3],0);assert.equal(pixel(result,2,3)[3],255);
  }
  assert.deepEqual(source.data,before);
});

test('refined distance selection uses fractional coverage and preserves opposite threshold ties',()=>{
  const source=image(5,1,x=>[[0,0,0,255],[4,0,0,255],[10,0,0,255],[14,0,0,255],[30,0,0,255]][x]);
  const keep=extractLogoPixels(source,{mode:'color',color:[0,0,0],tolerance:10,edgeRefinement:'fine'});
  const drop=extractLogoPixels(source,{mode:'background',color:[0,0,0],tolerance:10,edgeRefinement:'fine'});
  assert.equal(pixel(keep,0,0)[3],255);assert.equal(pixel(drop,0,0)[3],0);
  assert.equal(pixel(keep,2,0)[3],128);assert.equal(pixel(drop,2,0)[3],127);
  assert.ok(pixel(keep,3,0)[3]>0&&pixel(keep,3,0)[3]<128);
  assert.ok(pixel(drop,3,0)[3]>128&&pixel(drop,3,0)[3]<255);
  assert.equal(pixel(keep,4,0)[3],0);assert.equal(pixel(drop,4,0)[3],255);
});

test('refined hue selection softens its actual boundaries while full-family limits keep solid ink',()=>{
  const source=image(5,1,x=>[[255,0,0,255],[255,102,0,255],[255,128,0,255],[255,153,0,255],[128,128,128,255]][x]);
  const result=extractLogoPixels(source,{mode:'hue',color:[255,0,0],hueTolerance:30,saturationThreshold:.2,maxLuminance:255,edgeRefinement:'fine'});
  assert.equal(pixel(result,0,0)[3],255);assert.equal(pixel(result,1,0)[3],255);
  assert.ok(pixel(result,2,0)[3]>0&&pixel(result,2,0)[3]<255);
  assert.equal(pixel(result,3,0)[3],0);assert.equal(pixel(result,4,0)[3],0);
  const full=extractLogoPixels(source,{mode:'hue',color:[255,0,0],hueTolerance:180,saturationThreshold:0,maxLuminance:255,edgeRefinement:'smooth'});
  for(let x=0;x<4;x++)assert.equal(pixel(full,x,0)[3],255);
  assert.equal(pixel(full,4,0)[3],0,'neutral RGB never gains a made-up hue');
  const wood=extractLogoPixels(woodFixture(),{mode:'texture',textureRadius:6,edgeRefinement:'smooth'});
  assert.equal(pixel(wood,30,9)[3],255);assert.equal(pixel(wood,32,16)[3],0);assert.equal(pixel(wood,5,15)[3],0);
});

test('manual erasure and re-add remain exact after refined extraction and color shares the finalized coverage',()=>{
  const source=image(6,4,()=>[128,128,128,180]),settings={mode:'dark',threshold:128,edgeRefinement:'fine',
    eraseRects:[{x:0,y:0,width:2,height:1}],manualStrokes:[
      {mode:'erase',radius:.25,points:[[2.5,1.5]]},
      {mode:'add',radius:.25,points:[[3.5,1.5]]},
      {shape:'rect',mode:'erase',rect:{x:3,y:1,width:1,height:1}},
      {mode:'add',radius:.25,points:[[4.5,1.5]]},
    ]},before=structuredClone(settings),pixelsBefore=source.data.slice();
  const result=extractLogoPixels(source,settings),colored=colorizeLogoMask(source,result);
  assert.equal(pixel(result,0,0)[3],0);assert.equal(pixel(result,2,1)[3],0);assert.equal(pixel(result,3,1)[3],0);assert.equal(pixel(result,4,1)[3],255);
  assert.equal(pixel(result,5,3)[3],90);
  for(let at=3;at<result.data.length;at+=4)assert.equal(colored.data[at],result.data[at]);
  assert.deepEqual(settings,before);assert.deepEqual(source.data,pixelsBefore);
});

test('legacy recipes remain binary and absent refinement equals explicit none in every selector',()=>{
  const source=image(20,10,(x,y)=>[x*12,y*25,120,(x+y)*8]),modes=['auto','light','dark','alpha','color','background','hue','texture'];
  for(const mode of modes){
    const options={mode,color:[200,30,40],threshold:128,alphaThreshold:50,textureRadius:2};
    const original=extractLogoPixels(source,options),explicit=extractLogoPixels(source,{...options,edgeRefinement:'none'});
    assert.deepEqual(original,explicit);
    for(let at=3;at<original.data.length;at+=4)assert.ok(original.data[at]===0||original.data[at]===255);
  }
  for(const edgeRefinement of ['soft','',null,0,false,{},[]])for(const source of [image(1,1),image(0,0)])
    assert.throws(()=>extractLogoPixels(source,{edgeRefinement}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
});

test('initial automatic thresholds retain gold and very pale gray one-pixel rings with completely clear white holes and backgrounds',()=>{
  for(const ink of [[245,193,31,255],[225,225,225,255],[248,248,248,255]]){
    const source=image(9,9,(x,y)=>ring(x,y)?ink:white),settings=suggestLogoAutoSettings(source);
    assert.equal(settings.autoMode,'dark');assert.equal(settings.autoModeVersion,2);
    assert.ok(settings.threshold>180&&settings.threshold<255);
    assert.equal(settings.threshold*2,Math.round(settings.threshold*2));
    for(const edgeRefinement of ['none','fine','smooth']){
      const result=extractLogoPixels(source,{...settings,mode:settings.autoMode,edgeRefinement});
      assert.equal(result.foregroundCount,16,`${ink.slice(0,3)} ${edgeRefinement}`);
      for(let y=0;y<9;y++)for(let x=0;x<9;x++)assert.equal(pixel(result,x,y)[3],ring(x,y)?255:0,`${ink.slice(0,3)} ${edgeRefinement} at ${x},${y}`);
    }
    assert.equal(extractLogoPixels(source,{mode:'dark',threshold:180,edgeRefinement:'fine'}).foregroundCount,0,'manual threshold 180 must remain exactly as requested');
  }
  const pale=suggestLogoAutoSettings(image(9,9,(x,y)=>ring(x,y)?[248,248,248,255]:white));
  assert.equal(pale.threshold,251.5);assert.equal(pale.toneEdgeWidth,1.75,'a narrow brightness separation cannot use the old 8/16-level edge band');
});

test('background-side recursive splitting retains mixed black, gold and pale ink instead of stopping at the darkest group',()=>{
  for(const reverse of [false,true]){
    const source=image(40,20,(x,y)=>{
      let shade=x<20&&y>=4&&y<16?0:x>=22&&x<29&&y>=4&&y<16?192:x>=31&&x<37&&y>=4&&y<16?248:255;
      if(reverse)shade=255-shade;
      return[shade,shade,shade,255];
    });
    const settings=suggestLogoAutoSettings(source);assert.equal(settings.autoMode,reverse?'light':'dark');
    for(const edgeRefinement of ['fine','smooth']){
      const result=extractLogoPixels(source,{...settings,mode:settings.autoMode,edgeRefinement});
      assert.equal(pixel(result,8,8)[3],255,'the strongest ink remains');
      assert.equal(pixel(result,24,8)[3],255,'mid-brightness ink remains');
      assert.equal(pixel(result,33,8)[3],255,'the lightest/darkest foreground group remains');
      assert.equal(pixel(result,39,8)[3],0,'the background stays completely transparent');
    }
  }
});

test('minor near-white JPEG background variations do not become an additional foreground class',()=>{
  for(const ink of [[245,193,31,255],[248,248,248,255]]){
    const source=image(32,24,(x,y)=>x>=8&&x<24&&y>=6&&y<18?ink:[253+(x+y)%3,253+(x+y)%3,253+(x+y)%3,255]);
    const settings=suggestLogoAutoSettings(source);
    assert.ok(settings.threshold<253,'the split must separate ink from the entire JPEG background cluster');
    for(const edgeRefinement of ['fine','smooth']){
      const result=extractLogoPixels(source,{...settings,mode:settings.autoMode,edgeRefinement});
      assert.equal(result.foregroundCount,16*12);assert.equal(pixel(result,10,10)[3],255);
      for(let y=0;y<24;y++)for(let x=0;x<32;x++)if(x<8||x>=24||y<6||y>=18)assert.equal(pixel(result,x,y)[3],0);
    }
  }
});

test('automatic suggestions preserve existing colored-border polarity inference without silently cropping the frame',()=>{
  const source=image(120,100,(x,y)=>x<4||x>=116||y<4||y>=96?red:x>=30&&x<90&&y>=25&&y<75?[15,145,65,255]:white);
  const settings=suggestLogoAutoSettings(source);assert.equal(settings.autoMode,'dark');
  const result=extractLogoPixels(source,{...settings,mode:settings.autoMode,edgeRefinement:'fine'});
  assert.equal(pixel(result,35,30)[3],255);assert.equal(pixel(result,20,20)[3],0);assert.equal(pixel(result,0,0)[3],255,'only explicit cropping should remove a decorative frame');
});

test('uniform opaque backgrounds and empty crops use a neutral fallback while transparent monochrome ink remains extractable',()=>{
  for(const ink of [black,white,[245,193,31,255],[225,225,225,255]]){
    const solid=image(9,9,()=>ink),settings=suggestLogoAutoSettings(solid);
    assert.equal(settings.threshold,127.5);assert.equal(settings.toneEdgeWidth,8);
    assert.equal(extractLogoPixels(solid,{...settings,mode:settings.autoMode,edgeRefinement:'fine'}).foregroundCount,0,'uniform opaque pixels must not be interpreted as a filled logo');
    const transparent=image(9,9,(x,y)=>ring(x,y)?ink:[255,0,255,0]),suggestion=suggestLogoAutoSettings(transparent);
    assert.equal(suggestion.threshold,127.5);
    assert.equal(suggestion.autoMode,ink===black?'dark':'light');
    const result=extractLogoPixels(transparent,{...suggestion,mode:suggestion.autoMode,edgeRefinement:'fine'});
    assert.equal(result.foregroundCount,16);assert.equal(pixel(result,4,4)[3],0);assert.equal(pixel(result,0,0)[3],0);
  }
  for(const source of [image(0,0),image(5,5,()=>[30,40,50,0])])assert.deepEqual(suggestLogoAutoSettings(source),{threshold:127.5,toneEdgeWidth:8,autoMode:'dark',autoModeVersion:2});
  const outside=suggestLogoAutoSettings(image(5,5),{crop:{x:20,y:20,width:3,height:3}});assert.equal(outside.threshold,127.5);
});

test('automatic statistics honor crop and source alpha without changing caller pixels or saved options',()=>{
  const source=image(20,15,(x,y)=>x>=5&&x<14&&y>=3&&y<12?ring(x-5,y-3)?[248,248,248,255]:white:[0,0,0,1]);
  const options={crop:{x:5,y:3,width:9,height:9},alphaThreshold:128,threshold:42,mode:'light',manualStrokes:[{mode:'add',radius:1,points:[[2,2]]}]};
  const before=structuredClone(options),sourceBefore=source.data.slice(),settings=suggestLogoAutoSettings(source,options);
  const isolated=image(9,9,(x,y)=>ring(x,y)?[248,248,248,255]:white);
  assert.deepEqual(settings,suggestLogoAutoSettings(isolated));
  assert.deepEqual(options,before);assert.deepEqual(source.data,sourceBefore);
  const hidden1=image(9,9,(x,y)=>ring(x,y)?[248,248,248,255]:x===0?[0,0,0,1]:white);
  const hidden2=image(9,9,(x,y)=>ring(x,y)?[248,248,248,255]:x===0?[255,255,255,1]:white);
  assert.deepEqual(suggestLogoAutoSettings(hidden1,{alphaThreshold:128}),suggestLogoAutoSettings(hidden2,{alphaThreshold:128}));
});

test('toneEdgeWidth affects only brightness edge transitions, preserves legacy defaults, and leaves ordered manual edits authoritative',()=>{
  const source=image(5,1,x=>{const value=[110,124,128,132,146][x];return[value,value,value,255];});
  for(const edgeRefinement of ['none','fine','smooth'])for(const mode of ['light','dark']){
    const settings={mode,threshold:128,edgeRefinement};
    assert.deepEqual(extractLogoPixels(source,settings),extractLogoPixels(source,{...settings,toneEdgeWidth:8}),'omitted width retains existing fine8/smooth16 behavior byte for byte');
    const narrow=extractLogoPixels(source,{...settings,toneEdgeWidth:1});
    if(edgeRefinement!=='none'){
      assert.equal(pixel(narrow,1,0)[3],mode==='dark'?255:0);assert.equal(pixel(narrow,3,0)[3],mode==='dark'?0:255);
    }
  }
  for(const mode of ['alpha','color','background','hue','texture']){
    const colored=image(12,8,(x,y)=>[x*20,y*30,40,255]),settings={mode,color:[200,20,40],threshold:128,edgeRefinement:'smooth',textureRadius:2};
    assert.deepEqual(extractLogoPixels(colored,settings),extractLogoPixels(colored,{...settings,toneEdgeWidth:.125}),`tone width must not change ${mode}`);
  }
  const pale=image(9,9,(x,y)=>ring(x,y)?[248,248,248,255]:white),settings=suggestLogoAutoSettings(pale);
  const edited=extractLogoPixels(pale,{...settings,mode:settings.autoMode,edgeRefinement:'smooth',manualStrokes:[
    {mode:'erase',radius:.25,points:[[2.5,3.5]]},{mode:'add',radius:.25,points:[[4.5,4.5]]},
  ]});
  assert.equal(pixel(edited,2,3)[3],0);assert.equal(pixel(edited,4,4)[3],255);assert.equal(pixel(edited,3,3)[3],0);
});

test('automatic suggestion inputs and persisted tone widths reject invalid values even with empty or blank images',()=>{
  for(const options of [null,[],4,{alphaThreshold:0},{alphaThreshold:'128'},{crop:{x:0,y:0,width:-1,height:1}}])
    assert.throws(()=>suggestLogoAutoSettings(image(2,2),options),e=>e instanceof CutoutError&&e.code.startsWith('INVALID_'));
  assert.throws(()=>suggestLogoAutoSettings(null),e=>e instanceof CutoutError&&e.code==='INVALID_IMAGE');
  for(const toneEdgeWidth of [0,.124,16.01,-1,Infinity,NaN,'8',null,false])for(const source of [image(0,0),image(2,2)])for(const blankBase of [true,false])
    assert.throws(()=>extractLogoPixels(source,{toneEdgeWidth,blankBase}),e=>e instanceof CutoutError&&e.code==='INVALID_OPTIONS');
  for(const toneEdgeWidth of [.125,16])assert.doesNotThrow(()=>extractLogoPixels(image(0,0),{toneEdgeWidth}));
});
