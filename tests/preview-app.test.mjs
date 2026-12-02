import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createArtwork,hydrateProject,activeArtwork} from '../web/project-artwork.js';
import {cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing} from '../web/preview-core.js';
import {pickHandles} from '../web/pick-handles.js';
import {resizePickBox} from '../web/transform-core.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;const end=next.exec(tail);
  return tail.slice(0,end?end.index:tail.length);
}
const names=['geometry','photoPositionFrame','displayPosition','moveLogoTo','setDisplayPosition','pickGeometry','updateCamera','zoomPreview','fitProductPreview','focusLogoPreview','setSurfacePreview','toggleSurfaceEditing','prepareSurfaceEditing',
  'scenePoint','hitArtwork','selectionHandles','handleAt','startViewPan','corners','selectedArtworks','selectArtwork','selectAllArtwork','selectAllArtworkOnKey','selectionGeometry'];
const pointerStart=source.search(/canvas\.addEventListener\('pointer(?:enter|down)'/);
const pointerEnd=source.indexOf('async function proofBlob(',pointerStart);
assert.ok(pointerStart>=0&&pointerEnd>pointerStart);
const controllerSource=names.map(appFunction).join('\n')+'\n'+source.slice(pointerStart,pointerEnd);
const controlsSource=source.split('\n').filter(line=>line.includes("$('bowlSurfacePreview').onclick=")||line.includes("$('selectAllArtwork').onclick=")||line.includes("for(const [id,tool]of [['toolSelect'")||line.trim().startsWith("$('resetPlacement').onclick=")||line.trim().startsWith("$('zoomProduct').onclick=")||line.trim().startsWith("window.addEventListener('keydown'")||line.trim().startsWith("window.addEventListener('keyup'")).join('\n');
const zoomDisabledSource=source.split('\n').find(line=>line.includes("$('zoomLogo').disabled="));
const rawTrace={rings:[[[0,0],[100,0],[100,40],[0,40],[0,0]]],bounds:{minX:0,minY:0,maxX:100,maxY:40,width:100,height:40}};
const viewport={width:1100,height:700},photo={width:2000,height:1600};
function fixture(){
  const elements=new Map(),handlers=new Map(),windowHandlers=new Map(),calls=[],selectionCalls=[],errors=[];
  const element=id=>{if(!elements.has(id))elements.set(id,{id,open:false,hidden:false,disabled:false,textContent:'',style:{},editable:false,matches(){return this.editable;},classList:{toggle(){}},setAttribute(name,value){this[name]=value;}});return elements.get(id);};
  const captures=new Set();
  const canvas={width:0,height:0,style:{},matches:()=>false,focus(){documentStub.activeElement=canvas;},setPointerCapture(id){captures.add(id);},hasPointerCapture:id=>captures.has(id),releasePointerCapture(id){captures.delete(id);},getBoundingClientRect(){return {left:17,top:23,...viewport};},
    addEventListener(type,fn,options){if(!handlers.has(type))handlers.set(type,[]);handlers.get(type).push({fn,capture:options===true||options?.capture===true});}};
  const documentStub={activeElement:canvas,querySelector:()=>null,body:{classList:{toggle(){}}}};
  const objects=[createArtwork({id:'a',logoData:'data:image/png;base64,YQ==',placement:{...createArtwork().placement,widthMm:30,heightMm:12,x:15,y:-10,rotation:17}}),
    createArtwork({id:'b',logoData:'data:image/png;base64,Yg==',placement:{...createArtwork().placement,widthMm:20,heightMm:10,x:-35,y:25,rotation:-11}})];
  const project=hydrateProject({schema:'logo-workbench/2',id:'project',objects,activeObjectId:'a',revision:12,confirmed:{revision:12,person:'客户'}});
  const surfaceTool={active:false,dragging:false,activate(){this.active=true;calls.push('surface-activate');},deactivate(){this.active=false;calls.push('surface-deactivate');},draw(){calls.push('surface-draw');},sync(){}};
  const context=vm.createContext({canvas,window:{addEventListener(type,fn){if(!windowHandlers.has(type))windowHandlers.set(type,[]);windowHandlers.get(type).push(fn);}},document:documentStub,
    project,activeArtwork,trace:rawTrace,selectedProduct:{area:{x:.2,y:.25,width:.6,height:.5,rotationDeg:20},maxWidthMm:120,maxHeightMm:80},
    productImage:{naturalWidth:photo.width,naturalHeight:photo.height},zoom:1,viewCenter:null,viewPan:null,spacePanning:false,previewExpanded:false,previewPointerInside:false,
    scene:cameraScene(viewport,photo),drag:null,loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,objectSelected:true,selectedArtworkIds:new Set(),objectTransformMode:'scale',editorTool:'select',
    surfaceTool,arcTool:{active:false,dragging:false,deactivate(){this.active=false;calls.push('arc-deactivate');}},
    cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing,pickHandles,resizePickBox,
    clone:structuredClone,clamp:(n,a,b)=>Math.max(a,Math.min(b,n)),$:element,setText:(id,value)=>{element(id).textContent=value;},
    artworkEntries:()=>context.project.objects.filter(object=>object.logoData).map(object=>({object,trace:rawTrace})),
    traceTimer:null,traceGeneration:0,logoUploadGeneration:0,clearTimeout(){},tracedArtwork:object=>object.logoData?rawTrace:null,
    syncArtworkPreview:()=>calls.push('artwork-preview'),runTrace:async()=>calls.push('trace'),
    syncInputs:()=>calls.push('inputs'),syncStatus:()=>calls.push('status'),scheduleSave:()=>calls.push('save'),
    edited:reason=>{context.project.revision++;context.project.confirmed=null;calls.push(['edited',reason]);},
    errorToast:error=>errors.push(error),toast:message=>calls.push(['toast',message]),deleteArtworkOnKey:()=>false,
    requestAnimationFrame:fn=>fn(),
    renderStage:()=>{context.scene=cameraScene(viewport,photo,{zoom:context.zoom,center:context.viewCenter});calls.push('render');},
    endViewGesture(){},toggleLargePreview(){},
  });
  vm.runInContext(controllerSource+'\n'+controlsSource,context,{filename:'actual-preview-app-controller.js'});
  const selectArtwork=context.selectArtwork;context.selectArtwork=(...args)=>{selectionCalls.push(args[0]);return selectArtwork(...args);};
  const event=(type,values={})=>({type,button:0,pointerId:1,target:canvas,currentTarget:canvas,clientX:400,clientY:300,defaultPrevented:false,
    preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;},...values});
  const fire=(type,values={})=>{const e=event(type,values);for(const {fn}of [...(handlers.get(type)||[])].sort((a,b)=>Number(b.capture)-Number(a.capture))){fn(e);if(e.stopped)break;}return e;};
  const key=(type,values={})=>{const e=event(type,values);for(const fn of windowHandlers.get(type)||[])fn(e);return e;};
  const client=(x,y)=>({clientX:17+context.scene.ox+x*context.scene.scale,clientY:23+context.scene.oy+y*context.scene.scale});
  return {context,canvas,calls,selectionCalls,errors,element,handlers,fire,key,client,surfaceTool,
    disabled(){vm.runInContext('{const busy=loading||logoPending||tracePending;'+zoomDisabledSource+'}',context);return element('zoomLogo').disabled;},
    setCamera(zoom,center=null){context.zoom=zoom;context.viewCenter=center;context.renderStage();},
  };
}

test('zoom, photo pan, fit, and locating an already selected logo preserve every design field and confirmation',async()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project);
  c.zoomPreview(2,{x:120,y:430});near(c.zoom,2);
  f.fire('pointerdown',{button:1,clientX:500,clientY:350});f.fire('pointermove',{button:1,clientX:635,clientY:411});f.fire('pointerup',{button:1});
  assert.notEqual(c.viewCenter,null);c.fitProductPreview();near(c.zoom,1);assert.equal(c.viewCenter,null);
  await c.focusLogoPreview();assert.ok(c.zoom>=.5&&c.zoom<=12);
  assert.deepEqual(structuredClone(c.project),before);assert.deepEqual(f.errors,[]);
});

test('body dragging remains available after zoom and camera movement and maps CSS movement into exact millimetres',()=>{
  for(const zoom of [.5,2,12]){
    const f=fixture(),c=f.context;f.setCamera(zoom,{x:1120,y:730});
    const before=structuredClone(c.project.placement),g=c.geometry(),start=f.client(g.cx,g.cy),scale=c.scene.scale;
    const dxCss=36,dyCss=-24,dx=dxCss/scale,dy=dyCss/scale,a=g.area;
    const expectedX=before.x+(dx*Math.cos(a.angle)+dy*Math.sin(a.angle))/a.width*c.selectedProduct.maxWidthMm;
    const expectedY=before.y+(-dx*Math.sin(a.angle)+dy*Math.cos(a.angle))/a.height*c.selectedProduct.maxHeightMm;
    const down=f.fire('pointerdown',start);assert.equal(down.defaultPrevented,true);assert.equal(c.drag.mode,'move');assert.equal(c.viewPan,null,'a LOGO hit must retain object movement after background pan is added');
    f.fire('pointermove',{clientX:start.clientX+dxCss,clientY:start.clientY+dyCss});f.fire('pointerup',{clientX:start.clientX+dxCss,clientY:start.clientY+dyCss});
    near(c.project.placement.x,expectedX);near(c.project.placement.y,expectedY);
    for(const field of ['widthMm','heightMm','rotation'])assert.equal(c.project.placement[field],before[field],field);
    assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);assert.equal(c.drag,null);assert.equal(c.objectTransformMode,'scale');
  }
});

test('Space, middle button, and the pan tool move only the camera and do not start logo resize or movement',()=>{
  for(const kind of ['space','middle','tool']){
    const f=fixture(),c=f.context,before=structuredClone(c.project),oldScale=c.scene.scale;
    if(kind==='space'){const e=f.key('keydown',{code:'Space',key:' '});assert.equal(e.defaultPrevented,true);assert.equal(c.spacePanning,true);}
    if(kind==='tool')f.element('toolPan').onclick();
    const down=f.fire('pointerdown',{button:kind==='middle'?1:0,clientX:400,clientY:320});
    assert.equal(down.stopped,true);assert.equal(c.drag,null);assert.ok(c.viewPan);
    f.fire('pointermove',{clientX:530,clientY:365});f.fire('pointerup',{clientX:530,clientY:365});
    assert.notEqual(c.viewCenter,null);near(c.scene.scale,oldScale);assert.equal(c.viewPan,null);assert.deepEqual(structuredClone(c.project),before);
    if(kind==='space'){f.key('keyup',{code:'Space',key:' '});assert.equal(c.spacePanning,false);}
  }
});

test('view buttons return focus to the canvas and Space pans after a zoom-button focus when the pointer is over the preview',async()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project);
  for(const id of ['zoomIn','zoomOut','resetPlacement','fitProductView','zoomProduct','toolPan','toolSelect']){
    c.document.activeElement=f.element(id);f.element(id).onclick();assert.equal(c.document.activeElement,f.canvas,`${id} must restore preview keyboard control`);
  }
  c.document.activeElement=f.element('zoomLogo');await f.element('zoomLogo').onclick();assert.equal(c.document.activeElement,f.canvas);
  c.document.activeElement=f.element('zoomIn');f.fire('pointerenter');assert.equal(c.previewPointerInside,true);
  const down=f.key('keydown',{code:'Space',key:' '});assert.equal(down.defaultPrevented,true);assert.equal(c.document.activeElement,f.canvas);assert.equal(c.spacePanning,true);
  const g=c.geometry(),point=f.client(g.cx,g.cy),oldCenter={...c.scene.center};f.fire('pointerdown',point);assert.ok(c.viewPan);assert.equal(c.drag,null);
  f.fire('pointermove',{clientX:point.clientX+90,clientY:point.clientY+60});f.fire('pointerup',{clientX:point.clientX+90,clientY:point.clientY+60});f.key('keyup',{code:'Space',key:' '});
  assert.notDeepEqual({...c.scene.center},oldCenter);assert.equal(c.spacePanning,false);assert.deepEqual(structuredClone(c.project),before);
  f.fire('pointerleave');assert.equal(c.previewPointerInside,false);
});

test('Space remains text input in editable fields and is not intercepted outside the preview',()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project);f.fire('pointerenter');
  for(const id of ['orderNote','orderDetails','customerName','logoWidth','editableText']){
    const input=f.element(id);input.editable=true;c.document.activeElement=input;
    const down=f.key('keydown',{code:'Space',key:' ',target:input});assert.equal(down.defaultPrevented,false,id);assert.equal(c.spacePanning,false);assert.equal(c.document.activeElement,input);
  }
  f.fire('pointerleave');c.document.activeElement=f.element('zoomIn');assert.equal(f.key('keydown',{code:'Space',key:' '}).defaultPrevented,false);assert.equal(c.spacePanning,false);
  f.fire('pointerenter');c.document.querySelector=()=>({open:true});assert.equal(f.key('keydown',{code:'Space',key:' '}).defaultPrevented,false,'an open dialog owns its keyboard input');
  assert.deepEqual(structuredClone(c.project),before);
});

test('at 282% a product without any LOGO pans in all directions and can bring its upper rim back into view',()=>{
  const f=fixture(),c=f.context;for(const object of c.project.objects)object.logoData=null;c.trace=null;c.objectSelected=false;f.setCamera(2.82,{x:1000,y:900});
  const before=structuredClone(c.project),scale=c.scene.scale,upperRimY=240;
  assert.ok(c.scene.oy+upperRimY*scale<0,'the enlarged upper rim starts above the viewport');
  for(const [dx,dy]of [[170,0],[-210,0],[0,-90],[0,550]]){
    const oldCenter={...c.scene.center},start={clientX:550,clientY:350},down=f.fire('pointerdown',start);
    assert.equal(down.defaultPrevented,true);assert.ok(c.viewPan);assert.equal(c.drag,null);assert.equal(c.editorTool,'select');
    f.fire('pointermove',{clientX:start.clientX+dx,clientY:start.clientY+dy});f.fire('pointerup',{clientX:start.clientX+dx,clientY:start.clientY+dy});
    near(c.scene.center.x,oldCenter.x-dx/scale);near(c.scene.center.y,oldCenter.y-dy/scale);near(c.zoom,2.82);assert.equal(c.viewPan,null);
    assert.deepEqual(structuredClone(c.project),before);assert.equal(c.objectSelected,false);
  }
  assert.ok(c.scene.oy+upperRimY*scale>0&&c.scene.oy+upperRimY*scale<viewport.height,'dragging the enlarged product down reveals the upper rim without resizing it');
  assert.equal(f.calls.some(call=>Array.isArray(call)&&call[0]==='edited'),false);assert.equal(f.calls.includes('save'),false);
  f.element('fitProductView').onclick();near(c.zoom,1);assert.equal(c.viewCenter,null);assert.ok(c.scene.oy>=0&&c.scene.oy+photo.height*c.scene.scale<=viewport.height);assert.deepEqual(structuredClone(c.project),before);
});

test('dragging product background in selection mode preserves the selected LOGO and all design data, while a background click deselects',()=>{
  const f=fixture(),c=f.context;f.setCamera(2.82);const before=structuredClone(c.project),point=f.client(1200,1000),scale=c.scene.scale,oldCenter={...c.scene.center};
  assert.equal(c.hitArtwork(c.scenePoint(point)),undefined);
  f.fire('pointerdown',point);assert.ok(c.viewPan);assert.equal(c.drag,null);assert.equal(c.objectSelected,true,'selection remains while the gesture may become a pan');
  f.fire('pointermove',{clientX:point.clientX-110,clientY:point.clientY-85});assert.equal(c.objectSelected,true);
  f.fire('pointerup',{clientX:point.clientX-110,clientY:point.clientY-85});assert.equal(c.objectSelected,true);
  near(c.scene.center.x,oldCenter.x+110/scale);near(c.scene.center.y,oldCenter.y+85/scale);assert.deepEqual(structuredClone(c.project),before);assert.deepEqual(f.selectionCalls,[]);
  const click=f.client(1200,1000),clickCenter={...c.scene.center};f.fire('pointerdown',click);assert.equal(c.objectSelected,true);
  f.fire('pointermove',{clientX:click.clientX+2,clientY:click.clientY});assert.deepEqual({...c.scene.center},clickCenter,'sub-threshold pointer jitter must remain a click');f.fire('pointerup',{clientX:click.clientX+2,clientY:click.clientY});
  assert.equal(c.objectSelected,false);assert.deepEqual(structuredClone(c.project),before);assert.equal(c.objectTransformMode,'scale');
});

test('background panning belongs to its pointer and release, cancellation, or lost capture allows the next drag',()=>{
  for(const finish of ['pointerup','pointercancel','lostpointercapture']){
    const f=fixture(),c=f.context;f.setCamera(2.82);const before=structuredClone(c.project),point=f.client(1200,1000),startCenter={...c.scene.center};
    if(finish!=='pointerup'){f.fire('pointerdown',{...point,pointerId:6});f.fire(finish,{...point,pointerId:6});assert.equal(c.objectSelected,true,'canceled background clicks must preserve selection');assert.equal(c.viewPan,null);}
    f.fire('pointerdown',{...point,pointerId:7});assert.equal(c.viewPan.pointerId,7);
    f.fire('pointermove',{pointerId:8,clientX:point.clientX+200,clientY:point.clientY+200});assert.deepEqual({...c.scene.center},startCenter);
    f.fire('pointerup',{pointerId:8,...point});assert.equal(c.viewPan.pointerId,7,'unrelated pointer release must not end this pan');
    f.fire('pointermove',{pointerId:7,clientX:point.clientX+70,clientY:point.clientY-40});const movedCenter={...c.scene.center};assert.notDeepEqual(movedCenter,startCenter);
    f.fire(finish,{pointerId:7,clientX:point.clientX+70,clientY:point.clientY-40});assert.equal(c.viewPan,null);assert.equal(c.drag,null);assert.equal(c.objectSelected,true);
    const next=f.client(1200,1000);f.fire('pointerdown',{...next,pointerId:9});f.fire('pointermove',{pointerId:9,clientX:next.clientX-30,clientY:next.clientY+55});f.fire('pointerup',{pointerId:9,clientX:next.clientX-30,clientY:next.clientY+55});
    assert.notDeepEqual({...c.scene.center},movedCenter);assert.equal(c.viewPan,null);assert.deepEqual(structuredClone(c.project),before);assert.equal(c.objectSelected,true);
  }
});

test('locating an offscreen or unselected logo selects it without changing real placement, size, rotation, or confirmation',async()=>{
  const f=fixture(),c=f.context;c.objectSelected=false;c.project.placement.x=500;c.project.placement.y=-300;
  const before=structuredClone(c.project),g=c.geometry();await c.focusLogoPreview();
  assert.equal(c.objectSelected,true);near(c.scene.center.x,g.cx);near(c.scene.center.y,g.cy);
  assert.deepEqual(structuredClone(c.project),before);assert.equal(f.disabled(),false);
  c.project.objects[0].logoData=null;c.trace=null;c.objectSelected=false;
  const b=c.project.objects[1],placements=c.project.objects.map(object=>structuredClone(object.placement)),revision=c.project.revision,confirmation=structuredClone(c.project.confirmed);
  assert.equal(f.disabled(),false,'another valid logo must remain locatable when the current object is empty');
  await c.focusLogoPreview();assert.equal(c.project.activeObjectId,b.id);assert.ok(f.selectionCalls.includes(b.id));
  assert.deepEqual(c.project.objects.map(object=>structuredClone(object.placement)),placements);assert.equal(c.project.revision,revision);assert.deepEqual(structuredClone(c.project.confirmed),confirmation);
  for(const object of c.project.objects)object.logoData=null;c.trace=null;assert.equal(f.disabled(),true);
  c.productImage=null;assert.equal(f.disabled(),true);
});

test('activating the bowl tool or its checkbox only enters identity editing and never adds projection fields to a confirmed design',()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project);
  c.editorTool='pan';c.viewPan={pointerId:8};
  f.element('bowlSurfacePreview').onclick();assert.equal(f.surfaceTool.active,true);assert.deepEqual(structuredClone(c.project),before);
  assert.equal(c.editorTool,'select');assert.equal(c.viewPan,null);assert.equal(f.element('toolSelect')['aria-pressed'],'true');assert.equal(f.element('toolPan')['aria-pressed'],'false');
  f.element('bowlSurfacePreview').onclick();assert.equal(f.surfaceTool.active,false);assert.deepEqual(structuredClone(c.project),before);
  c.setSurfacePreview(true);assert.equal(f.surfaceTool.active,true);assert.equal(c.project.placement.surfacePreview,undefined);
  assert.deepEqual(structuredClone(c.project),before);
  const plain=c.geometry(),bounds=c.pickGeometry();near(plain.width,bounds.width);near(plain.height,bounds.height);
  c.setSurfacePreview(false);assert.equal(c.project.revision,before.revision);assert.deepEqual(structuredClone(c.project.confirmed),before.confirmed);
});

test('disabling a previously deformed surface is a real edit, while entering its tool never exposes ordinary resize handles',()=>{
  const f=fixture(),c=f.context;c.project.placement.surfacePreview={...SURFACE_DEFAULTS};
  const g=c.pickGeometry(),handle=c.selectionHandles(g)[0];assert.ok(c.handleAt(g,handle));
  f.surfaceTool.active=true;assert.equal(c.handleAt(g,handle),null);
  const p=f.client(g.cx+g.width*.35,g.cy),before=structuredClone(c.project.placement);f.fire('pointerdown',p);
  assert.equal(c.drag.mode,'move','body gestures must not become a normal resize/rotate while the bowl tool is active');f.fire('pointerup',p);
  assert.equal(c.objectTransformMode,'scale');assert.deepEqual(structuredClone(c.project.placement),before);assert.equal(c.project.revision,12);
  c.setSurfacePreview(false);assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);
});

test('clicking a selected logo without movement in the bowl tool never silently changes scale/rotation mode',()=>{
  const f=fixture(),c=f.context;f.surfaceTool.active=true;const before=structuredClone(c.project),g=c.geometry(),point=f.client(g.cx,g.cy);
  for(let i=0;i<3;i++){f.fire('pointerdown',point);f.fire('pointerup',point);assert.equal(c.objectTransformMode,'scale');}
  assert.deepEqual(structuredClone(c.project),before);
});

test('surface editing renders only its own handles while normal selection keeps the existing pick controls',()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project),draws=[];
  c.context=Object.fromEntries(['setTransform','clearRect','fillRect','save','restore','translate','scale','drawImage'].map(method=>[method,(...args)=>draws.push({method,args})]));
  c.devicePixelRatio=1;c.outlineView=false;c.drawArtwork=()=>draws.push({method:'artwork'});c.drawPickSelection=()=>draws.push({method:'pick-handles'});
  vm.runInContext(appFunction('renderStage'),c);
  f.surfaceTool.active=true;c.renderStage();assert.ok(f.calls.includes('surface-draw'));assert.equal(draws.some(draw=>draw.method==='pick-handles'),false);
  f.surfaceTool.active=false;draws.length=0;c.renderStage();assert.equal(draws.filter(draw=>draw.method==='pick-handles').length,1);
  assert.deepEqual(structuredClone(c.project),before);
});

test('ending photo pan redraws active surface or arc controls after the gesture is cleared without editing the project',()=>{
  for(const kind of ['surface','arc'])for(const finish of ['pointerup','pointercancel','lostpointercapture']){
    const f=fixture(),c=f.context,before=structuredClone(c.project),frames=[];let ordinaryHandles=0;
    c.context=Object.fromEntries(['setTransform','clearRect','fillRect','save','restore','translate','scale','drawImage'].map(method=>[method,()=>{}]));
    c.devicePixelRatio=1;c.outlineView=false;c.drawArtwork=()=>{};c.drawPickSelection=()=>ordinaryHandles++;
    const tool=kind==='surface'?c.surfaceTool:c.arcTool;tool.active=true;
    tool.draw=()=>frames.push({panActive:!!c.viewPan,dragActive:!!c.drag,handlesVisible:!c.viewPan&&!c.drag});
    vm.runInContext(appFunction('renderStage'),c);c.renderStage();assert.equal(frames.at(-1).handlesVisible,true);
    f.fire('pointerdown',{button:1,pointerId:7,clientX:430,clientY:350});
    f.fire('pointermove',{button:1,pointerId:7,clientX:530,clientY:420});
    assert.equal(frames.at(-1).panActive,true);assert.equal(frames.at(-1).handlesVisible,false,'editing controls are hidden while the photo is moving');
    const movingFrameCount=frames.length;f.fire(finish,{button:1,pointerId:7,clientX:530,clientY:420});
    assert.equal(c.viewPan,null);assert.ok(frames.length>movingFrameCount,`${kind} must repaint on ${finish}`);
    assert.deepEqual(frames.at(-1),{panActive:false,dragActive:false,handlesVisible:true});
    assert.equal(tool.active,true);assert.equal(ordinaryHandles,0);assert.deepEqual(structuredClone(c.project),before);
    assert.equal(f.calls.some(call=>Array.isArray(call)&&call[0]==='edited'),false);assert.equal(f.calls.includes('save'),false);
  }
});

test('ordinary selection still supports its existing click-to-rotate behavior outside the surface tool',()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project),g=c.geometry(),point=f.client(g.cx,g.cy);
  f.fire('pointerdown',point);f.fire('pointerup',point);assert.equal(c.objectTransformMode,'rotate');
  f.fire('pointerdown',point);f.fire('pointerup',point);assert.equal(c.objectTransformMode,'scale');
  assert.deepEqual(structuredClone(c.project),before);
});

test('the select-all button selects only artwork and exits shape tools without editing the design',()=>{
  const f=fixture(),c=f.context;
  c.project.objects.push(createArtwork({id:'empty'}));
  c.editorTool='pan';c.arcTool.active=true;c.surfaceTool.active=true;
  const before=structuredClone(c.project);
  f.element('selectAllArtwork').onclick();
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
  assert.equal(c.objectSelected,true);assert.equal(c.editorTool,'select');
  assert.equal(c.arcTool.active,false);assert.equal(c.surfaceTool.active,false);
  assert.equal(c.document.activeElement,f.canvas);
  assert.deepEqual(structuredClone(c.project),before);
  assert.equal(f.calls.some(call=>Array.isArray(call)&&call[0]==='edited'),false);
});

test('Ctrl+A and Cmd+A select all from the canvas while inputs and dialogs retain normal select-all',()=>{
  for(const modifier of ['ctrlKey','metaKey']){
    const f=fixture(),c=f.context,before=structuredClone(c.project);
    const event=f.fire('keydown',{key:'a',code:'KeyA',[modifier]:true});
    assert.equal(event.defaultPrevented,true);
    assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
    assert.deepEqual(structuredClone(c.project),before);
  }
  const rowFixture=fixture(),row={closest:selector=>selector==='#artworkList'?row:null};
  const rowEvent={key:'A',metaKey:true,target:row,preventDefault(){this.defaultPrevented=true;}};
  assert.equal(rowFixture.context.selectAllArtworkOnKey(rowEvent),true);
  assert.equal(rowEvent.defaultPrevented,true);
  assert.deepEqual(Array.from(rowFixture.context.selectedArtworks(),object=>object.id),['a','b']);
  for(const kind of ['input','textarea','contenteditable','button','dialog','hidden','busy']){
    const f=fixture(),c=f.context,before=structuredClone(c.project);
    const input=f.element(kind);input.editable=true;
    if(kind==='dialog')c.document.querySelector=()=>({open:true});
    if(kind==='hidden')f.element('workspaceView').hidden=true;
    if(kind==='busy')c.logoPending=true;
    const target=['dialog','hidden','busy'].includes(kind)?f.canvas:input;
    c.document.activeElement=target;
    const event=f.fire('keydown',{key:'a',code:'KeyA',ctrlKey:true,target});
    assert.equal(event.defaultPrevented,false,kind);
    assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a'],kind);
    assert.deepEqual(structuredClone(c.project),before);
  }
});

test('Shift clicks add and remove artwork and the final removal clears selection without editing placements',()=>{
  const f=fixture(),c=f.context,placements=c.project.objects.map(object=>structuredClone(object.placement));
  const click=object=>{const g=c.geometry(object.placement,rawTrace),point=f.client(g.cx,g.cy);f.fire('pointerdown',{...point,shiftKey:true});f.fire('pointerup',{...point,shiftKey:true});};
  click(c.project.objects[1]);
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
  click(c.project.objects[1]);
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a']);
  click(c.project.objects[0]);
  assert.equal(c.objectSelected,false);
  assert.deepEqual(Array.from(c.selectedArtworks()),[]);
  assert.deepEqual(c.project.objects.map(object=>structuredClone(object.placement)),placements);
  assert.equal(c.project.revision,12);assert.equal(c.project.confirmed.revision,12);
  assert.deepEqual(f.errors,[]);
});

test('dragging either selected LOGO translates the selected pair exactly at any zoom and preserves their shapes',()=>{
  for(const zoom of [.5,2,12])for(const hitId of ['a','b']){
    const f=fixture(),c=f.context;
    c.project.objects[0].placement.surfacePreview={...SURFACE_DEFAULTS,curve:.2};
    c.selectAllArtwork();
    c.project.objects.push(createArtwork({id:'unselected',logoData:'data:image/png;base64,Yw==',placement:{...createArtwork().placement,x:-100,y:80}}));
    f.setCamera(zoom,{x:1120,y:730});
    const before=c.project.objects.map(object=>structuredClone(object.placement));
    const object=c.project.objects.find(object=>object.id===hitId),g=c.geometry(object.placement,rawTrace),start=f.client(g.cx,g.cy),scale=c.scene.scale;
    const dxCss=42,dyCss=-27,dx=dxCss/scale,dy=dyCss/scale,a=g.area;
    const deltaX=(dx*Math.cos(a.angle)+dy*Math.sin(a.angle))/a.width*c.selectedProduct.maxWidthMm;
    const deltaY=(-dx*Math.sin(a.angle)+dy*Math.cos(a.angle))/a.height*c.selectedProduct.maxHeightMm;
    f.fire('pointerdown',start);assert.ok(c.drag);assert.equal(c.drag.mode,'move');
    assert.deepEqual(Array.from(c.selectedArtworks(),item=>item.id),['a','b']);
    f.fire('pointermove',{clientX:start.clientX+dxCss/2,clientY:start.clientY+dyCss/2});
    f.fire('pointermove',{clientX:start.clientX+dxCss,clientY:start.clientY+dyCss});
    f.fire('pointerup',{clientX:start.clientX+dxCss,clientY:start.clientY+dyCss});
    for(let index=0;index<2;index++){
      const placement=c.project.objects[index].placement;
      near(placement.x,before[index].x+deltaX);near(placement.y,before[index].y+deltaY);
      assert.deepEqual({...structuredClone(placement),x:before[index].x,y:before[index].y},before[index]);
    }
    assert.deepEqual(structuredClone(c.project.objects[2].placement),before[2]);
    near(c.project.objects[1].placement.x-c.project.objects[0].placement.x,before[1].x-before[0].x);
    near(c.project.objects[1].placement.y-c.project.objects[0].placement.y,before[1].y-before[0].y);
    assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);assert.equal(c.drag,null);
    assert.deepEqual(f.errors,[]);
  }
});

test('the joint selection bounds contain rotated and curved artwork and expose no resize or rotation handle',()=>{
  const f=fixture(),c=f.context;c.project.objects[0].placement.surfacePreview={...SURFACE_DEFAULTS,curve:.35};
  c.selectAllArtwork();const joint=c.selectionGeometry();assert.ok(joint);assert.equal(joint.angle,0);
  for(const object of c.selectedArtworks()){
    const g=surfaceBounds(c.geometry(object.placement,rawTrace),object.placement.surfacePreview);
    for(const point of c.corners(g)){
      assert.ok(Math.abs(point.x-joint.cx)<=joint.width/2+1e-7);
      assert.ok(Math.abs(point.y-joint.cy)<=joint.height/2+1e-7);
    }
  }
  for(const mode of ['scale','rotate']){
    c.objectTransformMode=mode;
    for(const handle of c.selectionHandles(joint))assert.equal(c.handleAt(joint,handle),null);
  }
});

test('arrow keys nudge every selected LOGO together in image coordinates without changing their spacing',()=>{
  for(const largeStep of [false,true]){
    const f=fixture(),c=f.context;c.selectAllArtwork();
    const frame=c.photoPositionFrame(),before=c.project.objects.map(object=>c.geometry(object.placement,rawTrace));
    const event=f.fire('keydown',{key:'ArrowRight',shiftKey:largeStep});assert.equal(event.defaultPrevented,true);
    c.project.objects.forEach((object,index)=>{const after=c.geometry(object.placement,rawTrace);near(after.cx,before[index].cx+(largeStep?1:.1)*frame.scaleX);near(after.cy,before[index].cy);near(after.width,before[index].width);near(after.height,before[index].height);near(after.angle,before[index].angle);});
    assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);
  }
});

test('product panning preserves a multiple selection and a background click clears every selection',()=>{
  const f=fixture(),c=f.context;c.selectAllArtwork();f.setCamera(2.82);
  const before=structuredClone(c.project),point=f.client(1500,1300);
  assert.equal(c.hitArtwork(c.scenePoint(point)),undefined);
  f.fire('pointerdown',point);f.fire('pointermove',{clientX:point.clientX+100,clientY:point.clientY-60});f.fire('pointerup',{clientX:point.clientX+100,clientY:point.clientY-60});
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
  assert.deepEqual(structuredClone(c.project),before);
  const blank=f.client(1500,1300);f.fire('pointerdown',blank);f.fire('pointerup',blank);
  assert.equal(c.objectSelected,false);assert.deepEqual(Array.from(c.selectedArtworks()),[]);
  assert.deepEqual(structuredClone(c.project),before);
});

test('an ordinary click in a multiple selection returns to editing that single object without altering its design',()=>{
  const f=fixture(),c=f.context;c.selectAllArtwork();
  const placements=c.project.objects.map(object=>structuredClone(object.placement)),object=c.project.objects[1],g=c.geometry(object.placement,rawTrace),point=f.client(g.cx,g.cy);
  f.fire('pointerdown',point);assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
  f.fire('pointerup',point);
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['b']);
  assert.equal(c.project.activeObjectId,'b');assert.equal(c.objectTransformMode,'scale');
  assert.deepEqual(c.project.objects.map(object=>structuredClone(object.placement)),placements);
  assert.equal(c.project.revision,12);assert.equal(c.project.confirmed.revision,12);
});

test('a multiple drag that returns to its origin restores both objects exactly and records just one edit',()=>{
  const f=fixture(),c=f.context;c.selectAllArtwork();
  const before=c.project.objects.map(object=>structuredClone(object.placement)),g=c.geometry(),point=f.client(g.cx,g.cy);
  f.fire('pointerdown',point);f.fire('pointermove',{clientX:point.clientX+60,clientY:point.clientY+30});
  f.fire('pointermove',point);f.fire('pointerup',point);
  c.project.objects.forEach((object,index)=>{near(object.placement.x,before[index].x);near(object.placement.y,before[index].y);});
  assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b']);
  assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);
});

test('canceling an unmoved group gesture preserves the multiple selection and all design fields',()=>{
  for(const finish of ['pointercancel','lostpointercapture']){
    const f=fixture(),c=f.context;c.selectAllArtwork();const before=structuredClone(c.project),g=c.geometry(),point=f.client(g.cx,g.cy);
    f.fire('pointerdown',point);f.fire(finish,point);
    assert.equal(c.drag,null);
    assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a','b'],finish);
    assert.deepEqual(structuredClone(c.project),before);
  }
});

test('Shift on an existing resize handle still scales from the center instead of changing the selection',()=>{
  const f=fixture(),c=f.context,g=c.pickGeometry(),handle=c.selectionHandles(g)[0],start=f.client(handle.x,handle.y),other=structuredClone(c.project.objects[1]);
  f.fire('pointerdown',{...start,shiftKey:true});
  assert.ok(c.drag);assert.equal(c.drag.mode,'resize');assert.deepEqual(Array.from(c.selectedArtworks(),object=>object.id),['a']);
  const end=f.client(handle.x-35*Math.cos(g.angle)+25*Math.sin(g.angle),handle.y-35*Math.sin(g.angle)-25*Math.cos(g.angle));
  f.fire('pointermove',{...end,shiftKey:true});f.fire('pointerup',{...end,shiftKey:true});
  const after=c.pickGeometry();near(after.cx,g.cx);near(after.cy,g.cy);
  assert.ok(after.width>g.width);assert.ok(after.height>g.height);
  assert.deepEqual(structuredClone(c.project.objects[1]),other);
  assert.equal(c.project.revision,13);assert.equal(c.project.confirmed,null);
});
