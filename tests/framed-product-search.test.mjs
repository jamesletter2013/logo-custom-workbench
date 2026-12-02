import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalogueReferences} from '../web/product-match-core.js';
import {decodeSkuIndex,rankSkuMatches} from '../web/sku-search-core.js';
import {refineSkuSubject,subjectDescriptor} from '../web/subject-search-core.js';

const f=JSON.parse(await readFile(new URL('./fixtures/sku-orange-screenshot.json',import.meta.url),'utf8'));
const refs=catalogueReferences(JSON.parse(await readFile(new URL('../web/products.json',import.meta.url),'utf8'))).map(r=>({...r,id:r.searchId||r.viewId}));
const index=decodeSkuIndex(JSON.parse(await readFile(new URL('../web/sku-search-index.json',import.meta.url),'utf8')),refs);
function preview(p){
  const rgb=Buffer.from(p.previewRgb,'base64'),data=new Uint8ClampedArray(128*128*4);
  for(let i=0;i<128*128;i++){data.set(rgb.subarray(i*3,i*3+3),i*4);data[i*4+3]=255;}
  return{width:128,height:128,data};
}
for(const p of f.cases)test(`the embedded orange plate survives ${p.name} without selecting the page or round bowl`,()=>{
  const image=preview(p),r=p.region,proposal={x:r.x*128,y:r.y*128,width:r.width*128,height:r.height*128};
  const crop=refineSkuSubject(image,proposal);
  assert.ok(crop.width*crop.height<proposal.width*proposal.height*.4,'the screenshot/poster frame is excluded');
  const poster=subjectDescriptor(image,{x:0,y:0,width:128,height:128},p.width,p.height),subject=subjectDescriptor(image,crop,p.width,p.height);
  assert.ok(subject.width/subject.height>1.7&&subject.width/subject.height<2.1,'the oval plate body keeps its photographed aspect');
  const full=f.ids.map((id,i)=>({id,distance:p.fullDistances[i]})),body=f.ids.map((id,i)=>({id,distance:p.subjectDistances[i]}));
  const merged=new Map(full.map(m=>[m.id,m]));for(const m of body)if(merged.get(m.id).distance>m.distance)merged.set(m.id,m);
  for(const queryText of ['',f.queryText]){
    const rows=rankSkuMatches(refs,[...merged.values()],{index,queries:[poster],subjects:[subject],foreground:true,posterMatches:full,subjectMatches:body,queryText,limit:refs.length});
    assert.ok(rows.length>3000);
    assert.deepEqual(new Set(rows.slice(0,2).map(r=>r.productId)),new Set(f.expectedProductIds),'both leading references depict the matching thin-rim orange plate');
    assert.equal(rows[0].matchStatus,'similar','unmeasured physical dimensions are still not verified');
  }
});

test('refinement preserves tight product proposals and rejects blank pages and rectangular captions',()=>{
  const image={width:128,height:128,data:new Uint8ClampedArray(128*128*4).fill(255)},full={x:0,y:0,width:128,height:128};
  assert.equal(refineSkuSubject(image,null),null);assert.deepEqual(refineSkuSubject(image,full),full);
  const tight={x:25,y:30,width:70,height:60};assert.deepEqual(refineSkuSubject(image,tight),tight);
  for(let i=0;i<128*128;i++)image.data.set([220,90,20,255],i*4);
  for(let y=35;y<85;y++)for(let x=30;x<95;x++)image.data.set([240,240,240,255],(y*128+x)*4);
  assert.deepEqual(refineSkuSubject(image,full),full,'a filled rectangular UI panel is not a pale product');
});
