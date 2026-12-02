import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';

// Exercise the production gateway inside workerd. Every outbound request goes
// to a fixture Worker, including the fixed OpenAI URL; no credential is read.
const executable=process.argv[2]||process.env.WORKERD_BIN;
if(!executable)throw new Error('Set WORKERD_BIN to a workerd executable, or pass its path as the first argument.');
const directory=await mkdtemp(path.join(tmpdir(),'logo-worker-runtime-'));
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const listener=createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');
const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
let child,output='';
try{
  await writeFile(path.join(directory,'gateway.js'),await readFile(new URL('../worker/asset-gateway.js',import.meta.url),'utf8'));
  await writeFile(path.join(directory,'main.js'),"import {createAssetGateway} from './gateway.js';\nexport default createAssetGateway({assets:{},blobs:{}});\n");
  await writeFile(path.join(directory,'stub.js'),`let images=0;export default {async fetch(request){
    const url=new URL(request.url);
    if(request.method==='GET'&&url.pathname.startsWith('/v1/models/'))return Response.json({id:url.pathname.split('/').at(-1),object:'model'});
    if(request.method!=='POST'||url.pathname!=='/v1/images/edits')return new Response('unexpected request',{status:500});
    if(++images===3)return new Response(null,{status:307,headers:{location:'https://unexpected.invalid/credential-must-not-follow'}});
    const form=await request.formData();if(!form.get('image')?.name)return new Response('missing image file',{status:400});
    if(form.get('background')!==(images===1?'opaque':'transparent'))return new Response('incorrect mode background',{status:400});
    return Response.json({data:[{b64_json:${JSON.stringify(png)}}]},{headers:{'x-request-id':'workerd-fixture'}});
  }};`);
  await writeFile(path.join(directory,'config.capnp'),`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name="main",worker=(modules=[(name="main.js",esModule=embed "main.js"),(name="gateway.js",esModule=embed "gateway.js")],compatibilityDate="2026-12-01",globalOutbound="fixture",bindings=[(name="OPENAI_API_KEY",text="runtime-fixture-not-a-real-key"),(name="AI_LOGO_OWNER_EMAIL",text="fixture@example.invalid")])),
    (name="fixture",worker=(modules=[(name="stub.js",esModule=embed "stub.js")],compatibilityDate="2026-12-01"))
  ],sockets=[(name="http",address="127.0.0.1:${port}",http=(),service="main")]
);`);
  child=spawn(executable,['serve','config.capnp'],{cwd:directory,stdio:['ignore','pipe','pipe']});
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('workerd startup timed out')),10000);
    const collect=chunk=>{output+=chunk;if(output.includes('Listening on')){clearTimeout(timer);resolve();}};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error(`workerd exited ${code}: ${output.slice(-2000)}`));});
  });
  await ready;
  const base=`http://127.0.0.1:${port}`;
  const headers={'oai-authenticated-user-email':'fixture@example.invalid',origin:base,'content-type':'application/json'};
  const health=await fetch(`${base}/api/ai-logo/status?probe=1`,{headers,signal:AbortSignal.timeout(10000)});
  assert.equal(health.status,200,output);assert.equal((await health.json()).available,true);
  const anonymous=await fetch(`${base}/api/ai-logo/status?probe=1`,{signal:AbortSignal.timeout(10000)});
  assert.equal(anonymous.status,401);
  const body=JSON.stringify({imageDataUrl:`data:image/png;base64,${png}`,widthMm:50,heightMm:10});
  const first=await fetch(`${base}/api/ai-logo/clean`,{method:'POST',headers,body,signal:AbortSignal.timeout(10000)});
  assert.equal(first.status,200,output);const mono=await first.json();assert.equal(mono.imageDataUrl,`data:image/png;base64,${png}`);assert.equal(mono.appearanceMode,'mono');
  const color=await fetch(`${base}/api/ai-logo/clean`,{method:'POST',headers,body:JSON.stringify({imageDataUrl:`data:image/png;base64,${png}`,widthMm:50,heightMm:10,appearanceMode:'color'}),signal:AbortSignal.timeout(10000)});
  assert.equal(color.status,200,output);assert.equal((await color.json()).appearanceMode,'color');
  const redirect=await fetch(`${base}/api/ai-logo/clean`,{method:'POST',headers,body,signal:AbortSignal.timeout(10000)});
  assert.equal(redirect.status,502,output);assert.equal((await redirect.json()).code,'AI_REDIRECT_REJECTED');
  console.log(JSON.stringify({runtime:'workerd',health:'passed',ownerGuard:'passed',multipartImage:'passed',redirectGuard:'passed',upstream:'fixture-worker'}));
}finally{
  if(child&&child.exitCode===null&&child.signalCode===null){
    const exited=once(child,'exit');child.kill('SIGINT');
    const timer=setTimeout(()=>child.kill('SIGKILL'),3000);
    await exited;clearTimeout(timer);
  }
  await rm(directory,{recursive:true,force:true});
}
