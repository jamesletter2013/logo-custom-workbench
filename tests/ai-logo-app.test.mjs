import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createArtwork, activeArtwork, hydrateProject} from '../web/project-artwork.js';
import {traceRaster, toHPGL} from '../web/trace-core.js';
import {composeArtwork} from '../web/artwork-core.js';
import {curveTrace, validateArc, validateArcGlyphs} from '../web/arc-core.js';
import {validateSurfacePreview} from '../web/preview-core.js';
import {extractLogoPixels} from '../web/cutout-core.js';
import {AI_LOGO_TRACE_OPTIONS, fetchAILogoStatus, prepareAILogoResult} from '../web/ai-logo-client.js';
import {toEditableSVG} from '../web/original-svg.js';
import {compareLogoColors} from '../web/logo-color-fidelity.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;
  const end=next.exec(tail);return tail.slice(0,end?end.index:tail.length);
}
const functions=['edited','sourceTracedArtwork','tracedArtwork','artworkEntries','aiLogoContentBackup','validateAILogoMetadata','logoNameRecognitionPending','aiLogoArtworkIssue','syncAILogoControls','refreshAILogoStatus','cancelAILogoCleanup','aiLogoCandidateCurrent','syncAILogoCandidateDialog','dismissAILogoCandidate','bindAILogoCandidateControls','adoptAILogoCandidate','cleanArtworkWithAI','restoreAIOriginal','validateProject'];
const script=functions.map(appFunction).join('\n');
const uri=name=>'data:image/png;base64,'+Buffer.from(name).toString('base64');
const bitmap=(width=16,height=8,withHole=true)=>{
  const data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++)if(!withHole||!(x>=6&&x<10&&y>=3&&y<5))data[(y*width+x)*4+3]=255;
  return {width,height,data};
};
function fixture(){
  const elements=new Map(),images=new Map(),calls=[],errors=[],requests=[],loadCalls=[],hooks={};let generated=0;
  const $=id=>{if(!elements.has(id))elements.set(id,{id,disabled:false,hidden:false,open:false,textContent:'',src:'',listeners:new Map(),setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},showModal(){this.open=true;},close(){this.open=false;for(const callback of this.listeners.get('close')||[])callback({target:this});},addEventListener(name,callback){if(!this.listeners.has(name))this.listeners.set(name,[]);this.listeners.get(name).push(callback);}});return elements.get(id);};
  const first=createArtwork({id:'logo-a',logoData:uri('original mask'),logoOriginalData:uri('original source'),logoName:'老兵.png',logoEdit:{mode:'dark',threshold:180},logoColorData:uri('original colors'),placement:{...createArtwork().placement,widthMm:40,heightMm:12,x:4,y:-3,rotation:17,arc:{enabled:true,mode:'warp',angle:30,designRatio:.3},surfacePreview:{enabled:true,curve:.1,compression:.9,perspective:.05}}});
  const second=createArtwork({id:'logo-b',logoData:uri('other mask'),logoOriginalData:uri('other source'),logoName:'另一图案',placement:{...createArtwork().placement,widthMm:10,heightMm:10,x:80,y:0,rotation:0}});
  const project=hydrateProject({schema:'logo-workbench/2',id:'project-1',objects:[first,second],activeObjectId:first.id,revision:7,confirmed:{revision:7,person:'客户',at:'2026-12-02T02:00:00Z'},customerName:'private customer',orderNo:'private order'});
  for(const object of project.objects)images.set(object.logoData,{...bitmap(),naturalWidth:16,naturalHeight:8});
  const modelUrl=uri('model output');images.set(modelUrl,{...bitmap(20,10,false),naturalWidth:20,naturalHeight:10});
  const artworkTraces=new Map(project.objects.map(object=>[object.id,{data:object.logoData,options:JSON.stringify(object.traceOptions),trace:traceRaster(images.get(object.logoData),object.traceOptions)}]));
  const makeCanvas=()=>{
    const ctx={drawImage(image,x=0,y=0,width=image.width,height=image.height){
      if(width===image.width&&height===image.height){this.image=image;return;}
      const data=new Uint8ClampedArray(width*height*4);for(let yy=0;yy<height;yy++)for(let xx=0;xx<width;xx++){const src=(Math.floor(yy*image.height/height)*image.width+Math.floor(xx*image.width/width))*4;data.set(image.data.slice(src,src+4),(yy*width+xx)*4);}this.image={width,height,data};
    },getImageData(){return {width:this.image.width,height:this.image.height,data:this.image.data.slice()};},createImageData(width,height){return {width,height,data:new Uint8ClampedArray(width*height*4)};},putImageData(image){this.mask=image;}};
    return {width:0,height:0,getContext:()=>ctx,toDataURL(){const url=uri('frozen-ai-'+(++generated));const image=structuredClone(ctx.mask);images.set(url,{...image,naturalWidth:image.width,naturalHeight:image.height});return url;}};
  };
  const context=vm.createContext({project,logoNameJobs:new WeakMap(),activeArtwork,hydrateProject,structuredClone,clone:structuredClone,Date,Number,Object,Map,Set,Uint8ClampedArray,AbortController,
    AI_LOGO_TRACE_OPTIONS,prepareAILogoResult,composeArtwork,curveTrace,toHPGL,toEditableSVG,compareLogoColors,extractLogoPixels,validateArc,validateArcGlyphs,validateSurfacePreview,
    compareAILogoFidelity:input=>{calls.push(['fidelity',input]);return hooks.fidelity?hooks.fidelity(input):{accepted:true,message:'轮廓差异在检查范围内。',metrics:{}};},round:(n,d=2)=>Math.round(n*10**d)/10**d,
    loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,drag:null,viewPan:null,objectSelected:true,logoUploadGeneration:1,productGeneration:1,traceTimer:null,
    aiLogoStatus:{configured:true,authorized:true,requiresSignIn:false,available:true,model:'gpt-image-2.6-sunburst'},aiLogoStatusLoading:false,aiLogoStatusError:'',aiLogoJob:null,aiLogoNotice:null,aiLogoCandidate:null,
    artworkTraces,trace:curveTrace(artworkTraces.get(first.id).trace,first.placement.arc),logoImage:null,
    arcTool:{dragging:false,deactivate(){calls.push('arc-close');}},surfaceTool:{dragging:false,deactivate(){calls.push('surface-close');}},logoEditor:{close(){}},textLogoEditor:{close(){}},
    $,document:{createElement:makeCanvas},setText:(id,text)=>{$(id).textContent=text;},now:()=> '2026-12-02T03:00:00Z',clearTimeout(){},
    syncStatus:()=>{calls.push('status');context.syncAILogoControls();},syncArtworkPreview:()=>calls.push('preview'),syncInputs:()=>calls.push('inputs'),renderStage:()=>calls.push('stage'),scheduleSave:()=>calls.push('save'),endDrag:()=>calls.push('end-drag'),
    toast:(message,type)=>calls.push(['toast',message,type]),errorToast:error=>errors.push(error),
    fetchAILogoStatus:async()=>hooks.status?hooks.status():({configured:true,authorized:true,requiresSignIn:false,available:true}),
    requestAILogoCleanup:async request=>{requests.push(request);if(hooks.request)return hooks.request(request);return {imageDataUrl:modelUrl,model:'gpt-image-2.6-sunburst'};},
    loadImage:async url=>{loadCalls.push(url);if(hooks.loadImage){const value=hooks.loadImage(url);if(value!==undefined)return value;}if(!images.has(url))throw new Error('image decode failed');return images.get(url);},
    loadArtworkColor:async url=>{calls.push(['load-color',url]);if(hooks.loadColor)return hooks.loadColor(url);if(!images.has(url))throw new Error('color decode failed');return images.get(url);},
    runTrace:async options=>{calls.push(['trace',structuredClone(options)]);const object=activeArtwork(context.project),raw=traceRaster(images.get(object.logoData),object.traceOptions);context.artworkTraces.set(object.id,{data:object.logoData,options:JSON.stringify(object.traceOptions),trace:raw});context.trace=curveTrace(raw,object.placement.arc,object.textLogo?.arcGlyphs);},
    getFoodMotifAssetTrace(){throw new Error('unexpected native asset');},validateTextRecipe(){throw new Error('unexpected text');},
  });
  vm.runInContext(script,context,{filename:'actual-ai-logo-app-functions.js'});
  context.bindAILogoCandidateControls();
  return {context,$,calls,errors,requests,images,loadCalls,hooks,modelUrl};
}

test('AI controls live below the selected preview and use the normal top-level sign-in route',()=>{
  assert.ok(html.indexOf('id="aiLogoClean"')>html.indexOf('id="logoPreview"'));
  assert.match(html,/id="aiLogoSignIn"[^>]*href="\/signin-with-chatgpt\?return_to=%2F"[^>]*target="_top"/);
  for(const id of ['aiLogoCancel','aiLogoRestore','aiLogoState'])assert.ok(html.includes(`id="${id}"`));
  assert.match(html,/主体内容不变，将LOGO和文字颜色调整黑色，白底/);assert.match(html,/主体不变，只给logo和文字做清晰化处理/);
  assert.match(html,/AI生成标识、水印、署名、小角标和杂点清除/);assert.match(html,/正式英文副标题和商标组成部分保留/);
  assert.match(html,/id="downloadSvg"[^>]*title="CorelDRAW导入后可另存为CDR；闭合轮廓、毫米尺寸、无需字体"/);
  assert.match(html,/轮廓差异检查不能判断文字是否正确/);
});

test('unconfigured, anonymous and unauthorized users cannot trigger a paid cleanup request',async()=>{
  for(const status of [
    {configured:false,authorized:true,requiresSignIn:false,available:false},
    {configured:true,authorized:false,requiresSignIn:true,available:false},
    {configured:true,authorized:false,requiresSignIn:false,available:false},
  ]){
    const f=fixture(),c=f.context;c.aiLogoStatus=status;c.syncAILogoControls();assert.equal(f.$('aiLogoClean').disabled,true);
    assert.equal(f.$('aiLogoSignIn').hidden,!status.requiresSignIn);
    const before=structuredClone(c.project);await c.cleanArtworkWithAI();assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,0);
  }
});

test('eligibility excludes unselected, text, native vector, missing color source and unfinished cutouts',async()=>{
  for(const change of [c=>{c.objectSelected=false;},c=>{c.project.logoSource='text';},c=>{c.project.foodMotif={id:'native'};},c=>{c.project.appearanceMode='color';c.project.logoColorData=null;},c=>{c.project.logoNeedsCleanup=true;},c=>{c.artworkTraces.clear();}]){
    const f=fixture(),c=f.context;change(c);c.syncAILogoControls();assert.equal(f.$('aiLogoClean').disabled,true);await c.cleanArtworkWithAI();assert.equal(f.requests.length,0);
  }
});

test('generation only opens a comparison; explicit adoption replaces selected content and invalidates confirmation once',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project),before=structuredClone(object),other=structuredClone(c.project.objects[1]);
  const untouched=structuredClone(c.project),originalCache=c.artworkTraces.get(object.id);await c.cleanArtworkWithAI();
  assert.equal(f.errors.length,0);assert.equal(f.requests.length,1);assert.deepEqual(structuredClone(c.project),untouched);assert.equal(c.artworkTraces.get(object.id),originalCache);
  assert.equal(f.$('aiLogoCompareDialog').open,true);assert.equal(f.$('aiLogoOriginalCompare').src,before.logoData);assert.equal(f.$('aiLogoCandidateCompare').src,c.aiLogoCandidate.previewData);assert.equal(f.$('aiLogoAdopt').disabled,false);
  const monoPreview=f.images.get(c.aiLogoCandidate.previewData);for(let i=0;i<monoPreview.data.length;i+=4){assert.equal(monoPreview.data[i+3],255);assert.equal(monoPreview.data[i],monoPreview.data[i+1]);assert.equal(monoPreview.data[i],monoPreview.data[i+2]);}assert.equal(monoPreview.data[0],255);assert.equal(monoPreview.data[(1*20+1)*4],0);
  assert.equal(f.calls.filter(call=>call==='save').length,0,'generating a candidate must not save a changed project');
  await c.adoptAILogoCandidate();assert.equal(c.project.revision,8);assert.equal(c.project.confirmed,null);assert.equal(c.aiLogoCandidate,null);assert.equal(f.$('aiLogoCompareDialog').open,false);
  assert.equal(f.requests[0].imageDataUrl,before.logoData);assert.equal(f.requests[0].widthMm,40);assert.equal(f.requests[0].heightMm,12);assert.equal(f.requests[0].customerName,undefined);
  assert.deepEqual(structuredClone(object.placement),before.placement);assert.deepEqual(structuredClone(c.project.objects[1]),other);
  assert.notEqual(object.logoData,before.logoData);assert.equal(object.logoOriginalData,object.logoData);assert.equal(object.logoEdit,null);assert.equal(object.logoColorData,null);
  assert.equal(object.logoNeedsCleanup,false);assert.equal(object.appearanceMode,'mono');assert.deepEqual(structuredClone(object.traceOptions),AI_LOGO_TRACE_OPTIONS);
  assert.equal(object.aiCleanup.version,1);assert.equal(object.aiCleanup.original.logoData,before.logoData);assert.equal(object.aiCleanup.original.logoOriginalData,before.logoOriginalData);
  assert.equal(object.aiCleanup.model,'gpt-image-2.6-sunburst');assert.equal(c.logoPending,false);assert.equal(c.aiLogoJob,null);assert.equal(f.calls.filter(call=>call==='save').length,1);
  const cached=c.artworkTraces.get(object.id);assert.equal(cached.data,object.logoData);assert.equal(cached.options,JSON.stringify(object.traceOptions));
  assert.deepEqual(structuredClone(c.trace),curveTrace(cached.trace,object.placement.arc));
  assert.doesNotThrow(()=>c.validateProject(c.project));assert.match(f.$('aiLogoState').textContent,/已采用你确认/);
  assert.equal(f.$('aiLogoOriginalCompare').src,undefined);assert.equal(f.$('aiLogoCandidateCompare').src,undefined);
  await c.adoptAILogoCandidate();assert.equal(c.project.revision,8,'a second click cannot apply the same candidate twice');
});

test('color cleanup sends the original colors, keeps returned RGB for preview and restores the exact color original',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);object.appearanceMode='color';
  f.images.set(object.logoColorData,{...bitmap(),naturalWidth:16,naturalHeight:8});
  const colorSource=f.images.get(object.logoColorData);for(let i=0;i<colorSource.data.length;i+=4){if(colorSource.data[i+3])colorSource.data.set(i%8?[14,163,70]:[255,255,255],i);}
  const output={...bitmap(),naturalWidth:16,naturalHeight:8};f.images.set(f.modelUrl,output);for(let i=0;i<output.data.length;i+=4){if(output.data[i+3])output.data.set(i%8?[14,163,70]:[255,255,255],i);}
  f.hooks.request=async request=>({imageDataUrl:f.modelUrl,model:'image-model',appearanceMode:request.appearanceMode});
  const original=structuredClone(object),before=structuredClone(c.project);await c.cleanArtworkWithAI();
  assert.equal(f.errors.length,0);assert.deepEqual(structuredClone(c.project),before);
  assert.equal(f.requests[0].appearanceMode,'color');assert.equal(f.requests[0].imageDataUrl,original.logoColorData);assert.notEqual(f.requests[0].imageDataUrl,original.logoData);
  assert.equal(f.$('aiLogoOriginalCompare').src,original.logoColorData);assert.equal(f.$('aiLogoCandidateCompare').src,c.aiLogoCandidate.colorDataUrl);
  await c.adoptAILogoCandidate();assert.equal(object.appearanceMode,'color');assert.equal(object.logoOriginalData,object.logoColorData);assert.ok(object.logoColorData);assert.notEqual(object.logoData,object.logoColorData);
  assert.deepEqual(f.images.get(object.logoColorData).data,output.data);
  for(let i=0;i<f.images.get(object.logoData).data.length;i+=4)assert.deepEqual([...f.images.get(object.logoData).data.slice(i,i+3)],[0,0,0]);
  assert.doesNotThrow(()=>c.validateProject(c.project));await c.restoreAIOriginal();
  assert.equal(object.appearanceMode,'color');assert.equal(object.logoColorData,original.logoColorData);assert.equal(object.logoData,original.logoData);assert.deepEqual(structuredClone(object.placement),original.placement);
});

test('same-outline color output cannot be adopted when its original main color is replaced with black',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);object.appearanceMode='color';
  const colors=bitmap();for(let i=0;i<colors.data.length;i+=4)if(colors.data[i+3])colors.data.set([14,163,70],i);
  f.images.set(object.logoColorData,{...colors,naturalWidth:16,naturalHeight:8});
  f.hooks.request=async()=>({imageDataUrl:f.modelUrl,model:'image-model',appearanceMode:'color'});
  const before=structuredClone(c.project);await c.cleanArtworkWithAI();assert.ok(c.aiLogoCandidate);assert.equal(c.aiLogoCandidate.fidelity.accepted,false);assert.equal(f.$('aiLogoAdopt').hidden,true);
  await c.adoptAILogoCandidate();assert.deepEqual(structuredClone(c.project),before);
});

test('large color candidates freeze RGB and mask in the same 2400-pixel coordinate system',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);object.appearanceMode='color';
  const colors=bitmap(3200,16,false);for(let i=0;i<colors.data.length;i+=4)if(colors.data[i+3])colors.data.set([14,163,70],i);
  f.images.set(object.logoColorData,{...colors,naturalWidth:3200,naturalHeight:16});f.images.set(f.modelUrl,{...colors,naturalWidth:3200,naturalHeight:16});
  f.hooks.request=async()=>({imageDataUrl:f.modelUrl,model:'image-model',appearanceMode:'color'});
  await c.cleanArtworkWithAI();assert.equal(f.errors.length,0);assert.ok(c.aiLogoCandidate);assert.equal(c.aiLogoCandidate.fidelity.accepted,true);await c.adoptAILogoCandidate();
  const color=f.images.get(object.logoColorData),mask=f.images.get(object.logoData),source=c.artworkTraces.get(object.id).trace;
  assert.equal(color.width,2400);assert.equal(mask.width,2400);assert.equal(color.height,mask.height);assert.ok(source.bounds.maxX<=color.width);assert.ok(source.bounds.maxY<=color.height);
});

test('switching project while restoring the color bitmap does not trace a different project',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);object.aiCleanup={version:1,model:'image-model',at:'2026-12-02T03:00:00Z',original:c.aiLogoContentBackup(object)};
  object.aiCleanup.original.appearanceMode='color';let release;f.hooks.loadColor=()=>new Promise(resolve=>{release=resolve;});
  const pending=c.restoreAIOriginal();assert.equal(typeof release,'function');
  c.project=hydrateProject({...structuredClone(c.project),id:'different-project'});c.logoUploadGeneration++;const before=structuredClone(c.project);release({});await pending;
  assert.deepEqual(structuredClone(c.project),before);assert.equal(f.calls.filter(call=>Array.isArray(call)&&call[0]==='trace').length,0);
});

test('mode or original-color changes expire an AI candidate and a mismatched response cannot be applied',async()=>{
  for(const change of [c=>{c.project.appearanceMode='color';},c=>{c.project.logoColorData=uri('changed colors');}]){
    const f=fixture(),c=f.context;await c.cleanArtworkWithAI();change(c);const before=structuredClone(c.project);await c.adoptAILogoCandidate();assert.deepEqual(structuredClone(c.project),before);assert.equal(c.aiLogoCandidate,null);
  }
  const f=fixture(),before=structuredClone(f.context.project);f.hooks.request=async()=>({imageDataUrl:f.modelUrl,model:'image-model',appearanceMode:'color'});
  await f.context.cleanArtworkWithAI();assert.deepEqual(structuredClone(f.context.project),before);assert.equal(f.context.aiLogoCandidate,null);assert.equal(f.errors.length,1);
});

test('a rejected fidelity result is previewed but cannot replace the original even through the adoption handler',async()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project),sourceTrace=c.artworkTraces.get('logo-a').trace;
  f.hooks.fidelity=input=>{assert.equal(input.sourceTrace,sourceTrace);assert.ok(input.candidateTrace.rings.length);return {accepted:false,message:'图标和文字区域的轮廓变化过大。',metrics:{}};};
  await c.cleanArtworkWithAI();assert.equal(f.$('aiLogoCompareDialog').open,true);assert.equal(c.aiLogoCandidate.fidelity.accepted,false);
  assert.equal(f.$('aiLogoAdopt').hidden,true);assert.equal(f.$('aiLogoAdopt').disabled,true);assert.match(f.$('aiLogoCandidateState').textContent,/禁止采用/);
  await c.adoptAILogoCandidate();assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,1);
  f.$('aiLogoKeepOriginal').onclick();assert.equal(c.aiLogoCandidate,null);assert.equal(f.$('aiLogoCompareDialog').open,false);assert.deepEqual(structuredClone(c.project),before);assert.equal(f.calls.filter(call=>call==='save').length,0);
});

test('keep-original, close, Escape and native close discard an acceptable candidate without editing the project',async()=>{
  for(const mode of ['keep','close','escape','native']){
    const f=fixture(),c=f.context,before=structuredClone(c.project);await c.cleanArtworkWithAI();
    if(mode==='keep')f.$('aiLogoKeepOriginal').onclick();
    else if(mode==='close')f.$('aiLogoCloseCompare').onclick();
    else if(mode==='native')f.$('aiLogoCompareDialog').close();
    else{let prevented=false;for(const callback of f.$('aiLogoCompareDialog').listeners.get('cancel'))callback({preventDefault(){prevented=true;}});assert.equal(prevented,true);}
    assert.equal(c.aiLogoCandidate,null);assert.equal(f.$('aiLogoCompareDialog').open,false);assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,1);
    assert.equal(f.$('aiLogoOriginalCompare').src,undefined);assert.equal(f.$('aiLogoCandidateCompare').src,undefined);
  }
});

test('previewed candidates expire on project, object, revision, source, options, crop or placement changes',async()=>{
  for(const change of [
    c=>{c.project=hydrateProject({...structuredClone(c.project),id:'another-project'});},c=>{c.project.id='renamed-project';},
    c=>{c.project.revision++;},c=>{c.project.activeObjectId='logo-b';},c=>{c.project.logoData=uri('changed logo');},
    c=>{c.project.traceOptions.threshold=150;},c=>{c.project.logoEdit={mode:'dark',threshold:180,crop:{x:1,y:1,width:5,height:5}};},
    c=>{c.project.placement.widthMm=41;},c=>{c.productGeneration++;},
  ]){
    const f=fixture(),c=f.context;await c.cleanArtworkWithAI();assert.ok(c.aiLogoCandidate);change(c);const changed=structuredClone(c.project);await c.adoptAILogoCandidate();
    assert.deepEqual(structuredClone(c.project),changed);assert.equal(c.aiLogoCandidate,null);assert.equal(f.$('aiLogoCompareDialog').open,false);assert.equal(f.requests.length,1);
  }
});

test('adoption rechecks fidelity and editable SVG geometry before changing any content',async()=>{
  for(const failure of ['fidelity','production']){
    const f=fixture(),c=f.context,before=structuredClone(c.project);await c.cleanArtworkWithAI();assert.ok(c.aiLogoCandidate);
    if(failure==='fidelity')f.hooks.fidelity=()=>({accepted:false,message:'再次检查发现差异过大。',metrics:{}});
    else c.toEditableSVG=()=>{throw new Error('当前轮廓无法导出');};
    await c.adoptAILogoCandidate();assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,1);assert.ok(c.aiLogoCandidate);
    if(failure==='fidelity')assert.equal(f.$('aiLogoAdopt').hidden,true);
    else{assert.equal(f.$('aiLogoAdopt').disabled,true);assert.match(f.$('aiLogoCandidateState').textContent,/候选稿未采用/);assert.equal(f.errors.length,1);}
  }
});

test('repeated cleanup preserves the earliest original and restore changes content without resetting later placement',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project),original=structuredClone(object);
  await c.cleanArtworkWithAI();await c.adoptAILogoCandidate();const firstBackup=structuredClone(object.aiCleanup.original);await c.cleanArtworkWithAI();await c.adoptAILogoCandidate();
  assert.equal(f.requests.length,2);assert.deepEqual(structuredClone(object.aiCleanup.original),firstBackup);assert.equal(object.aiCleanup.original.aiCleanup,undefined);
  Object.assign(object.placement,{x:19,y:25,widthMm:62,heightMm:18,rotation:42});const placement=structuredClone(object.placement),beforeRevision=c.project.revision;
  await c.restoreAIOriginal();assert.equal(c.project.revision,beforeRevision+1);assert.equal(object.aiCleanup,undefined);assert.deepEqual(structuredClone(object.placement),placement);
  for(const key of Object.keys(firstBackup))assert.deepEqual(structuredClone(object[key]),original[key]);
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='trace'&&call[1].preserveSize===true));assert.equal(c.logoPending,false);
});

test('legacy partial trace options survive AI, project serialization and restoring the exact original recipe',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);object.traceOptions={threshold:200};
  const sourceTrace=traceRaster(f.images.get(object.logoData),object.traceOptions);
  c.artworkTraces.set(object.id,{data:object.logoData,options:JSON.stringify(object.traceOptions),trace:sourceTrace});
  await c.cleanArtworkWithAI();await c.adoptAILogoCandidate();assert.equal(f.errors.length,0);assert.deepEqual(structuredClone(object.aiCleanup.original.traceOptions),{threshold:200});
  const portable=hydrateProject(JSON.parse(JSON.stringify(c.project)));assert.doesNotThrow(()=>c.validateProject(portable));
  await c.restoreAIOriginal();assert.deepEqual(structuredClone(object.traceOptions),{threshold:200});assert.deepEqual(c.artworkTraces.get(object.id).trace,sourceTrace);
});

test('request, decode, fine-detail and final-composition failures preserve both original content and customer confirmation',async()=>{
  for(const setup of [
    f=>{f.hooks.request=async()=>{throw new Error('request failed');};},
    f=>{f.hooks.loadImage=url=>{if(url===f.modelUrl)throw new Error('image decode failed');};},
    f=>{f.context.prepareAILogoResult=()=>{const error=new Error('still too fine');error.code='DETAIL_TOO_SMALL';throw error;};},
    f=>{f.context.toEditableSVG=()=>{throw new Error('editable artwork is not exportable');};},
    f=>{f.hooks.loadImage=url=>{if(url!==f.modelUrl)throw new Error('frozen mask failed to decode');};},
  ]){
    const f=fixture(),c=f.context;setup(f);const before=structuredClone(c.project),cache=c.artworkTraces.get('logo-a');await c.cleanArtworkWithAI();
    assert.deepEqual(structuredClone(c.project),before);assert.equal(c.artworkTraces.get('logo-a'),cache);assert.equal(f.errors.length,1);assert.equal(f.requests.length,1);assert.equal(c.logoPending,false);assert.equal(c.aiLogoJob,null);
  }
});

test('a duplicate click cannot enqueue a second cleanup and cancel prevents even a late response from changing the logo',async()=>{
  const f=fixture(),c=f.context;let release;f.hooks.request=request=>new Promise(resolve=>{release=()=>resolve({imageDataUrl:f.modelUrl,model:'gpt-image-2.6-sunburst'});assert.equal(request.signal.aborted,false);});
  const before=structuredClone(c.project),pending=c.cleanArtworkWithAI();assert.equal(c.logoPending,true);assert.equal(f.$('aiLogoCancel').hidden,false);
  await c.cleanArtworkWithAI();assert.equal(f.requests.length,1);c.cancelAILogoCleanup();assert.equal(f.requests[0].signal.aborted,true);release();await pending;
  assert.deepEqual(structuredClone(c.project),before);assert.equal(c.logoPending,false);assert.equal(f.errors.length,0);assert.equal(f.$('aiLogoCancel').hidden,true);assert.match(f.$('aiLogoState').textContent,/已取消/);
});

test('old project, revision, selection, product view and placement results cannot land',async()=>{
  for(const change of [
    c=>{c.project=hydrateProject({...structuredClone(c.project),id:'different-project'});c.logoPending=false;},
    c=>{c.project.revision++;c.project.note='changed during request';},
    c=>{c.project.activeObjectId='logo-b';},
    c=>{c.productGeneration++;},
    c=>{c.project.placement.widthMm=42;},
  ]){
    const f=fixture(),c=f.context;let release;f.hooks.request=()=>new Promise(resolve=>{release=()=>resolve({imageDataUrl:f.modelUrl,model:'gpt-image-2.6-sunburst'});});
    const pending=c.cleanArtworkWithAI();change(c);const afterChange=structuredClone(c.project);release();await pending;
    assert.deepEqual(structuredClone(c.project),afterChange);assert.equal(f.errors.length,0);assert.equal(c.aiLogoJob,null);assert.equal(c.logoPending,false);
  }
});

test('an edit while the generated mask is decoding cannot partially overwrite the original',async()=>{
  const f=fixture(),c=f.context;let release;
  f.hooks.loadImage=url=>url!==f.modelUrl?new Promise(resolve=>{release=()=>resolve(f.images.get(url));}):undefined;
  const pending=c.cleanArtworkWithAI();await new Promise(resolve=>setImmediate(resolve));assert.equal(typeof release,'function');
  c.project.revision++;c.project.note='new revision';const changed=structuredClone(c.project);release();await pending;assert.deepEqual(structuredClone(c.project),changed);assert.equal(f.errors.length,0);
});

test('status checks do not alter artwork and UI reports sign-in, configuration or connection state',async()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project);
  f.hooks.status=async()=>({configured:true,authorized:false,requiresSignIn:true,available:false});await c.refreshAILogoStatus();assert.equal(f.$('aiLogoSignIn').hidden,false);assert.match(f.$('aiLogoState').textContent,/登录/);
  f.hooks.status=async()=>({configured:false,authorized:true,requiresSignIn:false,available:false});await c.refreshAILogoStatus();assert.match(f.$('aiLogoState').textContent,/尚未启用/);
  f.hooks.status=async()=>{throw new Error('connection unavailable');};await c.refreshAILogoStatus();assert.equal(f.$('aiLogoRetry').hidden,false);assert.match(f.$('aiLogoState').textContent,/connection unavailable/);
  assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,0);
});

test('a failed free health probe shows its cause, blocks generation and can be checked again without posting an image',async()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project),probes=[];let healthy=false;
  c.aiLogoNotice={projectId:c.project.id,objectId:c.project.activeObjectId,message:'旧的成功提示'};
  f.hooks.status=()=>fetchAILogoStatus({fetchImpl:async(url,init)=>{
    probes.push({url,init});
    const payload=healthy?{configured:true,authorized:true,requiresSignIn:false,available:true}:{configured:true,authorized:true,requiresSignIn:false,available:false,code:'AI_NETWORK_ERROR',diagnosticId:'ai_health-123',error:'sk-proj-sensitive-value'};
    return new Response(JSON.stringify(payload),{status:healthy?200:503,headers:{'content-type':'application/json'}});
  }});
  await c.refreshAILogoStatus();
  assert.equal(f.$('aiLogoClean').disabled,true);assert.equal(f.$('aiLogoRetry').hidden,false);
  assert.match(f.$('aiLogoState').textContent,/服务器连接GPT失败/);assert.match(f.$('aiLogoState').textContent,/诊断编号：ai_health-123/);
  assert.doesNotMatch(f.$('aiLogoState').textContent,/按当前毫米|图片额度|旧的成功|sensitive|sk-proj/);
  await c.cleanArtworkWithAI();assert.equal(f.requests.length,0,'an unavailable health state must prevent an image request');
  healthy=true;await c.refreshAILogoStatus();
  assert.equal(f.$('aiLogoClean').disabled,false);assert.equal(f.$('aiLogoRetry').hidden,true);
  assert.doesNotMatch(f.$('aiLogoState').textContent,/诊断编号|连接GPT失败/);
  assert.equal(probes.length,2);assert.ok(probes.every(call=>call.url==='/api/ai-logo/status?probe=1'&&call.init.method==='GET'&&call.init.body===undefined));
  assert.deepEqual(structuredClone(c.project),before);assert.equal(f.requests.length,0);
});

test('project validation rejects malformed AI backups rather than letting restore bypass image and trace checks',async()=>{
  const f=fixture(),c=f.context;await c.cleanArtworkWithAI();await c.adoptAILogoCandidate();const saved=structuredClone(c.project);assert.doesNotThrow(()=>c.validateProject(saved));
  for(const corrupt of [
    a=>{a.version=2;},a=>{a.model=[];},a=>{a.at='not a date';},a=>{a.original.logoData='javascript:bad';},
    a=>{a.original.logoOriginalData='data:image/svg+xml;base64,PHN2Zy8+';},a=>{a.original.traceOptions.threshold=NaN;},
    a=>{a.original.traceOptions.invert='yes';},a=>{a.original.foodMotif={id:'bad'};},a=>{a.original.placement={widthMm:1};},a=>{a.original.aiCleanup={original:{}};},
  ]){
    const copy=structuredClone(saved);corrupt(copy.objects[0].aiCleanup);assert.throws(()=>c.validateProject(copy),/AI原图备份/);
  }
});

test('paid artwork cleanup waits for recognition that could change the project revision',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);
  c.logoNameJobs.set(object,{pending:true});
  c.syncAILogoControls();
  assert.equal(f.$('aiLogoClean').disabled,true);
  assert.match(f.$('aiLogoState').textContent,/正在识别LOGO名称/);
  await c.cleanArtworkWithAI();
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='toast'&&/正在识别LOGO名称/.test(call[1])));
  assert.equal(f.requests.length,0);
  c.logoNameJobs.delete(object);c.syncAILogoControls();
  assert.equal(f.$('aiLogoClean').disabled,false);
});
