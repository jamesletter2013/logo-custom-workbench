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
  'scenePoint','hitArtwork','selectionHandles','handleAt'];
const pointerStart=source.indexOf("canvas.addEventListener('pointerdown'");
const pointerEnd=source.indexOf('async function proofBlob(',pointerStart);
assert.ok(pointerStart>=0&&pointerEnd>pointerStart);
const controllerSource=names.map(appFunction).join('\n')+'\n'+source.slice(pointerStart,pointerEnd);
const controlsSource=source.split('\n').filter(line=>line.includes("$('bowlSurfacePreview').onclick=")||line.includes("for(const [id,tool]of [['toolSelect'")||line.trim().startsWith("window.addEventListener('keydown'")||line.trim().startsWith("window.addEventListener('keyup'")).join('\n');
const zoomDisabledSource=source.split('\n').find(line=>line.includes("$('zoomLogo').disabled="));
const rawTrace={rings:[[[0,0],[100,0],[100,40],[0,40],[0,0]]],bounds:{minX:0,minY:0,maxX:100,maxY:40,width:100,height:40}};
const viewport={width:1100,height:700},photo={width:2000,height:1600};
function fixture(){
  const elements=new Map(),handlers=new Map(),windowHandlers=new Map(),calls=[],selectionCalls=[],errors=[];
  const element=id=>{if(!elements.has(id))elements.set(id,{id,open:false,hidden:false,disabled:false,textContent:'',style:{},classList:{toggle(){}},setAttribute(name,value){this[name]=value;}});return elements.get(id);};
  const canvas={width:0,height:0,style:{},focus(){documentStub.activeElement=canvas;},setPointerCapture(){},releasePointerCapture(){},getBoundingClientRect(){return {left:17,top:23,...viewport};},
    addEventListener(type,fn,options){if(!handlers.has(type))handlers.set(type,[]);handlers.get(type).push({fn,capture:options===true||options?.capture===true});}};
  const documentStub={activeElement:canvas,querySelector:()=>null,body:{classList:{toggle(){}}}};
  const objects=[createArtwork({id:'a',logoData:'data:image/png;base64,YQ==',placement:{...createArtwork().placement,widthMm:30,heightMm:12,x:15,y:-10,rotation:17}}),
    createArtwork({id:'b',logoData:'data:image/png;base64,Yg==',placement:{...createArtwork().placement,widthMm:20,heightMm:10,x:-35,y:25,rotation:-11}})];
  const project=hydrateProject({schema:'logo-workbench/2',id:'project',objects,activeObjectId:'a',revision:12,confirmed:{revision:12,person:'客户'}});
  const surfaceTool={active:false,dragging:false,activate(){this.active=true;calls.push('surface-activate');},deactivate(){this.active=false;calls.push('surface-deactivate');},draw(){calls.push('surface-draw');},sync(){}};
  const context=vm.createContext({canvas,window:{addEventListener(type,fn){if(!windowHandlers.has(type))windowHandlers.set(type,[]);windowHandlers.get(type).push(fn);}},document:documentStub,
    project,activeArtwork,trace:rawTrace,selectedProduct:{area:{x:.2,y:.25,width:.6,height:.5,rotationDeg:20},maxWidthMm:120,maxHeightMm:80},
    productImage:{naturalWidth:photo.width,naturalHeight:photo.height},zoom:1,viewCenter:null,viewPan:null,spacePanning:false,previewExpanded:false,
    scene:cameraScene(viewport,photo),drag:null,loading:false,logoPending:false,tracePending:false,productViewPending:false,objectSelected:true,objectTransformMode:'scale',editorTool:'select',
    surfaceTool,arcTool:{active:false,dragging:false,deactivate(){this.active=false;calls.push('arc-deactivate');}},
    cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing,pickHandles,resizePickBox,
    clone:structuredClone,clamp:(n,a,b)=>Math.max(a,Math.min(b,n)),$:element,setText:(id,value)=>{element(id).textContent=value;},
    artworkEntries:()=>context.project.objects.filter(object=>object.logoData).map(object=>({object,trace:rawTrace})),
    selectArtwork:async id=>{selectionCalls.push(id);context.project.activeObjectId=id;context.trace=context.project.logoData?rawTrace:null;context.objectSelected=true;context.objectTransformMode='scale';},
    syncInputs:()=>calls.push('inputs'),syncStatus:()=>calls.push('status'),scheduleSave:()=>calls.push('save'),
    edited:reason=>{context.project.revision++;context.project.confirmed=null;calls.push(['edited',reason]);},
    errorToast:error=>errors.push(error),toast:message=>calls.push(['toast',message]),deleteArtworkOnKey:()=>false,
    requestAnimationFrame:fn=>fn(),
    renderStage:()=>{context.scene=cameraScene(viewport,photo,{zoom:context.zoom,center:context.viewCenter});calls.push('render');},
    endViewGesture(){},toggleLargePreview(){},
  });
  vm.runInContext(controllerSource+'\n'+controlsSource,context,{filename:'actual-preview-app-controller.js'});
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
    const down=f.fire('pointerdown',start);assert.equal(down.defaultPrevented,true);assert.equal(c.drag.mode,'move');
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

test('ordinary selection still supports its existing click-to-rotate behavior outside the surface tool',()=>{
  const f=fixture(),c=f.context,before=structuredClone(c.project),g=c.geometry(),point=f.client(g.cx,g.cy);
  f.fire('pointerdown',point);f.fire('pointerup',point);assert.equal(c.objectTransformMode,'rotate');
  f.fire('pointerdown',point);f.fire('pointerup',point);assert.equal(c.objectTransformMode,'scale');
  assert.deepEqual(structuredClone(c.project),before);
});
