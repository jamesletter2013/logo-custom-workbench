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
  const calls=[];
  const gateway=createAssetGateway({}, {...options,fetch:async(...args)=>{calls.push(args);return implementation(...args);}});
  return {gateway,calls,send:(req=request(),configuration=env)=>gateway.fetch(req,configuration)};
}

test('status discloses safe configured/authenticated state without making a paid request',async()=>{
  const f=fixture();
  const ready=await f.send(request('/status',{method:'GET'}));assert.equal(ready.status,200);
  assert.deepEqual(await ready.json(),{configured:true,authorized:true,requiresSignIn:false,available:true,model:'gpt-image-2.6-sunburst'});
  const anonymous=await f.send(request('/status',{method:'GET',headers:{'oai-authenticated-user-email':''}}));assert.equal(anonymous.status,401);
  assert.deepEqual(await anonymous.json(),{configured:true,authorized:false,requiresSignIn:true,available:false,code:'AI_SIGN_IN_REQUIRED',error:'请先使用站点所有者账号登录后使用AI整理。'});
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
  assert.deepEqual(await response.json(),{imageDataUrl:`data:image/png;base64,${png}`,model:'gpt-image-2.6-sunburst',requestId:'req_test123'});
  assert.equal(f.calls.length,1);
  const [url,options]=f.calls[0],form=options.body;
  assert.equal(url,'https://api.openai.com/v1/images/edits');assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
  assert.equal(options.headers.authorization,`Bearer ${env.OPENAI_API_KEY}`);assert.ok(options.signal instanceof AbortSignal);
  assert.equal(form.get('model'),'gpt-image-2.6-sunburst');assert.equal(form.get('quality'),'medium');assert.equal(form.get('n'),'1');
  assert.equal(form.get('complexity'),'low');assert.equal(form.get('output_format'),'png');assert.equal(form.get('background'),'transparent');
  assert.match(form.get('prompt'),/宽30毫米、高10毫米/);assert.match(form.get('prompt'),/0\.1毫米/);assert.match(form.get('prompt'),/不增加、替换或猜写任何文字/);
  assert.doesNotMatch(form.get('prompt'),/owner@example|test-key/);
  assert.deepEqual([...form.keys()].sort(),['background','complexity','image','model','n','output_format','prompt','quality'].sort());
  const image=form.get('image');assert.equal(image.type,'image/png');assert.equal(image.name,'logo.png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),Buffer.from(png,'base64'));
  assert.equal(response.headers.get('cache-control'),'no-store');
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
  for(const body of ['{broken','null','[]',{}, {...input,model:'evil'}, {...input,url:'https://elsewhere.example'}, {...input,customerName:'private customer'}, ...[0,-1,1001,null,'30',Infinity,NaN].flatMap(value=>[{...input,widthMm:value},{...input,heightMm:value}])]){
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
    const outputResponse=await g.send();assert.equal(outputResponse.status,502,`${width}x${height} output`);assert.equal((await outputResponse.json()).code,'AI_INVALID_OUTPUT');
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
    const response=await f.send();assert.equal(response.status,502);assert.equal((await response.json()).code,'AI_INVALID_OUTPUT');assert.equal(f.calls.length,1);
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
