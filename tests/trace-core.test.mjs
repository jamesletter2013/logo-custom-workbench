import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Loading a self-contained ES module through a data URL also works when the
// surrounding deployment directory has no Node-specific package.json.
const code = await readFile(new URL('../dist/trace-core.js', import.meta.url), 'utf8');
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
