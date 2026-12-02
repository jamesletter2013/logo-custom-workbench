import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalogueReferences} from '../web/product-match-core.js';
import {decodeSkuIndex,rankSkuMatches} from '../web/sku-search-core.js';
import {subjectDescriptor} from '../web/subject-search-core.js';

const products=JSON.parse(await readFile(new URL('../web/products.json',import.meta.url),'utf8'));
const refs=catalogueReferences(products).map(ref=>({...ref,id:ref.searchId||ref.viewId}));
const index=decodeSkuIndex(JSON.parse(await readFile(new URL('../web/sku-search-index.json',import.meta.url),'utf8')),refs);
async function fixture(stem){
  const f=JSON.parse(await readFile(new URL(`./fixtures/${stem}.json`,import.meta.url),'utf8'));
  const native=JSON.parse(await readFile(new URL(`./fixtures/${stem}-matches.json`,import.meta.url),'utf8'));
  const rgb=Buffer.from(f.previewRgb,'base64'),data=new Uint8ClampedArray(128*128*4);
  for(let i=0;i<128*128;i++){data.set(rgb.subarray(i*3,i*3+3),i*4);data[i*4+3]=255;}
  const image={width:128,height:128,data},r=f.region;
  const poster=subjectDescriptor(image,{x:0,y:0,width:128,height:128},f.width,f.height);
  const subject=subjectDescriptor(image,{x:r.x*128,y:r.y*128,width:r.width*128,height:r.height*128},f.width,f.height);
  const matches=new Map(native.full.map(m=>[m.id,m]));
  for(const m of native.subject)if(matches.get(m.id)?.distance>m.distance)matches.set(m.id,m);
  return{f,rank:(text,foreground=true)=>rankSkuMatches(refs,[...matches.values()],{index,queries:[poster],subjects:[subject],foreground,posterMatches:native.full,subjectMatches:native.subject,queryText:text,limit:refs.length})};
}
test('the reported lidded green pot retrieves its existing uncapped8869-2 reference across OCR variants and helper modes',async()=>{
  const {f,rank}=await fixture('sku-bucket-lid');
  for(const text of ['', '直径18cm',f.queryText])for(const foreground of [true,false]){
    const results=rank(text,foreground);assert.ok(results.length>3000);
    assert.equal(results[0].productId,f.expectedProductId,`${text} foreground=${foreground}`);
    assert.equal(results[0].productName,'8869-2青荷');assert.deepEqual(results[0].specConflicts,[]);
    assert.equal(results[0].matchStatus,'similar','unmeasured product size is not confirmed by a model variant suffix');
    assert.equal('confidence' in results[0],false);
  }
});
test('the reported18inch poster cannot promote explicitly small bowls, spoons or cups as leading same-product suggestions',async()=>{
  const {f,rank}=await fixture('sku-bowl-18');
  for(const text of [f.queryText,'18英寸日色面碗台']){
    const results=rank(text);assert.ok(results.length>3000);
    assert.ok(results.slice(0,10).every(r=>!r.specConflicts.length));
    for(const name of ['S002勺子','福字功夫勺','B021水杯','小生日面碗','小号生日碗']){
      const i=results.findIndex(r=>r.productName===name);assert.ok(i>10,name);
      assert.ok(results[i].specConflicts.length,name);assert.equal(results[i].matchStatus,'conflict');
    }
    assert.ok(results.slice(0,10).every(r=>r.matchStatus==='similar'),'no unmeasured candidate is asserted to be the18inch SKU');
  }
});

test('the user-confirmed M-2211 red-white plate ranks first across the whole catalogue despite lighting and incomplete OCR',async()=>{
  const {f,rank}=await fixture('sku-plate-m2211');
  for(const text of ['',f.ocrText,f.queryText]){
    const results=rank(text);assert.ok(results.length>3000);
    assert.equal(results[0].productId,f.expectedProductId,text);
    assert.equal(results[0].productName,'M-2211红白');
    assert.ok(results.findIndex(r=>r.sku==='FTSSPM-22')>0,'the similar thick-rim plate remains reviewable below the confirmed shape');
    assert.equal(results[0].matchStatus,'similar','the photo does not verify unmeasured dimensions');
    assert.equal('confidence' in results[0],false);
  }
});
