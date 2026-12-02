import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createArtwork, activeArtwork, hydrateProject } from '../web/project-artwork.js';
import { composeArtwork } from '../web/artwork-core.js';
import { curveTrace, validateArc, validateArcGlyphs } from '../web/arc-core.js';
import { toHPGL, toSVG } from '../web/trace-core.js';
import * as cutout from '../web/cutout-core.js';
import { SURFACE_DEFAULTS, validateSurfacePreview, surfaceBounds, warpSurfaceRing } from '../web/preview-core.js';
import { getColorArtworkImage as actualColorArtworkImage, warpSurfaceColorPixels } from '../web/color-artwork.js';
import {isGeneratedLogoName,suggestedLogoName,recognizedLogoName} from '../web/order-core.js';

const source = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
function appFunction(name) {
  const start = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
  assert.ok(start, `app function ${name} must exist`);
  const rest = source.slice(start.index), next = /\n(?:(?:async )?function |canvas\.addEventListener\()/g;
  next.lastIndex = 1;
  const end = next.exec(rest);
  return rest.slice(0, end ? end.index : rest.length);
}
const names = ['saveProject', 'scheduleSave', 'edited', 'sourceTracedArtwork', 'tracedArtwork', 'artworkEntries',
  'syncArtworkPreview', 'loadArtworkColor', 'ensureArtworkColor', 'setArtworkAppearance', 'applyLogoCleanup',
  'syncInputs', 'drawLogo', 'drawArtwork', 'productionArtwork', 'logoNameRecognitionPending','productionIssue', 'wrapProofText', 'confirmationValid', 'proofBlob', 'validateProject', 'restoreProject'];
const handlers = names.map(appFunction).join('\n');
const rect = (x, y, w, h) => [[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const rawTrace = { rings: [rect(0,0,4,2),rect(1,.5,1,1)], bounds: { minX:0,minY:0,maxX:4,maxY:2,width:4,height:2 } };
const uri = name => 'data:image/png;base64,' + Buffer.from(name).toString('base64');
function pixelsImage(name, colors, width = 4, height = 2) {
  return { name, naturalWidth: width, naturalHeight: height, width, height, data: new Uint8ClampedArray(colors.flat()) };
}
const coloredPixels = [[250,20,30,255],[255,255,255,255],[15,170,80,255],[20,60,230,255],[220,180,40,255],[0,0,0,0],[120,200,240,255],[30,30,30,255]];
const maskPixels = coloredPixels.map((_,i) => [0,0,0,i === 5 ? 0 : 255]);
function drawingContext(calls) {
  const ctx = { globalAlpha:1, globalCompositeOperation:'source-over',fillStyle:'', strokeStyle:'', font:'' }, stack=[];
  ctx.save=()=>{stack.push({globalAlpha:ctx.globalAlpha,globalCompositeOperation:ctx.globalCompositeOperation,fillStyle:ctx.fillStyle,strokeStyle:ctx.strokeStyle});calls.push({method:'save',args:[]});};
  ctx.restore=()=>{Object.assign(ctx,stack.pop());calls.push({method:'restore',args:[]});};
  for (const method of ['translate','rotate','scale','beginPath','moveTo','lineTo','closePath','clip','fill','stroke','fillRect','fillText']) {
    ctx[method] = (...args) => calls.push({ method, args, alpha:ctx.globalAlpha, fill:ctx.fillStyle,composite:ctx.globalCompositeOperation });
  }
  ctx.drawImage = (...args) => { ctx.lastImage = args[0]; calls.push({ method:'drawImage', args, alpha:ctx.globalAlpha,composite:ctx.globalCompositeOperation }); };
  ctx.measureText=text=>({width:String(text).length*18});
  ctx.getImageData = (x,y,width,height) => ({ width,height,data:ctx.lastImage.data.slice() });
  ctx.createImageData = (width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)});
  ctx.putImageData = image => { ctx.bitmap = { width:image.width,height:image.height,data:image.data.slice() }; };
  return ctx;
}
function fixture() {
  const elements = new Map(), timers = new Map(), writes = [], calls = [], drawCalls = [], loadCalls = [], images = new Map(), gates = new Map(), errors = [];
  let timer = 0;
  const el = id => {
    if (!elements.has(id)) elements.set(id, { id, value:'', hidden:false, disabled:false, checked:false, textContent:'', src:'', setAttribute(){} });
    return elements.get(id);
  };
  const objects = ['a','b'].map((id,index) => createArtwork({
    id, logoData:uri('mask-'+id), logoOriginalData:uri('source-'+id), logoColorData:uri('color-'+id),
    appearanceMode:'mono', logoName:'图案 '+id,
    placement:{ ...createArtwork().placement, x:index*30, rotation:index*18, color:index?'#dd2211':'#888888', opacity:.72 },
  }));
  const project = hydrateProject({ schema:'logo-workbench/2',id:'project-1',orderNo:'ORDER-1',customerName:'客户',objects,activeObjectId:'a',revision:8,confirmed:{revision:8,person:'客户'},updatedAt:'old' });
  for (const object of project.objects) {
    images.set(object.logoOriginalData,pixelsImage('original-'+object.id,coloredPixels));
    images.set(object.logoData,pixelsImage('mask-'+object.id,maskPixels));
    images.set(object.logoColorData,pixelsImage('color-'+object.id,coloredPixels));
  }
  const makeCanvas = () => {
    const ctx = drawingContext(drawCalls);
    return { width:0,height:0,getContext:()=>ctx,
      toDataURL() { return uri(JSON.stringify({width:ctx.bitmap.width,height:ctx.bitmap.height,data:[...ctx.bitmap.data]})); },
      toBlob(callback,type) { calls.push(['blob',type]); callback(new Blob(['proof'],{type})); },
    };
  };
  const context = vm.createContext({
    project,createArtwork,activeArtwork,hydrateProject,composeArtwork,curveTrace,validateArc,validateArcGlyphs,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing,isGeneratedLogoName,suggestedLogoName,recognizedLogoName,
    extractLogoPixels:cutout.extractLogoPixels,colorizeLogoMask:cutout.colorizeLogoMask,
    structuredClone,clone:structuredClone,now:()=> '2026-12-01T02:00:00Z',round:(n,d=2)=>Math.round(n*10**d)/10**d,
    $:el,setText:(id,text)=>{el(id).textContent=text;},document:{createElement:makeCanvas},
    ImageData:class {constructor(data,width,height){Object.assign(this,{data,width,height});}},
    artworkColorImages:new Map(),colorImageLoads:new Map(),
    artworkTraces:new Map(project.objects.map(object=>[object.id,{data:object.logoData,options:JSON.stringify(object.traceOptions),trace:rawTrace}])),
    loading:false,confirmationPending:false,logoPending:false,tracePending:false,productViewPending:false,storageErrorShown:false,saveTimer:null,logoUploadGeneration:4,traceGeneration:0,
    restoreGeneration:0,traceTimer:null,productGeneration:0,drag:null,objectSelected:true,selectedArtworkIds:new Set(),objectTransformMode:'scale',logoImage:null,
    logoEditor:{close(){}},textLogoEditor:{close(){}},foodMotifPicker:{close(){}},arcTool:{deactivate(){}},surfaceTool:{active:false,dragging:false,deactivate(){},sync(){}},products:[],customProducts:[],availableProducts:()=>[],renderProductViews(){},
    trace:rawTrace,scene:{scale:1},
    selectedProduct:{name:'白色餐盘',viewLabel:'正面'},productImage:{name:'product',naturalWidth:400,naturalHeight:300},
    displayPosition:()=>({x:context.project.placement.x,y:context.project.placement.y}),
    geometry:(placement,t)=>({cx:100+placement.x,cy:100+placement.y,width:placement.widthMm*2,height:placement.heightMm*2,angle:placement.rotation*Math.PI/180}),
    syncStatus:()=>calls.push('status'),renderStage:()=>calls.push('stage'),renderArtworkList:()=>calls.push('list'),endDrag:()=>calls.push('end-drag'),fitLogo:()=>calls.push('fit'),
    toast:message=>calls.push(['toast',message]),errorToast:error=>errors.push(error),
    clearTimeout:id=>timers.delete(id),setTimeout:(callback,delay)=>{timers.set(++timer,{callback,delay});return timer;},
    db:async(action,store,value)=>writes.push({action,store,value:structuredClone(value)}),
    logoNameJobs:new WeakMap(),placementIssue:()=>'',validateTextRecipe(){},
    getColorArtworkImage:(image,sourceTrace,trace,placement)=>{
      calls.push(['texture',image.name,sourceTrace,trace,placement]);
      return {image,x:0,y:0,width:image.naturalWidth,height:image.naturalHeight};
    },
    loadImage:async data=>{
      loadCalls.push(data);
      if(gates.has(data))return gates.get(data);
      if(images.has(data))return images.get(data);
      try {
        const decoded=JSON.parse(Buffer.from(data.split(',')[1],'base64').toString());
        return pixelsImage('generated',Array.from({length:decoded.width*decoded.height},(_,i)=>decoded.data.slice(i*4,i*4+4)),decoded.width,decoded.height);
      } catch { throw new Error('decode failed'); }
    },
    runTrace:async()=>{calls.push(['trace',context.project.logoData]);context.trace=rawTrace;},
  });
  vm.runInContext(handlers,context,{filename:'actual-color-app-functions.js'});
  return { context,elements,el,timers,writes,calls,drawCalls,loadCalls,images,gates,errors,makeCanvas,
    async save(){const pending=[...timers.values()];timers.clear();for(const entry of pending)await entry.callback();},
    token(){return {projectId:context.project.id,objectId:context.project.activeObjectId,generation:context.logoUploadGeneration};},
  };
}
function productionFiles(c) {
  const combined=c.productionArtwork(),size={widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0};
  return { plt:toHPGL(combined,size).text,svg:toSVG(combined,size) };
}

test('switching one object to original color waits for its bitmap, invalidates confirmation, saves, and preserves production geometry',async()=>{
  const f=fixture(),c=f.context,before=productionFiles(c),a=c.project.objects[0],b=structuredClone(c.project.objects[1]);
  let resolve;f.gates.set(a.logoColorData,new Promise(done=>resolve=done));
  const pending=c.setArtworkAppearance('color');
  assert.equal(c.logoPending,true);assert.equal(a.appearanceMode,'mono');assert.equal(c.project.confirmed.revision,8);
  resolve(f.images.get(a.logoColorData));await pending;
  assert.equal(a.appearanceMode,'color');assert.equal(c.project.revision,9);assert.equal(c.project.confirmed,null);assert.equal(c.logoPending,false);
  assert.equal(f.el('logoAppearance').value,'color');assert.equal(f.el('logoPreview').src,a.logoColorData);
  assert.deepEqual(structuredClone(c.project.objects[1]),b);
  assert.deepEqual(productionFiles(c),before,'display mode must not change PLT/SVG contour geometry');
  await f.save();const record=f.writes.find(write=>write.store==='projects').value;
  assert.equal(record.objects[0].appearanceMode,'color');assert.equal(record.objects[0].logoColorData,a.logoColorData);
  const restored=hydrateProject(JSON.parse(JSON.stringify(record)));
  assert.equal(restored.appearanceMode,'color');assert.equal(restored.logoData,a.logoData);
  const colorData=a.logoColorData;await c.setArtworkAppearance('mono');
  assert.equal(a.logoColorData,colorData,'switching back must keep the frozen color asset');assert.equal(f.el('logoPreview').src,a.logoData);
  assert.deepEqual(productionFiles(c),before);
});

test('a failed original-color decode rolls back the selector and leaves the old design confirmed',async()=>{
  const f=fixture(),c=f.context,a=c.project.objects[0],before=structuredClone(c.project);
  f.el('logoAppearance').value='color';f.gates.set(a.logoColorData,Promise.reject(new Error('decode failed')));
  await assert.rejects(c.setArtworkAppearance('color'),/decode failed/);
  assert.deepEqual(structuredClone(c.project),before);assert.equal(c.logoPending,false);assert.equal(f.el('logoAppearance').value,'mono');
  assert.equal(c.artworkColorImages.has(a.logoColorData),false);assert.equal(c.colorImageLoads.has(a.logoColorData),false);
});

test('color decode shares pending work, scales oversized imports to trace resolution, and keeps normal images unchanged',async()=>{
  const f=fixture(),c=f.context,data=uri('large-color');let resolve;
  const original={name:'large-color',naturalWidth:4800,naturalHeight:2400,data:new Uint8ClampedArray([255,255,255,255])};
  f.gates.set(data,new Promise(done=>resolve=done));
  const first=c.loadArtworkColor(data),second=c.loadArtworkColor(data);
  assert.equal(f.loadCalls.filter(value=>value===data).length,1);assert.equal(c.colorImageLoads.has(data),true);
  resolve(original);const [a,b]=await Promise.all([first,second]);
  assert.equal(a,b);assert.equal(a.width,2400);assert.equal(a.height,1200);assert.equal(c.artworkColorImages.get(data),a);
  assert.equal(c.colorImageLoads.has(data),false);
  const scaled=f.drawCalls.find(call=>call.method==='drawImage'&&call.args[0]===original);
  assert.deepEqual(scaled.args.slice(1),[0,0,2400,1200]);
  assert.equal(await c.loadArtworkColor(data),a);assert.equal(f.loadCalls.filter(value=>value===data).length,1);
  const ordinary=c.project.logoColorData,image=f.images.get(ordinary);
  assert.equal(await c.loadArtworkColor(ordinary),image,'normal bitmaps must retain the original decoded object');
});

test('busy, empty, unfinished, text, and unchanged objects cannot change appearance or revision',async()=>{
  const cases=[...['loading','logoPending','tracePending','productViewPending'].map(flag=>f=>{f.context[flag]=true;}),
    f=>{f.context.project.logoData=null;},f=>{f.context.project.logoNeedsCleanup=true;},f=>{f.context.project.logoSource='text';}];
  for(const configure of cases){
    const f=fixture();configure(f);const before=structuredClone(f.context.project);
    await f.context.setArtworkAppearance('color');assert.deepEqual(structuredClone(f.context.project),before);assert.equal(f.loadCalls.length,0);
  }
  const f=fixture(),before=structuredClone(f.context.project);await f.context.setArtworkAppearance('mono');
  assert.deepEqual(structuredClone(f.context.project),before);await assert.rejects(f.context.setArtworkAppearance('other'),/单色标|彩标/);
});

test('historic original-color recovery copies the frozen mask, not a new threshold selection, and preserves white ink',async()=>{
  const f=fixture(),c=f.context,a=c.project.objects[0];a.logoColorData=null;
  const original=structuredClone(f.images.get(a.logoOriginalData)),mask=structuredClone(f.images.get(a.logoData));
  a.logoEdit={mode:'dark',threshold:1};
  const recovered=await c.ensureArtworkColor(a),image=c.artworkColorImages.get(recovered);
  assert.equal(image.data[7],255,'a frozen white pixel remains visible even though a new dark threshold would reject it');
  assert.deepEqual([...image.data.slice(4,8)],[255,255,255,255]);
  for(let i=0;i<8;i++)assert.equal(image.data[i*4+3],mask.data[i*4+3]);
  assert.deepEqual(f.images.get(a.logoOriginalData),original);assert.deepEqual(f.images.get(a.logoData),mask);
  assert.equal(a.logoData,uri('mask-a'));assert.equal(a.logoColorData,recovered);
  const missing=fixture();missing.context.project.logoColorData=null;missing.context.project.logoOriginalData=null;
  await assert.rejects(missing.context.ensureArtworkColor(missing.context.project.objects[0]),/原稿|抠图/);
});

test('drawing uses each object’s own bitmap within its transformed even-odd outline; mono and outline viewing stay vector',()=>{
  const f=fixture(),c=f.context,a=c.project.objects[0],b=c.project.objects[1];a.appearanceMode='color';a.placement.rotation=37;
  const image=f.images.get(a.logoColorData);c.artworkColorImages.set(a.logoColorData,image);
  const ctx=drawingContext(f.drawCalls);c.drawArtwork(ctx);
  const draws=f.drawCalls.filter(call=>call.method==='drawImage');assert.equal(draws.length,1);assert.equal(draws[0].args[0],image);assert.equal(draws[0].alpha,a.placement.opacity);
  assert.deepEqual(f.drawCalls.find(call=>call.method==='clip').args,['evenodd']);
  assert.ok(f.drawCalls.findIndex(call=>call.method==='clip')<f.drawCalls.findIndex(call=>call.method==='drawImage'));
  assert.equal(f.drawCalls.filter(call=>call.method==='fill').length,1);assert.equal(f.drawCalls.find(call=>call.method==='fill').fill,b.placement.color);
  assert.ok(f.drawCalls.some(call=>call.method==='rotate'&&call.args[0]===a.placement.rotation*Math.PI/180));
  assert.ok(f.drawCalls.some(call=>call.method==='rotate'&&call.args[0]===b.placement.rotation*Math.PI/180));
  assert.deepEqual([...image.data.slice(4,8)],[255,255,255,255]);
  b.appearanceMode='color';const secondImage=f.images.get(b.logoColorData);c.artworkColorImages.set(b.logoColorData,secondImage);f.drawCalls.length=0;
  c.drawArtwork(ctx);assert.deepEqual(f.drawCalls.filter(call=>call.method==='drawImage').map(call=>call.args[0]),[image,secondImage],'two color objects must not reuse the active object’s bitmap');
  f.drawCalls.length=0;c.drawArtwork(ctx,{outline:true});assert.equal(f.drawCalls.filter(call=>call.method==='drawImage').length,0);assert.equal(f.drawCalls.filter(call=>call.method==='stroke').length,2);
  assert.equal(f.drawCalls.filter(call=>call.method==='restore').length,2);
});

test('bowl-surface color uses its actual UV descriptor and warped clip while white stays source-over',t=>{
  const f=fixture(),c=f.context,a=c.project.objects[0],surface={...SURFACE_DEFAULTS};a.appearanceMode='color';a.placement.surfacePreview=surface;
  const white=pixelsImage('white-color',Array.from({length:8},()=>[255,255,255,255]));c.artworkColorImages.set(a.logoColorData,white);
  const previousDocument=globalThis.document;globalThis.document=c.document;t.after(()=>{if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;});
  c.getColorArtworkImage=actualColorArtworkImage;
  const expected=warpSurfaceColorPixels(white,rawTrace,rawTrace,a.placement),g=c.geometry(a.placement,rawTrace),calls=[],ctx=drawingContext(calls);
  c.drawLogo(ctx,g,{itemTrace:rawTrace,placement:a.placement,artwork:a});
  const draw=calls.find(call=>call.method==='drawImage');assert.ok(draw);assert.equal(draw.composite,'source-over');
  assert.deepEqual(draw.args.slice(1),[expected.drawRect.x*g.width,expected.drawRect.y*g.height,expected.drawRect.width*g.width,expected.drawRect.height*g.height]);
  assert.deepEqual(calls.find(call=>call.method==='clip').args,['evenodd']);
  const first=warpSurfaceRing(rawTrace.rings[0],rawTrace.bounds,surface)[0];
  assert.deepEqual(calls.find(call=>call.method==='moveTo').args,[first[0]*g.width,first[1]*g.height]);
  const bitmap=draw.args[0].getContext('2d').bitmap;
  assert.ok([...bitmap.data].some((value,i)=>i%4===3&&value>0));
  for(let i=0;i<bitmap.data.length;i+=4)if(bitmap.data[i+3])assert.deepEqual([...bitmap.data.slice(i,i+3)],[255,255,255]);
  a.appearanceMode='mono';calls.length=0;c.drawLogo(ctx,g,{itemTrace:rawTrace,placement:a.placement,artwork:a});
  assert.equal(calls.find(call=>call.method==='fill').composite,'multiply');assert.equal(calls.some(call=>call.method==='drawImage'),false);
  assert.equal(ctx.globalCompositeOperation,'source-over','compositing mode must be restored for the next object');
});

test('PNG proof awaits color decoding before drawing and uses the same colored artwork path',async()=>{
  const f=fixture(),c=f.context,a=c.project.objects[0];a.appearanceMode='color';let resolve;
  f.gates.set(a.logoColorData,new Promise(done=>resolve=done));const pending=c.proofBlob();
  await Promise.resolve();assert.equal(f.drawCalls.length,0,'proof must not render a blank color object while decode is pending');
  resolve(f.images.get(a.logoColorData));const blob=await pending;
  assert.equal(blob.type,'image/png');assert.ok(f.drawCalls.some(call=>call.method==='drawImage'&&call.args[0]===f.images.get(a.logoColorData)));
  assert.deepEqual(f.calls.find(call=>Array.isArray(call)&&call[0]==='blob'),['blob','image/png']);
});

test('proof generation refuses an order edited while its color bitmap was loading',async()=>{
  const f=fixture(),c=f.context,a=c.project.objects[0];a.appearanceMode='color';let resolve;
  f.gates.set(a.logoColorData,new Promise(done=>resolve=done));const pending=c.proofBlob();c.project.revision++;
  resolve(f.images.get(a.logoColorData));await assert.rejects(pending,/版本|变化|重新/);assert.equal(f.drawCalls.length,0);
});

test('applying color cleanup freezes both assets only after successful decode, and failed input leaves the previous design intact',async()=>{
  const f=fixture(),c=f.context,newColor=uri('new-color'),newMask=uri('new-mask'),original=structuredClone(c.project);let resolve;
  f.gates.set(newColor,new Promise(done=>resolve=done));
  const payload={source:uri('new-source'),settings:{mode:'alpha'},token:f.token(),dataUrl:newMask,colorDataUrl:newColor,appearanceMode:'color'};
  const pending=c.applyLogoCleanup(payload);assert.deepEqual(structuredClone(c.project),original,'unloaded color cannot replace the current frozen design');
  resolve(pixelsImage('new-color',coloredPixels));await pending;
  assert.equal(c.project.logoData,newMask);assert.equal(c.project.logoColorData,newColor);assert.equal(c.project.appearanceMode,'color');assert.equal(c.project.confirmed,null);assert.equal(c.logoPending,false);
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='trace'&&call[1]===newMask));
  const failed=fixture(),before=structuredClone(failed.context.project),badColor=uri('decode-error');failed.gates.set(badColor,Promise.reject(new Error('decode failed')));
  await assert.rejects(failed.context.applyLogoCleanup({...payload,token:failed.token(),colorDataUrl:badColor}),/decode failed/);
  assert.deepEqual(structuredClone(failed.context.project),before);assert.equal(failed.context.logoPending,false);
  for(const patch of [{appearanceMode:'invalid'},{colorDataUrl:null}]){
    const invalid=fixture(),before=structuredClone(invalid.context.project),generation=invalid.context.logoUploadGeneration;
    await assert.rejects(invalid.context.applyLogoCleanup({...payload,...patch,token:invalid.token()}));
    assert.deepEqual(structuredClone(invalid.context.project),before);assert.equal(invalid.context.logoPending,false);assert.equal(invalid.context.logoUploadGeneration,generation);
  }
});

test('applying a refined cutout persists the matching production boundary and subpixel settings on that object',async()=>{
  for(const refinement of ['fine','smooth','none',undefined]){
    const f=fixture(),c=f.context,beforeOther=structuredClone(c.project.objects[1]);
    const settings={mode:'dark',threshold:180,...(refinement?{edgeRefinement:refinement}:{})};
    await c.applyLogoCleanup({source:uri('source'),settings,token:f.token(),dataUrl:uri('mask'),appearanceMode:'mono'});
    const refined=refinement==='fine'||refinement==='smooth';
    assert.equal(c.project.traceOptions.threshold,refined?128:200);
    assert.equal(c.project.traceOptions.subpixel,refined);
    assert.equal(c.project.traceOptions.simplify,refined ? .08 : .25);
    assert.equal(c.project.traceOptions.speckle,0);
    assert.deepEqual(structuredClone(c.project.objects[1]),beforeOther);
    const restored=hydrateProject(JSON.parse(JSON.stringify(c.project)));
    assert.deepEqual(restored.traceOptions,structuredClone(c.project.traceOptions));
    assert.deepEqual(restored.logoEdit,settings);
  }
});

test('project validation rejects unsupported appearance and corrupt color assets while accepting legacy monochrome data',()=>{
  const f=fixture(),c=f.context;c.validateProject(c.project);
  const valid=structuredClone(c.project);valid.objects[0].appearanceMode='color';assert.doesNotThrow(()=>c.validateProject(valid));
  for(const mode of ['invalid','',null,false,1]){const value=structuredClone(valid);value.objects[0].appearanceMode=mode;assert.throws(()=>c.validateProject(value),/效果/);}
  for(const logoColorData of [null,'https://example.com/logo.png','data:image/jpeg;base64,AA==',123]){
    const value=structuredClone(valid);value.objects[0].logoColorData=logoColorData;assert.throws(()=>c.validateProject(value),/彩标/);
  }
  const text=structuredClone(valid);text.objects[0].logoSource='text';assert.throws(()=>c.validateProject(text),/文字|彩标/);
});

test('restoring a color draft waits for its frozen original-color bitmap and retains object selection',async()=>{
  const f=fixture(),c=f.context,packet=structuredClone(c.project);packet.id='restored-order';packet.confirmed=null;packet.objects[0].appearanceMode='color';let resolve;
  const data=packet.objects[0].logoColorData;f.gates.set(data,new Promise(done=>resolve=done));
  const restoring=c.restoreProject(packet);
  await Promise.resolve();await Promise.resolve();
  assert.equal(c.loading,true);assert.equal(c.project.id,packet.id);assert.equal(c.artworkColorImages.has(data),false);
  resolve(f.images.get(data));await restoring;
  assert.equal(c.loading,false);assert.equal(c.project.activeObjectId,'a');assert.equal(c.project.appearanceMode,'color');
  assert.equal(c.artworkColorImages.get(data),f.images.get(data));assert.equal(f.el('logoPreview').src,data);
});
