import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {detectSkuFrame,detectSkuSubject,subjectDescriptor} from '../web/subject-search-core.js';
import {catalogueReferences} from '../web/product-match-core.js';
import {decodeSkuIndex,rankSkuMatches} from '../web/sku-search-core.js';

const fixture=JSON.parse(await readFile(new URL('./fixtures/sku-cup-3008.json',import.meta.url),'utf8'));
function preview(rgb){
  const bytes=Buffer.from(rgb,'base64'),data=new Uint8ClampedArray(128*128*4);
  for(let i=0;i<128*128;i++){for(let c=0;c<3;c++)data[i*4+c]=bytes[i*3+c];data[i*4+3]=255;}
  return{width:128,height:128,data};
}

test('the real annotated SKU poster isolates the cup instead of its heading and dimension guides',()=>{
  const image=preview(fixture.previewRgb),crop=detectSkuSubject(image);
  assert.ok(crop);assert.ok(crop.x>20&&crop.x<48);assert.ok(crop.y>22&&crop.y<48);
  assert.ok(crop.x+crop.width>82);assert.ok(crop.y+crop.height>100);
  assert.ok(crop.width*crop.height<128*128*.5);
  const subject=subjectDescriptor(image,crop,fixture.width,fixture.height);
  assert.equal(subject.rgb.length,768);assert.ok(subject.height>subject.width);
});

test('uniform images and narrow text-only strips do not create an invented subject',()=>{
  const data=new Uint8ClampedArray(128*128*4).fill(255),image={width:128,height:128,data};
  assert.equal(detectSkuSubject(image),null);
  for(let y=8;y<14;y++)for(let x=15;x<110;x++)for(let c=0;c<3;c++)data[(y*128+x)*4+c]=0;
  assert.equal(detectSkuSubject(image),null);
  assert.throws(()=>detectSkuSubject({width:16,height:16,data:new Uint8Array(1024)}),/尺寸无效/);
});

test('area-averaged descriptors preserve object colors and physical aspect independently of preview resolution',()=>{
  const data=new Uint8ClampedArray(128*128*4);
  for(let i=0;i<128*128;i++){data[i*4]=200;data[i*4+1]=100;data[i*4+2]=50;data[i*4+3]=255;}
  const descriptor=subjectDescriptor({width:128,height:128,data},{x:16,y:16,width:64,height:96},1000,800);
  assert.deepEqual(descriptor.rgb.slice(0,6),[200,100,50,200,100,50]);
  assert.equal(descriptor.width,500);assert.equal(descriptor.height,600);
});

test('the user-confirmed gray-background 3008极光 ranks first across the whole catalogue with or without OCR',async()=>{
  const products=JSON.parse(await readFile(new URL('../web/products.json',import.meta.url),'utf8'));
  const references=catalogueReferences(products).map(ref=>({...ref,id:ref.searchId||'view_'+ref.viewId}));
  const index=decodeSkuIndex(JSON.parse(await readFile(new URL('../web/sku-search-index.json',import.meta.url),'utf8')),references);
  const native=JSON.parse(await readFile(new URL('./fixtures/sku-cup-3008-matches.json',import.meta.url),'utf8'));
  const matches=new Map(native.full.map(match=>[match.id,match]));
  for(const match of native.subject)if(matches.get(match.id)?.distance>match.distance)matches.set(match.id,match);
  const image=preview(fixture.previewRgb),subject=subjectDescriptor(image,detectSkuSubject(image),fixture.width,fixture.height);
  for(const queryText of ['',fixture.queryText]){
    const result=rankSkuMatches(references,[...matches.values()],{index,queries:[subject],subjects:[subject],posterMatches:native.full,subjectMatches:native.subject,queryText,limit:5});
    assert.equal(result[0].productId,fixture.expectedProductIds[0]);
    assert.equal(result[1].productId,fixture.expectedProductIds[1]);
    assert.ok(result[0].subjectCompared);assert.equal('confidence' in result[0],false);
    assert.equal(result[0].productName,'3008极光');
  }
});

test('a narrow uniform screenshot frame is retained as a separate complete-poster query',()=>{
  const data=new Uint8ClampedArray(128*128*4).fill(255);
  for(let y=12;y<116;y++)for(let x=8;x<120;x++)for(let c=0;c<3;c++)data[(y*128+x)*4+c]=190;
  const crop=detectSkuFrame({width:128,height:128,data});assert.ok(crop);
  assert.ok(crop.x<=8&&crop.y<=12);assert.ok(crop.width>=112&&crop.height>=104);
  assert.equal(detectSkuFrame({width:128,height:128,data:new Uint8ClampedArray(128*128*4).fill(255)}),null);
});

test('the reported8.5inch bowl keeps sauce dishes and shallow trays outside the leading candidates',async()=>{
  const fixture=JSON.parse(await readFile(new URL('./fixtures/sku-bowl-85.json',import.meta.url),'utf8'));
  const native=JSON.parse(await readFile(new URL('./fixtures/sku-bowl-85-matches.json',import.meta.url),'utf8'));
  const products=JSON.parse(await readFile(new URL('../web/products.json',import.meta.url),'utf8'));
  const refs=catalogueReferences(products).map(ref=>({...ref,id:ref.searchId||ref.viewId})),index=decodeSkuIndex(JSON.parse(await readFile(new URL('../web/sku-search-index.json',import.meta.url),'utf8')),refs);
  const image=preview(fixture.previewRgb),r=fixture.region,poster=subjectDescriptor(image,{x:0,y:0,width:128,height:128},fixture.width,fixture.height);
  const subject=subjectDescriptor(image,{x:r.x*128,y:r.y*128,width:r.width*128,height:r.height*128},fixture.width,fixture.height);
  const matches=new Map(native.full.map(m=>[m.id,m]));for(const m of native.subject)if(matches.get(m.id)?.distance>m.distance)matches.set(m.id,m);
  for(const queryText of ['8.5英寸白色 直径21.6cm 高7.8cm',fixture.queryText]){
    const ranked=rankSkuMatches(refs,[...matches.values()],{index,queries:[poster],subjects:[subject],foreground:true,posterMatches:native.full,subjectMatches:native.subject,queryText,limit:refs.length});
    assert.ok(ranked.length>3000);
    assert.ok(ranked.slice(0,5).every(candidate=>!candidate.specConflicts.length));
    const sauce=ranked.find(r=>r.productName==='MS8102-4.5-白色');assert.ok(sauce.specConflicts.some(c=>c.startsWith('名称尺寸不同')));assert.equal(sauce.matchStatus,'conflict');assert.ok(ranked.indexOf(sauce)>100);
    assert.ok(ranked.slice(0,5).every(r=>!/蘸料/.test(r.variant)));
    assert.ok(ranked.slice(0,5).every(r=>r.matchStatus==='similar'),'uncertain white bowls must not be labelled as confirmed matches');
  }
});
