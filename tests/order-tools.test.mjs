import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {buildOrderText,parseOrderText} from '../web/order-core.js';

const source=(await readFile(new URL('../web/order-tools.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function createOrderTools','function createOrderTools');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

function fixture(){
  const elements=new Map(),calls=[],errors=[],clipboard=[],notices=[];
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
    makePacket:async()=>{calls.push(['packet']);return hooks.makePacket();},onStateChange:()=>tools?.sync(),onError:error=>errors.push(error.message),onNotice:message=>notices.push(message)});
  return {$,state,packet,hooks,calls,errors,clipboard,notices,context,tools};
}

test('one click copies exact plain order text plus PNG and PLT in one native payload with no prerequisite or browser overwrite',async()=>{
  const f=fixture();Object.assign(f.state.project,{note:'人工修改：绿色LOGO\n白盘不发货',orderDetails:'收货人：测试姓名\n电话：13800138000\n地址：广东省潮州市测试路123号\n数量：6件'});f.packet.orderText=buildOrderText(f.state.project);f.tools.sync();
  const expected='订单号：6931234567890123456\n客户：测试客户\n订单备注：人工修改：绿色LOGO\n白盘不发货\n收货人：测试姓名\n电话：13800138000\n地址：广东省潮州市测试路123号\n数量：6件';
  assert.equal(f.$('copyHandoff').disabled,false);await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);assert.deepEqual(f.calls[0][1],{forCopy:true});assert.deepEqual(f.calls[2][1],f.packet);assert.equal(f.calls[2][1].orderText,expected);
  assert.equal(f.calls[2][1].proof,f.packet.proof);assert.equal(f.calls[2][1].plt,f.packet.plt);assert.equal(f.calls[2][1].pltFilename,'绿色贝壳.plt');
  assert.deepEqual(f.clipboard,[],'the native helper owns the combined clipboard payload; browser writes would erase its files');
  assert.equal(f.$('handoffState').textContent,'已复制订单文字、效果图和PLT');assert.equal(f.notices.at(-1),'已复制订单文字、效果图和PLT');assert.equal(f.errors.length,0);assert.equal(f.tools.copying,false);assert.equal(f.$('copyHandoff').disabled,false);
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

test('connection, generation, and native clipboard failures never claim success or trigger a browser text-only write',async()=>{
  for(const [stage,message] of [['connect','请更新助手至1.1.0'],['makePacket','效果图生成失败'],['copy','剪贴板拒绝访问']]){
    const f=fixture();f.hooks[stage]=async()=>{throw new Error(message);};await f.$('copyHandoff').onclick();
    assert.equal(f.$('handoffState').textContent,message);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.$('orderHelperLinks').hidden,false);assert.equal(f.tools.copying,false);
    assert.equal(f.calls.filter(call=>call[0]==='copy').length,stage==='copy'?1:0);assert.deepEqual(f.clipboard,[]);
  }
});

test('combined completion requires exactly two files and the expected explicit textCopied result',async()=>{
  for(const result of [{fileCount:3,textCopied:true},{fileCount:2,textCopied:false},{fileCount:2}]){
    const f=fixture();f.hooks.copy=async()=>result;await f.$('copyHandoff').onclick();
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

test('empty fields disable only the independent plain-text button, and busy operations do not write text',async()=>{
  const empty=fixture();Object.assign(empty.state.project,{orderNo:'',customerName:'',note:'',orderDetails:''});empty.tools.sync();assert.equal(empty.$('copyOrderText').disabled,true);await empty.$('copyOrderText').onclick();assert.equal(empty.clipboard.length,0);assert.match(empty.errors[0],/填写订单/);
  const busy=fixture();busy.state.busy=true;busy.tools.sync();assert.equal(busy.$('copyOrderText').disabled,true);await busy.$('copyOrderText').onclick();assert.equal(busy.clipboard.length,0);
});

test('failed or unavailable browser text fallback does not block the independent combined native copy',async()=>{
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

test('combined copying locks plain fallback and duplicate native writes until completion',async()=>{
  const f=fixture(),entered=deferred(),gate=deferred();f.hooks.copy=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
  for(const id of ['copyOrderText','copyHandoff','connectOrderHelper'])assert.equal(f.$(id).disabled,true,id);
  await f.$('copyOrderText').onclick();await f.$('copyHandoff').onclick();await f.$('connectOrderHelper').onclick();assert.equal(f.clipboard.length,0);assert.equal(f.calls.filter(call=>call[0]==='copy').length,1);
  gate.resolve({fileCount:2,textCopied:true});await pending;assert.equal(f.$('copyHandoff').disabled,false);assert.equal(f.$('copyOrderText').disabled,false);
});

test('a field change while native combined copy is in flight never reports the old version as ready',async()=>{
  const f=fixture(),entered=deferred(),gate=deferred();f.hooks.copy=()=>{entered.resolve();return gate.promise;};const pending=f.$('copyHandoff').onclick();await entered.promise;
  f.state.project.orderDetails+='\n改送新地址';f.tools.sync();gate.resolve({fileCount:2,textCopied:true});await pending;
  assert.match(f.$('handoffState').textContent,/变化/);assert.doesNotMatch(f.$('handoffState').textContent,/已复制/);assert.equal(f.clipboard.length,0);
});

test('orders with no editable text still copy exactly the confirmed attachments without claiming a text item',async()=>{
  const f=fixture();Object.assign(f.state.project,{orderNo:'',customerName:'',note:'',orderDetails:''});f.packet.orderText='';f.tools.sync();
  assert.equal(f.$('copyOrderText').disabled,true);assert.equal(f.$('copyHandoff').disabled,false);await f.$('copyHandoff').onclick();
  assert.deepEqual(f.calls.map(call=>call[0]),['connect','packet','copy']);assert.equal(f.calls[2][1].orderText,'');assert.equal(f.clipboard.length,0);assert.equal(f.$('handoffState').textContent,'已复制效果图和PLT');assert.equal(f.errors.length,0);
  const invalid=fixture();Object.assign(invalid.state.project,{orderNo:'',customerName:'',note:'',orderDetails:''});invalid.packet.orderText='';invalid.hooks.copy=async()=>({fileCount:2,textCopied:true});await invalid.$('copyHandoff').onclick();assert.match(invalid.errors[0],/复制不完整/);
});
