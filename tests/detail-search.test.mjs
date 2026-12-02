import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {catalogueReferences} from '../web/product-match-core.js';
import {decodeSkuIndex,rankSkuMatches} from '../web/sku-search-core.js';
import {detectSkuSubject,refineSkuSubject,subjectDescriptor} from '../web/subject-search-core.js';
import {detailFeatures,decodeDetailIndex,findDetailMatches} from '../web/detail-search-core.js';

const json=async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
const refs=catalogueReferences(await json('../web/products.json')).map(r=>({...r,id:r.searchId||r.viewId}));
const source=await json('../web/detail-search-index.json'),details=decodeDetailIndex(source,refs),index=decodeSkuIndex(await json('../web/sku-search-index.json'),refs);
const inputs=await json('./fixtures/detail-query-cases.json');
function image(p){const rgb=Buffer.from(p.previewRgb,'base64'),data=new Uint8ClampedArray(128*128*4);for(let i=0;i<128*128;i++){data.set(rgb.subarray(i*3,i*3+3),i*4);data[i*4+3]=255;}return{width:128,height:128,data};}
async function fixture(id){
  if(id.startsWith('orange')){
    const f=await json('./fixtures/sku-orange-screenshot.json'),name={'orange':'framed','orange-compressed':'compressed','orange-bordered':'bordered','orange-trimmed':'trimmed'}[id],p=f.cases.find(p=>p.name==='plate-orange-'+name);
    return{...p,queryText:f.queryText,expected:f.expectedProductIds,native:{full:f.ids.map((id,i)=>({id,distance:p.fullDistances[i]})),subject:f.ids.map((id,i)=>({id,distance:p.subjectDistances[i]}))}};
  }
  const stem={cup:'sku-cup-3008',bucket:'sku-bucket-lid',red:'sku-plate-m2211',bowl85:'sku-bowl-85',bowl18:'sku-bowl-18',tray:'sku-tray-four'}[id],p=await json(`./fixtures/${stem}.json`);
  return{...p,native:await json(`./fixtures/${stem}-matches.json`),expected:p.expectedProductIds||[p.expectedProductId].filter(Boolean)};
}
test('detail index covers every current exact view identity and rejects stale/corrupt descriptor records',()=>{
  assert.equal(details.size,refs.length);
  const first=source.entries[0];assert.equal(decodeDetailIndex({...source,entries:[{...first,image:'wrong.webp'}]},refs).size,0);
  assert.equal(decodeDetailIndex({...source,entries:[{...first,points:'!'}]},refs).size,0);
  assert.throws(()=>decodeDetailIndex({...source,method:'other'},refs),/格式无效/);
});
for(const input of inputs)test(`full-catalogue local structure regression: ${input.id}`,async()=>{
  const query=detailFeatures({...input,data:Uint8ClampedArray.from(inflateSync(Buffer.from(input.rgba,'base64')))},120);
  const matches=await findDetailMatches([query],details),p=await fixture(input.id),pixels=image(p),r=p.region;
  const crop=r?refineSkuSubject(pixels,{x:r.x*128,y:r.y*128,width:r.width*128,height:r.height*128}):detectSkuSubject(pixels);
  const subject=subjectDescriptor(pixels,crop,p.width,p.height),poster=subjectDescriptor(pixels,{x:0,y:0,width:128,height:128},p.width,p.height);
  const merged=new Map(p.native.full.map(m=>[m.id,m]));for(const m of p.native.subject)if(merged.get(m.id).distance>m.distance)merged.set(m.id,m);
  const rank=queryText=>rankSkuMatches(refs,[...merged.values()],{index,queries:input.id==='cup'?[subject]:[poster],subjects:[subject],foreground:input.id!=='cup',detailMatches:matches,posterMatches:p.native.full,subjectMatches:p.native.subject,queryText,limit:refs.length});
  for(const queryText of [p.queryText,'']){
    const rows=rank(queryText);assert.ok(rows.length>3000);assert.equal('confidence' in rows[0],false);
    if(input.id==='tray'){
      assert.deepEqual(new Set(rows.slice(0,3).map(r=>r.productId)),new Set(p.expected),'four compartments win over the lidded five-compartment photo automatically');
      assert.ok(rows.slice(0,3).every(r=>r.detailMatched));assert.equal(rows[0].matchStatus,'similar');
    }else if(p.expected.length)assert.ok(p.expected.includes(rows[0].productId),`${queryText}: ${rows[0].productName}`);
  }
});
test('blank patches cannot manufacture a strong match and cancellation interrupts a catalogue scan',async()=>{
  const empty=detailFeatures({width:80,height:80,data:new Uint8ClampedArray(80*80*4).fill(255)});
  assert.equal(empty.points.length,0);assert.equal((await findDetailMatches([empty],new Map([['blank',empty]]))).size,0);
  const controller=new AbortController();controller.abort();await assert.rejects(findDetailMatches([empty],details,{signal:controller.signal}),e=>e.name==='AbortError');
});
