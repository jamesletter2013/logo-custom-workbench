import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {buildOrderText,parseOrderText,orderFieldsFromRecognition} from '../web/order-core.js';

const source=(await readFile(new URL('../web/order-tools.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function createOrderTools','function createOrderTools');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const screenshot={type:'image/png',name:'订单截图.png',size:1024};
const previewData='data:image/png;base64,cHJldmlldw==';
const ocrData='data:image/png;base64,b3JkZXI=';
const copied=p=>({textCopied:!!p.orderText.trim(),fileCount:2,files:['效果确认.png',p.pltFilename]});

function fixture(){
  const elements=new Map(),calls=[],errors=[],clipboard=[],notices=[],documentListeners=new Map(),windowListeners=new Map();
  const orderIds=new Set(['customerName','orderNo','orderNote','orderDetails','orderPasteZone','chooseOrderScreenshot','copyOrderText','clearOrderData','orderScreenshotInput','orderScreenshotPreview','orderScreenshotImage','connectOrderHelper','orderCaptureStatus']);
  let document;
  const $=id=>{if(!elements.has(id))elements.set(id,{id,disabled:false,hidden:false,open:false,textContent:'',value:'',listeners:new Map(),
    parentElement:null,hovered:false,
    classList:{add(){},remove(){},toggle(){}},closest:()=> $('orderPanel'),setAttribute(name,value){this[name]=value;},
    getAttribute(name){return this[name]??null;},removeAttribute(name){delete this[name];},
    contains(node){for(let current=node;current;current=current.parentElement)if(current===this)return true;return false;},
    matches(selector){return selector===':hover'&&this.hovered;},
    addEventListener(type,handler){this.listeners.set(type,handler);},focus(){document.activeElement=this;},click(){return this.onclick?.();},
    showModal(){this.open=true;},close(){this.open=false;this.listeners.get('close')?.();}});const element=elements.get(id);if(orderIds.has(id)&&!element.parentElement)element.parentElement=$('orderPanel');return element;};
  const state={project:{id:'project-1',orderNo:'6931234567890123456',customerName:'测试客户',note:'最新备注\n白盘不发货',orderDetails:'数量：6件\n地址：测试地址',revision:4,confirmed:{revision:4,at:'2026-12-01T00:00:00Z'}},issue:'',busy:false};
  const packet={orderNo:state.project.orderNo,revision:4,orderText:buildOrderText(state.project),pltFilename:'绿色贝壳.plt',proof:'data:image/png;base64,cHJvb2Y=',plt:'IN;PA0,0;'};
  const hooks={connect:async()=>({protocol:1,version:'1.1.0'}),makePacket:async()=>packet,copy:async p=>copied(p),writeText:async()=>{},
    readImage:async(file,maxEdge)=>maxEdge===1600?previewData:ocrData,recognize:async()=>({text:'订单编号：6931234567890123456\n客户名称：截图客户\n订单备注：截图完整备注'})};
  document={getElementById:$,activeElement:$('body'),
    addEventListener(type,handler,options){if(!documentListeners.has(type))documentListeners.set(type,[]);documentListeners.get(type).push({handler,capture:options===true||!!options?.capture});},
    dispatch(type,event={}){for(const {handler}of documentListeners.get(type)||[])handler(event);},
    querySelector(selector){
      if(selector==='dialog[open]')return [...elements.values()].find(element=>element.open)||null;
      if(selector.includes(':hover'))return ['logoPanel','stageViewport','productSearchRow'].map($).find(element=>element.hovered)||null;
      return null;
    }};
  const window={addEventListener(type,handler){if(!windowListeners.has(type))windowListeners.set(type,[]);windowListeners.get(type).push(handler);},dispatch(type,event={}){for(const handler of windowListeners.get(type)||[])handler(event);}};
  const context=vm.createContext({document,window,navigator:{clipboard:{writeText:async text=>{clipboard.push(text);return hooks.writeText(text);}}},buildOrderText,parseOrderText,
    connectOrderHelper:async options=>{calls.push(['connect',structuredClone(options)]);return hooks.connect(options);},
    recognizeOrderScreenshot:async image=>{calls.push(['recognize',image]);return hooks.recognize(image);},
    copyOrderFiles:async p=>{calls.push(['copy',structuredClone(p)]);return hooks.copy(p);},
    fillWecomDraft:async()=>{calls.push(['unexpected-fill']);throw new Error('Clipboard copying must not fill an app');},
  });
  vm.runInContext(source,context,{filename:'actual-order-tools.js'});
  let tools;tools=context.createOrderTools({getState:()=>state,readImage:async(file,maxEdge)=>{calls.push(['readImage',file,maxEdge]);return hooks.readImage(file,maxEdge);},
    applyOrder:fields=>{calls.push(['apply',structuredClone(fields)]);Object.assign(state.project,orderFieldsFromRecognition(state.project,fields));state.project.revision++;state.project.confirmed=null;tools?.sync();},
    setScreenshot:value=>{calls.push(['screenshot',structuredClone(value)]);state.project.orderScreenshot=value;tools?.sync();},
    clearOrder:()=>{calls.push(['clear']);Object.assign(state.project,{orderNo:'',customerName:'',note:'',orderDetails:'',orderScreenshot:null,confirmed:null});delete state.project.confirmationDraft;state.project.revision++;tools?.sync();},
    makePacket:async()=>{calls.push(['packet']);return hooks.makePacket();},onStateChange:()=>tools?.sync(),onError:error=>errors.push(error.message),onNotice:message=>notices.push(message)});
  function paste(data,{target=document.activeElement,logoFallback=false}={}){
    const event={target,clipboardData:data,defaultPrevented:false,propagationStopped:false,immediatePropagationStopped:false,
      preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.propagationStopped=true;},stopImmediatePropagation(){this.propagationStopped=true;this.immediatePropagationStopped=true;}};
    for(const {handler,capture}of documentListeners.get('paste')||[])if(capture&&!event.immediatePropagationStopped)handler(event);
    if(!event.propagationStopped&&$('orderPanel').contains(target))$('orderPanel').listeners.get('paste')?.(event);
    if(!event.propagationStopped)for(const {handler,capture}of documentListeners.get('paste')||[])if(!capture&&!event.immediatePropagationStopped)handler(event);
    if(logoFallback&&!event.defaultPrevented)calls.push(['logo-fallback']);
    return event;
  }
  const hover=id=>{for(const element of elements.values())element.hovered=false;$(id).hovered=true;};
  return {$,state,packet,hooks,calls,errors,clipboard,notices,context,tools,document,window,paste,hover};
}

test('one click copies exact order text plus PNG and PLT without filling another app or overwriting files in the browser',async()=>{
  const f=fixture();Object.assign(f.state.project,{note:'人工修改：绿色LOGO\n白盘不发货',orderDetails:'收货人：测试姓名\n电话：13800138000\n地址：广东省潮州市测试路123号\n数量：6件'});f.packet.orderText=buildOrderText(f.state.project);f.tools.sync();
  const expected='订单号：6931234567890123456\n客户：测试客户\n订单备注：人工修改：绿色LOGO\n白盘不发货\n收货人：测试姓名\n电话：13800138000\n地址：广东省潮州市测试路123号\n数量：6件';
  assert.equal(f.$('copyHandoff').disabled,false);await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);assert.deepEqual(f.calls[0][1],{forCopy:true});assert.deepEqual(f.calls[2][1],f.packet);assert.equal(f.calls[2][1].orderText,expected);
  assert.equal(f.calls[2][1].proof,f.packet.proof);assert.equal(f.calls[2][1].plt,f.packet.plt);assert.equal(f.calls[2][1].pltFilename,'绿色贝壳.plt');
  assert.deepEqual(f.clipboard,[],'the native helper owns the combined clipboard; a browser text write would erase its files');
  assert.equal(f.$('handoffState').textContent,'已复制订单文字、效果图和PLT，可手动粘贴。');assert.equal(f.notices.at(-1),'已复制订单文字、效果图和PLT，可手动粘贴。');assert.equal(f.errors.length,0);assert.equal(f.tools.copying,false);assert.equal(f.$('copyHandoff').disabled,false);
  await f.$('copyHandoff').onclick();assert.equal(f.calls.filter(call=>call[0]==='copy').length,2);assert.deepEqual(f.clipboard,[]);
});

test('standalone order-text fallback copies current editable fields without confirmation, artwork, a helper, or packet generation',async()=>{
  const f=fixture();f.state.project.confirmed=null;f.state.issue='产品未标定，LOGO未就绪';f.state.project.note='人工修改后的备注\n只做绿色LOGO';f.tools.sync();
  assert.equal(f.$('copyOrderText').disabled,false);assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyOrderText').onclick();
  assert.deepEqual(f.clipboard,[buildOrderText(f.state.project)]);assert.equal(f.calls.length,0);assert.match(f.clipboard[0],/人工修改后的备注/);assert.doesNotMatch(f.clipboard[0],/确认经办人|V4|\.plt|\.png|\.txt/);
  assert.equal(typeof f.clipboard[0],'string');assert.match(f.$('handoffState').textContent,/订单文字已复制/);assert.equal(f.$('orderHelperLinks').hidden,false);
  f.state.project.customerName='另一个客户';f.state.project.note='再次核对后的备注';await f.$('copyOrderText').onclick();assert.equal(f.clipboard[1],buildOrderText(f.state.project));assert.equal(f.calls.length,0);
});

test('unconfirmed, outdated, busy, and production-invalid designs never connect or generate combined handoff files',async()=>{
  for(const setup of [f=>{f.state.project.confirmed=null;},f=>{f.state.project.confirmed.revision=3;},f=>{f.state.busy=true;},f=>{f.state.issue='临时产品未标定';}]){
    const f=fixture();setup(f);f.tools.sync();assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyHandoff').onclick();
    assert.equal(f.calls.length,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/确认|未标定|正在处理/);assert.equal(f.clipboard.length,0);
  }
});

test('connection, generation, and clipboard failures never claim success, fill another app or write browser text',async()=>{
  for(const [stage,message] of [['connect','请更新助手至1.1.0'],['makePacket','效果图生成失败'],['copy','系统剪贴板写入失败'],['copy','文件保存失败']]){
    const f=fixture();f.hooks[stage]=async()=>{throw new Error(message);};await f.$('copyHandoff').onclick();
    assert.equal(f.$('handoffState').textContent,message);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.$('orderHelperLinks').hidden,false);assert.equal(f.tools.copying,false);
    assert.equal(f.calls.filter(call=>call[0]==='copy').length,stage==='copy'?1:0);assert.deepEqual(f.clipboard,[]);assert.equal(f.calls.some(call=>call[0]==='unexpected-fill'),false);
  }
});

test('clipboard completion requires explicit text and exactly two copied files',async()=>{
  for(const patch of [{textCopied:false},{textCopied:undefined},{fileCount:1},{fileCount:3},{fileCount:undefined}]){
    const f=fixture();f.hooks.copy=async()=>({...copied(f.packet),...patch});await f.$('copyHandoff').onclick();
    assert.match(f.$('handoffState').textContent,/复制不完整/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.errors.length,1);assert.deepEqual(f.clipboard,[]);
  }
});

test('project or confirmation changes during connection or proof generation prevent stale native clipboard writes',async()=>{
  for(const stage of ['connect','makePacket']){
    const f=fixture(),gate=deferred(),entered=deferred();f.hooks[stage]=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
    f.state.project={...f.state.project,id:'project-2',revision:5,confirmed:{revision:5,at:'later'}};f.tools.sync();gate.resolve(stage==='makePacket'?f.packet:{});await pending;
    assert.equal(f.calls.some(call=>call[0]==='copy'),false);assert.match(f.$('handoffState').textContent,/变化/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.deepEqual(f.clipboard,[]);
  }
});

test('each order field is guarded during packet generation even when the artwork revision stays unchanged',async()=>{
  for(const field of ['orderNo','customerName','note','orderDetails']){
    const f=fixture(),gate=deferred(),entered=deferred();f.hooks.makePacket=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
    f.state.project[field]='已修改';f.tools.sync();gate.resolve(f.packet);await pending;
    assert.equal(f.calls.some(call=>call[0]==='copy'),false);assert.match(f.$('handoffState').textContent,/变化/);assert.deepEqual(f.clipboard,[]);
  }
});

test('a new confirmation can be copied immediately without first using the independent plain-text button',async()=>{
  const f=fixture();f.state.project.confirmed={revision:4,at:'new-confirmation'};f.tools.sync();assert.equal(f.$('copyHandoff').disabled,false);
  await f.$('copyHandoff').onclick();assert.equal(f.calls.filter(call=>call[0]==='copy').length,1);assert.equal(f.clipboard.length,0);assert.equal(f.errors.length,0);
});

test('the generated packet must carry exactly the current plain order text before copying any files',async()=>{
  const f=fixture();f.packet.orderText+='\n旧订单内容';await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet']);assert.match(f.errors[0],/订单文字与当前订单不一致/);assert.equal(f.clipboard.length,0);
});

test('empty fields disable text copying, and busy operations do not write text',async()=>{
  const empty=fixture();Object.assign(empty.state.project,{orderNo:'',customerName:'',note:'',orderDetails:''});empty.tools.sync();assert.equal(empty.$('copyOrderText').disabled,true);await empty.$('copyOrderText').onclick();assert.equal(empty.clipboard.length,0);assert.match(empty.errors[0],/填写订单/);
  const busy=fixture();busy.state.busy=true;busy.tools.sync();assert.equal(busy.$('copyOrderText').disabled,true);await busy.$('copyOrderText').onclick();assert.equal(busy.clipboard.length,0);
});

test('denied or unavailable browser text copying does not block the independent native clipboard copy',async()=>{
  const denied=fixture();denied.hooks.writeText=async()=>{throw new Error('剪贴板访问被拒绝');};await denied.$('copyOrderText').onclick();
  assert.equal(denied.$('handoffState').textContent,'剪贴板访问被拒绝');assert.deepEqual(denied.errors,['剪贴板访问被拒绝']);assert.equal(denied.$('copyHandoff').disabled,false);await denied.$('copyHandoff').onclick();assert.equal(denied.calls.filter(call=>call[0]==='copy').length,1);
  const unavailable=fixture();delete unavailable.context.navigator.clipboard;await unavailable.$('copyOrderText').onclick();assert.match(unavailable.$('handoffState').textContent,/允许剪贴板/);assert.equal(unavailable.clipboard.length,0);assert.equal(unavailable.$('copyHandoff').disabled,false);
  await unavailable.$('copyHandoff').onclick();assert.equal(unavailable.calls.filter(call=>call[0]==='copy').length,1);
});

test('an in-flight plain fallback blocks duplicate writes, combined copy and helper connection, then warns about changed fields',async()=>{
  const f=fixture(),gate=deferred();f.hooks.writeText=()=>gate.promise;const oldText=buildOrderText(f.state.project),pending=f.$('copyOrderText').onclick();
  for(const id of ['copyOrderText','copyHandoff','connectOrderHelper'])assert.equal(f.$(id).disabled,true,id);
  await f.$('copyOrderText').onclick();await f.$('copyHandoff').onclick();await f.$('connectOrderHelper').onclick();assert.equal(f.clipboard.length,1);assert.equal(f.calls.length,0);
  f.state.project.note='复制期间修改的备注';f.state.project.revision++;f.state.project.confirmed=null;f.tools.sync();gate.resolve();await pending;
  assert.equal(f.clipboard[0],oldText);assert.match(f.$('handoffState').textContent,/变化/);assert.doesNotMatch(f.$('handoffState').textContent,/文字已复制/);assert.equal(f.$('copyOrderText').disabled,false);assert.equal(f.$('copyHandoff').disabled,true);
});

test('an observed change and revert during combined generation still reject the old packet',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred(),original=f.state.project.note;f.hooks.makePacket=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
  f.state.project.note='临时修改';f.tools.sync();f.state.project.note=original;f.tools.sync();gate.resolve(f.packet);await pending;
  assert.equal(f.calls.some(call=>call[0]==='copy'),false);assert.match(f.$('handoffState').textContent,/变化/);assert.equal(f.clipboard.length,0);
});

test('combined copying locks independent text copying and duplicate native writes until completion',async()=>{
  const f=fixture(),entered=deferred(),gate=deferred();f.hooks.copy=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
  for(const id of ['copyOrderText','copyHandoff','connectOrderHelper'])assert.equal(f.$(id).disabled,true,id);
  assert.equal(f.$('copyHandoff').textContent,'正在复制…');
  await f.$('copyOrderText').onclick();await f.$('copyHandoff').onclick();await f.$('connectOrderHelper').onclick();assert.equal(f.clipboard.length,0);assert.equal(f.calls.filter(call=>call[0]==='copy').length,1);
  gate.resolve(copied(f.packet));await pending;assert.equal(f.$('copyHandoff').disabled,false);assert.equal(f.$('copyOrderText').disabled,false);
});

test('a field change while native copy is in flight does not report the old version as ready',async()=>{
  const f=fixture(),entered=deferred(),gate=deferred();f.hooks.copy=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
  f.state.project.orderDetails+='\n改送新地址';f.tools.sync();gate.resolve(copied(f.packet));await pending;
  assert.match(f.$('handoffState').textContent,/变化/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.clipboard.length,0);
});

test('a confirmed project cannot silently copy only its attachments when the order text is empty',async()=>{
  const f=fixture();Object.assign(f.state.project,{orderNo:'  ',customerName:'',note:'\n',orderDetails:''});f.packet.orderText='';f.tools.sync();
  assert.equal(f.$('copyOrderText').disabled,true);assert.equal(f.$('copyHandoff').disabled,true);
  assert.match(f.$('handoffHelp').textContent,/当前订单没有正文.*填写订单信息/);
  await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls,[]);assert.equal(f.clipboard.length,0);assert.match(f.errors[0],/当前订单没有正文/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);

  f.state.project.orderDetails='商品编号：样单';f.packet.orderText=buildOrderText(f.state.project);f.tools.sync();
  assert.equal(f.$('copyHandoff').disabled,false);assert.match(f.$('handoffHelp').textContent,/一次复制订单正文/);
  await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);
  assert.equal(f.calls[2][1].orderText,'商品编号：样单');
});

test('connecting to Mac distinguishes its paste permissions from a working connection',async()=>{
  for(const trusted of [false,true]){
    const f=fixture();f.hooks.connect=async()=>({platform:'macOS',stagedPaste:{accessibilityTrusted:trusted,eventPostingTrusted:trusted}});
    await f.$('connectOrderHelper').onclick();
    assert.equal(f.notices.at(-1),trusted?'本机助手已连接':'本机助手已连接，粘贴权限未生效');
    assert.equal(f.errors.length,0);
  }
});

test('file selection, image paste, and image drop show the screenshot before OCR and use the larger image for recognition',async()=>{
  for(const entry of ['file','paste','drop']){
    const f=fixture(),gate=deferred(),entered=deferred();f.hooks.recognize=image=>{entered.resolve(image);return gate.promise;};
    const event={target:f.$('orderPasteZone'),preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.propagationStopped=true;}};
    if(entry==='file')f.$('orderScreenshotInput').onchange({target:{files:[screenshot]}});
    if(entry==='paste')f.$('orderPanel').listeners.get('paste')({...event,clipboardData:{items:[{kind:'file',getAsFile:()=>screenshot}]}});
    if(entry==='drop')f.$('orderPasteZone').listeners.get('drop')({...event,dataTransfer:{files:[screenshot]}});
    assert.equal(await entered.promise,ocrData);
    assert.deepEqual(structuredClone(f.state.project.orderScreenshot),{data:previewData,name:screenshot.name});
    assert.equal(f.$('orderScreenshotPreview').hidden,false);
    assert.equal(f.$('orderScreenshotImage').src,previewData);
    assert.equal(f.tools.recognizing,true);
    assert.equal(f.calls.findIndex(call=>call[0]==='screenshot')<f.calls.findIndex(call=>call[0]==='recognize'),true);
    assert.deepEqual(f.calls.filter(call=>call[0]==='readImage').map(call=>call[2]),[1600,3600]);
    gate.resolve({text:'订单编号：6931234567890123456\n客户名称：截图客户\n订单备注：截图完整备注'});await settle();
    assert.equal(f.state.project.customerName,'截图客户');assert.equal(f.tools.recognizing,false);assert.equal(f.errors.length,0);
  }
});

test('order screenshot paste falls back to clipboard files when items are absent or unsupported',async()=>{
  for(const items of [undefined,[],[{kind:'file',getAsFile:()=>({type:'text/plain',name:'订单.txt'})}]]){
    const f=fixture();f.$('orderPasteZone').focus();
    const event=f.paste({items,files:[screenshot]},{logoFallback:true});
    assert.equal(event.defaultPrevented,true);
    assert.equal(event.propagationStopped,true);
    await settle();
    assert.equal(f.state.project.orderScreenshot?.name,screenshot.name);
    assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
    assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false);
    assert.equal(f.errors.length,0);
  }
});

test('hovering the order panel captures an image even when the paste target and old focus are elsewhere',async()=>{
  for(const focused of ['stageCanvas','productSearch','findProduct']){
    const f=fixture();f.$(focused).focus();f.hover('orderPanel');
    const event=f.paste({items:[{kind:'file',getAsFile:()=>screenshot}]},{logoFallback:true});
    assert.equal(event.target,f.$(focused));
    assert.equal(f.tools.ownsImagePaste(event),true);
    assert.equal(event.defaultPrevented,true,focused);
    await settle();
    assert.equal(f.state.project.orderScreenshot?.data,previewData,focused);
    assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1,focused);
    assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false,focused);
  }
});

test('order focus retained after using another application still captures screenshots targeted at the document body',async()=>{
  const f=fixture();f.$('orderPasteZone').focus();
  const event=f.paste({files:[screenshot]},{target:f.$('body'),logoFallback:true});
  assert.equal(f.tools.ownsImagePaste(event),true);
  assert.equal(event.defaultPrevented,true);
  await settle();
  assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
  assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false);
});

test('an explicit pointer destination overrides old order focus for LOGO, canvas and same-product search',()=>{
  for(const destination of ['logoPanel','stageViewport','productSearchRow']){
    const f=fixture();f.$('orderPasteZone').focus();f.hover(destination);
    const event=f.paste({files:[screenshot]});
    assert.equal(f.tools.ownsImagePaste(event),false,destination);
    assert.equal(event.defaultPrevented,false,destination);
    assert.equal(f.calls.length,0,destination);
    assert.equal(f.state.project.orderScreenshot,undefined,destination);
  }
});

test('returning from another application ignores hover left behind before the order screenshot was copied',async()=>{
  for(const oldPointer of ['logoPanel','stageViewport','productSearchRow']){
    const f=fixture();f.$('orderPasteZone').focus();f.hover(oldPointer);f.window.dispatch('blur');
    const event=f.paste({files:[screenshot]},{target:f.$('body'),logoFallback:true});
    assert.equal(event.defaultPrevented,true,oldPointer);
    assert.equal(f.tools.ownsImagePaste(event),true,oldPointer);
    await settle();
    assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1,oldPointer);
    assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false,oldPointer);
  }
});

test('Tab focus on the order entry overrides a stationary old pointer until it moves again',async()=>{
  const f=fixture();f.hover('productSearchRow');f.$('productSearch').focus();
  f.document.dispatch('keydown',{key:'Tab'});f.$('orderPasteZone').focus();
  const event=f.paste({files:[screenshot]},{logoFallback:true});
  assert.equal(event.defaultPrevented,true);
  await settle();
  assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
  assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false);
  f.document.dispatch('pointermove',{target:f.$('productSearchRow')});
  const next=f.paste({files:[screenshot]});
  assert.equal(f.tools.ownsImagePaste(next),false,'moving back to the search row explicitly chooses that pointer destination');
  assert.equal(next.defaultPrevented,false);
  assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
});

test('an order pointer chosen before taking an external screenshot survives the old canvas focus',async()=>{
  const f=fixture();f.$('stageCanvas').focus();f.hover('orderPanel');
  f.window.dispatch('blur');f.window.dispatch('blur');
  const event=f.paste({files:[screenshot]},{logoFallback:true});
  assert.equal(event.defaultPrevented,true);
  await settle();
  assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
  assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false);
  f.document.dispatch('keydown',{key:'Tab'});f.$('productSearch').focus();
  assert.equal(f.tools.ownsImagePaste({target:f.$('productSearch')}),false,'explicit keyboard navigation replaces the remembered order target');
});

test('busy and failed order recognition keep their screenshot paste claimed instead of falling through to LOGO',async()=>{
  for(const mode of ['busy','recognizing','failed']){
    const f=fixture(),gate=deferred();f.hover('orderPanel');f.$('stageCanvas').focus();
    if(mode==='busy')f.state.busy=true;
    if(mode==='recognizing')f.hooks.recognize=()=>gate.promise;
    if(mode==='failed')f.hooks.recognize=async()=>{throw new Error('助手未启动');};
    const data={files:[screenshot]},event=f.paste(data,{logoFallback:true});
    assert.equal(event.defaultPrevented,true,mode);
    await settle();
    if(mode==='recognizing'){
      const duplicate=f.paste(data,{logoFallback:true});
      assert.equal(duplicate.defaultPrevented,true);
      assert.equal(f.calls.filter(call=>call[0]==='recognize').length,1);
      gate.resolve({text:'订单编号：6931234567890123456\n客户名称：截图客户'});await settle();
    }
    assert.equal(f.calls.some(call=>call[0]==='logo-fallback'),false,mode);
    if(mode==='busy')assert.equal(f.calls.length,0);
    if(mode==='failed'){
      assert.deepEqual(f.errors,['助手未启动']);
      assert.equal(f.state.project.orderScreenshot?.data,previewData);
    }
  }
});

test('global order-image routing leaves plain-text pastes in ordinary inputs untouched',()=>{
  for(const target of ['customerName','orderNote','productSearch']){
    const f=fixture();f.$(target).focus();f.hover('orderPanel');
    const before=buildOrderText(f.state.project),event=f.paste({items:[{kind:'string',type:'text/plain'}],files:[],getData:()=> '手动输入文字'});
    assert.equal(event.defaultPrevented,false,target);
    assert.equal(f.calls.length,0,target);
    assert.equal(buildOrderText(f.state.project),before,target);
  }
});

test('text pasted on a nested order-entry label is parsed exactly once without affecting ordinary fields',()=>{
  const f=fixture(),label=f.$('orderPasteTitle');label.parentElement=f.$('orderPasteZone');
  const event=f.paste({items:[{kind:'string',type:'text/plain'}],files:[],getData:()=> '订单编号：6931234567890123456\n客户名称：粘贴客户'},{target:label});
  assert.equal(event.defaultPrevented,true);
  assert.equal(f.state.project.customerName,'粘贴客户');
  assert.equal(f.calls.filter(call=>call[0]==='apply').length,1);
});

test('failed OCR retains a visible screenshot for manual checking without overwriting order fields',async()=>{
  const f=fixture(),before=buildOrderText(f.state.project);f.hooks.recognize=async()=>{throw new Error('本机助手暂未打开');};
  f.$('orderScreenshotInput').onchange({target:{files:[screenshot]}});await settle();
  assert.equal(f.$('orderScreenshotPreview').hidden,false);assert.equal(f.$('orderScreenshotImage').src,previewData);
  assert.equal(f.state.project.orderScreenshot.data,previewData);assert.equal(buildOrderText(f.state.project),before);
  assert.deepEqual(f.errors,['本机助手暂未打开']);assert.equal(f.tools.recognizing,false);assert.equal(f.$('clearOrderData').disabled,false);
});

test('saved screenshot restores its thumbnail, opens for inspection, and disappears with the cleared order',async()=>{
  const f=fixture();assert.equal(f.$('orderScreenshotPreview').hidden,true);
  f.state.project.orderScreenshot={data:previewData,name:'历史截图.png'};f.tools.sync();
  assert.equal(f.$('orderScreenshotPreview').hidden,false);assert.equal(f.$('orderScreenshotImage').src,previewData);
  f.$('orderScreenshotPreview').onclick();assert.equal(f.$('orderScreenshotDialog').open,true);assert.equal(f.$('orderScreenshotLarge').src,previewData);
  f.$('closeOrderScreenshot').onclick();assert.equal(f.$('orderScreenshotDialog').open,false);
  f.$('orderScreenshotPreview').onclick();f.$('clearOrderData').onclick();
  assert.equal(f.$('orderScreenshotDialog').open,false);assert.equal(f.$('orderScreenshotPreview').hidden,true);
  assert.equal(f.$('orderScreenshotImage').getAttribute('src'),null);assert.equal(f.$('orderScreenshotLarge').getAttribute('src'),null);
  assert.equal(buildOrderText(f.state.project),'');assert.equal(f.state.project.orderScreenshot,null);assert.equal(f.state.project.confirmed,null);
  assert.equal(f.$('clearOrderData').disabled,true);assert.equal(f.calls.filter(call=>call[0]==='clear').length,1);
});

test('screenshot inspection closes from the image, white space, heading, or backdrop without changing the saved order',()=>{
  const f=fixture();f.state.project.orderScreenshot={data:previewData,name:'历史截图.png'};f.tools.sync();
  const before=structuredClone(f.state.project),dialog=f.$('orderScreenshotDialog');
  const dismiss=dialog.listeners.get('click');assert.equal(typeof dismiss,'function');
  for(const [target,clientX,clientY] of [
    [f.$('orderScreenshotLarge'),500,400],
    [dialog,100,200],
    [f.$('orderScreenshotTitle'),100,100],
    [dialog,0,0],
  ]){
    f.$('orderScreenshotPreview').onclick();assert.equal(dialog.open,true);
    let stopped=false;
    dismiss({target,clientX,clientY,stopPropagation(){stopped=true;}});
    assert.equal(dialog.open,false,target.id);assert.equal(stopped,true);
    assert.deepEqual(structuredClone(f.state.project),before,'dismissal must preserve the screenshot, order, and confirmation');
    assert.equal(f.$('orderScreenshotPreview').hidden,false);
  }
});

test('clearing during OCR cancels the pending result and a later screenshot can still be recognized',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred();f.hooks.recognize=()=>{entered.resolve();return gate.promise;};
  f.$('orderScreenshotInput').onchange({target:{files:[screenshot]}});await entered.promise;
  assert.equal(f.$('clearOrderData').disabled,false);f.$('clearOrderData').onclick();assert.equal(f.tools.recognizing,false);
  gate.resolve({text:'订单编号：6931234567890123456\n客户名称：旧截图客户'});await settle();
  assert.equal(buildOrderText(f.state.project),'');assert.equal(f.state.project.orderScreenshot,null);assert.equal(f.calls.some(call=>call[0]==='apply'),false);assert.equal(f.errors.length,0);
  f.hooks.recognize=async()=>({text:'订单编号：8931234567890123456\n客户名称：新客户'});
  f.$('orderScreenshotInput').onchange({target:{files:[{...screenshot,name:'新截图.png'}]}});await settle();
  assert.equal(f.state.project.customerName,'新客户');assert.equal(f.state.project.orderScreenshot.name,'新截图.png');assert.equal(f.tools.recognizing,false);
});

test('clearing while the preview image is still loading prevents both preview storage and OCR',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred();f.hooks.readImage=()=>{entered.resolve();return gate.promise;};
  f.$('orderScreenshotInput').onchange({target:{files:[screenshot]}});await entered.promise;
  f.$('clearOrderData').onclick();gate.resolve(previewData);await settle();
  assert.equal(buildOrderText(f.state.project),'');assert.equal(f.state.project.orderScreenshot,null);
  assert.equal(f.calls.some(call=>['screenshot','recognize','apply'].includes(call[0])),false);assert.equal(f.tools.recognizing,false);
});

test('switching projects closes the previous preview and ignores late OCR success or failure',async()=>{
  for(const failed of [false,true]){
    const f=fixture(),gate=deferred(),entered=deferred();f.hooks.recognize=()=>{entered.resolve();return gate.promise;};
    f.$('orderScreenshotInput').onchange({target:{files:[screenshot]}});await entered.promise;f.$('orderScreenshotPreview').onclick();
    f.state.project={...f.state.project,id:'project-2',orderNo:'new-order',customerName:'新订单客户',orderScreenshot:null};f.tools.sync();
    assert.equal(f.$('orderScreenshotDialog').open,false);assert.equal(f.$('orderScreenshotPreview').hidden,true);assert.equal(f.tools.recognizing,false);
    if(failed)gate.reject(new Error('旧请求失败'));else gate.resolve({text:'订单编号：6931234567890123456\n客户名称：旧客户'});await settle();
    assert.equal(f.state.project.customerName,'新订单客户');assert.equal(f.state.project.orderScreenshot,null);assert.equal(f.calls.some(call=>call[0]==='apply'),false);assert.equal(f.errors.length,0);
  }
});

test('busy processing and both copy operations block order clearing until completion',async()=>{
  for(const stage of ['busy','writeText','copy']){
    const f=fixture(),gate=deferred(),entered=deferred(),before=buildOrderText(f.state.project);let pending;
    if(stage==='busy'){f.state.busy=true;f.tools.sync();}
    else{f.hooks[stage]=()=>{entered.resolve();return gate.promise;};pending=f.$(stage==='copy'?'copyHandoff':'copyOrderText').onclick();await entered.promise;}
    assert.equal(f.$('clearOrderData').disabled,true);f.$('clearOrderData').onclick();
    assert.equal(buildOrderText(f.state.project),before);assert.equal(f.calls.some(call=>call[0]==='clear'),false);
    if(pending){gate.resolve(stage==='copy'?copied(f.packet):undefined);await pending;}else f.state.busy=false;
    f.tools.sync();assert.equal(f.$('clearOrderData').disabled,false);
  }
});

test('native clipboard copying can be retried after a failure without filling an app or duplicate writes',async()=>{
  const f=fixture();f.hooks.copy=async()=>{throw new Error('系统剪贴板写入失败');};await f.$('copyHandoff').onclick();
  assert.equal(f.$('copyHandoff').disabled,false);assert.equal(f.tools.copying,false);assert.deepEqual(f.clipboard,[]);
  f.hooks.copy=async p=>copied(p);await f.$('copyHandoff').onclick();
  assert.equal(f.calls.filter(call=>call[0]==='copy').length,2);assert.match(f.$('handoffState').textContent,/已复制.*可手动粘贴/);assert.deepEqual(f.clipboard,[]);
});

test('the handoff UI exposes one clipboard action and visible status without automatic app filling or a second-copy workflow',async()=>{
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html,/<button\b[^>]*id="copyHandoff"[^>]*>一键复制<\/button>/);
  const status=html.match(/<p\b[^>]*id="handoffState"[^>]*>/)?.[0];assert.ok(status);assert.match(status,/handoff-state/);assert.doesNotMatch(status,/sr-only/);
  assert.doesNotMatch(html,/id="(?:copyHandoffOrderText|handoffOrderFollowup)"|补复制订单信息/);
  assert.match(html,/<button\b[^>]*id="copyOrderText"[^>]*>复制订单文字<\/button>/);
  assert.doesNotMatch(source,/fillWecomDraft|forWecom|企业微信草稿|已填入企业微信/);
});

test('macOS shows the single manual paste shortcut only when staging is ready',async()=>{
  for(const [status,expected] of [['ready',/按一次 ⌘V/],['permission-required',/开启粘贴权限/],[undefined,/升级 1\.5\.7/]]){
    const f=fixture();
    f.hooks.connect=async()=>({platform:'macOS'});
    f.hooks.copy=async p=>({...copied(p),stagedPasteStatus:status});
    await f.$('copyHandoff').onclick();
    assert.match(f.$('handoffState').textContent,expected);
    assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);
  }
});
