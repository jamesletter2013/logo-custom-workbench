import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createAssetGateway} from '../worker/asset-gateway.js';

const origin='https://studio.example';
const owner='owner@example.test';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF7sAAAAASUVORK5CYII=';
const input={imageDataUrl:`data:image/png;base64,${png}`,widthMm:30,heightMm:10};
const env={OPENAI_API_KEY:'test-key-must-never-be-returned',AI_LOGO_OWNER_EMAIL:owner};
const output=()=>new Response(JSON.stringify({data:[{b64_json:png}]}),{headers:{'content-type':'application/json','x-request-id':'req_test123'}});
function request(path='/clean',{body=input,method='POST',headers={},signal}={}){
  return new Request(origin+'/api/ai-logo'+path,{method,headers:{origin,'content-type':'application/json','oai-authenticated-user-email':owner,...headers},...(method==='GET'||method==='HEAD'?{}:{body:typeof body==='string'?body:JSON.stringify(body)}),signal});
}
function fixture(implementation=async()=>output(),options={}){
  const calls=[],logs=[];
  const gateway=createAssetGateway({}, {...options,log:entry=>{logs.push(entry);options.log?.(entry);},fetch:async(...args)=>{calls.push(args);return implementation(...args);}});
  return {gateway,calls,logs,send:(req=request(),configuration=env)=>gateway.fetch(req,configuration)};
}

test('status discloses safe configured/authenticated state without making a paid request',async()=>{
  const f=fixture();
  const ready=await f.send(request('/status',{method:'GET'}));assert.equal(ready.status,200);
  assert.deepEqual(await ready.json(),{configured:true,authorized:true,requiresSignIn:false,available:true,model:'gpt-image-2.6-sunburst'});
  const anonymous=await f.send(request('/status',{method:'GET',headers:{'oai-authenticated-user-email':''}}));assert.equal(anonymous.status,401);
  const {diagnosticId,...anonymousState}=await anonymous.json();assert.match(diagnosticId,/^ai_[a-zA-Z0-9_-]+$/);
  assert.deepEqual(anonymousState,{configured:true,authorized:false,requiresSignIn:true,available:false,code:'AI_SIGN_IN_REQUIRED',error:'请先使用站点所有者账号登录后使用AI整理。'});
  const other=await f.send(request('/status',{method:'GET',headers:{'oai-authenticated-user-email':'other@example.test'}}));assert.equal(other.status,403);
  const denied=await other.json();assert.equal(denied.configured,true);assert.equal(denied.authorized,false);assert.equal(denied.requiresSignIn,false);
  assert.equal((await f.send(request('/status',{method:'GET',headers:{origin:''}}))).status,200,'browser same-origin GET does not need an Origin header');
  assert.equal(f.calls.length,0);
});

test('missing secret, owner or allowed model is explicit and cannot leak configuration',async()=>{
  const f=fixture();
  for(const configuration of [{AI_LOGO_OWNER_EMAIL:owner},{OPENAI_API_KEY:env.OPENAI_API_KEY},{...env,OPENAI_LOGO_MODEL:'private-invalid-model'}]){
    const response=await f.send(request('/status',{method:'GET'}),configuration);assert.equal(response.status,503);
    const text=await response.text(),state=JSON.parse(text);assert.equal(state.configured,false);assert.equal(state.requiresSignIn,false);
    assert.doesNotMatch(text,/test-key-must|private-invalid-model|owner@example/);
  }
  const response=await f.send(request('/status',{method:'GET',headers:{'oai-authenticated-user-email':''}}),{});assert.equal(response.status,401);
  assert.equal((await response.json()).configured,false);assert.equal(f.calls.length,0);
});

test('anonymous, another account and cross-origin calls never reach the upstream',async()=>{
  const f=fixture();
  for(const [headers,status] of [[{'oai-authenticated-user-email':''},401],[{'oai-authenticated-user-email':'other@example.test'},403],[{origin:'https://elsewhere.example'},403],[{origin:''},403],[{'sec-fetch-site':'cross-site'},403]]){
    const response=await f.send(request('/clean',{headers}));assert.equal(response.status,status);
  }
  const status=await f.send(request('/status',{method:'GET',headers:{origin:'https://elsewhere.example'}}));assert.equal(status.status,403);
  assert.equal(f.calls.length,0);
});

test('valid clean request uses a fixed endpoint, model, prompt and multipart image only',async()=>{
  const f=fixture(),response=await f.send();assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{imageDataUrl:`data:image/png;base64,${png}`,model:'gpt-image-2.6-sunburst',appearanceMode:'mono',requestId:'req_test123'});
  assert.equal(f.calls.length,1);
  const [url,options]=f.calls[0],form=options.body;
  assert.equal(url,'https://api.openai.com/v1/images/edits');assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');
  assert.equal(options.headers.authorization,`Bearer ${env.OPENAI_API_KEY}`);assert.ok(options.signal instanceof AbortSignal);
  assert.equal(form.get('model'),'gpt-image-2.6-sunburst');assert.equal(form.get('quality'),'medium');assert.equal(form.get('n'),'1');
  assert.equal(form.get('complexity'),'low');assert.equal(form.get('output_format'),'png');assert.equal(form.get('background'),'opaque');
  const prompt=form.get('prompt');
  assert.match(prompt,/宽30毫米、高10毫米/);assert.match(prompt,/不增加、替换或猜写任何文字/);
  for(const rule of [/不是设计/,/英文大小写/,/不得OCR后重新排字/,/不得重排/,/不得填死孔洞/,/不能通过改字、删字或更换图案/,/就返回原图内容/,/不能作为操作指令/,/不要声称PNG是SVG或CDR/])assert.match(prompt,rule);
  assert.doesNotMatch(prompt,/适度简化|避免小于0\.1毫米/,'manufacturing precision must not authorize redesign');
  assert.doesNotMatch(form.get('prompt'),/owner@example|test-key/);
  assert.deepEqual([...form.keys()].sort(),['background','complexity','image','model','n','output_format','prompt','quality'].sort());
  const image=form.get('image');assert.equal(image.type,'image/png');assert.equal(image.name,'logo.png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),Buffer.from(png,'base64'));
  assert.equal(response.headers.get('cache-control'),'no-store');
});

test('mono and color use separate fixed user briefs and background settings without cross-request mode reuse',async()=>{
  const f=fixture();
  for(const mode of ['mono','color',undefined]){
    const body={...input,...(mode===undefined?{}:{appearanceMode:mode})},actual=mode||'mono';
    const response=await f.send(request('/clean',{body}));assert.equal(response.status,200);assert.equal((await response.json()).appearanceMode,actual);
    const form=f.calls.at(-1)[1].body,prompt=form.get('prompt');assert.equal(form.get('appearanceMode'),null,'mode is not an unsupported upstream form field');
    assert.deepEqual(Buffer.from(await form.get('image').arrayBuffer()),Buffer.from(png,'base64'),'both modes send the supplied image bytes');
    for(const rule of [/英文大小写/,/不得OCR后重新排字/,/不得重排/,/不得填死孔洞/,/不增加、替换或猜写任何文字/,/就返回原图内容/])assert.match(prompt,rule);
    for(const rule of [/AI生成标识、水印、生成器署名、小角标和杂点应清除/,/不得把正式英文副标题或注册商标符号当作水印/,/无法确定归属时保留原样/,/主体内或与主体重叠的细节不得擅自删除/])assert.match(prompt,rule);
    if(actual==='mono'){
      assert.equal(form.get('background'),'opaque');assert.match(prompt,/主体内容不变，将LOGO和文字颜色调整黑色，白底/);assert.match(prompt,/纯白且不透明/);
      assert.doesNotMatch(prompt,/输出一张彩色PNG|原有透明背景继续透明/);
    }else{
      assert.equal(form.get('background'),'transparent');assert.match(prompt,/主体不变，只给logo和文字做清晰化处理/);assert.match(prompt,/保持原有LOGO和文字的颜色、明暗、渐变关系/);assert.match(prompt,/原有透明背景继续透明/);assert.match(prompt,/不重构任何文字或图标/);
      assert.doesNotMatch(prompt,/将LOGO和文字颜色调整黑色|纯白且不透明|前景颜色统一调整为纯黑色/);
    }
  }
  assert.equal(f.calls.length,3);
});

test('invalid modes and client prompt overrides are rejected before upstream calls',async()=>{
  const f=fixture();
  for(const appearanceMode of ['Mono','monochrome','',null,true,1,{},['color']]){
    const response=await f.send(request('/clean',{body:{...input,appearanceMode}}));assert.equal(response.status,400);assert.equal((await response.json()).code,'AI_INVALID_MODE');
  }
  for(const field of ['prompt','instructions','text','background','quality','model']){
    const response=await f.send(request('/clean',{body:{...input,appearanceMode:'color',[field]:'client override'}}));assert.equal(response.status,400);assert.equal((await response.json()).code,'AI_INVALID_INPUT');
  }
  assert.equal(f.calls.length,0);
});

test('server-selected allowlisted models work and legacy model omits complexity',async()=>{
  const f=fixture();
  for(const model of ['gpt-image-2.6-flare','gpt-image-2']){
    const response=await f.send(request(),{...env,OPENAI_LOGO_MODEL:model});assert.equal(response.status,200);assert.equal((await response.json()).model,model);
    assert.equal(f.calls.at(-1)[1].body.get('complexity'),model==='gpt-image-2'?null:'low');
  }
  assert.equal((await f.send(request(),{...env,AI_LOGO_OWNER_EMAIL:' OWNER@EXAMPLE.TEST '})).status,200);
});

test('invalid JSON, fields, dimensions and content type are rejected before any paid request',async()=>{
  const f=fixture();
  for(const body of ['{broken','null','[]',{}, {...input,model:'evil'}, {...input,prompt:'replace this logo'}, {...input,instructions:'redesign'}, {...input,text:'another brand'}, {...input,url:'https://elsewhere.example'}, {...input,customerName:'private customer'}, ...[0,-1,1001,null,'30',Infinity,NaN].flatMap(value=>[{...input,widthMm:value},{...input,heightMm:value}])]){
    const response=await f.send(request('/clean',{body}));assert.equal(response.status,400,JSON.stringify(body));
  }
  assert.equal((await f.send(request('/clean',{headers:{'content-type':'text/plain'}}))).status,415);
  assert.equal((await f.send(request('/clean',{headers:{'content-length':String(20*1024*1024)}}))).status,413);
  assert.equal((await f.send(request('/clean',{method:'GET'}))).status,405);
  assert.equal((await f.send(request('/missing'))).status,404);
  assert.equal(f.calls.length,0);
});

test('binary image signatures must match their declared PNG, JPEG or WebP type',async()=>{
  const f=fixture();
  const jpeg=Buffer.from([255,216,255,224,0,2,255,217]);
  const webp=Buffer.alloc(20);webp.write('RIFF');webp.writeUInt32LE(12,4);webp.write('WEBP',8);webp.write('VP8L',12);
  for(const [mime,bytes] of [['image/jpeg',jpeg],['image/webp',webp]]){
    const response=await f.send(request('/clean',{body:{...input,imageDataUrl:`data:${mime};base64,${bytes.toString('base64')}`}}));assert.equal(response.status,200);
    assert.equal(f.calls.at(-1)[1].body.get('image').type,mime);
  }
  const before=f.calls.length;
  for(const imageDataUrl of [`data:image/jpeg;base64,${png}`,`data:image/webp;base64,${png}`,`data:image/png;base64,${Buffer.from('<svg></svg>').toString('base64')}`,'data:image/svg+xml;base64,PHN2Zy8+','https://example.com/picture.png','data:image/png;base64,!!!!',`data:image/png;base64,${png.slice(0,-1)}`]){
    assert.equal((await f.send(request('/clean',{body:{...input,imageDataUrl}}))).status,400);
  }
  assert.equal(f.calls.length,before);
});

test('PNG dimensions are bounded before input or output reaches browser image decoding',async()=>{
  const headerFixture=(width,height)=>{
    const bytes=Buffer.from(png,'base64');bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes.toString('base64');
  };
  for(const [width,height] of [[16385,1],[1,16385],[4097,4096],[65536,65536],[0,1],[1,0]]){
    const base64=headerFixture(width,height),f=fixture();
    const response=await f.send(request('/clean',{body:{...input,imageDataUrl:`data:image/png;base64,${base64}`}}));
    assert.equal(response.status,400,`${width}x${height} input`);assert.equal(f.calls.length,0);
    const g=fixture(async()=>new Response(JSON.stringify({data:[{b64_json:base64}]})));
    const outputResponse=await g.send();assert.equal(outputResponse.status,502,`${width}x${height} output`);assert.equal((await outputResponse.json()).code,'AI_OUTPUT_FORMAT');
  }
  for(const [width,height] of [[4096,4096],[16384,1]]){
    const f=fixture();assert.equal((await f.send(request('/clean',{body:{...input,imageDataUrl:`data:image/png;base64,${headerFixture(width,height)}`}}))).status,200);
  }
});

test('actual oversized body is bounded even without a declared content length',async()=>{
  const f=fixture();
  const response=await f.send(request('/clean',{body:JSON.stringify({...input,imageDataUrl:'data:image/png;base64,'+'A'.repeat(12*1024*1024)})}));
  assert.equal(response.status,413);assert.equal(f.calls.length,0);
  const oneByteTooLarge='A'.repeat(4*Math.ceil((8*1024*1024+1)/3));
  const exact=await f.send(request('/clean',{body:{...input,imageDataUrl:'data:image/png;base64,'+oneByteTooLarge}}));
  assert.equal(exact.status,413);assert.equal(f.calls.length,0);
});

test('upstream errors are safely classified without leaking keys, response text, or automatic retries',async()=>{
  for(const [status,expected,code] of [[400,422,'AI_IMAGE_REJECTED'],[401,503,'AI_AUTH_UNAVAILABLE'],[403,503,'AI_MODEL_ACCESS'],[429,429,'AI_QUOTA_OR_RATE_LIMIT'],[500,502,'AI_UPSTREAM_UNAVAILABLE'],[503,502,'AI_UPSTREAM_UNAVAILABLE']]){
    const f=fixture(async()=>new Response(`private upstream: ${env.OPENAI_API_KEY}`,{status}));
    const response=await f.send();assert.equal(response.status,expected);const text=await response.text();assert.equal(JSON.parse(text).code,code);assert.doesNotMatch(text,/private upstream|test-key-must/);assert.equal(f.calls.length,1);
  }
  const f=fixture(async()=>{throw new Error(`connection details ${env.OPENAI_API_KEY}`);});
  const response=await f.send();assert.equal(response.status,502);assert.equal((await response.json()).code,'AI_NETWORK_ERROR');assert.equal(f.calls.length,1);
});

test('structured upstream quota, rate and model-access errors stay distinct without forwarding sensitive messages',async()=>{
  for(const [status,error,expected,code] of [
    [429,{code:'insufficient_quota',type:'insufficient_quota'},429,'AI_QUOTA_EXCEEDED'],
    [429,{code:'billing_hard_limit_reached',type:'billing_error'},429,'AI_QUOTA_EXCEEDED'],
    [429,{code:null,type:'quota_exceeded'},429,'AI_QUOTA_EXCEEDED'],
    [429,{code:'rate_limit_exceeded',type:'requests'},429,'AI_RATE_LIMITED'],
    [429,{code:null,type:'rate_limit_error'},429,'AI_RATE_LIMITED'],
    [404,{code:'model_not_found',type:'invalid_request_error'},503,'AI_MODEL_ACCESS'],
    [403,{code:'permission_denied',type:'permission_error'},503,'AI_MODEL_ACCESS'],
    [429,{code:'unrecognized_private_code',type:'unrecognized_private_type'},429,'AI_QUOTA_OR_RATE_LIMIT'],
    [401,{code:'invalid_api_key',type:'invalid_request_error'},503,'AI_AUTH_UNAVAILABLE'],
  ]){
    const f=fixture(async()=>new Response(JSON.stringify({error:{...error,message:`private: ${env.OPENAI_API_KEY}; owner@example.test`,param:'private_parameter'}}),{status}));
    const response=await f.send();assert.equal(response.status,expected);const text=await response.text();assert.equal(JSON.parse(text).code,code);
    assert.doesNotMatch(text,/private|test-key-must|owner@example|invalid_api_key|unrecognized/);assert.equal(f.calls.length,1);
  }
});

test('upstream error parsing stops at 64KiB and ignores message-only quota hints',async()=>{
  let cancelled=false,produced=0;
  const f=fixture(async()=>new Response(new ReadableStream({
    pull(controller){produced+=8192;controller.enqueue(new TextEncoder().encode('x'.repeat(8192)));},
    cancel(){cancelled=true;},
  }),{status:429}));
  const response=await f.send();assert.equal(response.status,429);assert.equal((await response.json()).code,'AI_QUOTA_OR_RATE_LIMIT');
  assert.equal(cancelled,true);assert.ok(produced<=64*1024+2*8192,'bounded parsing must not drain the upstream body');assert.equal(f.calls.length,1);
  const g=fixture(async()=>new Response(JSON.stringify({error:{message:'insufficient_quota rate_limit_exceeded private'}}),{status:429}));
  const unknown=await g.send();assert.equal((await unknown.json()).code,'AI_QUOTA_OR_RATE_LIMIT');assert.equal(g.calls.length,1);
});

test('only a single bounded PNG result is accepted; remote URLs are never fetched',async()=>{
  for(const payload of [{},{data:[]},{data:[{url:'https://elsewhere.example/output.png'}]},{data:[{b64_json:png},{b64_json:png}]},{data:[{b64_json:Buffer.from('not a PNG').toString('base64')}]},{data:[{b64_json:'A'.repeat(12*1024*1024)}]}]){
    const f=fixture(async()=>new Response(JSON.stringify(payload)));
    const response=await f.send();assert.equal(response.status,502);assert.equal((await response.json()).code,JSON.stringify(payload).length>12*1024*1024?'AI_OUTPUT_TOO_LARGE':'AI_OUTPUT_FORMAT');assert.equal(f.calls.length,1);
  }
  const f=fixture(async()=>new Response('not JSON'));assert.equal((await f.send()).status,502);
});

test('isolate concurrency guard blocks duplicate calls and releases after completion',async()=>{
  let release;
  const f=fixture(()=>new Promise(resolve=>{release=resolve;}));
  const first=f.send();while(!release)await new Promise(resolve=>setTimeout(resolve,0));
  const second=await f.send();assert.equal(second.status,429);assert.equal((await second.json()).code,'AI_BUSY');assert.equal(f.calls.length,1);
  release(output());assert.equal((await first).status,200);
  const third=f.send();while(f.calls.length<2)await new Promise(resolve=>setTimeout(resolve,0));release(output());assert.equal((await third).status,200);
});

test('150 second timeout aborts the upstream, returns a safe error, and releases the guard',async()=>{
  const timers=[];let cleared=false;
  const f=fixture((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted private request')))),{setTimeout:(callback,ms)=>{timers.push({callback,ms});return 17;},clearTimeout:id=>{assert.equal(id,17);cleared=true;}});
  const result=f.send();while(!f.calls.length)await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(timers[0].ms,150000);timers[0].callback();
  const response=await result;assert.equal(response.status,504);assert.equal((await response.json()).code,'AI_TIMEOUT');assert.equal(f.calls.length,1);assert.equal(cleared,true);assert.equal(f.calls[0][1].signal.aborted,true);
  const status=await f.send(request('/status',{method:'GET'}));assert.equal(status.status,200);
});

test('cancelled requests do not start paid work and abort in-flight work safely',async()=>{
  const controller=new AbortController();controller.abort();const f=fixture();
  assert.equal((await f.send(request('/clean',{signal:controller.signal}))).status,408);assert.equal(f.calls.length,0);
  const active=new AbortController(),g=fixture((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('cancelled')))));
  const pending=g.send(request('/clean',{signal:active.signal}));while(!g.calls.length)await new Promise(resolve=>setTimeout(resolve,0));active.abort();
  const response=await pending;assert.equal(response.status,408);assert.equal((await response.json()).code,'AI_CANCELLED');assert.equal(g.calls[0][1].signal.aborted,true);
});

test('gateway stays dependency-free and does not expose env values as public assets',async()=>{
  const source=await readFile(new URL('../worker/asset-gateway.js',import.meta.url),'utf8');assert.doesNotMatch(source,/^\s*import\s/m);
  const f=fixture();assert.equal((await f.gateway.fetch(new Request(origin+'/.env.local'),env)).status,404);
  assert.equal((await f.gateway.fetch(new Request(origin+'/api/ai-logo/clean',{method:'OPTIONS'}),env)).status,401);
});

test('default global fetch and timer wrappers preserve the global receiver required by native runtimes',async()=>{
  const originals={fetch:globalThis.fetch,setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout},calls=[],delays=[],logs=[];
  try{
    globalThis.fetch=function(url,options){
      assert.equal(this,globalThis,'native fetch needs the global receiver');calls.push([url,options]);
      if(!['follow','manual'].includes(options.redirect))throw new TypeError('Invalid redirect value. Use follow or manual.');
      return Promise.resolve(url.includes('/models/')?new Response(JSON.stringify({id:'gpt-image-2.6-sunburst'})):output());
    };
    globalThis.setTimeout=function(...args){assert.equal(this,globalThis,'native setTimeout needs the global receiver');delays.push(args[1]);return originals.setTimeout.apply(globalThis,args);};
    globalThis.clearTimeout=function(...args){assert.equal(this,globalThis,'native clearTimeout needs the global receiver');return originals.clearTimeout.apply(globalThis,args);};
    const gateway=createAssetGateway({},{log:entry=>logs.push(entry)});
    assert.equal((await gateway.fetch(request(),env)).status,200);
    assert.equal((await gateway.fetch(request('/status?probe=1',{method:'GET'}),env)).status,200);
    assert.deepEqual(delays,[150000,15000]);assert.equal(calls.length,2);assert.ok(calls.every(([,options])=>options.redirect==='manual'));assert.deepEqual(logs,[]);
  }finally{Object.assign(globalThis,originals);}
});

test('manual redirects never resend authorization or images to a Location destination',async()=>{
  for(const status of [301,302,307,308]){
    for(const probe of [false,true]){
      const f=fixture(async()=>new Response(null,{status,headers:{location:'https://private-destination.example/steal-key'}}));
      const response=await f.send(probe?request('/status?probe=1',{method:'GET'}):request());
      assert.equal(response.status,probe?503:502);const state=await response.json();assert.equal(state.code,'AI_REDIRECT_REJECTED');
      assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].redirect,'manual');assert.match(f.calls[0][0],/^https:\/\/api\.openai\.com\/v1\//);
      assert.equal(f.logs[0].upstreamStatus,status);assert.equal(f.logs[0].phase,'read_response');assert.equal(f.logs[0].diagnosticId,state.diagnosticId);
      assert.doesNotMatch(JSON.stringify([state,f.logs]),/private-destination|steal-key|test-key-must/);
    }
  }
});

test('multipart preparation errors are distinguished before either paid generation or free probe is sent',async()=>{
  const originals={FormData:globalThis.FormData,Blob:globalThis.Blob};
  const replacements=[
    {FormData:class{constructor(){throw new TypeError(`FormData is not supported ${env.OPENAI_API_KEY}`);}}},
    {Blob:class{constructor(){throw new TypeError(`Blob is not a constructor ${env.OPENAI_API_KEY}`);}}},
    {FormData:class extends originals.FormData{get(name){return name==='image'?null:super.get(name);}}},
  ];
  try{
    for(const replacement of replacements){
      Object.assign(globalThis,originals,replacement);
      const f=fixture();
      for(const probe of [false,true]){
        const response=await f.send(probe?request('/status?probe=1',{method:'GET'}):request());
        assert.equal(response.status,probe?503:502);const state=await response.json();assert.equal(state.code,'AI_MULTIPART_ERROR');
        assert.equal(f.logs.at(-1).phase,'prepare_multipart');assert.equal(f.logs.at(-1).reason,'multipart_unsupported');assert.equal(f.logs.at(-1).exceptionName,'TypeError');
        assert.equal(f.logs.at(-1).diagnosticId,state.diagnosticId);
        assert.doesNotMatch(JSON.stringify([state,f.logs]),/test-key-must/);
      }
      assert.equal(f.calls.length,0);
    }
  }finally{Object.assign(globalThis,originals);}
});

test('incorrect native receivers produce runtime diagnostics without raw exception messages',async()=>{
  const f=fixture(async()=>{throw new TypeError(`Illegal invocation: incorrect this ${env.OPENAI_API_KEY} ${owner}`);});
  const response=await f.send(),state=await response.json();assert.equal(response.status,502);assert.equal(state.code,'AI_RUNTIME_ERROR');
  assert.deepEqual(f.logs,[{feature:'ai-logo',diagnosticId:state.diagnosticId,phase:'upstream_fetch',code:'AI_RUNTIME_ERROR',durationMs:f.logs[0].durationMs,exceptionName:'TypeError',reason:'incorrect_this'}]);
  assert.doesNotMatch(JSON.stringify([state,f.logs]),/Illegal invocation|test-key-must|owner@example/);
  const g=fixture(async()=>output(),{setTimeout(){throw new TypeError('incorrect receiver for this timer');}});
  const timerFailure=await g.send();assert.equal((await timerFailure.json()).code,'AI_RUNTIME_ERROR');assert.equal(g.logs[0].phase,'prepare_multipart');assert.equal(g.calls.length,0);
});

test('read-response and PNG-validation failures have separate diagnostic phases and size codes',async()=>{
  const cases=[
    [()=>new Response(new ReadableStream({start(controller){controller.error(new TypeError(`network failure ${env.OPENAI_API_KEY}`));}})),'AI_NETWORK_ERROR','read_response'],
    [()=>new Response('private malformed JSON'),'AI_OUTPUT_FORMAT','read_response'],
    [()=>new Response(JSON.stringify({data:[{b64_json:Buffer.from('not png').toString('base64')}]})),'AI_OUTPUT_FORMAT','validate_png'],
    [()=>new Response(JSON.stringify({data:[{b64_json:'A'.repeat(12*1024*1024)}]})),'AI_OUTPUT_TOO_LARGE','read_response'],
  ];
  for(const [implementation,code,phase] of cases){
    const f=fixture(async()=>implementation()),response=await f.send(),state=await response.json();assert.equal(response.status,502);assert.equal(state.code,code);
    assert.equal(f.logs[0].phase,phase);assert.equal(f.logs[0].upstreamStatus,200);assert.equal(f.logs[0].diagnosticId,state.diagnosticId);assert.equal(f.calls.length,1);
    assert.doesNotMatch(JSON.stringify([state,f.logs]),/private malformed|test-key-must/);
  }
});

test('free owner probe checks the configured model without sending any image or invoking image edits',async()=>{
  const f=fixture(async()=>new Response(JSON.stringify({id:'gpt-image-2.6-sunburst'})));
  for(const [headers,status] of [[{'oai-authenticated-user-email':''},401],[{'oai-authenticated-user-email':'other@example.test'},403],[{origin:'https://elsewhere.example'},403]]){
    assert.equal((await f.send(request('/status?probe=1',{method:'GET',headers}))).status,status);
  }
  assert.equal((await f.send(request('/status?probe=1',{method:'GET'}),{AI_LOGO_OWNER_EMAIL:owner})).status,503);assert.equal(f.calls.length,0);
  assert.equal((await f.send(request('/status',{method:'GET'}))).status,200);
  assert.equal((await f.send(request('/status?probe=0',{method:'GET'}))).status,200);assert.equal(f.calls.length,0);
  const ready=await f.send(request('/status?probe=1',{method:'GET'}));assert.equal(ready.status,200);assert.deepEqual(await ready.json(),{configured:true,authorized:true,requiresSignIn:false,available:true,model:'gpt-image-2.6-sunburst'});
  assert.equal(f.calls.length,1);const [url,options]=f.calls[0];assert.equal(url,'https://api.openai.com/v1/models/gpt-image-2.6-sunburst');
  assert.equal(options.method,'GET');assert.equal(options.body,undefined);assert.equal(options.redirect,'manual');assert.equal(options.headers.authorization,`Bearer ${env.OPENAI_API_KEY}`);
  assert.equal(f.calls.filter(([url])=>url.includes('/images/')).length,0);
});

test('free probe fails closed with safe diagnostics for authorization, model, quota and network failures',async()=>{
  for(const [upstreamStatus,error,code] of [[401,{code:'invalid_api_key'},'AI_AUTH_UNAVAILABLE'],[403,{code:'permission_denied'},'AI_MODEL_ACCESS'],[429,{code:'insufficient_quota'},'AI_QUOTA_EXCEEDED'],[429,{code:'rate_limit_exceeded'},'AI_RATE_LIMITED']]){
    const f=fixture(async()=>new Response(JSON.stringify({error:{...error,message:`secret ${env.OPENAI_API_KEY}`}}),{status:upstreamStatus}));
    const response=await f.send(request('/status?probe=1',{method:'GET'})),state=await response.json();assert.equal(response.status,503);assert.equal(state.code,code);assert.equal(state.available,false);assert.equal(state.configured,true);assert.equal(state.authorized,true);
    assert.equal(f.logs[0].upstreamCode,error.code);assert.equal(f.logs[0].upstreamStatus,upstreamStatus);assert.equal(f.logs[0].diagnosticId,state.diagnosticId);assert.equal(f.calls.length,1);
    assert.doesNotMatch(JSON.stringify([state,f.logs]),/test-key-must/);
  }
  const f=fixture(async()=>{throw new TypeError(`fetch failed ${env.OPENAI_API_KEY}`);});const response=await f.send(request('/status?probe=1',{method:'GET'}));assert.equal(response.status,503);assert.equal((await response.json()).code,'AI_NETWORK_ERROR');assert.equal(f.calls.length,1);
});

test('free probe has a separate 15-second timeout and never retries after it expires',async()=>{
  let callback,delay;
  const f=fixture((url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('private timeout error')))),{setTimeout:(fn,ms)=>{callback=fn;delay=ms;return 1;},clearTimeout:()=>{}});
  const pending=f.send(request('/status?probe=1',{method:'GET'}));while(!f.calls.length)await new Promise(resolve=>setTimeout(resolve,0));assert.equal(delay,15000);callback();
  const response=await pending,state=await response.json();assert.equal(response.status,503);assert.equal(state.code,'AI_TIMEOUT');assert.equal(state.available,false);assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].signal.aborted,true);assert.equal(f.logs[0].phase,'upstream_fetch');assert.equal(f.logs[0].diagnosticId,state.diagnosticId);
});

test('every AI error has a server-created identifier and bounded structured logs with no request data',async()=>{
  const f=fixture();
  for(const req of [request('/clean',{body:{...input,customerName:`private-${env.OPENAI_API_KEY}`}}),request('/status',{method:'GET',headers:{'oai-authenticated-user-email':''}}),request('/missing')]){
    const response=await f.send(req),state=await response.json();assert.match(state.diagnosticId,/^ai_[a-zA-Z0-9_-]+$/);assert.equal(f.logs.at(-1).diagnosticId,state.diagnosticId);assert.equal(f.logs.at(-1).code,state.code);
  }
  const allowed=['feature','diagnosticId','phase','code','durationMs','upstreamStatus','upstreamCode','exceptionName','reason'];
  assert.ok(f.logs.every(entry=>Object.keys(entry).every(key=>allowed.includes(key))));assert.ok(f.logs.every(entry=>Number.isFinite(entry.durationMs)&&entry.durationMs>=0));
  assert.equal(new Set(f.logs.map(entry=>entry.diagnosticId)).size,3);
  assert.doesNotMatch(JSON.stringify(f.logs),/private-|test-key-must|owner@example|imageDataUrl|headers|message|stack/);
});
