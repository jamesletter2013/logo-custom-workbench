import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {buildOrderText,orderFieldsFromRecognition,parseOrderText,prepareConfirmationDraft} from '../web/order-core.js';
import {createArtwork,hydrateProject} from '../web/project-artwork.js';
import {validateArc,validateArcGlyphs} from '../web/arc-core.js';
import {validateSurfacePreview} from '../web/preview-core.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const handlers=section('async function saveProject(','function sourceTracedArtwork(')+section('function applyRecognizedOrder(','function confirmationValid(')+section('function validateProject(','async function restoreProject(');
const screenshot={data:'data:image/png;base64,c2NyZWVuc2hvdA==',name:'订单.png'};

function fixture(){
  const timers=new Map(),writes=[],calls=[];let timerId=0;
  const project=hydrateProject({schema:'logo-workbench/2',id:'project-1',orderNo:'6931234567890123456',customerName:'历史客户张明',note:'完整订单备注',orderDetails:'地址：测试路\n数量：6件',
    orderScreenshot:structuredClone(screenshot),productId:'product-1',templateSnapshot:{id:'product-1',name:'已标定产品',reference:{widthMm:80,heightMm:40}},
    objects:[createArtwork({id:'artwork-1',logoName:'客户LOGO.png',logoData:'data:image/png;base64,bG9nbw=='})],activeObjectId:'artwork-1',
    revision:5,confirmed:{revision:5,at:'2026-12-01T01:00:00Z'},confirmationDraft:{revision:5,person:'历史客户张明'},updatedAt:'2026-12-01T01:00:00Z'});
  const context=vm.createContext({project,structuredClone,clone:structuredClone,buildOrderText,orderFieldsFromRecognition,validateArc,validateArcGlyphs,validateSurfacePreview,
    now:()=> '2026-12-02T01:00:00Z',loading:false,confirmationPending:false,storageErrorShown:false,saveTimer:null,orderTools:{recognizing:false},
    setTimeout:(callback,delay)=>{const id=++timerId;timers.set(id,{callback,delay});return id;},clearTimeout:id=>timers.delete(id),
    db:async(action,store,value)=>writes.push({action,store,value:structuredClone(value)}),
    syncInputs:()=>calls.push('inputs'),syncStatus:()=>{project.confirmationDraft=prepareConfirmationDraft(project);calls.push('status');},toast:message=>calls.push(['toast',message]),
  });
  vm.runInContext(handlers,context,{filename:'actual-order-capture-app-handlers.js'});
  return {context,writes,calls,async save(){
    assert.ok([...timers.values()].some(timer=>timer.delay===700),'order changes must schedule the browser draft save');
    const pending=[...timers.values()];timers.clear();for(const timer of pending)await timer.callback();
    return writes.findLast(write=>write.store==='projects').value;
  }};
}

test('clearing actual order data invalidates confirmation and saves empty fields while preserving the product and every artwork',async()=>{
  const f=fixture(),project=f.context.project,before=structuredClone(project);
  f.context.clearOrderData();
  for(const field of ['orderNo','customerName','note','orderDetails'])assert.equal(project[field],'',field);
  assert.equal(project.orderScreenshot,null);assert.equal(project.confirmed,null);assert.equal(project.revision,before.revision+1);
  assert.deepEqual(structuredClone(project.confirmationDraft),prepareConfirmationDraft(project));assert.doesNotMatch(project.confirmationDraft.note,/6931234567890123456|历史客户张明|完整订单备注|测试路/);
  for(const field of ['id','productId','templateSnapshot','objects','activeObjectId'])assert.deepEqual(structuredClone(project[field]),before[field],field);
  const saved=await f.save();assert.equal(buildOrderText(saved),'');assert.equal(saved.orderScreenshot,null);assert.equal(saved.confirmed,null);assert.deepEqual(saved.objects,before.objects);
  assert.deepEqual(f.writes.map(write=>write.store),['projects','settings'],'clearing an order must not mutate archived customer records or product templates');
});

test('a new screenshot replaces the prior reference and survives draft hydration without changing the confirmed design',async()=>{
  const f=fixture(),before=structuredClone(f.context.project),next={data:'data:image/png;base64,bmV4dA==',name:'新截图.png'};
  f.context.setOrderScreenshot(next);
  assert.equal(f.context.project.revision,before.revision);assert.deepEqual(structuredClone(f.context.project.confirmed),before.confirmed);
  assert.equal(buildOrderText(f.context.project),buildOrderText(before));
  const saved=await f.save(),restored=hydrateProject(saved);
  assert.deepEqual(restored.orderScreenshot,next);assert.deepEqual(restored.objects,before.objects);assert.deepEqual(restored.confirmed,before.confirmed);
});

test('clearing a screenshot-only reference saves the removal without modifying artwork revision',async()=>{
  const f=fixture(),project=f.context.project;
  Object.assign(project,{orderNo:'',customerName:'',note:'',orderDetails:'',confirmed:null});const revision=project.revision,objects=structuredClone(project.objects);
  f.context.clearOrderData();const saved=await f.save();
  assert.equal(saved.orderScreenshot,null);assert.equal(saved.revision,revision);assert.deepEqual(saved.objects,objects);
});

test('a different pasted order discards the previous screenshot, while OCR keeps its newly captured reference',async()=>{
  for(const recognizing of [false,true]){
    const f=fixture();f.context.orderTools.recognizing=recognizing;
    f.context.applyRecognizedOrder(parseOrderText('订单编号：8931234567890123456\n客户名称：新订单客户\n订单备注：新备注'));
    assert.equal(f.context.project.orderNo,'8931234567890123456');assert.equal(f.context.project.customerName,'新订单客户');
    assert.equal(f.context.project.confirmed,null);
    assert.deepEqual(structuredClone(f.context.project.orderScreenshot),recognizing?screenshot:null);
    const saved=await f.save();assert.deepEqual(saved.orderScreenshot,recognizing?screenshot:null);
  }
  const same=fixture();same.context.applyRecognizedOrder(parseOrderText('订单编号：6931234567890123456\n订单备注：补充订单备注'));
  assert.deepEqual(structuredClone(same.context.project.orderScreenshot),screenshot);
});

test('project screenshot validation accepts saved PNG data and rejects URLs, malformed records and oversized input',()=>{
  const f=fixture(),project=structuredClone(f.context.project);
  for(const orderScreenshot of [undefined,null,screenshot])assert.doesNotThrow(()=>f.context.validateProject({...project,orderScreenshot}));
  for(const orderScreenshot of [
    '截图.png',{},[],{data:'https://example.com/order.png',name:'远程图片.png'},
    {data:'data:image/svg+xml;base64,PHN2Zz4=',name:'矢量.svg'},
    {data:'data:image/png;base64,',name:'空.png'},
    {data:'data:image/png;base64,not base64!',name:'畸形.png'},
    {...screenshot,name:42},{...screenshot,name:'图'.repeat(201)},
    {data:'data:image/png;base64,'+'A'.repeat(16*1024*1024),name:'过大.png'},
  ])assert.throws(()=>f.context.validateProject({...project,orderScreenshot}),/项目订单截图格式无效或过大/);
});
