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
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;
  const end=next.exec(tail);return tail.slice(0,end?end.index:tail.length);
}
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

function inputFixture(){
  const f=fixture(),elements=new Map(),c=f.context;
  const $=id=>{if(!elements.has(id))elements.set(id,{value:'',checked:false});return elements.get(id);};
  Object.assign(c,{$,document:{activeElement:null},displayPosition:()=>({x:0,y:0}),round:value=>value,suggestedLogoName:()=> '客户LOGO',recognizedLogoName:()=>'',surfaceTool:null,setText(){},
    syncStatus:()=>{c.project.confirmationDraft=prepareConfirmationDraft(c.project);f.calls.push('status');},
  });
  vm.runInContext(['bindOrderInputs','syncInputs'].map(appFunction).join('\n'),c,{filename:'actual-order-input-bindings.js'});
  c.bindOrderInputs();c.syncInputs();
  return {...f,$,focus(id){const input=$(id);c.document.activeElement=input;input.onfocus();return input;}};
}

test('each order field commits before blur, invalidates confirmation, and survives asynchronous refresh and autosave',async()=>{
  for(const [id,key]of [['customerName','customerName'],['orderNo','orderNo'],['orderNote','note'],['orderDetails','orderDetails']]){
    const f=inputFixture(),c=f.context,input=f.focus(id),value='人工核对的新值';
    input.value='  '+value+'  ';input.oninput();
    assert.equal(c.project[key],value,id);assert.equal(c.project.confirmed,null,id);assert.equal(c.project.revision,6,id);
    c.syncInputs();assert.equal(input.value,'  '+value+'  ','background refresh preserves the active edit without moving its caret');
    input.onchange();assert.equal(input.value,value);assert.equal(c.project.revision,6,'change must not create a duplicate revision');
    const saved=await f.save();assert.equal(saved[key],value,id);assert.equal(saved.confirmed,null,id);
  }
});

test('IME input updates the latest model without replacing composing text or duplicating its final revision',async()=>{
  const f=inputFixture(),c=f.context,input=f.focus('orderNote');
  input.oncompositionstart();input.value='n';input.oninput({isComposing:true});
  assert.equal(c.project.note,'n');assert.equal(c.project.confirmed,null);assert.equal(c.project.revision,6);
  c.document.activeElement=null;c.syncInputs();assert.equal(input.value,'n','the composing field remains protected even during an asynchronous focus transition');
  input.value='你好';input.oninput({isComposing:true});c.syncInputs();assert.equal(input.value,'你好');
  assert.equal(c.project.note,'你好');assert.equal(c.project.revision,7);
  input.oncompositionend();input.oninput({isComposing:false});input.onchange();
  assert.equal(c.project.revision,7,'compositionend, final input, and change share the same final value');
  const saved=await f.save();assert.equal(saved.note,'你好');assert.equal(saved.confirmed,null);
});

test('intentional OCR and clearing update the visible focused field as well as its saved model',async()=>{
  const f=inputFixture(),c=f.context,input=f.focus('orderNote');
  c.applyRecognizedOrder(parseOrderText('订单编号：6931234567890123456\n订单备注：OCR补充的新备注'));
  assert.equal(input.value,'OCR补充的新备注');assert.equal(c.project.note,input.value);
  c.clearOrderData();
  assert.equal(input.value,'');assert.equal(f.$('customerName').value,'');assert.equal(f.$('orderNo').value,'');assert.equal(f.$('orderDetails').value,'');
  const saved=await f.save();assert.equal(buildOrderText(saved),'');assert.equal(saved.confirmed,null);
});

test('a project switch during IME refreshes the new order and rejects the old composition completion',()=>{
  const f=inputFixture(),c=f.context,input=f.focus('customerName');
  input.oncompositionstart();input.value='旧项目组字';input.oninput({isComposing:true});
  c.project=hydrateProject({...structuredClone(c.project),id:'project-2',customerName:'新客户',revision:20,confirmed:{revision:20}});
  c.syncInputs();assert.equal(input.value,'新客户');
  input.oncompositionend();
  assert.equal(c.project.customerName,'新客户');assert.equal(c.project.revision,20);assert.equal(c.project.confirmed.revision,20);
});

test('order input during a pending confirmation changes its revision so the old confirmation cannot be committed',()=>{
  const f=inputFixture(),c=f.context,input=f.focus('orderDetails'),expectedRevision=c.project.revision;
  c.confirmationPending=true;input.value='地址：人工改送的新地址';input.oninput();
  assert.equal(c.project.orderDetails,input.value);assert.equal(c.project.revision,expectedRevision+1);assert.equal(c.project.confirmed,null);
});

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
