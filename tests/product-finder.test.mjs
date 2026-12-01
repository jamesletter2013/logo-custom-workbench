import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {catalogueReferences,rankProductMatches,normalizeProductCrop} from '../web/product-match-core.js';

const source=(await readFile(new URL('../web/product-finder.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function createProductFinder','function createProductFinder');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate){for(let i=0;i<1000;i++){if(predicate())return;await tick();}assert.fail('expected asynchronous finder state was never reached');}
const file=(name='customer.png')=>({name,type:'image/png'});
const product=(id,extra={})=>({id,sku:`SKU-${id}`,name:`产品 ${id}`,image:`assets/${id}.jpg`,thumbnail:`assets/${id}-thumb.jpg`,...extra});
const plain=value=>JSON.parse(JSON.stringify(value));
const decodedImage=url=>JSON.parse(Buffer.from(url.split(',')[1],'base64').toString());

function fixture({products=[product('bowl'),product('spoon')]}={}){
  const controls=new Map(),calls=[],errors=[],selected=[];
  const state={projectId:'order-1',busy:false};
  const hooks={
    read:async upload=>`query:${upload.name}`,
    load:async url=>({naturalWidth:1000,naturalHeight:800,key:url}),
    connect:async()=>({protocol:1,version:'1.2.0',session:'helper-session-1'}),
    index:async refs=>({indexed:refs.map(ref=>ref.id)}),
    match:async(image,ids)=>({matches:ids.map((id,i)=>({id,distance:i/10})),missing:[]}),
    select:async()=>{},
  };
  let dialog;
  function element(tag){
    const classes=new Set();
    const el={tagName:tag.toUpperCase(),id:'',value:'',hidden:false,disabled:false,open:false,textContent:'',children:[],listeners:new Map(),dataset:{},width:640,height:480,
      classList:{toggle(name,force){const add=force??!classes.has(name);if(add)classes.add(name);else classes.delete(name);return add;},add(name){classes.add(name);},remove(name){classes.delete(name);},contains(name){return classes.has(name);}},style:{},
      append(...children){this.children.push(...children);},replaceChildren(...children){this.children=[...children];},
      addEventListener(type,handler){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push(handler);},
      setAttribute(name,value){this[name]=value;},focus(){this.focused=true;},setPointerCapture(){},
      showModal(){this.open=true;},close(){this.open=false;this.dispatch('close');},
      click(){if(!this.disabled)return this.onclick?.({target:this});},
      querySelector(selector){return controls.get(selector.slice(1));},
      querySelectorAll(selector){return this.children.flatMap(child=>[...(selector==='button'&&child.tagName==='BUTTON'?[child]:[]),...child.querySelectorAll(selector)]);},
      dispatch(type,values={}){const event={button:0,pointerId:1,target:this,currentTarget:this,defaultPrevented:false,propagationStopped:false,
        preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.propagationStopped=true;},...values};
        for(const fn of this.listeners.get(type)||[])fn(event);this['on'+type]?.(event);
        if(type==='cancel'&&!event.defaultPrevented)this.close();return event;
      },
      getBoundingClientRect(){return{left:20,top:30,width:500,height:500*this.height/this.width};},
      getContext(){return this.context??={drawImage:(image,...args)=>{this.draw={key:image.key,args};},fillRect(){},strokeRect(){}};},
      toDataURL(type,quality){return`data:${type};base64,`+Buffer.from(JSON.stringify({width:this.width,height:this.height,draw:this.draw,quality})).toString('base64');},
    };
    Object.defineProperty(el,'innerHTML',{set(html){
      for(const match of html.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){
        const child=element(match[1]);child.id=match[3];child.disabled=/\bdisabled\b/.test(match[2]);child.hidden=/\bhidden\b/.test(match[2]);controls.set(child.id,child);this.children.push(child);
      }
    }});
    return el;
  }
  const context=vm.createContext({document:{createElement:element,body:{append(value){dialog=value;}}},crypto:webcrypto,TextEncoder,AbortController,DOMException,
    catalogueReferences,rankProductMatches,normalizeProductCrop});
  vm.runInContext(source,context,{filename:'actual-product-finder.js'});
  const finder=context.createProductFinder({getProducts:()=>products,getState:()=>state,
    readImage:async(upload,maxSize)=>{calls.push({kind:'read',file:upload,maxSize});return hooks.read(upload,maxSize);},
    loadImage:async url=>{calls.push({kind:'load',url});return hooks.load(url);},
    onSelect:async id=>{selected.push(id);return hooks.select(id);},onError:error=>errors.push(error.message),
    services:{
      connectOrderHelper:async options=>{calls.push({kind:'connect',options});return hooks.connect(options);},
      indexProductImages:async(refs,options)=>{calls.push({kind:'index',refs:plain(refs),options});return hooks.index(refs,options);},
      matchProductImage:async(image,ids,options)=>{calls.push({kind:'match',image,ids:plain(ids),options});return hooks.match(image,ids,options);},
    },
  });
  const $=id=>controls.get(id),click=id=>$(id).click();
  const upload=upload=>{$('finderInput').onchange({target:{files:[upload],value:upload.name}});};
  const paste=upload=>dialog.dispatch('paste',{clipboardData:{items:[{kind:'file',getAsFile:()=>upload}],files:[upload]}});
  const pointer=(type,x,y)=>{const canvas=$('finderSource'),r=canvas.getBoundingClientRect();return canvas.dispatch(type,{clientX:r.left+x/canvas.width*r.width,clientY:r.top+y/canvas.height*r.height});};
  return{finder,$,click,upload,paste,pointer,calls,errors,selected,state,hooks,
    get dialog(){return dialog;},cards:()=>$('finderResults').children,buttons:()=>$('finderResults').querySelectorAll('button'),
    search:()=>click('finderSearch'),ready:()=>until(()=>$('finderSearch').disabled===false),
  };
}

test('upload and native matching only show candidates; an explicit candidate chooses its existing product ID',async()=>{
  const f=fixture();f.finder.open();f.upload(file());await f.ready();
  assert.equal(f.calls.find(call=>call.kind==='read').maxSize,2200);
  assert.deepEqual(f.selected,[]);assert.equal(f.cards().length,0);
  await f.search();assert.equal(f.cards().length,2);assert.deepEqual(f.selected,[]);
  assert.deepEqual(f.cards().map(card=>card.dataset.productId),['bowl','spoon']);
  assert.equal(f.calls.find(call=>call.kind==='connect').options.forProductSearch,true);
  assert.equal(f.calls.find(call=>call.kind==='connect').options.signal.aborted,false);
  const indexed=f.calls.find(call=>call.kind==='index').refs,matched=f.calls.find(call=>call.kind==='match');
  assert.equal(indexed.length,2);assert.ok(indexed.every(ref=>/^[a-f0-9]{64}$/.test(ref.id)));
  assert.deepEqual(matched.ids,indexed.map(ref=>ref.id));assert.equal(decodedImage(matched.image).draw.key,'query:customer.png');
  await f.buttons()[1].click();assert.deepEqual(f.selected,['spoon']);assert.equal(f.dialog.open,false);assert.deepEqual(f.errors,[]);
});

test('image paste is scoped to the open finder and never selects a product automatically',async()=>{
  const f=fixture();const closed=f.paste(file());assert.equal(closed.defaultPrevented,false);assert.equal(f.calls.length,0);
  f.finder.open();const event=f.paste(file('pasted.png'));assert.equal(event.defaultPrevented,true);assert.equal(event.propagationStopped,true);
  await f.ready();assert.equal(f.calls.find(call=>call.kind==='read').file.name,'pasted.png');assert.deepEqual(f.selected,[]);
  await f.search();assert.equal(f.cards().length,2);assert.deepEqual(f.selected,[]);
  f.finder.close();const after=f.paste(file('ignored.png'));assert.equal(after.defaultPrevented,false);
  assert.equal(f.calls.filter(call=>call.kind==='read').length,1);
});

test('closing or cancelling during a late native match discards its results and aborts its request',async()=>{
  for(const cancel of [f=>f.finder.close(),f=>f.dialog.dispatch('cancel')]){
    const f=fixture(),gate=deferred(),entered=deferred();f.finder.open();f.upload(file());await f.ready();
    f.hooks.match=(image,ids)=>{entered.resolve(ids);return gate.promise;};const pending=f.search(),ids=await entered.promise;
    const native=f.calls.find(call=>call.kind==='match');cancel(f);assert.equal(native.options.signal.aborted,true);
    gate.resolve({matches:ids.map(id=>({id,distance:0})),missing:[]});await pending;
    assert.equal(f.dialog.open,false);assert.equal(f.cards().length,0);assert.deepEqual(f.selected,[]);assert.deepEqual(f.errors,[]);
  }
});

test('a newer pasted image wins over a late image read and a late native match',async()=>{
  const f=fixture(),imageGate=deferred();f.finder.open();f.hooks.read=upload=>upload.name==='slow.png'?imageGate.promise:Promise.resolve(`query:${upload.name}`);
  f.upload(file('slow.png'));f.paste(file('fresh.png'));await f.ready();imageGate.resolve('query:slow.png');await tick();
  const matchGate=deferred(),entered=deferred();f.hooks.match=(image,ids)=>{entered.resolve(ids);return matchGate.promise;};
  const pending=f.search(),ids=await entered.promise;assert.equal(decodedImage(f.calls.find(call=>call.kind==='match').image).draw.key,'query:fresh.png');
  const native=f.calls.find(call=>call.kind==='match');f.paste(file('newest.png'));await f.ready();
  matchGate.resolve({matches:ids.map(id=>({id,distance:0})),missing:[]});await pending;
  assert.equal(native.options.signal.aborted,true);assert.equal(f.cards().length,0);assert.match(f.$('finderStatus').textContent,/图片已就绪/);assert.deepEqual(f.selected,[]);
  f.hooks.match=async(image,ids)=>({matches:ids.map(id=>({id,distance:0})),missing:[]});await f.search();
  assert.equal(decodedImage(f.calls.filter(call=>call.kind==='match').at(-1).image).draw.key,'query:newest.png');assert.equal(f.cards().length,2);
});

test('changing the crop cancels old results and the next search sends only the selected product region',async()=>{
  const f=fixture(),gate=deferred(),entered=deferred();f.finder.open();f.upload(file());await f.ready();
  f.hooks.match=(image,ids)=>{entered.resolve(ids);return gate.promise;};const pending=f.search(),ids=await entered.promise;
  const native=f.calls.find(call=>call.kind==='match');f.pointer('pointerdown',100,200);f.pointer('pointermove',500,600);f.pointer('pointerup',500,600);
  assert.equal(native.options.signal.aborted,true);gate.resolve({matches:ids.map(id=>({id,distance:0})),missing:[]});await pending;
  assert.equal(f.cards().length,0);assert.match(f.$('finderStatus').textContent,/范围已更新/);assert.deepEqual(f.selected,[]);
  f.hooks.match=async(image,ids)=>({matches:ids.map(id=>({id,distance:0})),missing:[]});await f.search();
  const query=decodedImage(f.calls.filter(call=>call.kind==='match').at(-1).image);
  assert.deepEqual([query.width,query.height],[400,400]);assert.deepEqual(query.draw.args,[100,200,400,400,0,0,400,400]);
  f.click('finderResetCrop');assert.equal(f.cards().length,0);await f.search();
  const full=decodedImage(f.calls.filter(call=>call.kind==='match').at(-1).image);assert.deepEqual([full.width,full.height],[512,410]);
  assert.deepEqual(full.draw.args,[0,0,1000,800,0,0,512,410]);
});

test('closing and reopening invalidates a pending health response before indexing or matching',async()=>{
  const f=fixture(),gate=deferred();f.finder.open();f.upload(file());await f.ready();f.hooks.connect=()=>gate.promise;
  const pending=f.search();assert.equal(f.calls.filter(call=>call.kind==='connect').length,1);f.finder.close();f.finder.open();
  gate.resolve({session:'late-health'});await pending;
  assert.equal(f.calls.filter(call=>call.kind==='index'||call.kind==='match').length,0);assert.equal(f.cards().length,0);
  assert.match(f.$('finderStatus').textContent,/照片在本机比较/);assert.equal(f.$('finderSearch').disabled,true);
});

test('a stable helper session reuses its index and a changed session indexes every prepared reference again',async()=>{
  const f=fixture();f.finder.open();f.upload(file());await f.ready();await f.search();
  const first=f.calls.find(call=>call.kind==='index').refs;assert.equal(f.calls.filter(call=>call.kind==='index').length,1);
  await f.search();assert.equal(f.calls.filter(call=>call.kind==='index').length,1,'unchanged session must not rebuild its complete index');
  f.hooks.connect=async()=>({session:'helper-session-2'});await f.search();
  assert.equal(f.calls.filter(call=>call.kind==='index').length,2);assert.deepEqual(f.calls.filter(call=>call.kind==='index')[1].refs,first);
  assert.equal(f.calls.filter(call=>call.kind==='load'&&!call.url.startsWith('query:')).length,2,'decoded reference JPEGs are reusable across helper restarts');
  assert.deepEqual(f.selected,[]);
});

test('one failed reference image leaves useful candidates and explicitly reports incomplete results',async()=>{
  const f=fixture();f.hooks.load=async url=>{if(url.includes('spoon'))throw new Error('missing reference');return{naturalWidth:1000,naturalHeight:800,key:url};};
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(f.cards().length,1);assert.equal(f.cards()[0].dataset.productId,'bowl');assert.match(f.$('finderStatus').textContent,/1 张加载失败，结果可能不完整/);
  assert.equal(f.calls.find(call=>call.kind==='index').refs.length,1);assert.deepEqual(f.selected,[]);assert.deepEqual(f.errors,[]);
});

test('candidate buttons reject a different project and busy state without selecting an old result',async()=>{
  const f=fixture();f.finder.open();f.upload(file());await f.ready();await f.search();
  f.state.projectId='order-2';await f.buttons()[0].click();assert.deepEqual(f.selected,[]);assert.equal(f.dialog.open,true);assert.match(f.$('finderStatus').textContent,/订单已切换/);
  f.state.projectId='order-1';f.state.busy=true;await f.buttons()[0].click();assert.deepEqual(f.selected,[]);assert.equal(f.dialog.open,true);
  f.state.busy=false;await f.buttons()[0].click();assert.deepEqual(f.selected,['bowl']);assert.equal(f.dialog.open,false);
});

test('native missing references are reindexed once and retried without silently choosing a result',async()=>{
  const f=fixture();let attempt=0;f.hooks.match=async(image,ids)=>++attempt===1?{matches:[],missing:[ids[0]]}:{matches:ids.map(id=>({id,distance:0})),missing:[]};
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(f.calls.filter(call=>call.kind==='match').length,2);assert.equal(f.calls.filter(call=>call.kind==='index').length,2);
  assert.deepEqual(f.calls.filter(call=>call.kind==='index')[1].refs.map(ref=>ref.id),[f.calls.find(call=>call.kind==='match').ids[0]]);
  assert.equal(f.cards().length,2);assert.deepEqual(f.selected,[]);
});

test('choosing a product freezes cancellation and duplicate selection until the host finishes',async()=>{
  const f=fixture(),gate=deferred();f.finder.open();f.upload(file());await f.ready();await f.search();f.hooks.select=()=>gate.promise;
  const pending=f.buttons()[0].click();assert.deepEqual(f.selected,['bowl']);assert.equal(f.$('finderClose').disabled,true);assert.equal(f.$('finderChoose').disabled,true);
  assert.equal(f.dialog.dispatch('cancel').defaultPrevented,true);f.finder.close();assert.equal(f.dialog.open,true);await f.buttons()[1].click();assert.deepEqual(f.selected,['bowl']);
  gate.resolve();await pending;assert.equal(f.dialog.open,false);assert.deepEqual(f.errors,[]);
});
