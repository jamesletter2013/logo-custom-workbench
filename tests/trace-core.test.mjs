import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Loading a self-contained ES module through a data URL also works when the
// surrounding deployment directory has no Node-specific package.json.
const code = await readFile(new URL('../web/trace-core.js', import.meta.url), 'utf8');
const { traceRaster, toHPGL, toSVG, TraceError } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

function image(width, height, draw, background = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = draw?.(x, y) || background;
    data.set(p, (y * width + x) * 4);
  }
  return { width, height, data };
}
const black = [0, 0, 0, 255], white = [255, 255, 255, 255];
const closed = result => result.rings.forEach(r => { assert.ok(r.length >= 4); assert.deepEqual(r[0], r.at(-1)); });
const hpglPaths = text => {
  let current = [], pos;
  const rings = [];
  for (const token of text.split(';').map(s => s.trim()).filter(Boolean)) {
    const op = token.slice(0, 2), rest = token.slice(2);
    assert.ok(['IN','SP','PA','PU','PD'].includes(op));
    if (op !== 'PU' && op !== 'PD') continue;
    const nums = rest ? rest.split(',').map(Number) : [];
    assert.equal(nums.length % 2, 0);
    if (op === 'PU') {
      if (current.length) { rings.push(current); current = []; }
      if (nums.length) pos = nums.slice(-2);
    } else {
      if (!current.length) current = [pos];
      for (let i = 0; i < nums.length; i += 2) current.push(nums.slice(i, i + 2));
      pos = current.at(-1);
    }
  }
  return rings;
};

test('rectangle at image border is one closed bounded shape', () => {
  const result = traceRaster(image(12, 6, () => black));
  assert.equal(result.stats.paths, 1); assert.equal(result.stats.holes, 0);
  assert.deepEqual(result.bounds, { minX:0,minY:0,maxX:12,maxY:6,width:12,height:6 });
  closed(result);
});

test('a white counter remains a separate inner contour', () => {
  const result = traceRaster(image(12, 12, (x,y) => x >= 2 && x < 10 && y >= 2 && y < 10 && !(x >= 4 && x < 8 && y >= 4 && y < 8) ? black : white));
  assert.equal(result.stats.paths, 2); assert.equal(result.stats.holes, 1);
  assert.equal(result.stats.foregroundComponents, 1); closed(result);
  assert.match(toSVG(result), /fill-rule="evenodd"/);
});

test('separate components and diagonal contact do not become open paths', () => {
  const result = traceRaster(image(8, 8, (x,y) => (x >= 1 && x < 3 && y >= 1 && y < 3) || (x >= 3 && x < 5 && y >= 3 && y < 5) ? black : white));
  assert.equal(result.stats.paths, 2); assert.equal(result.stats.holes, 0); closed(result);
});

test('nested island preserves outer shape, hole, and inner foreground', () => {
  const result = traceRaster(image(17,17,(x,y) => {
    if (x < 1 || x > 15 || y < 1 || y > 15) return white;
    if (x >= 4 && x <= 12 && y >= 4 && y <= 12) return x >= 7 && x <= 9 && y >= 7 && y <= 9 ? black : white;
    return black;
  }));
  assert.equal(result.stats.paths, 3); assert.equal(result.stats.holes, 1);
  assert.equal(result.stats.foregroundComponents, 2); closed(result);
});

test('antialiased saddle uses gray levels instead of arbitrarily joining white detail', () => {
  // This 2x2 saddle is sampled from the uploaded gray logo's seal. At a cutoff
  // of 195.5 the diagonal foreground is connected; its white corners remain apart.
  const shades=[[206,171],[174,201]];
  const result=traceRaster(image(6,6,(x,y)=>{
    if(x<2||x>3||y<2||y>3)return white;
    const n=shades[y-2][x-2];return [n,n,n,255];
  }),{threshold:196,speckle:0});
  assert.equal(result.stats.saddleRule,'grayscale-asymptotic');
  assert.equal(result.stats.grayscaleSaddleBridges,1);
  assert.equal(result.stats.foregroundComponents,1);closed(result);
});

test('transparent pixels composite against white and do not become dark ink', () => {
  const result = traceRaster(image(8,8,(x,y) => x >= 2 && x < 6 && y >= 2 && y < 6 ? black : [0,0,0,0]));
  assert.equal(result.stats.foregroundPixels, 16);
  assert.equal(result.stats.paths,1); assert.equal(result.bounds.width,4);
});

test('default threshold retains a gray logo at RGB 136', () => {
  const result = traceRaster(image(8,8,(x,y) => x > 1 && x < 6 && y > 1 && y < 6 ? [136,136,137,255] : white));
  assert.equal(result.stats.foregroundPixels,16); assert.equal(result.stats.paths,1);
});

test('speckle only removes small foreground, retaining single-pixel white hole', () => {
  const result = traceRaster(image(12,12,(x,y) => {
    if (x === 10 && y === 10) return black;
    if (x >= 1 && x <= 7 && y >= 1 && y <= 7) return x === 4 && y === 4 ? white : black;
    return white;
  }), {speckle:2});
  assert.equal(result.stats.droppedComponents,1); assert.equal(result.stats.droppedPixels,1);
  assert.equal(result.stats.paths,2); assert.equal(result.stats.holes,1); closed(result);
});

test('empty images return friendly typed errors', () => {
  assert.throws(() => traceRaster(image(3,3,()=>white)), e => e instanceof TraceError && e.code === 'EMPTY_FOREGROUND');
  assert.throws(() => traceRaster({width:0,height:0,data:[]}), e => e.code === 'INVALID_IMAGE');
});

test('invert can trace white artwork against black', () => {
  const result=traceRaster(image(8,8,(x,y)=>x>=2&&x<6&&y>=2&&y<6?white:black),{invert:true});
  assert.equal(result.stats.paths,1);assert.equal(result.stats.foregroundPixels,16);
});

test('processing resize returns bounds in original image pixels', () => {
  const result=traceRaster(image(100,50,()=>black),{maxSize:20});
  assert.equal(result.stats.processingWidth,20);assert.equal(result.stats.processingHeight,10);
  assert.equal(result.bounds.width,100);assert.equal(result.bounds.height,50);closed(result);
});

test('subpixel placement is opt-in and linearly locates a gray edge', () => {
  const input=image(8,6,x=>{
    const gray=x===2?64:x===3?192:255;
    return [gray,gray,gray,255];
  });
  const options={threshold:127.5,speckle:0,simplify:0};
  const legacy=traceRaster(input,options),explicitLegacy=traceRaster(input,{...options,subpixel:false});
  assert.deepEqual(legacy,explicitLegacy);
  assert.equal(legacy.bounds.minX,2);assert.equal(legacy.bounds.maxX,3);
  const refined=traceRaster(input,{...options,subpixel:true});
  assert.ok(Math.abs(refined.bounds.minX-(1.5+(255-127.5)/(255-64)))<1e-12);
  assert.ok(Math.abs(refined.bounds.maxX-(2.5+(127.5-64)/(192-64)))<1e-12);
  assert.equal(refined.stats.paths,legacy.stats.paths);assert.equal(refined.stats.holes,legacy.stats.holes);
  assert.equal(refined.stats.subpixel,true);closed(refined);
  const reversed=image(8,6,(x,y)=>{
    const at=(y*input.width+x)*4;return [255-input.data[at],255-input.data[at+1],255-input.data[at+2],255];
  });
  assert.deepEqual(traceRaster(reversed,{...options,invert:true,subpixel:true}).rings,refined.rings);
});

test('subpixel alpha crossings substantially reduce circular edge error', () => {
  const center=24,radius=15.8;
  const input=image(48,48,(x,y)=>{
    const coverage=Math.max(0,Math.min(1,radius-Math.hypot(x+.5-center,y+.5-center)+.5));
    return [0,0,0,Math.round(255*coverage)];
  });
  const options={threshold:127.5,speckle:0,simplify:0};
  const legacy=traceRaster(input,options),refined=traceRaster(input,{...options,subpixel:true});
  const errors=trace=>trace.rings.flat().map(([x,y])=>Math.abs(Math.hypot(x-center,y-center)-radius));
  const mean=values=>values.reduce((sum,n)=>sum+n,0)/values.length;
  assert.ok(mean(errors(refined))<mean(errors(legacy))*.2,'interpolation must improve actual contour location');
  assert.ok(Math.max(...errors(refined))<.1,'the curve stays within .1 source pixels of the analytic circle');
  assert.equal(refined.stats.paths,1);assert.equal(refined.stats.holes,0);closed(refined);
});

test('subpixel preserves antialiased annulus counters and production contours', () => {
  const input=image(40,40,(x,y)=>{
    const radius=Math.hypot(x+.5-20,y+.5-20);
    const coverage=Math.max(0,Math.min(1,Math.min(13-radius,radius-9)+.5));
    return [0,0,0,Math.round(255*coverage)];
  });
  const refined=traceRaster(input,{threshold:127.5,speckle:0,subpixel:true});
  assert.equal(refined.stats.paths,2);assert.equal(refined.stats.holes,1);
  assert.equal(refined.stats.foregroundComponents,1);closed(refined);
  const file=toHPGL(refined,{widthMm:50});
  assert.equal(file.paths,2);assert.equal(hpglPaths(file.text).length,2);
  assert.match(toSVG(refined,{widthMm:50}),/fill-rule="evenodd"/);
});

test('subpixel retains one-pixel strokes, a one-pixel counter and separate diagonal contacts', () => {
  const input=image(24,24,(x,y)=>{
    const line=x===2&&y>=2&&y<=20;
    const box=x>=7&&x<=18&&y>=4&&y<=18&&!(x===12&&y===10);
    const diagonal=(x===20&&y===20)||(x===21&&y===21);
    return line||box||diagonal?black:white;
  });
  const options={threshold:127.5,speckle:0,simplify:0};
  const legacy=traceRaster(input,options),refined=traceRaster(input,{...options,subpixel:true});
  assert.equal(refined.stats.foregroundComponents,4);assert.equal(refined.stats.holes,1);
  assert.deepEqual(refined.rings,legacy.rings,'binary 50% crossings retain every narrow detail');
  const line=refined.rings.find(r=>Math.max(...r.map(p=>p[0]))===3);
  assert.ok(line);assert.equal(Math.max(...line.map(p=>p[0]))-Math.min(...line.map(p=>p[0])),1);
  closed(refined);
});

test('subpixel classifies holes from topology even when gray edges move across pixel centres', () => {
  const input=image(12,12,(x,y)=>{
    let gray=255;
    if(x>=2&&x<=9&&y>=2&&y<=9)gray=0;
    if(x>=4&&x<=7&&y>=4&&y<=7)gray=200;
    return [gray,gray,gray,255];
  });
  const refined=traceRaster(input,{threshold:190,speckle:0,simplify:0,subpixel:true});
  assert.equal(refined.stats.paths,2);assert.equal(refined.stats.holes,1);
  assert.equal(refined.stats.foregroundComponents,1);closed(refined);
  const hole=refined.rings[refined.ringInfo.findIndex(r=>r.isHole)];
  assert.ok(Math.min(...hole.map(p=>p[0]))>4.4,'the counter edge moves well beyond the old interior sample');
});

test('subpixel clips image-border crossings and retains exact full-image dimensions', () => {
  for(const invert of [false,true]){
    const full=traceRaster(image(12,6,()=>invert?white:black),{threshold:127.5,invert,speckle:0,subpixel:true});
    assert.deepEqual(full.bounds,{minX:0,minY:0,maxX:12,maxY:6,width:12,height:6});closed(full);
    const clipped=traceRaster(image(12,6,(x,y)=>{
      const gray=x<6?32:y===0?96:255;return [gray,gray,gray,255];
    }),{threshold:127.5,speckle:0,subpixel:true});
    for(const [x,y]of clipped.rings.flat())assert.ok(x>=0&&x<=12&&y>=0&&y<=6);
  }
});

test('subpixel interpolation maps processing coordinates back to source pixels on resize', () => {
  const input=image(24,12,(x,y)=>{
    const gray=x<8?20:x<12?100:x<16?180:255;
    return [gray,gray,gray,y<10?255:0];
  });
  const sampled=image(12,6,(x,y)=>Array.from(input.data.slice(((2*y+1)*24+2*x+1)*4,((2*y+1)*24+2*x+1)*4+4)));
  const options={threshold:127.5,speckle:0,simplify:0,subpixel:true};
  const resized=traceRaster(input,{...options,maxSize:12}),direct=traceRaster(sampled,{...options,maxSize:12});
  assert.deepEqual(resized.rings,direct.rings.map(r=>r.map(([x,y])=>[x*2,y*2])));
  assert.equal(resized.stats.scaleX,2);assert.equal(resized.stats.scaleY,2);closed(resized);
});

test('subpixel keeps the legacy grayscale saddle connections and speckle removal', () => {
  const shades=[[206,171],[174,201]];
  const input=image(10,8,(x,y)=>{
    if(x===8&&y===6)return black;
    if((x===4&&y===2)||(x===2&&y===4))return black;
    if(x<2||x>3||y<2||y>3)return white;
    const n=shades[y-2][x-2];return [n,n,n,255];
  });
  const options={threshold:196,speckle:2};
  const legacy=traceRaster(input,options),refined=traceRaster(input,{...options,subpixel:true});
  assert.equal(refined.stats.grayscaleSaddleBridges,legacy.stats.grayscaleSaddleBridges);
  assert.equal(refined.stats.foregroundComponents,legacy.stats.foregroundComponents);
  assert.equal(refined.stats.holes,legacy.stats.holes);assert.equal(refined.stats.droppedPixels,1);closed(refined);
});

test('50 mm exports exactly 2000 integer units and explicit closed paths', () => {
  const trace=traceRaster(image(20,10,()=>black));
  const file=toHPGL(trace,{widthMm:50});
  assert.equal(file.widthMm,50);assert.equal(file.heightMm,25);assert.equal(file.unitsPerMm,40);
  const rings=hpglPaths(file.text);
  assert.equal(rings.length,1);
  for(const ring of rings){assert.deepEqual(ring[0],ring.at(-1));for(const p of ring)for(const n of p)assert.ok(Number.isInteger(n)&&n>=0);}
  assert.equal(Math.max(...rings.flat().map(p=>p[0])),2000);
  assert.equal(Math.max(...rings.flat().map(p=>p[1])),1000);
});

test('optional independent height and rotation return actual rotated dimensions', () => {
  const trace=traceRaster(image(20,10,()=>black));
  const file=toHPGL(trace,{widthMm:50,heightMm:12,rotation:90});
  assert.equal(file.widthMm,12);assert.equal(file.heightMm,50);
  assert.equal(file.requestedWidthMm,50);assert.equal(file.requestedHeightMm,12);
  const normal=toHPGL(trace,{widthMm:50,heightMm:12});
  assert.equal(normal.heightMm,12);
});

test('mirror is horizontal in the flat production plane', () => {
  const trace=traceRaster(image(8,8,(x,y)=>(x<3&&y<7)||(x<7&&y>4)?black:white));
  const a=toHPGL(trace,{widthMm:50}),b=toHPGL(trace,{widthMm:50,mirror:true});
  assert.equal(a.widthMm,b.widthMm);assert.equal(a.heightMm,b.heightMm);
  const expected=a.quantizedRings[0].map(([x,y])=>`${2000-x},${y}`).sort();
  const actual=b.quantizedRings[0].map(([x,y])=>`${x},${y}`).sort();
  assert.deepEqual(actual,expected);
});

test('sub-unit detail is reported instead of silently dropping a counter', () => {
  const trace=traceRaster(image(40,40,(x,y)=>x>=1&&x<39&&y>=1&&y<39&&!(x===20&&y===20)?black:white));
  assert.throws(()=>toHPGL(trace,{widthMm:0.05}),e=>e.code==='DETAIL_TOO_SMALL');
});

test('SVG contains the production-unit viewBox, physical size, and escaped fill', () => {
  const trace=traceRaster(image(10,5,()=>black));
  const svg=toSVG(trace,{widthMm:50,fill:'red" onload="x'});
  assert.match(svg,/width="50mm"/);assert.match(svg,/height="25mm"/);
  assert.match(svg,/viewBox="0 0 2000 1000"/);assert.match(svg,/&quot;/);
});

test('SVG respects unlocked 50 by 10 mm dimensions', () => {
  const trace=traceRaster(image(10,5,()=>black));
  const svg=toSVG(trace,{widthMm:50,heightMm:10});
  assert.match(svg,/width="50mm"/);assert.match(svg,/height="10mm"/);
  assert.match(svg,/viewBox="0 0 2000 400"/);
});

test('CorelDRAW handoff contains closed vector logo components and counters without raster or font dependencies', () => {
  const trace=traceRaster(image(80,40,(x,y)=>{
    const icon=x>=2&&x<14&&y>=3&&y<25;
    const letter=x>=22&&x<58&&y>=3&&y<25&&!(x>=28&&x<52&&y>=9&&y<19);
    const smallLine=y>=31&&y<36&&x>=22&&x<72&&Math.floor((x-22)/7)%2===0;
    return icon||letter||smallLine?black:white;
  }));
  const svg=toSVG(trace,{widthMm:70,heightMm:33,fill:'#000000'});
  assert.equal(trace.stats.holes,1);
  assert.match(svg,/width="70mm" height="33mm"/);
  assert.match(svg,/fill="#000000" fill-rule="evenodd"/);
  assert.equal((svg.match(/ Z/g)||[]).length,trace.rings.length,'icon, small line and letter counter remain closed paths');
  assert.doesNotMatch(svg,/<(?:image|text|foreignObject|use)\b|data:|font-family|href=/i);
});

test('SVG nonzero rotation has exactly the HPGL geometry after its y-axis flip', () => {
  const trace=traceRaster(image(15,9,(x,y)=>(x<4&&y<8)||(x<13&&y>4)?black:white));
  for(const rotation of [30,-45,90]){
    const options={widthMm:50,heightMm:10,rotation};
    const plt=toHPGL(trace,options),svg=toSVG(trace,options);
    const size=svg.match(/width="([^"]+)" height="([^"]+)"/);
    assert.equal(size[1],`${plt.widthMm}mm`);assert.equal(size[2],`${plt.heightMm}mm`);
    const height=Math.round(plt.heightMm*40);
    const path=svg.match(/ d="([^"]+)"/)[1];
    const rings=path.split('Z').map(s=>s.trim()).filter(Boolean).map(s=>[...s.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(m=>[Number(m[1]),Number(m[2])]));
    assert.deepEqual(rings,plt.quantizedRings.map(r=>r.slice(0,-1).map(([x,y])=>[x,height-y])));
  }
});

test('invalid production dimensions and open input rings are rejected', () => {
  const trace=traceRaster(image(10,5,()=>black));
  assert.throws(()=>toHPGL(trace,{widthMm:0}),e=>e.code==='INVALID_SIZE');
  assert.throws(()=>toHPGL({...trace,rings:[[[0,0],[1,0],[1,1],[0,1]]]}),e=>e.code==='OPEN_CONTOUR');
});

test('200 random masks agree with independent component and hole flood fills', () => {
  function count(mask,w,h,value,diagonal){
    const seen=new Uint8Array(mask.length);let total=0,border=0;
    for(let start=0;start<mask.length;start++){
      if(seen[start]||mask[start]!==value)continue;
      total++;seen[start]=1;const stack=[start];let touches=false;
      while(stack.length){
        const p=stack.pop(),x=p%w,y=Math.floor(p/w);
        if(!x||!y||x===w-1||y===h-1)touches=true;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          if(!dx&&!dy||!diagonal&&dx&&dy)continue;
          const nx=x+dx,ny=y+dy,q=ny*w+nx;
          if(nx<0||nx>=w||ny<0||ny>=h||seen[q]||mask[q]!==value)continue;
          seen[q]=1;stack.push(q);
        }
      }
      if(touches)border++;
    }
    return {total,border};
  }
  let seed=1729;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/4294967296);
  for(let n=0;n<200;n++){
    const w=20,h=17,mask=Array.from({length:w*h},()=>random()<0.43?1:0);
    const input=image(w,h,(x,y)=>mask[y*w+x]?black:white);
    const result=traceRaster(input,{speckle:0});
    const foreground=count(mask,w,h,1,false).total;
    const background=count(mask,w,h,0,true);
    assert.equal(result.stats.foregroundComponents,foreground,`foreground on case ${n}`);
    assert.equal(result.stats.holes,background.total-background.border,`holes on case ${n}`);
    closed(result);
  }
});
