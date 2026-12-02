import test from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {FOOD_MOTIF_CATEGORIES,FOOD_MOTIFS,getFoodMotif,foodMotifTrace,foodMotifSvg} from '../web/food-motifs.js';
import {toHPGL,toSVG} from '../web/trace-core.js';
import {composeArtwork} from '../web/artwork-core.js';

const area=ring=>ring.slice(1).reduce((sum,p,i)=>sum+ring[i][0]*p[1]-p[0]*ring[i][1],0)/2;
test('restaurant library supplies200 distinct choices in12 restaurant categories',()=>{
  assert.equal(FOOD_MOTIF_CATEGORIES.length,12);assert.equal(FOOD_MOTIFS.length,200);
  assert.equal(new Set(FOOD_MOTIFS.map(m=>m.id)).size,200);
  for(const category of FOOD_MOTIF_CATEGORIES){const choices=FOOD_MOTIFS.filter(m=>m.category===category.id);assert.ok(choices.length>=14,category.name);for(const m of choices){assert.equal(getFoodMotif(m.id),m);assert.ok(m.name&&m.keywords.length);}}
  assert.equal(new Set(FOOD_MOTIFS.map(m=>m.name)).size,200,'customer-facing motif names should be distinct');
  const fingerprints=FOOD_MOTIFS.map(m=>JSON.stringify(foodMotifTrace(m.id).rings));assert.equal(new Set(fingerprints).size,200);
});
for(const motif of FOOD_MOTIFS)test(`${motif.name}: closed vectors preserve fill and produce 20mm PLT`,()=>{
  const trace=foodMotifTrace(motif.id),b=trace.bounds;assert.equal(trace.stats.vector,true);assert.equal(trace.stats.motifId,motif.id);
  assert.ok(b.width>50&&b.height>50);assert.ok(b.minX>=0&&b.minY>=0&&b.maxX<=256&&b.maxY<=256);
  assert.equal(trace.rings.length,trace.ringInfo.length);assert.ok(trace.stats.points<5000);
  for(const [i,ring] of trace.rings.entries()){
    assert.deepEqual(ring[0],ring.at(-1));assert.ok(ring.length>=4);assert.ok(ring.every(p=>p.length===2&&p.every(Number.isFinite)));
    assert.ok(Math.abs(area(ring))>.01);assert.equal(area(ring)<0,trace.ringInfo[i].isHole);
  }
  const composed=composeArtwork([{trace,placement:{x:0,y:0,widthMm:b.width,heightMm:b.height,rotation:0}}]);
  // Re-unioning the even-odd contour representation must retain the authored ink.
  const ink=trace.rings.reduce((sum,ring)=>sum+area(ring),0),outputInk=composed.rings.reduce((sum,ring,i)=>sum+(composed.ringInfo[i].isHole?-1:1)*Math.abs(area(ring)),0);
  assert.ok(Math.abs(ink-outputInk)<.08,`${motif.id} fill mismatch`);
  const plt=toHPGL(trace,{widthMm:20});assert.ok(plt.text.startsWith('IN;'));assert.ok(!/NaN|Infinity/.test(plt.text));
  const svg=foodMotifSvg(motif.id,{color:'#b9480c'});assert.match(svg,/fill="#b9480c" fill-rule="evenodd"/);assert.ok(!/<(?:image|text|script|foreignObject)\b/.test(svg));
  assert.match(toSVG(trace,{widthMm:24}),/<svg/);
});
test('catalog geometry is isolated from caller edits, including holes and nested stats',()=>{
  const first=foodMotifTrace('hotpot-yinyang'),before=JSON.stringify(first);first.rings[0][0][0]=-900;first.bounds.width=0;first.ringInfo[0].isHole=!first.ringInfo[0].isHole;first.stats.vector=false;
  assert.equal(JSON.stringify(foodMotifTrace('hotpot-yinyang')),before);
});
test('unknown motifs and unsafe SVG color input fail rather than generating markup',()=>{
  assert.equal(getFoodMotif('missing'),null);assert.throws(()=>foodMotifTrace('missing'),/没有找到/);
  assert.throws(()=>foodMotifSvg('noodle-lift',{color:'red" onload="alert(1)'}),/颜色无效/);
  assert.throws(()=>foodMotifSvg('noodle-lift',{color:'url(https://example.com)'}),/颜色无效/);
});

test('expanding the library retains the exact contours of all24 previously available motifs',async()=>{
  const legacy=JSON.parse(await readFile(new URL('./fixtures/food-motifs-v1-hashes.json',import.meta.url),'utf8'));
  for(const [id,expected] of Object.entries(legacy)){
    assert.ok(getFoodMotif(id),id);
    assert.equal(createHash('sha256').update(JSON.stringify(foodMotifTrace(id).rings)).digest('hex'),expected,id);
  }
});

test('expanding to200 retains the exact contours of all100 previously available motifs',async()=>{
  const legacy=JSON.parse(await readFile(new URL('./fixtures/food-motifs-v2-hashes.json',import.meta.url),'utf8'));
  assert.equal(Object.keys(legacy).length,100);
  for(const [id,expected] of Object.entries(legacy)){
    assert.ok(getFoodMotif(id),id);
    assert.equal(createHash('sha256').update(JSON.stringify(foodMotifTrace(id).rings)).digest('hex'),expected,id);
  }
});
