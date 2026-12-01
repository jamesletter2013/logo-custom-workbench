import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const handler=source.match(/^async function selectFoundProduct\(id\)\{[\s\S]*?^\}/m)?.[0];
assert.ok(handler);
function fixture(){
  const calls=[],catalog=[{id:'candidate',image:'original-product.webp'}];
  const context=vm.createContext({project:{id:'order',logoData:'unchanged-customer-logo'},selectedProduct:{id:'previous'},productImage:{ready:true},loading:false,logoPending:false,tracePending:false,productViewPending:false,
    availableProducts:()=>catalog,productView:p=>p,loadImage:async image=>{calls.push(['load',image]);},
    selectProduct:async id=>{calls.push(['select',id]);context.selectedProduct={id};context.productImage={ready:true};},switchView:view=>calls.push(['view',view])});
  vm.runInContext(handler,context);return{context,catalog,calls};
}
test('found products load their actual original before selecting and leave customer artwork untouched',async()=>{
  const f=fixture();await f.context.selectFoundProduct('candidate');
  assert.deepEqual(f.calls,[['load','original-product.webp'],['select','candidate'],['view','workspace']]);
  assert.equal(f.context.project.logoData,'unchanged-customer-logo');
});
test('a missing or failed original image cannot clear the current product selection',async()=>{
  for(const missing of [true,false]){
    const f=fixture();if(missing)f.catalog.length=0;else f.context.loadImage=async()=>{throw Error('image unavailable');};
    await assert.rejects(f.context.selectFoundProduct('candidate'));
    assert.deepEqual(f.calls,[]);assert.equal(f.context.selectedProduct.id,'previous');assert.equal(f.context.productImage.ready,true);
  }
});
test('order changes, busy work, and a removed catalog entry during image loading invalidate the old candidate',async()=>{
  for(const mutate of [f=>{f.context.project.id='new-order';},f=>{f.context.logoPending=true;},f=>{f.catalog.length=0;}]){
    const f=fixture();f.context.loadImage=async()=>mutate(f);
    await assert.rejects(f.context.selectFoundProduct('candidate'),/变化|更新/);
    assert.equal(f.calls.length,0);assert.equal(f.context.selectedProduct.id,'previous');
  }
});
test('a swallowed selection failure is surfaced instead of closing the finder as a success',async()=>{
  const f=fixture();f.context.selectProduct=async()=>{f.context.productImage=null;};
  await assert.rejects(f.context.selectFoundProduct('candidate'),/未能加载/);
  assert.equal(f.calls.some(call=>call[0]==='view'),false);
});
