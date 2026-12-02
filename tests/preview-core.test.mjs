import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing} from '../web/preview-core.js';
import {composeArtwork} from '../web/artwork-core.js';
import {toHPGL,toSVG} from '../web/trace-core.js';
import {createArtwork,hydrateProject} from '../web/project-artwork.js';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const viewport={width:1100,height:700},image={width:2000,height:1800};
const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const trace={rings:[rect(0,0,100,20),rect(20,5,10,10)],bounds:{minX:0,minY:0,maxX:100,maxY:20,width:100,height:20}};

test('zoom keeps the photo point under the mouse fixed, including at either zoom limit',()=>{
  const original=cameraScene(viewport,image,{zoom:1.7,center:{x:500,y:800}}),snapshot=structuredClone(original),anchor={x:123,y:527};
  for(const factor of [.0001,.7,1.5,1000]){
    const camera=zoomCamera(original,factor,anchor),next=cameraScene(viewport,image,camera);
    near((anchor.x-original.ox)/original.scale,(anchor.x-next.ox)/next.scale);
    near((anchor.y-original.oy)/original.scale,(anchor.y-next.oy)/next.scale);
    assert.ok(camera.zoom>=.5&&camera.zoom<=12);
  }
  assert.deepEqual(original,snapshot);
});

test('panning moves photo coordinates by the requested CSS distance without changing scale',()=>{
  const scene=cameraScene(viewport,image,{zoom:3}),next=cameraScene(viewport,image,panCamera(scene,165,-72));
  near(next.ox-scene.ox,165);near(next.oy-scene.oy,-72);near(next.scale,scene.scale);
});

test('focus centers a rotated logo and leaves a visible margin around all four corners',()=>{
  const scene=cameraScene(viewport,image),bounds={cx:1100,cy:610,width:280,height:95,angle:.83},next=cameraScene(viewport,image,focusCamera(scene,bounds));
  near(bounds.cx*next.scale+next.ox,viewport.width/2);near(bounds.cy*next.scale+next.oy,viewport.height/2);
  for(const x of [-.5,.5])for(const y of [-.5,.5]){
    const px=bounds.cx+x*bounds.width*Math.cos(bounds.angle)-y*bounds.height*Math.sin(bounds.angle),py=bounds.cy+x*bounds.width*Math.sin(bounds.angle)+y*bounds.height*Math.cos(bounds.angle);
    assert.ok(px*next.scale+next.ox>=55&&px*next.scale+next.ox<=viewport.width-55);
    assert.ok(py*next.scale+next.oy>=55&&py*next.scale+next.oy<=viewport.height-55);
  }
});

test('surface projection bends long straight edges, preserves closure and leaves source contours untouched',()=>{
  const original=structuredClone(trace),ring=warpSurfaceRing(trace.rings[0],trace.bounds,SURFACE_DEFAULTS);
  assert.ok(ring.length>50,'long edges need intermediate samples to display curvature');
  assert.deepEqual(ring[0],ring.at(-1));
  const top=ring.filter(([x,y])=>y<0),middle=top.find(([x])=>Math.abs(x)<1e-10);
  assert.ok(middle);assert.ok(middle[1]<top[0][1]);
  assert.deepEqual(trace,original);
  const flat=warpSurfaceRing(trace.rings[0],trace.bounds,{...SURFACE_DEFAULTS,enabled:false});
  assert.deepEqual(flat,[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5],[-.5,-.5]]);
});

test('surface bounds contain every projected edge across allowed settings and keep holes independent',()=>{
  for(const curve of [-.55,0,.55])for(const compression of [.45,.72,1])for(const perspective of [-.25,0,.25]){
    const settings={enabled:true,curve,compression,perspective},g={cx:120,cy:80,width:300,height:70,angle:.5},bounds=surfaceBounds(g,settings);
    for(const ring of trace.rings)for(const [u,v]of warpSurfaceRing(ring,trace.bounds,settings)){
      assert.ok(Math.abs(u*g.width)<=bounds.width/2+1e-8);assert.ok(Math.abs(v*g.height)<=bounds.height/2+1e-8);
    }
    // Positive horizontal and vertical orientation even at the extremes: a
    // small rectangle around the centre must never fold or reverse winding.
    const p=warpSurfaceRing(rect(45,8,10,4),trace.bounds,settings);
    let area=0;for(let i=1;i<p.length;i++)area+=p[i-1][0]*p[i][1]-p[i][0]*p[i-1][1];
    assert.ok(area>0);
  }
});

test('saved preview settings reproduce the same projection while production SVG and PLT remain byte-identical',()=>{
  const placement={widthMm:50,heightMm:10,x:12,y:-3,rotation:17,color:'#777777',opacity:.8};
  const before=composeArtwork([{trace,placement}]);
  const object=createArtwork({id:'logo',logoData:'data:image/png;base64,test',placement:{...placement,surfacePreview:{...SURFACE_DEFAULTS}}});
  const restored=hydrateProject(JSON.parse(JSON.stringify({schema:'logo-workbench/2',objects:[object],activeObjectId:'logo'})));
  const after=composeArtwork([{trace,placement:restored.placement}]);
  const options={widthMm:before.bounds.width,heightMm:before.bounds.height,rotation:0};
  assert.equal(toSVG(before,options),toSVG(after,options));assert.equal(toHPGL(before,options).text,toHPGL(after,options).text);
  assert.deepEqual(warpSurfaceRing(trace.rings[0],trace.bounds,restored.placement.surfacePreview),warpSurfaceRing(trace.rings[0],trace.bounds,SURFACE_DEFAULTS));
});

test('invalid saved projection settings and invalid camera inputs are rejected',()=>{
  assert.equal(validateSurfacePreview(undefined),null);
  for(const s of [true,[],{enabled:'true'},{enabled:true,curve:2},{enabled:true,compression:0},{enabled:true,perspective:Infinity}])assert.throws(()=>validateSurfacePreview(s));
  assert.throws(()=>cameraScene({width:0,height:100},image));assert.throws(()=>zoomCamera(cameraScene(viewport,image),0));
});

const app=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const section=(a,b)=>app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a)));
function controller(){
  const elements=new Map(),handlers=new Map(),canvas={style:{},focus(){},setPointerCapture(){},getBoundingClientRect(){return {left:0,top:0};},addEventListener(name,fn,options){if(!handlers.has(name))handlers.set(name,[]);handlers.get(name).push({fn,capture:options===true});}};
  const project={activeObjectId:'logo',placement:{widthMm:50,heightMm:10},revision:7,confirmed:{revision:7}},object={id:'logo',logoData:'data:image/png;base64,test',placement:project.placement};
  project.objects=[object];
  const surfaceTool={active:false,dragging:false,activate(){this.active=true;},deactivate(){this.active=false;}};
  const c=vm.createContext({cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing,canvas,project,trace,surfaceTool,artworkEntries:()=>[{object,trace}],selectArtwork:async()=>{c.objectSelected=true;},zoom:1,viewCenter:null,viewPan:null,spacePanning:false,previewExpanded:false,drag:null,loading:false,logoPending:false,tracePending:false,productViewPending:false,objectSelected:true,objectTransformMode:'scale',editorTool:'select',scene:cameraScene(viewport,image),productImage:{naturalWidth:2000,naturalHeight:1800},arcTool:{active:false,dragging:false,deactivate(){}},geometry:()=>({cx:1100,cy:650,width:200,height:40,angle:0}),syncInputs(){},syncStatus(){},scheduleSave(){},deleteArtworkOnKey:()=>false,errorToast(error){throw error;},clamp:(n,a,b)=>Math.max(a,Math.min(b,n)),$(id){if(!elements.has(id))elements.set(id,{open:false,setAttribute(){}});return elements.get(id);},edited(){project.revision++;project.confirmed=null;},renderStage(){c.scene=cameraScene(viewport,image,{zoom:c.zoom,center:c.viewCenter});}});
  c.selectedArtworkIds=new Set();c.selectAllArtworkOnKey=()=>false;c.confirmationPending=false;
  vm.runInContext(section('function selectedArtworks(){','function selectAllArtwork(')+'\n'+section('function pickGeometry(){','function scenePoint(')+'\n'+section('function startViewPan(',"canvas.addEventListener('pointerdown'")+'\n'+section("canvas.addEventListener('pointerdown'",'async function proofBlob('),c);
  const fire=(type,values={})=>{const event={button:0,clientX:300,clientY:250,pointerId:1,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...values};for(const {fn}of [...(handlers.get(type)||[])].sort((a,b)=>Number(b.capture)-Number(a.capture))){fn(event);if(event.stopped)break;}return event;};
  return {c,project,fire,handlers};
}

test('actual view controls and middle-button panning preserve project dimensions and confirmation',async()=>{
  const {c,project,fire,handlers}=controller(),before=structuredClone(project);
  c.zoomPreview(2);await c.focusLogoPreview();assert.ok(c.zoom>1);c.fitProductPreview();assert.equal(c.zoom,1);
  let arcTouched=false;handlers.get('pointerdown').push({capture:true,fn(){arcTouched=true;}});
  const start=fire('pointerdown',{button:1});assert.equal(start.stopped,true);assert.equal(arcTouched,false);
  fire('pointermove',{clientX:410,clientY:300});assert.notEqual(c.viewCenter,null);fire('pointerup');assert.equal(c.viewPan,null);
  assert.deepEqual(project,before);
});

test('entering surface editing preserves identity while disabling an existing deformation invalidates confirmation once',()=>{
  const {c,project}=controller(),before=structuredClone(project);c.setSurfacePreview(true);
  assert.equal(c.surfaceTool.active,true);assert.deepEqual(project,before);assert.equal(project.placement.surfacePreview,undefined);
  project.placement.surfacePreview={...SURFACE_DEFAULTS};c.setSurfacePreview(false);
  assert.equal(project.revision,8);assert.equal(project.confirmed,null);assert.equal(project.placement.surfacePreview.enabled,false);
  assert.equal(project.placement.widthMm,50);assert.equal(project.placement.heightMm,10);
  c.loading=true;c.setSurfacePreview(true);assert.equal(project.placement.surfacePreview.enabled,false);assert.equal(project.revision,8);
});

test('switching product views stores the inner-wall effect separately and restores it only on that view',async()=>{
  const front={...SURFACE_DEFAULTS,curve:.4},side={...SURFACE_DEFAULTS,curve:-.2};
  const base={id:'bowl',catalogVersion:'test',views:[{id:'front',image:'front.png'},{id:'side',image:'side.png'}]};
  const project=hydrateProject({schema:'logo-workbench/2',id:'project',productId:'bowl',objects:[createArtwork({id:'logo',logoData:'png',placement:{...createArtwork().placement,surfacePreview:front}})],activeObjectId:'logo'});
  const c=vm.createContext({project,catalogVersion:'test',products:[base],selectedProduct:{...base,viewId:'front'},productImage:null,productViewPending:false,productGeneration:0,zoom:4,viewCenter:{x:20,y:30},viewPan:{},validateSurfacePreview,clone:structuredClone,loadImage:async()=>({naturalWidth:1000,naturalHeight:900}),document:{createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,test'})},artworkEntries:()=>[{object:project.objects[0]}],arcTool:{deactivate(){}},edited(){},syncStatus(){},setProductLabels(){},syncInputs(){},renderProductGrid(){},renderStage(){},toast(){}});
  vm.runInContext(section('function productView(', 'function setProductLabels(')+'\n'+section('async function selectProductView(', 'async function selectProduct('),c);
  await c.selectProductView('side');assert.equal(project.placement.surfacePreview,undefined);assert.deepEqual(project.objects[0].viewPlacements.front.surfacePreview,front);
  assert.equal(c.zoom,1);assert.equal(c.viewCenter,null);
  project.placement.surfacePreview=side;
  await c.selectProductView('front');assert.deepEqual(project.placement.surfacePreview,front);
  await c.selectProductView('side');assert.deepEqual(project.placement.surfacePreview,side);
});
