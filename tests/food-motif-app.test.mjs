import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createArtwork,activeArtwork,hydrateProject} from '../web/project-artwork.js';
import {getFoodMotif,foodMotifSvg,foodMotifTrace} from '../web/food-motifs.js';
import {createFoodMotifAsset,getFoodMotifAssetTrace} from '../web/food-motif-artwork.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;
  const end=next.exec(tail);return tail.slice(0,end?end.index:tail.length);
}
const script=['appendArtwork','applyFoodMotif','runTrace','applyLogoCleanup','sourceTracedArtwork'].map(appFunction).join('\n');
const png='data:image/png;base64,AA==';
const image={naturalWidth:1024,naturalHeight:1024};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function fixture({occupied=false}={}){
  const elements=new Map(),calls=[],gates=[],objectURLs=[],revokedURLs=[];
  const project=hydrateProject({schema:'logo-workbench/2',id:'motif-project',objects:[createArtwork({id:'empty',logoData:occupied?png:null})],activeObjectId:'empty',revision:1});
  const $=id=>{if(!elements.has(id))elements.set(id,{hidden:false,textContent:'',src:''});return elements.get(id);};
  const context=vm.createContext({project,loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,
    logoUploadGeneration:0,productGeneration:0,traceGeneration:0,traceId:0,logoImage:null,objectSelected:false,selectedArtworkIds:new Set(),trace:null,traceTimer:null,
    productImage:{naturalWidth:600,naturalHeight:400},artworkTraces:new Map(),imageCache:new Map(),requestMap:new Map(),
    worker:{postMessage(){assert.fail('native motif must bypass raster worker');}},
    traceRaster(){assert.fail('native motif must bypass bitmap tracing');},
    $,
    document:{createElement:tag=>{assert.equal(tag,'canvas');calls.push('canvas');return {width:0,height:0,getContext:()=>({drawImage(){},clearRect(){},getImageData(){assert.fail('native motif must not read bitmap pixels');}}),toDataURL:()=>png};}},
    URL:{createObjectURL(){const url='blob:motif-'+objectURLs.length;objectURLs.push(url);return url;},revokeObjectURL:url=>revokedURLs.push(url)},Blob,
    createArtwork,activeArtwork,createFoodMotifAsset,getFoodMotifAssetTrace,getFoodMotif,foodMotifSvg,
    clone:structuredClone,structuredClone,clearTimeout,
    clamp:(n,min,max)=>Math.max(min,Math.min(max,n)),round:(n,d=2)=>Math.round(n*10**d)/10**d,
    loadImage:async src=>{calls.push(['load',src]);const gate=gates.shift();return gate?gate.promise:image;},
    loadArtworkColor:async()=>{},
    curveTrace:trace=>trace,maxArcAngle:()=>180,
    syncStatus:()=>calls.push('status'),renderStage:()=>calls.push('render'),syncInputs:()=>calls.push('inputs'),syncArtworkPreview:()=>calls.push('preview'),renderArtworkList:()=>calls.push('artwork-list'),
    setText:(id,value)=>{$(id).textContent=value;},
    edited:reason=>{context.project.revision++;calls.push(['edited',reason]);},
    scheduleSave:()=>calls.push('save'),toast:message=>calls.push(['toast',message]),
    fitLogo:()=>calls.push('fit'),moveLogoTo:point=>calls.push(['move',point]),
  });
  vm.runInContext(script,context,{filename:'actual-food-motif-app-functions.js'});
  return {context,calls,gates,objectURLs,revokedURLs,$,token:()=>({projectId:context.project.id,objectId:context.project.activeObjectId,generation:context.logoUploadGeneration,productGeneration:context.productGeneration})};
}

test('choosing a motif stores its exact native contours and never traces preview pixels',async()=>{
  const f=fixture(),c=f.context;await c.applyFoodMotif({id:'noodle-lift',token:f.token()});
  assert.equal(c.project.objects.length,1);assert.equal(c.project.foodMotif.id,'noodle-lift');
  assert.deepEqual(c.trace,foodMotifTrace('noodle-lift'));assert.equal(c.trace,c.project.foodMotif.trace);
  assert.equal(c.sourceTracedArtwork(activeArtwork(c.project)),c.project.foodMotif.trace);
  assert.equal(c.project.placement.widthMm,24);assert.equal(c.logoPending,false);assert.equal(c.tracePending,false);
  assert.equal(f.calls.filter(item=>item==='canvas').length,1,'only rasterize SVG for preview, not production');
  assert.deepEqual(f.revokedURLs,f.objectURLs);
});

test('adding another motif retains the original object and current effect color',async()=>{
  const f=fixture({occupied:true}),c=f.context,old=structuredClone(c.project.objects[0]);c.project.placement.color='#a84a12';
  old.placement.color='#a84a12';
  await c.applyFoodMotif({id:'dumpling-crescent',token:f.token()});
  assert.equal(c.project.objects.length,2);assert.deepEqual(c.project.objects[0],old);
  assert.equal(c.project.placement.color,'#a84a12');assert.notEqual(c.project.activeObjectId,old.id);
  assert.ok(c.project.placement.x<old.placement.x);
});

test('a product switch during SVG decoding cancels without adding or changing an artwork',async()=>{
  const f=fixture(),c=f.context,gate=deferred(),before=structuredClone(c.project);f.gates.push(gate);
  const pending=c.applyFoodMotif({id:'noodle-lift',token:f.token()});assert.equal(c.logoPending,true);
  c.productGeneration++;gate.resolve(image);
  await assert.rejects(pending,/当前产品已切换/);assert.deepEqual(structuredClone(c.project),before);
  assert.equal(c.logoPending,false);assert.deepEqual(f.revokedURLs,f.objectURLs);
});

test('a product switch during PNG decoding also leaves the project unchanged',async()=>{
  const f=fixture(),c=f.context,svg=deferred(),pngGate=deferred(),before=structuredClone(c.project);f.gates.push(svg,pngGate);
  const pending=c.applyFoodMotif({id:'noodle-lift',token:f.token()});svg.resolve(image);
  await Promise.resolve();await Promise.resolve();c.productGeneration++;pngGate.resolve(image);
  await assert.rejects(pending,/当前产品已切换/);assert.deepEqual(structuredClone(c.project),before);assert.equal(c.logoPending,false);
});

test('restoration cancels pending generation and the older operation does not clear a newer busy owner',async()=>{
  const f=fixture(),c=f.context,gate=deferred(),before=structuredClone(c.project);f.gates.push(gate);
  const pending=c.applyFoodMotif({id:'noodle-lift',token:f.token()});
  c.logoUploadGeneration++;c.logoPending=false;gate.resolve(image);
  await assert.rejects(pending,/当前产品已切换/);assert.deepEqual(structuredClone(c.project),before);assert.equal(c.logoPending,false);
  const g=fixture(),d=g.context,nextGate=deferred();g.gates.push(nextGate);
  const older=d.applyFoodMotif({id:'noodle-lift',token:g.token()});d.logoUploadGeneration++;d.logoPending=true;nextGate.resolve(image);
  await assert.rejects(older,/当前产品已切换/);assert.equal(d.logoPending,true,'newer operation owns this busy flag');
});

test('stale tokens, busy confirmation and full object lists do not start an addition',async()=>{
  for(const token of [null,{}, {projectId:'other',objectId:'empty',generation:0,productGeneration:0}]){
    const f=fixture();await assert.rejects(f.context.applyFoodMotif({id:'noodle-lift',token}),/已切换/);assert.equal(f.objectURLs.length,0);assert.equal(f.context.project.logoData,null);
  }
  const busy=fixture();busy.context.confirmationPending=true;await assert.rejects(busy.context.applyFoodMotif({id:'noodle-lift',token:busy.token()}),/正在处理素材/);
  const full=fixture({occupied:true});for(let i=1;i<24;i++)full.context.project.objects.push(createArtwork({id:'full-'+i,logoData:png}));
  await assert.rejects(full.context.applyFoodMotif({id:'noodle-lift',token:full.token()}),/最多添加24/);assert.equal(full.context.project.objects.length,24);assert.equal(full.objectURLs.length,0);
});

test('applying a bitmap cleanup removes native snapshot identity before retracing',async()=>{
  const f=fixture(),c=f.context;await c.applyFoodMotif({id:'noodle-lift',token:f.token()});
  let cleaned=false;c.runTrace=async()=>{cleaned=true;assert.equal(c.project.foodMotif,null);};
  await c.applyLogoCleanup({source:png,dataUrl:png,settings:{edgeRefinement:'fine'},token:f.token()});
  assert.equal(cleaned,true);assert.equal(c.project.foodMotif,null);assert.equal(c.project.logoEdit.edgeRefinement,'fine');assert.equal(c.logoPending,false);
});

test('native runTrace restores an archived snapshot verbatim without relying on a current catalog ID',async()=>{
  const f=fixture({occupied:true}),c=f.context,asset=createFoodMotifAsset('dumpling-crescent');asset.id='archived-retired-custom-id';
  c.project.foodMotif=JSON.parse(JSON.stringify(asset));const snapshot=c.project.foodMotif.trace;
  const width=c.project.placement.widthMm,height=c.project.placement.heightMm;
  await c.runTrace({preserveSize:true});
  assert.equal(c.trace,snapshot);assert.equal(c.sourceTracedArtwork(activeArtwork(c.project)),snapshot);
  assert.equal(c.project.placement.widthMm,width);assert.equal(c.project.placement.heightMm,height);assert.equal(c.tracePending,false);
  assert.equal(f.calls.filter(item=>item==='canvas').length,0);
});
