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
  const controls=new Map(),calls=[],errors=[],selected=[],stored=new Set();
  const state={projectId:'order-1',busy:false};
  const hooks={
    read:async upload=>`query:${upload.name}`,
    load:async url=>({naturalWidth:1000,naturalHeight:800,key:url}),
    connect:async()=>({protocol:1,version:'1.2.0',session:'helper-session-1'}),
    index:async refs=>{for(const ref of refs)stored.add(ref.id);return{indexed:refs.map(ref=>ref.id)};},
    available:async ids=>({indexed:ids.filter(id=>stored.has(id)),missing:ids.filter(id=>!stored.has(id))}),
    fetch:async()=>{throw new Error('unexpected reference fetch');},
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
    btoa:binary=>Buffer.from(binary,'binary').toString('base64'),
    atob:encoded=>Buffer.from(encoded,'base64').toString('binary'),
    catalogueReferences,rankProductMatches,normalizeProductCrop});
  vm.runInContext(source,context,{filename:'actual-product-finder.js'});
  const finder=context.createProductFinder({getProducts:()=>products,getState:()=>state,
    readImage:async(upload,maxSize)=>{calls.push({kind:'read',file:upload,maxSize});return hooks.read(upload,maxSize);},
    loadImage:async url=>{calls.push({kind:'load',url});return hooks.load(url);},
    fetchReference:async(url,options)=>{calls.push({kind:'fetch',url,options});return hooks.fetch(url,options);},
    onSelect:async id=>{selected.push(id);return hooks.select(id);},onError:error=>errors.push(error.message),
    services:{
      connectOrderHelper:async options=>{calls.push({kind:'connect',options});return hooks.connect(options);},
      indexProductImages:async(refs,options)=>{calls.push({kind:'index',refs:plain(refs),options});return hooks.index(refs,options);},
      availableProductImages:async(ids,options)=>{calls.push({kind:'available',ids:plain(ids),options});return hooks.available(ids,options);},
      matchProductImage:async(image,ids,options)=>{calls.push({kind:'match',image,ids:plain(ids),options});return hooks.match(image,ids,options);},
    },
  });
  const $=id=>controls.get(id),click=id=>$(id).click();
  const upload=upload=>{$('finderInput').onchange({target:{files:[upload],value:upload.name}});};
  const paste=upload=>dialog.dispatch('paste',{clipboardData:{items:[{kind:'file',getAsFile:()=>upload}],files:[upload]}});
  const pointer=(type,x,y)=>{const canvas=$('finderSource'),r=canvas.getBoundingClientRect();return canvas.dispatch(type,{clientX:r.left+x/canvas.width*r.width,clientY:r.top+y/canvas.height*r.height});};
  return{finder,$,click,upload,paste,pointer,calls,errors,selected,state,hooks,stored,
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

const cachedHealth=(session='persistent-helper')=>({protocol:1,version:'1.3.0',session,capabilities:['product-image-search','product-image-cache']});
const rawPNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXuoAAAAASUVORK5CYII=','base64');
const rawHash=async bytes=>Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex');
const rawResponse=bytes=>({ok:true,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)});
const referenceLoads=f=>f.calls.filter(call=>call.kind==='load'&&!call.url.startsWith('query:'));

test('declared byte identities index original photos once, then use persisted cache without decoding or fetching references',async()=>{
  const searchId=await rawHash(rawPNG),products=[product('raw',{searchId,catalogEntryKind:'photo',sourceFile:'盘/客户底图.png'})];
  const f=fixture({products});f.hooks.connect=async()=>cachedHealth();f.hooks.fetch=async()=>rawResponse(rawPNG);
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(f.calls.filter(call=>call.kind==='fetch').length,1);assert.equal(referenceLoads(f).length,0);
  const payload=f.calls.find(call=>call.kind==='index').refs[0];
  assert.deepEqual(payload,{id:searchId,image:'data:image/png;base64,'+rawPNG.toString('base64')},'the declared raw bytes must never be decoded/reencoded on the browser');
  assert.match(f.$('finderStatus').textContent,/1 个可选条目、1 张参考图/);
  assert.match(f.cards()[0].children[1].children[1].textContent,/参考照片.*盘\/客户底图.png/);
  await f.search();f.hooks.connect=async()=>cachedHealth('restarted-helper');await f.search();
  assert.equal(f.calls.filter(call=>call.kind==='index').length,1);
  assert.equal(f.calls.filter(call=>call.kind==='fetch').length,1);
  assert.equal(referenceLoads(f).length,0);
  assert.equal(f.calls.filter(call=>call.kind==='available').length,3,'availability is checked anew even after the native helper session changes');
  const next=fixture({products});next.hooks.connect=async()=>cachedHealth('another-page');next.stored.add(searchId);
  next.finder.open();next.upload(file());await next.ready();await next.search();
  assert.equal(next.calls.filter(call=>call.kind==='fetch'||call.kind==='index').length,0,'persisted declared features also survive a new browser finder instance');
  assert.equal(referenceLoads(next).length,0);assert.equal(next.cards().length,1);
});

test('more than 2000 cached references can be matched with no thumbnail work, while a 1.2 helper prompts an upgrade',async()=>{
  const products=Array.from({length:2001},(_,i)=>product(`photo-${i}`,{searchId:i.toString(16).padStart(64,'0'),catalogEntryKind:'photo'}));
  const f=fixture({products});f.hooks.connect=async()=>cachedHealth();for(const product of products)f.stored.add(product.searchId);
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(f.calls.find(call=>call.kind==='connect').options.forProductCache,true);
  assert.equal(f.calls.find(call=>call.kind==='available').ids.length,2001);
  assert.equal(f.calls.find(call=>call.kind==='match').ids.length,2001);
  assert.equal(f.calls.filter(call=>call.kind==='fetch'||call.kind==='index').length,0);assert.equal(referenceLoads(f).length,0);
  assert.match(f.$('finderLibrary').textContent,/2001 个可选条目/);assert.equal(f.cards().filter(card=>card.tagName==='ARTICLE').length,5);
  const old=fixture({products});old.finder.open();old.upload(file());await old.ready();await old.search();
  assert.match(old.$('finderStatus').textContent,/1\.3\.0/);assert.equal(old.$('finderHelper').hidden,false);
  assert.equal(old.calls.filter(call=>['fetch','index','match'].includes(call.kind)).length,0);assert.equal(referenceLoads(old).length,0);
});

test('dynamic source identities outlive the 256-image LRU and require zero reference decoding on repeated cached queries',async()=>{
  const f=fixture({products:Array.from({length:270},(_,i)=>product(`dynamic-${i}`))});f.hooks.connect=async()=>cachedHealth();
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(referenceLoads(f).length,270);const firstIndexes=f.calls.filter(call=>call.kind==='index').length;
  await f.search();f.hooks.connect=async()=>cachedHealth('restarted');await f.search();
  assert.equal(referenceLoads(f).length,270,'evicted browser image data must not force decoding when native features are available');
  assert.equal(f.calls.filter(call=>call.kind==='index').length,firstIndexes);
  assert.equal(f.calls.filter(call=>call.kind==='available').at(-1).ids.length,270);
  assert.equal(f.calls.filter(call=>call.kind==='match').length,3);assert.deepEqual(f.selected,[]);
});

test('custom template identities hash the actual generated JPEG bytes and remain reusable across helper sessions',async()=>{
  const f=fixture({products:[product('custom',{image:'data:image/png;base64,Y3VzdG9t',thumbnail:null})]});
  f.hooks.connect=async()=>cachedHealth('before-restart');f.finder.open();f.upload(file());await f.ready();await f.search();
  const asset=f.calls.find(call=>call.kind==='index').refs[0];
  assert.equal(asset.id,await rawHash(Buffer.from(asset.image.split(',')[1],'base64')));
  assert.notEqual(asset.id,await rawHash(Buffer.from(asset.image,'utf8')),'the transport prefix must not affect a native disk key');
  f.hooks.connect=async()=>cachedHealth('after-restart');await f.search();
  assert.deepEqual(f.calls.filter(call=>call.kind==='available').at(-1).ids,[asset.id]);
  assert.equal(f.calls.filter(call=>call.kind==='index').length,1);assert.equal(referenceLoads(f).length,1);
});

test('an available-only reference evicted before matching is prepared with actual image bytes before repair indexing',async()=>{
  const searchId=await rawHash(rawPNG),f=fixture({products:[product('repair',{searchId})]});
  f.hooks.connect=async()=>cachedHealth();f.stored.add(searchId);f.hooks.fetch=async()=>rawResponse(rawPNG);
  let attempts=0;f.hooks.match=async(image,ids)=>++attempts===1?{matches:[],missing:ids}:{matches:ids.map(id=>({id,distance:0})),missing:[]};
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.equal(f.calls.filter(call=>call.kind==='fetch').length,1);
  assert.equal(f.calls.filter(call=>call.kind==='index').length,1);
  assert.equal(f.calls.find(call=>call.kind==='index').refs[0].image,'data:image/png;base64,'+rawPNG.toString('base64'));
  assert.equal(f.calls.filter(call=>call.kind==='match').length,2);assert.equal(f.cards().length,1);
});

test('a mismatched declared hash cannot enter the native index and a corrected response can be retried',async()=>{
  const searchId=await rawHash(rawPNG),f=fixture({products:[product('verify',{searchId})]});
  f.hooks.connect=async()=>cachedHealth();f.hooks.fetch=async()=>rawResponse(Buffer.concat([rawPNG,Buffer.from('changed')]));
  f.finder.open();f.upload(file());await f.ready();await f.search();
  assert.match(f.$('finderStatus').textContent,/校验不一致/);assert.equal(f.calls.filter(call=>['index','match'].includes(call.kind)).length,0);assert.equal(f.cards().length,0);
  f.hooks.fetch=async()=>rawResponse(rawPNG);await f.search();assert.equal(f.calls.filter(call=>call.kind==='fetch').length,2);assert.equal(f.cards().length,1);
});

test('late availability and raw-byte responses cannot index or render after cancellation',async()=>{
  const searchId=await rawHash(rawPNG);
  for(const at of ['available','fetch']){
    const f=fixture({products:[product('late',{searchId})]}),gate=deferred(),entered=deferred();f.hooks.connect=async()=>cachedHealth();
    f.hooks[at]=async()=>{entered.resolve();return gate.promise;};
    f.finder.open();f.upload(file());await f.ready();const pending=f.search();await entered.promise;
    const request=f.calls.find(call=>call.kind===at);f.finder.close();assert.equal(request.options.signal.aborted,true);
    gate.resolve(at==='available'?{indexed:[],missing:[searchId]}:rawResponse(rawPNG));await pending;
    assert.equal(f.calls.filter(call=>['index','match'].includes(call.kind)).length,0);assert.equal(f.cards().length,0);assert.deepEqual(f.errors,[]);
  }
});
