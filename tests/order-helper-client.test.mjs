import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=(await readFile(new URL('../web/order-helper-client.js',import.meta.url),'utf8')).replace(/^export /gm,'');
const capabilities=['order-text-and-files','logo-plt-filename'];
const packet=()=>({orderNo:'6931234567890123456',revision:4,orderText:'订单号：6931234567890123456\n订单备注：保留绿色',pltFilename:'绿色贝壳.plt',proof:'data:image/png;base64,cHJvb2Y=',plt:'IN;PA0,0;'});
const copied=p=>({fileCount:2,textCopied:!!p.orderText.trim(),files:['效果确认.png',p.pltFilename]});

function fixture({health={},recognition={text:'订单编号：6931234567890123456'},copy}={}){
  const calls=[];
  const current={health:{name:'logo-studio-order-helper',protocol:1,version:'1.1.0',session:'fixture-session',capabilities,...health},recognition,copy};
  const context=vm.createContext({AbortController,setTimeout,clearTimeout,
    fetch:async(url,options)=>{
      const path=new URL(url).pathname,body=options.body?JSON.parse(options.body):undefined;
      calls.push({path,...options,body});
      const value=path==='/v1/health'?current.health:path==='/v1/recognize'?current.recognition:typeof current.copy==='function'?await current.copy(body):current.copy??copied(body);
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

test('copy connections require both new capabilities while keeping protocol 1',async()=>{
  for(const missing of [capabilities,capabilities.slice(0,1),capabilities.slice(1)]){
    const advertised=capabilities.filter(item=>!missing.includes(item)),f=fixture({health:{version:'1.0.0',capabilities:advertised}});
    await assert.rejects(f.context.connectOrderHelper({forCopy:true}),/1\.1\.0/);assert.deepEqual(f.calls.map(call=>call.path),['/v1/health']);
  }
  const f=fixture();const health=await f.context.connectOrderHelper({forCopy:true});assert.equal(health.protocol,1);assert.equal(health.version,'1.1.0');
});

test('direct copy after a legacy recognition connection rechecks capabilities instead of sending a new packet to the old helper',async()=>{
  const f=fixture({health:{version:'1.0.0',capabilities:[]}});await f.context.recognizeOrderScreenshot('data:image/png;base64,c2NyZWVu');
  await assert.rejects(f.context.copyOrderFiles(packet()),/1\.1\.0/);
  assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/recognize','/v1/health']);
});

test('modern helper receives editable order text and two attachments under the LOGO filename, with no TXT payload',async()=>{
  const f=fixture(),p=packet(),result=await f.context.copyOrderFiles(p);
  assert.deepEqual(result,copied(p));assert.deepEqual(f.calls.map(call=>call.path),['/v1/health','/v1/copy']);assert.deepEqual(f.calls[1].body,p);
  assert.deepEqual(Object.keys(f.calls[1].body).sort(),['orderNo','orderText','plt','pltFilename','proof','revision']);
  assert.equal(result.files.length,2);assert.ok(result.files.includes('绿色贝壳.plt'));assert.ok(result.files.every(name=>!/\.txt$/i.test(name)));
  assert.equal(f.calls[1].headers['X-Logo-Studio-Session'],'fixture-session');
});

test('copy rejects incomplete text, old three-file results, wrong LOGO filenames, or missing PNG attachments',async()=>{
  const p=packet();
  const results=[
    {fileCount:3,textCopied:true,files:['订单信息.txt','效果确认.png','生产轮廓.plt']},
    {fileCount:2,textCopied:false,files:['效果确认.png',p.pltFilename]},
    {fileCount:2,files:['效果确认.png',p.pltFilename]},
    {fileCount:2,textCopied:true,files:['效果确认.png','生产轮廓.plt']},
    {fileCount:2,textCopied:true,files:['订单信息.txt',p.pltFilename]},
    {fileCount:2,textCopied:true,files:['效果确认.png',p.pltFilename,'订单信息.txt']},
  ];
  for(const result of results){const f=fixture({copy:result});await assert.rejects(f.context.copyOrderFiles(p),/复制不完整/);}
});

test('empty editable fields permit two attachments without falsely requiring or reporting copied text',async()=>{
  const p={...packet(),orderText:''},f=fixture();const result=await f.context.copyOrderFiles(p);
  assert.equal(result.textCopied,false);assert.equal(result.fileCount,2);
  const wrong=fixture({copy:{...copied(p),textCopied:true}});await assert.rejects(wrong.context.copyOrderFiles(p),/复制不完整/);
});

test('helper-reported clipboard errors propagate instead of returning an apparent copy result',async()=>{
  const f=fixture({copy:{error:'剪贴板写入失败'}});await assert.rejects(f.context.copyOrderFiles(packet()),/剪贴板写入失败/);
  assert.equal(f.calls.filter(call=>call.path==='/v1/copy').length,1);
});
