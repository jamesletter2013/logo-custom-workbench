import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=(await readFile(new URL('../web/order-helper-client.js',import.meta.url),'utf8')).replace(/^export /gm,'');
const capabilities=['order-text-and-files','logo-plt-filename','rich-order-text-and-files'];
const packet=()=>({orderNo:'6931234567890123456',revision:4,orderText:'订单号：6931234567890123456\n订单备注：保留绿色',pltFilename:'绿色贝壳.plt',proof:'data:image/png;base64,cHJvb2Y=',plt:'IN;PA0,0;'});
const copied=p=>({fileCount:2,textCopied:!!p.orderText.trim(),richTextCopied:!!p.orderText.trim(),files:['效果确认.png',p.pltFilename]});

function fixture({health={},recognition={text:'订单编号：6931234567890123456'},copy,index,match,available,fetchHook,timers}={}){
  const calls=[];
  const current={health:{name:'logo-studio-order-helper',protocol:1,version:'1.5.3',session:'fixture-session',capabilities,...health},recognition,copy,index,match,available};
  const context=vm.createContext({AbortController,setTimeout:(fn,delay)=>{timers?.push(delay);return setTimeout(fn,delay);},clearTimeout,
    fetch:async(url,options)=>{
      const path=new URL(url).pathname,body=options.body?JSON.parse(options.body):undefined;
      calls.push({path,...options,body});
      if(fetchHook){const response=await fetchHook(path,options,body);if(response)return response;}
      const value=path==='/v1/health'?current.health:path==='/v1/recognize'?current.recognition:
        path==='/v1/products/index'?typeof current.index==='function'?await current.index(body,options):current.index??{indexed:body.references.map(item=>item.id)}:
        path==='/v1/products/available'?typeof current.available==='function'?await current.available(body,options):current.available??{indexed:[],missing:body.referenceIds}:
        path==='/v1/products/match'?typeof current.match==='function'?await current.match(body,options):current.match??{matches:body.referenceIds.map((id,i)=>({id,distance:i/10})),missing:[]}:
        path==='/v1/copy'?typeof current.copy==='function'?await current.copy(body):current.copy===undefined?copied(body):current.copy:
        (()=>{throw new Error('Unexpected helper endpoint: '+path);})();
      return {ok:!value?.error,json:async()=>value};
    },
  });
  vm.runInContext(source,context,{filename:'actual-order-helper-client.js'});
  return {context,calls,current};
}

test('legacy protocol-1 helpers still recognize screenshots without new clipboard capabilities',async()=>{
  const f=fixture({health:{version:'1.0.0',capabilities:['screenshot-ocr']}});
  const result=await f.context.recognizeOrderScreenshot('data:image/png;base64,c2NyZWVuc2hvdA==');
  assert.equal(result.text,'订单编号：6931234567890123456');assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/recognize']);
  const request=f.calls[1];assert.deepEqual(request.body,{image:'data:image/png;base64,c2NyZWVuc2hvdA=='});assert.equal(request.headers['X-Logo-Studio-Session'],'fixture-session');
  assert.equal(request.method,'POST');assert.equal(request.credentials,'omit');
});

test('copy requires the rich text capability and rejects helpers that only write separate items',async()=>{
  for(const missing of [capabilities,...capabilities.map(item=>[item])]){
    const advertised=capabilities.filter(item=>!missing.includes(item)),f=fixture({health:{version:'1.0.0',capabilities:advertised}});
    await assert.rejects(f.context.connectOrderHelper({forCopy:true}),/1\.5\.3/);assert.deepEqual(f.calls.map(call=>call.path),['/v1/health']);
  }
  const f=fixture();const health=await f.context.connectOrderHelper({forCopy:true});assert.equal(health.protocol,1);assert.equal(health.version,'1.5.3');
});

test('direct copy after a legacy recognition connection rechecks capabilities instead of sending a new packet to the old helper',async()=>{
  const f=fixture({health:{version:'1.0.0',capabilities:[]}});await f.context.recognizeOrderScreenshot('data:image/png;base64,c2NyZWVu');
  await assert.rejects(f.context.copyOrderFiles(packet()),/1\.5\.3/);
  assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/recognize','/v1/health']);
});

test('an otherwise copy-capable 1.5.2 helper without rich handoff support is rejected before clipboard submission',async()=>{
  const f=fixture({health:{version:'1.5.2',capabilities:['order-text-and-files','logo-plt-filename']}});
  await f.context.recognizeOrderScreenshot('data:image/png;base64,c2NyZWVu');
  await assert.rejects(f.context.copyOrderFiles(packet()),/1\.5\.3/);
  assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/recognize','/v1/health']);
});

test('modern helper receives editable order text and two attachments under the LOGO filename, with no TXT payload',async()=>{
  const f=fixture(),p=packet(),result=await f.context.copyOrderFiles(p);
  assert.deepEqual(result,copied(p));assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/copy']);assert.deepEqual(f.calls[1].body,p);
  assert.deepEqual(Object.keys(f.calls[1].body).sort(),['orderNo','orderText','plt','pltFilename','proof','revision']);
  assert.equal(result.files.length,2);assert.ok(result.files.includes('绿色贝壳.plt'));assert.ok(result.files.every(name=>!/\.txt$/i.test(name)));
  assert.equal(f.calls[1].headers['X-Logo-Studio-Session'],'fixture-session');
});

test('Windows stages a physical paste without claiming the macOS RTFD representation',async()=>{
  const p=packet();
  const windows={platform:'Windows',version:'1.0.0',capabilities:['order-text-and-files','logo-plt-filename','user-staged-paste']};
  const result={textCopied:true,fileCount:2,files:['效果确认.png',p.pltFilename],stagedPasteStatus:'ready'};
  const f=fixture({health:windows,copy:result});
  assert.deepEqual(await f.context.copyOrderFiles(p),result);
  assert.deepEqual(f.calls[1].body,{...p,stagePaste:true});
  assert.equal(p.stagePaste,undefined);
  const missing=fixture({health:windows,copy:{...result,stagedPasteStatus:undefined}});
  await assert.rejects(missing.context.copyOrderFiles(p),/复制不完整/);
});

test('copy rejects incomplete text, old three-file results, wrong LOGO filenames, or missing PNG attachments',async()=>{
  const p=packet();
  const patches=[
    {fileCount:3,textCopied:true,files:['订单信息.txt','效果确认.png','生产轮廓.plt']},
    {fileCount:2,textCopied:false,files:['效果确认.png',p.pltFilename]},
    {fileCount:2,textCopied:undefined,files:['效果确认.png',p.pltFilename]},
    {fileCount:2,textCopied:true,files:['效果确认.png','生产轮廓.plt']},
    {fileCount:2,textCopied:true,files:['订单信息.txt',p.pltFilename]},
    {fileCount:2,textCopied:true,files:['另一个效果.png',p.pltFilename]},
    {fileCount:2,textCopied:true,files:['效果确认.png','效果确认.png']},
    {fileCount:2,textCopied:true,files:['效果确认.png',p.pltFilename,'订单信息.txt']},
    {richTextCopied:false},{richTextCopied:undefined},
    {fileCount:2,textCopied:true,files:undefined},
  ];
  for(const patch of patches){const f=fixture({copy:{...copied(p),...patch}});await assert.rejects(f.context.copyOrderFiles(p),/复制不完整/);}
  const malformed=fixture({copy:null});await assert.rejects(malformed.context.copyOrderFiles(p),/复制不完整/);
});

test('empty editable fields permit two attachments without falsely requiring or reporting copied text',async()=>{
  const p={...packet(),orderText:''},f=fixture();const result=await f.context.copyOrderFiles(p);
  assert.equal(result.textCopied,false);assert.equal(result.richTextCopied,false);assert.equal(result.fileCount,2);
  const wrong=fixture({copy:{...copied(p),textCopied:true}});await assert.rejects(wrong.context.copyOrderFiles(p),/复制不完整/);
  for(const richTextCopied of [true,undefined]){const wrongRich=fixture({copy:{...copied(p),richTextCopied}});await assert.rejects(wrongRich.context.copyOrderFiles(p),/复制不完整/);}
});

test('helper-reported clipboard errors propagate instead of returning an apparent copy result',async()=>{
  const f=fixture({copy:{error:'剪贴板写入失败'}});await assert.rejects(f.context.copyOrderFiles(packet()),/剪贴板写入失败/);
  assert.equal(f.calls.filter(call=>call.path==='/v1/copy').length,1);
});

test('clipboard copying works without WeCom, accessibility, event-posting permissions or browser automation IDs',async()=>{
  for(const health of [
    {version:'1.5.3',capabilities},
    {version:'1.5.3',capabilities,accessibilityTrusted:false,eventPostingTrusted:false},
    {version:'1.5.3',capabilities,accessibilityTrusted:undefined,eventPostingTrusted:undefined},
  ]){
    const f=fixture({health});const result=await f.context.copyOrderFiles(packet());
    assert.deepEqual(result,copied(packet()));assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/copy']);
    assert.equal(Object.hasOwn(f.calls[1].body,'requestId'),false);assert.equal(typeof f.context.fillWecomDraft,'undefined');
  }
});

test('a clipboard failure does not activate an app, fill a draft, or attempt another helper action',async()=>{
  for(const error of ['剪贴板写入失败','文件保存失败']){
    const f=fixture({health:{version:'1.5.3',capabilities},copy:{error}});
    await assert.rejects(f.context.copyOrderFiles(packet()),new RegExp(error));
    assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/copy']);
  }
  assert.doesNotMatch(source,/fillWecomDraft|forWecom|wecom-draft-fill|accessibilityTrusted|eventPostingTrusted|\/v1\/fill-wecom/);
});

const productCapabilities=[...capabilities,'product-image-search'];
const picture='data:image/png;base64,aW1hZ2U=';
const references=()=>[{id:'bowl-front:sha-a',image:picture},{id:'spoon-front:sha-b',image:'data:image/jpeg;base64,cGhvdG8='}];
const plain=value=>JSON.parse(JSON.stringify(value));

test('product search requires its advertised capability and returns health session without changing protocol',async()=>{
  const legacy=fixture({health:{version:'1.1.0',capabilities:[...capabilities,'screenshot-ocr']}});
  await assert.rejects(legacy.context.connectOrderHelper({forProductSearch:true}),/1\.2\.0.*退出旧助手.*下载并打开新版/);
  assert.deepEqual(legacy.calls.map(call=>call.path),['/v1/health']);
  const modern=fixture({health:{version:'1.2.0',capabilities:productCapabilities,session:'catalog-session'}});
  const health=await modern.context.connectOrderHelper({forProductSearch:true});
  assert.equal(health.protocol,1);assert.equal(health.session,'catalog-session');
  const noFeature=fixture({health:{version:'1.2.0',capabilities}});
  await assert.rejects(noFeature.context.indexProductImages(references()),/产品图片识别.*1\.2\.0/);
  assert.deepEqual(noFeature.calls.map(call=>call.path),['/v1/health']);
});

test('an unavailable product feature leaves existing screenshot OCR and clipboard workflows usable',async()=>{
  const f=fixture();await f.context.connectOrderHelper({forCopy:true});
  await assert.rejects(f.context.connectOrderHelper({forProductSearch:true}),/1\.2\.0/);
  await f.context.copyOrderFiles(packet());
  assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/health','/v1/copy'],'feature gating must not clear a usable existing session');
  const result=await f.context.recognizeOrderScreenshot(picture);assert.match(result.text,/6931234567890123456/);
  assert.deepEqual(f.calls.slice(-2).map(call=>call.path),['/v1/health','/v1/recognize']);
  const searchOnly=fixture({health:{version:'1.2.0',capabilities:['product-image-search']}});
  await searchOnly.context.matchProductImage(picture,['bowl']);
  await assert.rejects(searchOnly.context.copyOrderFiles(packet()),/1\.5\.3/);
});

test('product APIs send the exact authenticated local payload and allow 90 seconds for native image work',async()=>{
  const timers=[],f=fixture({health:{version:'1.2.0',capabilities:productCapabilities},timers}),refs=references();
  refs[0].privateNote='must not enter the helper API';
  const indexed=await f.context.indexProductImages(refs);
  assert.deepEqual(plain(indexed),{indexed:refs.map(item=>item.id)});
  const ids=refs.map(item=>item.id),matches=await f.context.matchProductImage(picture,ids);
  assert.deepEqual(plain(matches),{matches:[{id:ids[0],distance:0},{id:ids[1],distance:.1}],missing:[]});
  assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/products/index','/v1/products/match']);
  assert.deepEqual(f.calls[1].body,{references:refs.map(({id,image})=>({id,image}))});assert.deepEqual(f.calls[2].body,{image:picture,referenceIds:ids});
  for(const call of f.calls.slice(1)){
    assert.equal(call.method,'POST');assert.equal(call.credentials,'omit');assert.equal(call.cache,'no-store');
    assert.equal(call.headers['X-Logo-Studio-Session'],'fixture-session');assert.equal(call.headers['Content-Type'],'application/json');
    assert.equal(call.signal.aborted,false);
  }
  assert.deepEqual(timers,[3500,90000,90000]);
});

test('product requests validate image data, unique IDs and native batch limits before contacting the helper',async()=>{
  const f=fixture();
  const invalidReferences=[null,{},[],new Array(13).fill(null).map((_,i)=>({id:`id-${i}`,image:picture})),[{id:'a',image:picture},{id:'a',image:picture}],
    [{id:'',image:picture}],[{id:'  ',image:picture}],[{id:12,image:picture}],[{id:'a',image:'https://example.com/a.png'}],[{id:'a',image:'data:image/png;base64,'}],[null]];
  for(const refs of invalidReferences)await assert.rejects(f.context.indexProductImages(refs),/产品参考/);
  for(const ids of [null,{},[],Array.from({length:10001},(_,i)=>`id-${i}`),['a','a'],[''],['  '],[null],[5]])
    await assert.rejects(f.context.matchProductImage(picture,ids),/待匹配参考图/);
  for(const value of ['',null,'https://example.com/image.png','data:text/plain;base64,aW1hZ2U=','data:image/png;base64,??'])
    await assert.rejects(f.context.matchProductImage(value,['a']),/待识别产品/);
  assert.equal(f.calls.length,0);
  const modern=fixture({health:{capabilities:productCapabilities}});
  await modern.context.indexProductImages(Array.from({length:12},(_,i)=>({id:`id-${i}`,image:picture})));
  await modern.context.matchProductImage(picture,Array.from({length:2000},(_,i)=>`id-${i}`));
  assert.equal(modern.calls[1].body.references.length,12);assert.equal(modern.calls[2].body.referenceIds.length,2000);
});

test('cache capability is required only for persistent availability and large product requests',async()=>{
  const legacy=fixture({health:{version:'1.2.0',capabilities:productCapabilities}});
  await legacy.context.matchProductImage(picture,['small']);
  await assert.rejects(legacy.context.availableProductImages(['small']),/1\.3\.0/);
  await assert.rejects(legacy.context.matchProductImage(picture,Array.from({length:2001},(_,i)=>`large-${i}`)),/1\.3\.0/);
  assert.equal(legacy.calls.filter(call=>call.path==='/v1/products/match').length,1);
  assert.equal(legacy.calls.filter(call=>call.path==='/v1/products/available').length,0);
  await legacy.context.copyOrderFiles(packet());
  await legacy.context.recognizeOrderScreenshot(picture);
  const modern=fixture({health:{version:'1.3.0',capabilities:[...productCapabilities,'product-image-cache']}});
  const ids=Array.from({length:10000},(_,i)=>`ref-${i}`);
  const available=await modern.context.availableProductImages(ids);
  assert.equal(available.missing.length,10000);assert.equal(available.indexed.length,0);
  await modern.context.matchProductImage(picture,ids);
  assert.deepEqual(modern.calls[1].body,{referenceIds:ids});
  assert.equal(modern.calls[2].body.referenceIds.length,10000);
  assert.equal(modern.calls[1].headers['X-Logo-Studio-Session'],'fixture-session');
});

test('available IDs must partition the exact requested set, without overlap, duplicates or omissions',async()=>{
  const invalid=[null,{}, {indexed:[],missing:null},{indexed:null,missing:[]},
    {indexed:['a'],missing:[]},{indexed:['a','a'],missing:['b']},
    {indexed:['a'],missing:['a','b']},{indexed:['a'],missing:['b','b']},
    {indexed:['a'],missing:['outside']},{indexed:[null],missing:['b']},
  ];
  for(const available of invalid){
    const f=fixture({health:{capabilities:[...productCapabilities,'product-image-cache']},available,
      fetchHook:async path=>path==='/v1/products/available'?{ok:true,json:async()=>available}:undefined});
    await assert.rejects(f.context.availableProductImages(['a','b']),/产品缓存状态/);
  }
  const f=fixture({health:{capabilities:[...productCapabilities,'product-image-cache']},available:{indexed:['b'],missing:['a'],extra:'discard'}});
  assert.deepEqual(plain(await f.context.availableProductImages(['a','b'])),{indexed:['b'],missing:['a']});
  for(const ids of [[],['a','a'],Array.from({length:10001},(_,i)=>`id-${i}`)])
    await assert.rejects(f.context.availableProductImages(ids),/产品缓存参考图/);
});

test('availability preserves cancellation and suppresses late cache responses',async()=>{
  const controller=new AbortController(),f=fixture({health:{capabilities:[...productCapabilities,'product-image-cache']},
    fetchHook:async path=>path==='/v1/products/available'?{ok:true,json:async()=>{controller.abort();return{indexed:['a'],missing:[]};}}:undefined});
  await assert.rejects(f.context.availableProductImages(['a'],{signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(f.calls.at(-1).signal.aborted,true);
  const before=f.calls.length;
  await assert.rejects(f.context.availableProductImages(['a'],{signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(f.calls.length,before);
});

test('index acknowledgements reject duplicates, missing IDs and IDs outside the explicit request',async()=>{
  for(const value of [null,{}, {indexed:null},{indexed:[]},{indexed:['bowl-front:sha-a']},
    {indexed:['bowl-front:sha-a','bowl-front:sha-a']},{indexed:['bowl-front:sha-a','unexpected']},
    {indexed:['bowl-front:sha-a','spoon-front:sha-b','extra']}]){
    const f=fixture({health:{capabilities:productCapabilities},fetchHook:async path=>path==='/v1/products/index'?{ok:true,json:async()=>value}:undefined});
    await assert.rejects(f.context.indexProductImages(references()),/产品参考图索引不完整/);
  }
});

test('match results reject unknown IDs, duplicates, overlap and invalid distances while allowing ranked subsets',async()=>{
  const invalid=[null,{}, {matches:[],missing:null},{matches:null,missing:[]},
    {matches:[null],missing:[]},{matches:[{id:'unknown',distance:0}],missing:[]},
    {matches:[{id:'a',distance:0},{id:'a',distance:.1}],missing:[]},
    ...[-1,NaN,Infinity,'0',null,undefined].map(distance=>({matches:[{id:'a',distance}],missing:[]})),
    {matches:[],missing:['a','a']},{matches:[],missing:['unknown']},{matches:[{id:'a',distance:0}],missing:['a']},
  ];
  for(const value of invalid){
    const f=fixture({health:{capabilities:productCapabilities},fetchHook:async path=>path==='/v1/products/match'?{ok:true,json:async()=>value}:undefined});
    await assert.rejects(f.context.matchProductImage(picture,['a','b','c']),/产品识别结果无效/);
  }
  const f=fixture({health:{capabilities:productCapabilities},match:{matches:[{id:'b',distance:.15,extra:true}],missing:['c'],private:'omit'}});
  assert.deepEqual(plain(await f.context.matchProductImage(picture,['a','b','c'])),{matches:[{id:'b',distance:.15}],missing:['c']});
});

test('pre-aborted product work sends no health or image requests, even with an existing session',async()=>{
  for(const connected of [false,true]){
    const f=fixture({health:{capabilities:productCapabilities}}),controller=new AbortController();
    if(connected)await f.context.connectOrderHelper({forProductSearch:true});
    const before=f.calls.length;controller.abort();
    await assert.rejects(f.context.indexProductImages(references(),{signal:controller.signal}),e=>e.name==='AbortError');
    await assert.rejects(f.context.matchProductImage(picture,['a'],{signal:controller.signal}),e=>e.name==='AbortError');
    await assert.rejects(f.context.connectOrderHelper({forProductSearch:true,signal:controller.signal}),e=>e.name==='AbortError');
    assert.equal(f.calls.length,before);
  }
});

test('aborted health, index and match operations suppress late responses even when transport ignores the signal',async()=>{
  for(const path of ['/v1/health','/v1/products/index','/v1/products/match']){
    const controller=new AbortController(),f=fixture({health:{capabilities:productCapabilities},fetchHook:async called=>{
      if(called!==path)return;
      return {ok:true,json:async()=>{
        controller.abort();
        return path==='/v1/health'?{name:'logo-studio-order-helper',protocol:1,session:'late',capabilities:productCapabilities}:path==='/v1/products/index'?{indexed:references().map(item=>item.id)}:{matches:[{id:'a',distance:0}],missing:[]};
      }};
    }});
    if(path==='/v1/products/match')await assert.rejects(f.context.matchProductImage(picture,['a'],{signal:controller.signal}),e=>e.name==='AbortError');
    else await assert.rejects(f.context.indexProductImages(references(),{signal:controller.signal}),e=>e.name==='AbortError');
    const last=f.calls.at(-1);assert.equal(last.path,path);assert.equal(last.signal.aborted,true);
    assert.equal(f.calls.length,path==='/v1/health'?1:2);
  }
});

test('product API failures propagate and transport cancellation remains identifiable',async()=>{
  const failure=fixture({health:{capabilities:productCapabilities},index:{error:'参考图片无法解码'}});
  await assert.rejects(failure.context.indexProductImages(references()),/参考图片无法解码/);
  const offline=fixture({fetchHook:async()=>{throw new TypeError('Failed to fetch');}});
  await assert.rejects(offline.context.matchProductImage(picture,['a']),/请先打开/);
  const aborted=fixture({health:{capabilities:productCapabilities},fetchHook:async path=>{
    if(path==='/v1/products/match'){const error=new Error('transport aborted');error.name='AbortError';throw error;}
  }});
  await assert.rejects(aborted.context.matchProductImage(picture,['a']),e=>e.name==='AbortError');
});

test('SKU OCR reuses the authenticated product session and suppresses aborted or invalid results',async()=>{
  const f=fixture({health:{capabilities:productCapabilities},recognition:{text:'7英寸红白'}});
  await f.context.connectOrderHelper({forProductSearch:true});
  assert.deepEqual(plain(await f.context.recognizeProductScreenshot(picture)),{text:'7英寸红白'});
  assert.deepEqual(f.calls.map(c=>c.path),['/v1/health','/v1/recognize']);
  assert.equal(f.calls.at(-1).headers['X-Logo-Studio-Session'],'fixture-session');
  const controller=new AbortController();controller.abort();const before=f.calls.length;
  await assert.rejects(f.context.recognizeProductScreenshot(picture,{signal:controller.signal}),e=>e.name==='AbortError');
  assert.equal(f.calls.length,before);
  f.current.recognition={text:null};await assert.rejects(f.context.recognizeProductScreenshot(picture),/返回格式无效/);
  const lateController=new AbortController(),late=fixture({health:{capabilities:productCapabilities},fetchHook:async path=>{
    if(path==='/v1/recognize')return{ok:true,json:async()=>{lateController.abort();return{text:'late'};}};
  }});
  await assert.rejects(late.context.recognizeProductScreenshot(picture,{signal:lateController.signal}),e=>e.name==='AbortError');
});


test('learned foreground localization preserves coordinates and requires the advertised capability',async()=>{
  const subject={x:.28,y:.27,width:.46,height:.62};
  const f=fixture({health:{capabilities:['product-image-search','product-image-subject']},fetchHook:async path=>path==='/v1/products/subject'?{ok:true,json:async()=>({subject,method:'vision-foreground-v1'})}:null});
  const result=await f.context.locateProductSubject('data:image/jpeg;base64,Y3Vw');
  assert.deepEqual(JSON.parse(JSON.stringify(result.subject)),subject);
  assert.deepEqual(f.calls.map(x=>x.path),['/v1/health','/v1/products/subject']);
  assert.equal(f.calls[1].headers['X-Logo-Studio-Session'],'fixture-session');
  const old=fixture({health:{capabilities:['product-image-search']}});
  await assert.rejects(old.context.locateProductSubject('data:image/jpeg;base64,Y3Vw'),/1\.4\.0/);
  assert.equal(old.calls.some(x=>x.path==='/v1/products/subject'),false);
});

test('foreground localization rejects out-of-image regions and aborts late responses',async()=>{
  for(const subject of [{x:-.1,y:0,width:1,height:1},{x:.8,y:0,width:.5,height:1},{x:0,y:0,width:0,height:1}]){
    const f=fixture({health:{capabilities:['product-image-search','product-image-subject']},fetchHook:async path=>path==='/v1/products/subject'?{ok:true,json:async()=>({subject,method:'vision-foreground-v1'})}:null});
    await assert.rejects(f.context.locateProductSubject('data:image/jpeg;base64,Y3Vw'),/范围无效/);
  }
  const controller=new AbortController();controller.abort();const f=fixture();
  await assert.rejects(f.context.locateProductSubject('data:image/jpeg;base64,Y3Vw',{signal:controller.signal}),{name:'AbortError'});assert.equal(f.calls.length,0);
});

test('macOS 1.5.4 requests a staged paste and still verifies its normal clipboard',async()=>{
  const p=packet(),health={platform:'macOS',version:'1.5.4',capabilities:[...capabilities,'user-staged-paste']};
  for(const stagedPasteStatus of ['ready','permission-required','unavailable']){
    const result={...copied(p),stagedPasteStatus},f=fixture({health,copy:result});
    assert.deepEqual(await f.context.copyOrderFiles(p),result);
    assert.deepEqual(f.calls[1].body,{...p,stagePaste:true});
  }
  const bad=fixture({health,copy:{...copied(p),stagedPasteStatus:'ready',richTextCopied:false}});
  await assert.rejects(bad.context.copyOrderFiles(p),/复制不完整/);
  const old=fixture({health:{platform:'macOS'}});
  await old.context.copyOrderFiles(p);
  assert.deepEqual(old.calls[1].body,p);
});

test('local Vision enhancement only uses a Mac helper session already connected by the page',async()=>{
  const mac=fixture({health:{platform:'macOS'},recognition:{text:'郑远元\nZHENGYUANYUAN'}});
  assert.equal(await mac.context.recognizeConnectedMacLogo(picture),'');
  assert.equal(mac.calls.length,0);
  await mac.context.connectOrderHelper();
  assert.equal(await mac.context.recognizeConnectedMacLogo(picture),'郑远元\nZHENGYUANYUAN');
  assert.equal(mac.calls.at(-1).path,'/v1/recognize');
  assert.equal(mac.calls.at(-1).body.image,picture);
  const windows=fixture({health:{platform:'Windows'}});
  await windows.context.connectOrderHelper();
  assert.equal(await windows.context.recognizeConnectedMacLogo(picture),'');
  assert.equal(windows.calls.length,1);
});
