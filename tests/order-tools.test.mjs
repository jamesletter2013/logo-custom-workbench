import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {buildOrderText,parseOrderText} from '../web/order-core.js';

const source=(await readFile(new URL('../web/order-tools.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function createOrderTools','function createOrderTools');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

function fixture(){
  const elements=new Map(),calls=[],errors=[],clipboard=[];
  const $=id=>{if(!elements.has(id))elements.set(id,{id,disabled:false,hidden:false,textContent:'',value:'',listeners:new Map(),
    classList:{add(){},remove(){},toggle(){}},closest:()=> $('orderPanel'),setAttribute(name,value){this[name]=value;},
    addEventListener(type,handler){this.listeners.set(type,handler);},focus(){},click(){this.onclick?.();}});return elements.get(id);};
  const state={project:{id:'project-1',orderNo:'6931234567890123456',customerName:'测试客户',note:'最新备注\n白盘不发货',orderDetails:'数量：6件\n地址：测试地址',revision:4,confirmed:{revision:4,at:'2026-12-01T00:00:00Z'}},issue:'',busy:false};
  const packet={orderNo:state.project.orderNo,revision:4,orderText:buildOrderText(state.project),pltFilename:'绿色贝壳.plt',proof:'data:image/png;base64,cHJvb2Y=',plt:'IN;PA0,0;'};
  const hooks={connect:async()=>({protocol:1,version:'1.1.0'}),makePacket:async()=>packet,copy:async p=>({fileCount:2,textCopied:!!p.orderText.trim(),files:['效果确认.png',p.pltFilename]}),writeText:async()=>{}};
  const context=vm.createContext({document:{getElementById:$,querySelector:()=>null},navigator:{clipboard:{writeText:async text=>{clipboard.push(text);return hooks.writeText(text);}}},buildOrderText,parseOrderText,
    connectOrderHelper:async options=>{calls.push(['connect',structuredClone(options)]);return hooks.connect(options);},
    recognizeOrderScreenshot:async image=>{calls.push(['recognize',image]);return {text:'订单编号：6931234567890123456'};},
    copyOrderFiles:async p=>{calls.push(['copy',structuredClone(p)]);return hooks.copy(p);},
  });
  vm.runInContext(source,context,{filename:'actual-order-tools.js'});
  let tools;tools=context.createOrderTools({getState:()=>state,readImage:async()=>'',applyOrder:fields=>calls.push(['apply',fields]),
    makePacket:async()=>{calls.push(['packet']);return hooks.makePacket();},onStateChange:()=>tools?.sync(),onError:error=>errors.push(error.message)});
  return {$,state,packet,hooks,calls,errors,clipboard,context,tools};
}

test('one-click handoff requires copy capabilities and reports two attachments plus plain order text without a TXT file',async()=>{
  const f=fixture();await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);assert.deepEqual(f.calls[0][1],{forCopy:true});assert.deepEqual(f.calls[2][1],f.packet);
  const message=f.$('handoffState').textContent;assert.match(message,/已复制订单文字/);assert.match(message,/效果确认\.png/);assert.match(message,/绿色贝壳\.plt/);assert.doesNotMatch(message,/\.txt/i);
  assert.equal(f.errors.length,0);assert.equal(f.tools.copying,false);assert.equal(f.$('copyHandoff').disabled,false);assert.equal(f.clipboard.length,0,'native handoff owns its combined text-and-files clipboard write');
});

test('unconfirmed, outdated, busy, and production-invalid designs never connect or generate handoff files',async()=>{
  for(const setup of [f=>{f.state.project.confirmed=null;},f=>{f.state.project.confirmed.revision=3;},f=>{f.state.busy=true;},f=>{f.state.issue='临时产品未标定';}]){
    const f=fixture();setup(f);f.tools.sync();assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyHandoff').onclick();
    assert.equal(f.calls.length,0);assert.equal(f.errors.length,1);assert.match(f.errors[0],/确认|未标定|正在处理/);
  }
});

test('connection, generation, and clipboard failures never display an already-copied success message',async()=>{
  for(const [stage,message] of [['connect','请更新助手至1.1.0'],['makePacket','效果图生成失败'],['copy','剪贴板拒绝访问']]){
    const f=fixture();f.hooks[stage]=async()=>{throw new Error(message);};await f.$('copyHandoff').onclick();
    assert.equal(f.$('handoffState').textContent,message);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.$('orderHelperLinks').hidden,false);assert.equal(f.tools.copying,false);
    assert.equal(f.calls.filter(call=>call[0]==='copy').length,stage==='copy'?1:0);
  }
});

test('the controller also rejects old attachment counts and missing copied text even when the client is substituted',async()=>{
  for(const result of [{fileCount:3,textCopied:true},{fileCount:2,textCopied:false},{fileCount:2}]){
    const f=fixture();f.hooks.copy=async()=>result;await f.$('copyHandoff').onclick();assert.match(f.$('handoffState').textContent,/复制不完整/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);
  }
});

test('order changes during connection or proof generation prevent stale version clipboard writes',async()=>{
  for(const stage of ['connect','makePacket']){
    const f=fixture(),gate=deferred(),entered=deferred();f.hooks[stage]=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
    f.state.project={...f.state.project,id:'project-2',revision:5,confirmed:{revision:5,at:'later'}};gate.resolve(stage==='makePacket'?f.packet:{});await pending;
    assert.equal(f.calls.some(call=>call[0]==='copy'),false);assert.match(f.$('handoffState').textContent,/变化/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);
  }
});

test('standalone order text copies the current editable fields without confirmation, artwork, or a helper connection',async()=>{
  const f=fixture();f.state.project.confirmed=null;f.state.issue='产品未标定，LOGO未就绪';f.state.project.note='人工修改后的备注\n只做绿色LOGO';f.tools.sync();
  assert.equal(f.$('copyOrderText').disabled,false);assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyOrderText').onclick();
  assert.deepEqual(f.clipboard,[buildOrderText(f.state.project)]);assert.equal(f.calls.length,0);assert.match(f.clipboard[0],/人工修改后的备注/);assert.doesNotMatch(f.clipboard[0],/确认经办人|V4|\.plt|\.png|\.txt/);
  assert.equal(typeof f.clipboard[0],'string');assert.match(f.$('handoffState').textContent,/订单文字已复制/);assert.equal(f.$('orderHelperLinks').hidden,false);
  f.state.project.customerName='另一个客户';f.state.project.note='再次核对后的备注';await f.$('copyOrderText').onclick();assert.equal(f.clipboard[1],buildOrderText(f.state.project));
});

test('empty fields and busy operations prevent standalone copies, while browser failures are visible',async()=>{
  const empty=fixture();Object.assign(empty.state.project,{orderNo:'',customerName:'',note:'',orderDetails:''});empty.tools.sync();assert.equal(empty.$('copyOrderText').disabled,true);await empty.$('copyOrderText').onclick();assert.equal(empty.clipboard.length,0);assert.match(empty.errors[0],/填写订单/);
  const busy=fixture();busy.state.busy=true;busy.tools.sync();assert.equal(busy.$('copyOrderText').disabled,true);await busy.$('copyOrderText').onclick();assert.equal(busy.clipboard.length,0);
  const denied=fixture();denied.hooks.writeText=async()=>{throw new Error('剪贴板访问被拒绝');};await denied.$('copyOrderText').onclick();assert.equal(denied.$('handoffState').textContent,'剪贴板访问被拒绝');assert.deepEqual(denied.errors,['剪贴板访问被拒绝']);
  const unavailable=fixture();delete unavailable.context.navigator.clipboard;await unavailable.$('copyOrderText').onclick();assert.match(unavailable.$('handoffState').textContent,/允许剪贴板/);assert.equal(unavailable.clipboard.length,0);
});

test('an in-flight plain text copy blocks duplicate writes and warns when current order fields change',async()=>{
  const f=fixture(),gate=deferred();f.hooks.writeText=()=>gate.promise;const oldText=buildOrderText(f.state.project),pending=f.$('copyOrderText').onclick();
  assert.equal(f.$('copyOrderText').disabled,true);assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyOrderText').onclick();await f.$('copyHandoff').onclick();assert.equal(f.clipboard.length,1);assert.equal(f.calls.length,0);
  f.state.project.note='复制期间修改的备注';f.state.project.revision++;f.state.project.confirmed=null;gate.resolve();await pending;assert.equal(f.clipboard[0],oldText);assert.match(f.$('handoffState').textContent,/信息已变化/);assert.doesNotMatch(f.$('handoffState').textContent,/文字已复制/);assert.equal(f.$('copyOrderText').disabled,false);
});

test('an order with no editable fields reports attachment-only success rather than claiming text was copied',async()=>{
  const f=fixture();f.packet.orderText='';await f.$('copyHandoff').onclick();assert.match(f.$('handoffState').textContent,/已复制效果确认\.png 和 绿色贝壳\.plt/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制订单文字|\.txt/);
});
