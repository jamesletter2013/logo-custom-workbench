import {traceRaster,toHPGL,toSVG} from './trace-core.js';
import {AI_LOGO_TRACE_OPTIONS,fetchAILogoStatus,requestAILogoCleanup,prepareAILogoResult} from './ai-logo-client.js';
import {compareAILogoFidelity} from './ai-logo-fidelity.js';
import {compareLogoColors} from './logo-color-fidelity.js';
import {traceOriginalLogo,toEditableSVG} from './original-svg.js';
import {getFoodMotif,foodMotifSvg} from './food-motifs.js?v=b8cd51560230';
import {createFoodMotifAsset,getFoodMotifAssetTrace} from './food-motif-artwork.js?v=03038c9d6d8a';
import {createFoodMotifPicker} from './food-motif-picker.js?v=6f0d717cd415';
import {extractLogoPixels,colorizeLogoMask} from './cutout-core.js?v=5c98206df216';
import {createLogoEditor} from './logo-editor.js?v=61ba93841b6e';
import {createTextLogoEditor,validateTextRecipe,buildTextArcLayout} from './text-logo.js?v=37250670767d';
import {resizePickBox} from './transform-core.js?v=51550f37bd35';
import {pickHandles,drawPickSelection} from './pick-handles.js?v=700357ec09b1';
import {createArtwork,activeArtwork,hydrateProject} from './project-artwork.js?v=08544295caad';
import {composeArtwork} from './artwork-core.js?v=bb06fad87ee3';
import {getColorArtworkImage} from './color-artwork.js?v=f38131566019';
import {cameraScene,zoomCamera,focusCamera,panCamera,SURFACE_DEFAULTS,validateSurfacePreview,surfaceBounds,warpSurfaceRing} from './preview-core.js?v=bad0e80b6a48';
import {createTemporaryProductEditor} from './temporary-product-editor.js?v=62d21914cd90';
import {createSurfaceEditor} from './surface-editor.js?v=95cb8f92bb48';
import {createOrderTools} from './order-tools.js?v=8b28e9f322e8';
import {createProductFinder} from './product-finder.js?v=58d1d6854fa4';
import {buildCustomerRecord,exportCustomerWorkbook} from './customer-records-core.js?v=25305e9071a2';
import {createCustomerRecordStore} from './customer-records-store.js?v=336a0a6809b3';
import {createCustomerRecordsView} from './customer-records.js?v=7a54315ea8a1';
import {orderFieldsFromRecognition,buildOrderText,logoPltFilename,isGeneratedLogoName,suggestedLogoName,recognizedLogoName,prepareConfirmationDraft,recordPreparedConfirmation} from './order-core.js?v=8ba3bd23826b';

import {curveTrace,validateArc,validateArcGlyphs,maxArcAngle} from './arc-core.js?v=61419bb55483';
import {createArcEditor} from './arc-editor.js?v=56422a23aa67';
import {recognizeLogoName} from './logo-name-ocr.js?v=b8e9fea94c05';
import {recognizeConnectedMacLogo} from './order-helper-client.js?v=bc7d4f132dfc';

const $ = id => document.getElementById(id);
const clone = value => structuredClone(value);
const uid = () => crypto.randomUUID();
const number = (value,fallback=0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
const round = (n,d=2) => Math.round(n*10**d)/10**d;
const escape = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const now = () => new Date().toISOString();
const readableDate = s => new Date(s).toLocaleString('zh-CN',{hour12:false});
const moneylessOrder = () => 'DZ-'+new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()).replaceAll('-','')+'-'+Math.random().toString(36).slice(2,6).toUpperCase();
const blankProject = () => ({schema:'logo-workbench/1',id:uid(),orderNo:moneylessOrder(),customerName:'',note:'',orderDetails:'',logoExportName:'',productId:null,logoData:null,logoName:'',traceOptions:{threshold:200,invert:false,speckle:0,maxSize:2400},placement:{widthMm:40,heightMm:10,x:0,y:0,rotation:0,color:'#7b7b7b',opacity:.8,lockRatio:true,freePosition:true},revision:1,confirmed:null,createdAt:now(),updatedAt:now()});
let project=hydrateProject(blankProject()), products=[], customProducts=[], selectedProduct=null, productImage=null, logoImage=null, trace=null, catalogVersion='', productViewPending=false;
let zoom=1, scene=null, drag=null, traceGeneration=0, logoUploadGeneration=0, productGeneration=0, saveTimer=null, traceTimer=null, loading=false, logoPending=false, tracePending=false, storageErrorShown=false;
let restoreGeneration=0,draftOpening=false,confirmationPending=false,customerRecordsMigrated=false;
let aiLogoStatus=null,aiLogoStatusLoading=false,aiLogoStatusError='',aiLogoJob=null,aiLogoNotice=null,aiLogoCandidate=null;
let originalLogoSvgJob=null,originalLogoSvgNotice=null;
const imageCache=new Map();
const artworkTraces=new Map();
const logoNameJobs=new WeakMap();
const artworkColorImages=new Map(),colorImageLoads=new Map();
let logoEditor,textLogoEditor,arcTool,temporaryProductEditor,surfaceTool,orderTools,productFinder,customerRecordsView,foodMotifPicker;
let productListKey='',productListLimit=60,templateListLimit=60;
let editorTool='select',objectSelected=true,outlineView=false,objectTransformMode='scale';
let selectedArtworkIds=new Set();
let viewCenter=null,viewPan=null,spacePanning=false,previewExpanded=false,previewPointerInside=false;
const canvas=$('stageCanvas');
const context=canvas.getContext('2d');
const requestMap=new Map();let traceId=0, worker;
try { worker=new Worker(new URL('./trace-worker.js',import.meta.url),{type:'module'}); worker.onmessage=({data})=>{const r=requestMap.get(data.id);if(!r)return;requestMap.delete(data.id);data.error?r.reject(new Error(data.error)):r.resolve(data.trace);}; worker.onerror=()=>{for(const r of requestMap.values())r.reject(new Error('轮廓处理未完成，请重新上传'));requestMap.clear();worker?.terminate();worker=null;}; }catch{}

function toast(message,type='info') {
  for(const prior of $('toastRegion').children)if(prior.textContent===message)prior.remove();
  const el=document.createElement('div');el.className='toast '+type;el.textContent=message;
  $('toastRegion').append(el);setTimeout(()=>el.remove(),4800);
}
function setText(id,text){if($(id))$(id).textContent=text;}
function download(data,name,type='application/octet-stream') {
  const blob=data instanceof Blob?data:new Blob([data],{type});const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),15000);
}
const safeName = s => String(s||'定制订单').replace(/[\\/:*?"<>|\x00-\x1F]/g,'_').slice(0,65);
function filename(suffix){return `${safeName(project.orderNo)}_${safeName(selectedProduct?.name||'产品')}_V${project.revision}_${suffix}`;}
function errorToast(error){toast(error?.message||String(error),'error');console.error(error);}

// IndexedDB keeps customer uploads on this device, including larger logo images.
const database=new Promise((resolve,reject)=>{
  const req=indexedDB.open('logo-custom-workbench-v1',1);
  req.onupgradeneeded=()=>{for(const name of ['projects','templates','settings'])if(!req.result.objectStoreNames.contains(name))req.result.createObjectStore(name,{keyPath:'id'});};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
});
const customerRecordStore=createCustomerRecordStore(database);
async function db(action,store,value){
  const conn=await database;
  return new Promise((resolve,reject)=>{const tx=conn.transaction(store,action==='getAll'||action==='get'?'readonly':'readwrite');const obj=tx.objectStore(store);let req;
    if(action==='getAll')req=obj.getAll();else if(action==='get')req=obj.get(value);else if(action==='delete')req=obj.delete(value);else req=obj.put(value);
    let result;req.onsuccess=()=>result=req.result;req.onerror=()=>reject(req.error);tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);});
}
async function saveProject(show=false){
  clearTimeout(saveTimer);if(loading||confirmationPending)return;
  project.updatedAt=now();
  const record=clone(project);
  try {await db('put','projects',record);if(project.id===record.id){await db('put','settings',{id:'lastProject',value:record.id});}if(show)toast('草稿已保存到当前浏览器');}
  catch(error){if(show||!storageErrorShown){storageErrorShown=true;toast('本机保存失败，请导出项目文件备份。','error');}}
}
function scheduleSave(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveProject(),700);}
function edited(reason='排版已更新'){
  if(loading)return;
  const wasConfirmed=!!project.confirmed;project.revision++;project.confirmed=null;project.updatedAt=now();
  if(wasConfirmed)toast(`${reason}，请重新确认当前版本。`);
  syncStatus();scheduleSave();
}

function sourceTracedArtwork(object){const cached=artworkTraces.get(object.id);return cached&&cached.data===object.logoData&&cached.options===JSON.stringify(object.traceOptions)?cached.trace:null;}
function tracedArtwork(object){const source=sourceTracedArtwork(object);if(!source)return null;try{return curveTrace(source,object.placement.arc,object.textLogo?.arcGlyphs);}catch{return null;}}
function artworkEntries(){return project.objects.filter(o=>o.logoData).map(object=>({object,trace:tracedArtwork(object)}));}
function selectedArtworks(){
  if(!objectSelected)return [];
  const ids=selectedArtworkIds.has(project.activeObjectId)?selectedArtworkIds:new Set([project.activeObjectId]);
  return project.objects.filter(object=>object.logoData&&ids.has(object.id));
}
function selectAllArtwork(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending)return false;
  const objects=project.objects.filter(object=>object.logoData);if(!objects.length)return false;
  endViewGesture();arcTool?.deactivate();surfaceTool?.deactivate();
  if(!objects.some(object=>object.id===project.activeObjectId&&tracedArtwork(object))){const target=objects.find(object=>tracedArtwork(object))||objects[0];project.activeObjectId=target.id;trace=tracedArtwork(target);}
  selectedArtworkIds=new Set(objects.map(object=>object.id));objectSelected=true;objectTransformMode='scale';editorTool='select';
  for(const [id,value]of [['toolSelect','select'],['toolPlace','place'],['toolPan','pan']])$(id).setAttribute('aria-pressed',String(value==='select'));
  canvas.focus({preventScroll:true});syncArtworkPreview();syncInputs();syncStatus();renderStage();scheduleSave();return true;
}
function selectAllArtworkOnKey(event){
  if(event.defaultPrevented||event.isComposing||event.altKey||!(event.ctrlKey||event.metaKey)||event.key?.toLowerCase()!=='a')return false;
  if(event.target!==canvas&&!event.target?.closest?.('#artworkList'))return false;
  if(event.target?.isContentEditable||event.target?.matches?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))return false;
  if($('workspaceView').hidden||document.querySelector('dialog[open]'))return false;
  if(!selectAllArtwork())return false;event.preventDefault();return true;
}
function syncArtworkPreview(){
  $('logoPreview').hidden=!project.logoData;if(project.logoData)$('logoPreview').src=project.appearanceMode==='color'&&project.logoColorData?project.logoColorData:project.logoData;
  setText('logoFileName',project.logoName||'');setText('traceStatus',trace?`已整理 ${trace.rings.length} 条闭合轮廓`:project.logoNeedsCleanup?'请完成选中图案的抠图':'添加文字或图案开始');renderArtworkList();
}
function renderArtworkList(){
  const entries=project.objects.filter(o=>o.logoData),list=$('artworkList');if(!list)return;
  const selected=selectedArtworks(),ids=new Set(selected.map(object=>object.id));
  setText('artworkCount',entries.length?`${entries.length} 个对象 · ${selected.length>1?`已选 ${selected.length} 个，一起移动`:'Shift 点选可多选'}`:'可分别添加文字和图案');
  list.replaceChildren(...entries.map((o,i)=>{const b=document.createElement('button');b.type='button';b.className='artwork-row';b.setAttribute('aria-pressed',String(ids.has(o.id)));b.dataset.objectId=o.id;b.disabled=logoPending||tracePending;
    const img=document.createElement('img');img.src=o.logoData;img.alt='';const label=document.createElement('span');label.textContent=o.logoSource==='text'?o.textLogo?.content.replaceAll('\n',' ')||'文字':o.logoName||`图案 ${i+1}`;const meta=document.createElement('small');meta.textContent=`${o.logoSource==='text'?'文字':'图案'} · ${round(o.placement.widthMm)} × ${round(o.placement.heightMm)} mm`;label.append(meta);b.append(img,label);b.onclick=event=>selectArtwork(o.id,{toggle:event.shiftKey}).catch(errorToast);return b;}));
}
async function selectArtwork(id,{toggle=false}={}){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending)return;const clicked=project.objects.find(o=>o.id===id&&o.logoData);if(!clicked)return;
  const ids=toggle?new Set(selectedArtworks().map(object=>object.id)):new Set();
  if(toggle&&ids.has(id))ids.delete(id);else ids.add(id);
  clearTimeout(traceTimer);endDrag();traceGeneration++;logoUploadGeneration++;
  if(ids.size>1||id!==project.activeObjectId){arcTool?.deactivate();surfaceTool?.deactivate();}
  project.activeObjectId=ids.has(id)?id:[...ids].at(-1)||id;selectedArtworkIds=ids;
  const object=activeArtwork(project);trace=tracedArtwork(object);objectSelected=!!ids.size;objectTransformMode='scale';
  syncArtworkPreview();syncInputs();syncStatus();renderStage();scheduleSave();
  if(object.logoData&&!object.logoNeedsCleanup&&!trace)await runTrace({preserveSize:true});
}
function appendArtwork(){
  selectedArtworkIds.clear();
  const current=activeArtwork(project);if(!current.logoData)return current;
  if(project.objects.length>=24)throw new Error('单个项目最多添加24个文字或图案对象');
  const next=createArtwork();project.objects.push(next);project.activeObjectId=next.id;trace=null;logoImage=null;objectSelected=true;return next;
}
function canRemoveArtwork(){
  return !loading&&!logoPending&&!tracePending&&!productViewPending&&objectSelected&&project.objects.some(object=>object.id===project.activeObjectId&&object.logoData);
}
async function removeArtwork(){
  if(!canRemoveArtwork())return;endDrag();arcTool?.deactivate();clearTimeout(traceTimer);logoEditor.close();textLogoEditor.close();logoUploadGeneration++;traceGeneration++;
  const ids=new Set(selectedArtworks().map(object=>object.id));project.objects=project.objects.filter(o=>!ids.has(o.id));for(const id of ids)artworkTraces.delete(id);selectedArtworkIds.clear();if(!project.objects.length)project.objects.push(createArtwork());if(!project.objects.some(o=>o.logoData))project.logoExportName='';
  project.activeObjectId=project.objects.at(-1).id;trace=tracedArtwork(activeArtwork(project));logoImage=null;$('logoInput').value='';objectSelected=!!project.logoData;objectTransformMode='scale';
  edited('已删除选中的对象');syncArtworkPreview();syncInputs();syncStatus();renderStage();if(project.logoData&&!project.logoNeedsCleanup&&!trace)await runTrace({preserveSize:true});
}
function deleteArtworkOnKey(event){
  if(!['Delete','Backspace'].includes(event.key)||event.defaultPrevented||event.repeat||event.isComposing||event.ctrlKey||event.metaKey||event.altKey)return false;
  if(event.target!==canvas&&!event.target?.closest?.('.artwork-row'))return false;
  if($('workspaceView').hidden||document.querySelector('dialog[open]')||!canRemoveArtwork())return false;
  event.preventDefault();removeArtwork().catch(errorToast);return true;
}
function clearAllArtwork(){
  if(loading||logoPending||tracePending||!project.objects.some(object=>object.logoData))return;
  endDrag();clearTimeout(traceTimer);logoEditor?.close();textLogoEditor?.close();logoUploadGeneration++;traceGeneration++;
  for(const object of project.objects){imageCache.delete(object.logoData);imageCache.delete(object.logoOriginalData);}
  const empty=createArtwork();project.objects=[empty];project.activeObjectId=empty.id;project.logoExportName='';artworkTraces.clear();selectedArtworkIds.clear();trace=null;logoImage=null;objectSelected=false;objectTransformMode='scale';
  $('logoInput').value='';$('logoPreview').removeAttribute('src');edited('全部文字和图案已清空');syncArtworkPreview();syncInputs();syncStatus();renderStage();
  toast('已清空全部文字和图案');
}
function productionArtwork(){const entries=artworkEntries();return composeArtwork(entries.map(({object,trace})=>({trace,placement:object.placement})));}
function originalLogoSvgIssue(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending||originalLogoSvgJob||drag||viewPan||arcTool?.dragging||surfaceTool?.dragging)return '请先等待当前操作完成';
  if(typeof selectedArtworks==='function'&&selectedArtworks().length>1)return '请只选中一个LOGO，再导出原图矢量';
  const object=activeArtwork(project);
  if(!objectSelected||!object?.logoData||object.id!==project.activeObjectId)return '请先选中一个已抠好的单色LOGO图片';
  if(object.logoSource==='text'||object.foodMotif)return '此入口用于上传的LOGO图片，请选中一个单色图片';
  if(object.appearanceMode!=='mono')return '当前是彩标，请先切换为单色标再导出轮廓';
  if(object.logoNeedsCleanup)return '请先完成当前LOGO的抠图并应用';
  const p=object.placement;if(!p||![p.widthMm,p.heightMm,p.rotation].every(Number.isFinite)||p.widthMm<=0||p.heightMm<=0)return '请填写有效的LOGO宽高和旋转角度';
  return '';
}
function syncOriginalLogoSvgControls(){
  const button=$('originalLogoSvg');if(!button)return;
  const object=activeArtwork(project),issue=originalLogoSvgIssue();button.disabled=!!issue;
  button.textContent=originalLogoSvgJob?'正在转为原图矢量…':'原图转矢量（CDR用）';
  const notice=originalLogoSvgNotice?.projectId===project.id&&originalLogoSvgNotice.objectId===object?.id&&originalLogoSvgNotice.sourceData===object?.logoData&&originalLogoSvgNotice.revision===project.revision?originalLogoSvgNotice.message:'';
  setText('originalLogoSvgState',originalLogoSvgJob?'正在按当前原图轮廓生成SVG，不使用AI额度。':notice||issue||'保留当前已抠图轮廓，无需AI额度；下载SVG后可在CorelDRAW编辑。');
}
function originalLogoSvgCurrent(job){
  return originalLogoSvgJob===job&&project===job.project&&project.id===job.projectId&&project.revision===job.revision&&project.activeObjectId===job.objectId&&activeArtwork(project)===job.object&&job.object.id===job.objectId&&objectSelected&&job.object.logoData===job.sourceData&&JSON.stringify(job.object.placement)===job.placementKey&&JSON.stringify(job.object.traceOptions)===job.traceOptionsKey&&JSON.stringify(job.object.logoEdit)===job.logoEditKey&&job.object.appearanceMode==='mono'&&job.object.logoSource!=='text'&&!job.object.foodMotif&&!job.object.logoNeedsCleanup&&logoUploadGeneration===job.generation&&traceGeneration===job.traceGeneration&&productGeneration===job.productToken&&!loading&&!tracePending&&!productViewPending&&!confirmationPending&&!(typeof selectedArtworks==='function'&&selectedArtworks().length>1);
}
async function exportOriginalLogoSvg(){
  const issue=originalLogoSvgIssue();if(issue)return toast(issue,'error');
  const object=activeArtwork(project),job={project,projectId:project.id,revision:project.revision,object,objectId:object.id,sourceData:object.logoData,placementKey:JSON.stringify(object.placement),traceOptionsKey:JSON.stringify(object.traceOptions),logoEditKey:JSON.stringify(object.logoEdit),generation:logoUploadGeneration,traceGeneration,productToken:productGeneration};
  const options=clone(object.traceOptions),placement=clone(object.placement),name=logoPltFilename({logoExportName:project.logoExportName,objects:[object]}).replace(/\.plt$/i,'.svg');
  originalLogoSvgJob=job;originalLogoSvgNotice=null;logoPending=true;syncStatus();
  try{
    const image=await loadImage(job.sourceData);if(!originalLogoSvgCurrent(job))return;
    const width=image.naturalWidth,height=image.naturalHeight;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>16384||height>16384||width*height>16*1024*1024)throw new Error('当前LOGO图片为空或过大，原稿未改变。');
    const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
    const raw=traceOriginalLogo(ctx.getImageData(0,0,width,height),options),flat=curveTrace(raw,placement.arc,object.textLogo?.arcGlyphs);
    const svg=toEditableSVG(flat,{widthMm:placement.widthMm,heightMm:placement.heightMm,rotation:-placement.rotation,fill:'#000000'});
    if(!originalLogoSvgCurrent(job))return;
    download(svg,name,'image/svg+xml');
    originalLogoSvgNotice={projectId:project.id,objectId:object.id,sourceData:job.sourceData,revision:project.revision,message:'已导出原图SVG矢量，可在CorelDRAW导入编辑；原稿与排版未改变。'};
    toast('已下载原图SVG矢量，可在CorelDRAW导入后另存为CDR。');
  }catch(error){
    if(originalLogoSvgCurrent(job)){originalLogoSvgNotice={projectId:project.id,objectId:object.id,sourceData:job.sourceData,revision:project.revision,message:error.message||'原图转矢量未完成，原稿已保留。'};errorToast(error);}
  }finally{
    if(originalLogoSvgJob===job){originalLogoSvgJob=null;if(project===job.project&&logoUploadGeneration===job.generation)logoPending=false;syncStatus();}
  }
}
function aiLogoContentBackup(object){
  const backup={};
  for(const key of ['logoData','logoOriginalData','logoEdit','logoColorData','traceOptions','logoSource','textLogo','foodMotif','appearanceMode','logoNeedsCleanup'])backup[key]=object[key]===undefined?null:clone(object[key]);
  return backup;
}
function validateAILogoMetadata(metadata){
  const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  const fields=['logoData','logoOriginalData','logoEdit','logoColorData','traceOptions','logoSource','textLogo','foodMotif','appearanceMode','logoNeedsCleanup'];
  if(!record(metadata)||metadata.version!==1||typeof metadata.model!=='string'||!metadata.model.trim()||metadata.model.length>128||typeof metadata.at!=='string'||metadata.at.length>64||!Number.isFinite(Date.parse(metadata.at))||!record(metadata.original)||Object.keys(metadata).some(key=>!['version','model','at','original'].includes(key)))throw new Error('项目AI原图备份格式无效');
  const original=metadata.original;
  if(Object.keys(original).some(key=>!fields.includes(key))||!fields.every(key=>Object.hasOwn(original,key)))throw new Error('项目AI原图备份字段无效');
  const image=(value,pngOnly=false)=>typeof value==='string'&&value.length<=36*1024*1024&&(pngOnly?/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/:/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/).test(value);
  if(!image(original.logoData)||(original.logoOriginalData!=null&&!image(original.logoOriginalData))||(original.logoColorData!=null&&!image(original.logoColorData,true)))throw new Error('项目AI原图备份图片无效');
  if(original.logoSource!=='image'||original.textLogo!=null||original.foodMotif!=null||!['mono','color'].includes(original.appearanceMode)||original.logoNeedsCleanup!==false||(original.appearanceMode==='color'&&!image(original.logoColorData,true)))throw new Error('项目AI原图备份不是已抠好的图案');
  const options=original.traceOptions;
  if(!record(options)||(options.threshold!==undefined&&(!Number.isFinite(options.threshold)||options.threshold<0||options.threshold>255))||(options.invert!==undefined&&typeof options.invert!=='boolean')||(options.speckle!==undefined&&(!Number.isInteger(options.speckle)||options.speckle<0||options.speckle>100000))||(options.maxSize!==undefined&&(!Number.isInteger(options.maxSize)||options.maxSize<1||options.maxSize>16384))||(options.subpixel!==undefined&&typeof options.subpixel!=='boolean')||(options.simplify!==undefined&&(!Number.isFinite(options.simplify)||options.simplify<0||options.simplify>1000)))throw new Error('项目AI原图备份的描摹设置无效');
  if(original.logoEdit!=null){try{extractLogoPixels({width:0,height:0,data:new Uint8ClampedArray(0)},original.logoEdit);}catch{throw new Error('项目AI原图备份的抠图设置无效');}}
}
function logoNameRecognitionPending(){
  return !project.logoExportName?.trim()&&project.objects.some(object=>logoNameJobs.get(object)?.pending);
}
function aiLogoArtworkIssue(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending||drag||viewPan||arcTool?.dragging||surfaceTool?.dragging)return '请先等待当前操作完成';
  if(typeof selectedArtworks==='function'&&selectedArtworks().length>1)return '请只选中一个LOGO再整理';
  const object=activeArtwork(project);
  if(!objectSelected||!object?.logoData)return '请先选中一个已抠好的图案';
  if(object.logoSource==='text'||object.foodMotif)return 'AI整理用于上传的图片；文字和矢量图案可直接编辑';
  if(!['mono','color'].includes(object.appearanceMode))return '请先选择单色标或彩色标';
  if(object.appearanceMode==='color'&&!object.logoColorData)return '彩色标缺少原色图，请先完成彩标抠图';
  if(object.logoNeedsCleanup||!sourceTracedArtwork(object))return '请先完成图案抠图并应用';
  if(logoNameRecognitionPending())return '正在识别LOGO名称，请稍候';
  if(![object.placement.widthMm,object.placement.heightMm].every(value=>Number.isFinite(value)&&value>0&&value<=1000))return '请先填写有效的图案毫米尺寸';
  return '';
}
function syncAILogoControls(){
  const button=$('aiLogoClean');if(!button)return;
  if(aiLogoCandidate&&!aiLogoCandidateCurrent(aiLogoCandidate)){dismissAILogoCandidate({quiet:true});return;}
  const object=activeArtwork(project),busy=loading||logoPending||tracePending||productViewPending||confirmationPending;
  const available=!!aiLogoStatus?.configured&&!!aiLogoStatus.authorized&&!aiLogoStatus.requiresSignIn&&aiLogoStatus.available!==false;
  button.disabled=!!aiLogoJob||!!aiLogoCandidate||aiLogoStatusLoading||!available||!!aiLogoArtworkIssue();
  button.textContent=aiLogoJob?'AI正在整理…':object?.appearanceMode==='color'?'AI清晰化（保留原色）':'AI整理（黑字白底）';
  $('aiLogoCancel').hidden=!aiLogoJob;$('aiLogoCancel').disabled=!aiLogoJob;
  $('aiLogoRestore').hidden=!object?.aiCleanup;$('aiLogoRestore').disabled=busy||!!aiLogoJob||!!aiLogoCandidate||!objectSelected;
  $('aiLogoSignIn').hidden=!aiLogoStatus?.requiresSignIn||!!aiLogoJob||!!aiLogoCandidate;
  $('aiLogoRetry').hidden=!!aiLogoJob||!!aiLogoCandidate||aiLogoStatusLoading||available||!!aiLogoStatus?.requiresSignIn;
  const notice=aiLogoNotice?.projectId===project.id&&aiLogoNotice.objectId===object?.id?aiLogoNotice.message:'';
  let message=aiLogoJob?'正在整理图案并检查当前生产尺寸，可取消等待。':aiLogoCandidate?'候选稿已生成，原LOGO未改动。请对照核对中英文、图标和排版。':notice;
  if(!message){
    if(aiLogoStatusLoading)message='正在检查AI图片服务…';
    else if(aiLogoStatusError)message=aiLogoStatusError;
    else if(aiLogoStatus?.requiresSignIn)message='登录工作台所有者账号后，可使用AI整理。';
    else if(!aiLogoStatus?.configured)message='AI图片服务尚未启用。';
    else if(!aiLogoStatus.authorized)message='当前账号没有使用AI整理的权限，请使用工作台所有者账号登录。';
    else if(aiLogoStatus.available===false)message=aiLogoStatus.message||'AI图片服务检查未通过，请重新检查服务。';
    else message=aiLogoArtworkIssue()||(object?.aiCleanup?'已采用整理结果；可恢复AI前原图，导出SVG供CorelDRAW导入。':'保留原LOGO，仅清理边缘；生成后先对照核对，使用AI图片额度。');
  }
  setText('aiLogoState',message);
}
async function refreshAILogoStatus(){
  if(aiLogoStatusLoading)return;
  aiLogoStatusLoading=true;aiLogoStatusError='';aiLogoNotice=null;syncAILogoControls();
  try{aiLogoStatus=await fetchAILogoStatus();}
  catch(error){aiLogoStatus=null;aiLogoStatusError=error.message||'AI图片服务连接失败，请稍后重试。';}
  finally{aiLogoStatusLoading=false;syncAILogoControls();}
}
function cancelAILogoCleanup({quiet=false}={}){
  if(aiLogoCandidate)dismissAILogoCandidate({quiet});
  if(!aiLogoJob)return;
  const job=aiLogoJob;job.controller.abort();
  if(!quiet)aiLogoNotice={projectId:job.project.id,objectId:job.object.id,message:'已取消等待，原图未改变。'};
  syncAILogoControls();
}
function aiLogoCandidateCurrent(candidate){
  return !!candidate&&project===candidate.project&&project.id===candidate.projectId&&project.revision===candidate.revision&&project.activeObjectId===candidate.objectId&&candidate.object.id===candidate.objectId&&activeArtwork(project)===candidate.object&&candidate.object.logoData===candidate.sourceData&&candidate.object.logoColorData===candidate.colorSourceData&&JSON.stringify(candidate.object.placement)===candidate.placementKey&&JSON.stringify(candidate.object.traceOptions)===candidate.traceOptionsKey&&JSON.stringify(candidate.object.logoEdit)===candidate.logoEditKey&&candidate.object.logoSource==='image'&&candidate.object.appearanceMode===candidate.appearanceMode&&!candidate.object.logoNeedsCleanup&&!candidate.object.foodMotif&&logoUploadGeneration===candidate.generation&&productGeneration===candidate.productToken&&!loading&&!logoPending&&!tracePending&&!productViewPending&&!confirmationPending&&!drag&&!viewPan&&!aiLogoJob;
}
function syncAILogoCandidateDialog(){
  const candidate=aiLogoCandidate;if(!candidate)return;
  $('aiLogoOriginalCompare').src=candidate.sourcePreviewData;$('aiLogoCandidateCompare').src=candidate.previewData;
  const rejected=candidate.fidelity.accepted!==true;
  $('aiLogoCandidateState').textContent=candidate.adoptionError||(rejected?`候选与原稿差异过大，禁止采用。${candidate.fidelity.message||''}`:`候选稿尚未采用。${candidate.fidelity.message||''}`);
  $('aiLogoAdopt').hidden=rejected;$('aiLogoAdopt').disabled=rejected||!!candidate.adoptionError||!aiLogoCandidateCurrent(candidate);
  $('aiLogoCompareDimensions').textContent=`当前尺寸 ${round(candidate.object.placement.widthMm)} × ${round(candidate.object.placement.heightMm)} mm；采用后保留位置、旋转和弧形排版。`;
}
function dismissAILogoCandidate({quiet=false}={}){
  const candidate=aiLogoCandidate;aiLogoCandidate=null;
  const dialog=$('aiLogoCompareDialog');if(dialog?.open)dialog.close();
  for(const id of ['aiLogoOriginalCompare','aiLogoCandidateCompare'])$(id)?.removeAttribute?.('src');
  if(candidate&&!quiet&&project===candidate.project)aiLogoNotice={projectId:project.id,objectId:candidate.object.id,message:'已保留原LOGO，未采用候选稿。'};
  syncAILogoControls();
}
function bindAILogoCandidateControls(){
  $('aiLogoKeepOriginal').onclick=()=>dismissAILogoCandidate();$('aiLogoCloseCompare').onclick=()=>dismissAILogoCandidate();
  $('aiLogoAdopt').onclick=()=>adoptAILogoCandidate().catch(errorToast);
  $('aiLogoCompareDialog').addEventListener('cancel',event=>{event.preventDefault();dismissAILogoCandidate();});
  $('aiLogoCompareDialog').addEventListener('close',()=>{if(aiLogoCandidate)dismissAILogoCandidate();});
}
async function adoptAILogoCandidate(){
  const candidate=aiLogoCandidate;if(!candidate||candidate.fidelity.accepted!==true||candidate.adoptionError)return;
  if(!aiLogoCandidateCurrent(candidate)){dismissAILogoCandidate({quiet:true});return toast('当前项目或排版已变化，候选稿已失效，原LOGO未改动。','error');}
  try{
    const object=candidate.object,fidelity=compareAILogoFidelity({sourceTrace:sourceTracedArtwork(object),candidateTrace:candidate.trace});
    if(candidate.appearanceMode==='color'){const colors=compareLogoColors(candidate.sourceColorPixels,candidate.colorPixels);if(!colors.accepted){fidelity.accepted=false;fidelity.message=colors.message;}}
    candidate.fidelity=fidelity;
    if(fidelity.accepted!==true){syncAILogoCandidateDialog();return;}
    const curved=curveTrace(candidate.trace,object.placement.arc,object.textLogo?.arcGlyphs);
    toEditableSVG(curved,{widthMm:object.placement.widthMm,heightMm:object.placement.heightMm,rotation:-object.placement.rotation});
    if(!aiLogoCandidateCurrent(candidate)){dismissAILogoCandidate({quiet:true});return;}
    Object.assign(object,{logoData:candidate.dataUrl,logoOriginalData:candidate.colorDataUrl||candidate.dataUrl,logoEdit:null,logoColorData:candidate.colorDataUrl||null,logoSource:'image',textLogo:null,foodMotif:null,appearanceMode:candidate.appearanceMode,logoNeedsCleanup:false,traceOptions:clone(AI_LOGO_TRACE_OPTIONS),aiCleanup:{version:1,model:candidate.model,at:now(),original:candidate.original}});
    artworkTraces.set(object.id,{data:candidate.dataUrl,options:JSON.stringify(object.traceOptions),trace:candidate.trace});trace=curved;logoImage=candidate.maskImage;objectSelected=true;
    aiLogoCandidate=null;if($('aiLogoCompareDialog').open)$('aiLogoCompareDialog').close();
    for(const id of ['aiLogoOriginalCompare','aiLogoCandidateCompare'])$(id)?.removeAttribute?.('src');
    aiLogoNotice={projectId:project.id,objectId:object.id,message:'已采用你确认的整理结果，可恢复AI前原图；SVG矢量可供CorelDRAW导入。'};
    edited('已采用AI整理结果');syncArtworkPreview();syncInputs();syncStatus();renderStage();
    toast('已采用整理结果。单色稿可用“原图转矢量”导出CDR编辑稿，PLT另按生产精度检查。');
  }catch(error){
    if(aiLogoCandidate===candidate&&project===candidate.project){candidate.adoptionError=`候选稿未采用，原LOGO保留。${error.message||'当前尺寸检查未通过。'}`;syncAILogoCandidateDialog();errorToast(error);}
  }
}
async function cleanArtworkWithAI(){
  if(aiLogoCandidate)return toast('请先核对或关闭当前候选稿。','error');
  const issue=aiLogoArtworkIssue();if(issue)return toast(issue,'error');
  if(!aiLogoStatus?.configured||!aiLogoStatus.authorized||aiLogoStatus.requiresSignIn||aiLogoStatus.available===false||aiLogoJob)return toast('AI图片服务尚未就绪，请先检查服务状态或登录。','error');
  const object=activeArtwork(project),target=project,projectId=project.id,objectId=object.id,revision=project.revision,sourceData=object.logoData,colorSourceData=object.logoColorData,appearanceMode=object.appearanceMode,inputData=appearanceMode==='color'?colorSourceData:sourceData,placementKey=JSON.stringify(object.placement),traceOptionsKey=JSON.stringify(object.traceOptions),logoEditKey=JSON.stringify(object.logoEdit),generation=++logoUploadGeneration,productToken=productGeneration;
  const original=object.aiCleanup?(validateAILogoMetadata(object.aiCleanup),clone(object.aiCleanup.original)):aiLogoContentBackup(object);
  const controller=new AbortController(),job={controller,project:target,object,generation};aiLogoJob=job;aiLogoNotice=null;
  let candidate=null;
  const current=()=>aiLogoJob===job&&!controller.signal.aborted&&project===target&&project.id===projectId&&project.revision===revision&&project.activeObjectId===objectId&&object.id===objectId&&activeArtwork(project)===object&&object.logoData===sourceData&&object.logoColorData===colorSourceData&&JSON.stringify(object.placement)===placementKey&&JSON.stringify(object.traceOptions)===traceOptionsKey&&JSON.stringify(object.logoEdit)===logoEditKey&&object.logoSource==='image'&&object.appearanceMode===appearanceMode&&!object.logoNeedsCleanup&&!object.foodMotif&&logoUploadGeneration===generation&&productGeneration===productToken&&!loading&&!confirmationPending;
  endDrag();clearTimeout(traceTimer);logoEditor?.close();textLogoEditor?.close();arcTool?.deactivate();surfaceTool?.deactivate();logoPending=true;syncStatus();
  try{
    let sourceColorPixels=null;
    if(appearanceMode==='color'){
      const sourceImage=await loadImage(inputData);if(!current())return;
      const sw=sourceImage.naturalWidth,sh=sourceImage.naturalHeight;
      if(!Number.isInteger(sw)||!Number.isInteger(sh)||sw<1||sh<1||sw>16384||sh>16384||sw*sh>16*1024*1024)throw new Error('彩标原图尺寸无效，原图已保留。');
      const sc=document.createElement('canvas');sc.width=sw;sc.height=sh;const sx=sc.getContext('2d',{willReadFrequently:true});sx.drawImage(sourceImage,0,0);sourceColorPixels=sx.getImageData(0,0,sw,sh);
    }
    const result=await requestAILogoCleanup({imageDataUrl:inputData,widthMm:object.placement.widthMm,heightMm:object.placement.heightMm,appearanceMode,signal:controller.signal});if(!current())return;
    if(result.appearanceMode&&result.appearanceMode!==appearanceMode)throw new Error('AI返回模式不匹配，原图已保留。');
    const image=await loadImage(result.imageDataUrl);if(!current())return;
    const rawWidth=image.naturalWidth,rawHeight=image.naturalHeight;
    if(!Number.isInteger(rawWidth)||!Number.isInteger(rawHeight)||rawWidth<1||rawHeight<1||rawWidth>16384||rawHeight>16384||rawWidth*rawHeight>16*1024*1024)throw new Error('AI返回的图片尺寸无效，原图已保留。');
    const imageRatio=appearanceMode==='color'?Math.min(1,2400/Math.max(rawWidth,rawHeight)):1,width=Math.max(1,Math.round(rawWidth*imageRatio)),height=Math.max(1,Math.round(rawHeight*imageRatio));
    const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0,width,height);
    const prepared=prepareAILogoResult(ctx.getImageData(0,0,width,height),{widthMm:object.placement.widthMm,heightMm:object.placement.heightMm,appearanceMode,checkProduction:false});
    const curved=curveTrace(prepared.trace,object.placement.arc,object.textLogo?.arcGlyphs);
    toEditableSVG(curved,{widthMm:object.placement.widthMm,heightMm:object.placement.heightMm,rotation:-object.placement.rotation});
    const mask=ctx.createImageData(prepared.imageData.width,prepared.imageData.height);mask.data.set(prepared.imageData.data);c.width=mask.width;c.height=mask.height;ctx.putImageData(mask,0,0);
    const dataUrl=c.toDataURL('image/png'),maskImage=await loadImage(dataUrl);if(!current())return;
    let colorDataUrl=null,previewData;
    if(appearanceMode==='mono'){const white=ctx.createImageData(width,height);for(let i=0;i<white.data.length;i+=4){white.data[i]=white.data[i+1]=white.data[i+2]=255-mask.data[i+3];white.data[i+3]=255;}ctx.putImageData(white,0,0);previewData=c.toDataURL('image/png');}
    if(prepared.colorImageData){const color=ctx.createImageData(width,height);color.data.set(prepared.colorImageData.data);ctx.putImageData(color,0,0);colorDataUrl=c.toDataURL('image/png');await loadArtworkColor(colorDataUrl);if(!current())return;}
    const fidelity=compareAILogoFidelity({sourceTrace:sourceTracedArtwork(object),candidateTrace:prepared.trace});
    if(appearanceMode==='color'){const colors=compareLogoColors(sourceColorPixels,prepared.colorImageData);if(!colors.accepted){fidelity.accepted=false;fidelity.message=colors.message;}}
    candidate={project:target,projectId,object,objectId,revision,generation,sourceData,colorSourceData,appearanceMode,sourceColorPixels,colorPixels:prepared.colorImageData,sourcePreviewData:inputData,previewData:appearanceMode==='mono'?previewData:colorDataUrl,colorDataUrl,placementKey,traceOptionsKey,logoEditKey,productToken,original,model:result.model,dataUrl,maskImage,trace:prepared.trace,fidelity};
  }catch(error){
    if(aiLogoJob!==job||project!==target||project.revision!==revision||project.activeObjectId!==object.id)return;
    if(controller.signal.aborted||error?.code==='AI_CANCELLED'){aiLogoNotice={projectId:target.id,objectId:object.id,message:'已取消等待，原图未改变。'};return;}
    if(error?.status===401)aiLogoStatus={...aiLogoStatus,authorized:false,requiresSignIn:true,available:false};
    else if(error?.status===403)aiLogoStatus={...aiLogoStatus,authorized:false,requiresSignIn:false,available:false};
    else if(error?.status===503&&/CONFIG/.test(error?.code||''))aiLogoStatus={...aiLogoStatus,configured:false,available:false};
    aiLogoNotice={projectId:target.id,objectId:object.id,message:error.message||'AI整理未完成，原图已保留。'};errorToast(error);
  }finally{
    if(aiLogoJob===job){aiLogoJob=null;if(project===target&&logoUploadGeneration===generation)logoPending=false;if(candidate&&aiLogoCandidateCurrent(candidate)){aiLogoCandidate=candidate;syncAILogoCandidateDialog();if(!$('aiLogoCompareDialog').open)$('aiLogoCompareDialog').showModal();}syncStatus();renderStage();}
  }
}
async function restoreAIOriginal(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending||aiLogoJob||aiLogoCandidate||!objectSelected)return;
  const object=activeArtwork(project);if(!object?.aiCleanup)return;validateAILogoMetadata(object.aiCleanup);
  const target=project,generation=++logoUploadGeneration,backup=clone(object.aiCleanup.original);clearTimeout(traceTimer);endDrag();logoEditor?.close();textLogoEditor?.close();arcTool?.deactivate();surfaceTool?.deactivate();logoPending=true;
  Object.assign(object,backup);delete object.aiCleanup;artworkTraces.delete(object.id);trace=null;logoImage=null;aiLogoNotice={projectId:project.id,objectId:object.id,message:'已恢复AI前原图，当前尺寸与排版保持不变。'};
  edited('已恢复AI前原图');syncArtworkPreview();syncInputs();renderStage();
  try{if(object.appearanceMode==='color')await loadArtworkColor(object.logoColorData);if(project!==target||logoUploadGeneration!==generation||activeArtwork(project)!==object)return;await runTrace({preserveSize:true});}
  finally{if(project===target&&logoUploadGeneration===generation){logoPending=false;syncArtworkPreview();syncInputs();syncStatus();renderStage();}}
}
function openFoodMotifs(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending)return;
  endDrag();logoEditor?.close();textLogoEditor?.close();
  foodMotifPicker.open({token:{projectId:project.id,objectId:project.activeObjectId,generation:logoUploadGeneration,productGeneration}});
}
async function applyFoodMotif({id,token}){
  const validToken=()=>token?.projectId===project.id&&token.objectId===project.activeObjectId&&token.generation===logoUploadGeneration&&token.productGeneration===productGeneration;
  if(!validToken())throw new Error('当前产品或图案已切换，请重新选择');
  if(loading||logoPending||tracePending||productViewPending||confirmationPending)throw new Error('正在处理素材，请稍候再选');
  if(project.logoData&&project.objects.length>=24)throw new Error('单个项目最多添加24个文字或图案对象');
  const motif=getFoodMotif(id),asset=createFoodMotifAsset(id),anchor=project.logoData?clone(project.placement):null;
  const currentColor=project.placement.color,projectId=project.id,generation=++logoUploadGeneration,productToken=productGeneration,objectId=project.activeObjectId;
  const current=()=>project.id===projectId&&generation===logoUploadGeneration&&productToken===productGeneration&&objectId===project.activeObjectId&&!confirmationPending;
  logoPending=true;syncStatus();let url;
  try{
    url=URL.createObjectURL(new Blob([foodMotifSvg(id)],{type:'image/svg+xml'}));
    const image=await loadImage(url);if(!current())throw new Error('当前产品已切换，请重新选择图案');
    const c=document.createElement('canvas');c.width=1024;c.height=1024;c.getContext('2d').drawImage(image,0,0,c.width,c.height);
    const data=c.toDataURL('image/png');await loadImage(data);if(!current())throw new Error('当前产品已切换，请重新选择图案');
    appendArtwork();project.logoSource='image';project.textLogo=null;project.logoName=motif.name;project.logoData=data;project.logoOriginalData=data;project.logoEdit=null;project.logoNeedsCleanup=false;project.appearanceMode='mono';project.logoColorData=null;project.foodMotif=asset;
    project.traceOptions={threshold:128,invert:false,speckle:0,maxSize:2400};
    const p=project.placement;p.widthMm=24;p.heightMm=24*asset.trace.bounds.height/asset.trace.bounds.width;p.color=currentColor;p.rotation=anchor?.rotation||0;
    if(anchor){const angle=p.rotation*Math.PI/180,distance=anchor.widthMm/2+3+p.widthMm/2;p.x=anchor.x-Math.cos(angle)*distance;p.y=anchor.y-Math.sin(angle)*distance;}
    edited('已添加'+motif.name);await runTrace({preserveSize:true});
    if(project.id!==projectId||generation!==logoUploadGeneration)return;
    if(!anchor&&trace&&productImage)moveLogoTo({x:productImage.naturalWidth/2,y:productImage.naturalHeight/2});
    syncArtworkPreview();syncInputs();renderStage();scheduleSave();toast('已添加'+motif.name);
  }finally{
    if(url){URL.revokeObjectURL(url);imageCache.delete(url);}
    if(project.id===projectId&&generation===logoUploadGeneration){logoPending=false;syncStatus();renderStage();}
  }
}
async function addDumpling(){
  return applyFoodMotif({id:'dumpling-crescent',token:{projectId:project.id,objectId:project.activeObjectId,generation:logoUploadGeneration,productGeneration}});
}

function loadImage(src){
  if(imageCache.has(src))return imageCache.get(src);
  const promise=new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=()=>{imageCache.delete(src);reject(new Error('图片加载失败，请重新选择图片'));};im.src=src;});
  imageCache.set(src,promise);return promise;
}
async function loadArtworkColor(data){
  if(!data)throw new Error('彩标缺少原色图片，请重新打开抠图并应用');
  if(artworkColorImages.has(data))return artworkColorImages.get(data);
  if(colorImageLoads.has(data))return colorImageLoads.get(data);
  const promise=loadImage(data).then(image=>{
    let drawable=image;const ratio=Math.min(1,2400/Math.max(image.naturalWidth,image.naturalHeight));
    if(ratio<1){const c=document.createElement('canvas');c.width=Math.max(1,Math.round(image.naturalWidth*ratio));c.height=Math.max(1,Math.round(image.naturalHeight*ratio));c.getContext('2d').drawImage(image,0,0,c.width,c.height);drawable=c;}
    artworkColorImages.set(data,drawable);return drawable;
  }).finally(()=>colorImageLoads.delete(data));
  colorImageLoads.set(data,promise);return promise;
}
async function ensureArtworkColor(object){
  if(object.logoColorData){await loadArtworkColor(object.logoColorData);return object.logoColorData;}
  if(!object.logoOriginalData||object.logoNeedsCleanup)throw new Error('请先打开抠图，选择彩标并应用；历史对象需有彩色原稿');
  const [original,maskImage]=await Promise.all([loadImage(object.logoOriginalData),loadImage(object.logoData)]);
  const pixels=image=>{const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);return ctx.getImageData(0,0,c.width,c.height);};
  const rgba=colorizeLogoMask(pixels(original),pixels(maskImage),{crop:object.logoEdit?.crop,paintColor:object.logoEdit?.paintColor,blankBase:object.logoEdit?.blankBase});
  const c=document.createElement('canvas');c.width=rgba.width;c.height=rgba.height;c.getContext('2d').putImageData(new ImageData(rgba.data,rgba.width,rgba.height),0,0);
  const data=c.toDataURL('image/png');await loadArtworkColor(data);object.logoColorData=data;return data;
}
async function setArtworkAppearance(mode){
  if(!['mono','color'].includes(mode))throw new Error('请选择单色标或彩标');
  if(loading||logoPending||tracePending||productViewPending){syncInputs();return;}
  const object=activeArtwork(project);if(!object?.logoData||object.logoSource==='text'||object.foodMotif||object.logoNeedsCleanup){syncInputs();return;}
  if((object.appearanceMode||'mono')===mode){syncInputs();return;}
  endDrag();const projectId=project.id,generation=++logoUploadGeneration;logoPending=true;syncStatus();
  try{
    if(mode==='color')await ensureArtworkColor(object);
    if(project.id!==projectId||project.activeObjectId!==object.id||logoUploadGeneration!==generation)return;
    object.appearanceMode=mode;edited(mode==='color'?'已切换原色彩标':'已切换单色标');
  }finally{if(project.id===projectId&&logoUploadGeneration===generation){logoPending=false;syncArtworkPreview();syncInputs();syncStatus();renderStage();}}
}
async function imageDataUrl(file,maxEdge=2400){
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('请上传 PNG、JPG 或 WebP 图片');
  if(file.size>25*1024*1024)throw new Error('图片大于25MB，请先压缩图片');
  const url=URL.createObjectURL(file);
  try {const im=await loadImage(url);const ratio=Math.min(1,maxEdge/Math.max(im.naturalWidth,im.naturalHeight));
    const c=document.createElement('canvas');c.width=Math.max(1,Math.round(im.naturalWidth*ratio));c.height=Math.max(1,Math.round(im.naturalHeight*ratio));
    c.getContext('2d').drawImage(im,0,0,c.width,c.height);return c.toDataURL('image/png');}
  finally{URL.revokeObjectURL(url);imageCache.delete(url);}
}
async function runTrace({preserveSize=false}={}){
  const gen=++traceGeneration,objectId=project.activeObjectId,object=activeArtwork(project),sourceData=object.logoData,options=clone(object.traceOptions),optionsKey=JSON.stringify(options);trace=null;artworkTraces.delete(objectId);syncStatus();renderStage();
  if(project.logoNeedsCleanup){setText('traceStatus','请先完成LOGO抠图并应用');return;}
  if(!project.logoData){setText('traceStatus','上传清晰LOGO后生成轮廓');return;}
  tracePending=true;syncStatus();
  setText('traceStatus','正在整理轮廓…');
  try {
    const im=await loadImage(sourceData);if(gen!==traceGeneration)return;logoImage=im;
    let result;
    if(object.foodMotif)result=getFoodMotifAssetTrace(object);
    else{
      const scale=Math.min(1,2400/Math.max(im.naturalWidth,im.naturalHeight));
      const c=document.createElement('canvas');c.width=Math.max(1,Math.round(im.naturalWidth*scale));c.height=Math.max(1,Math.round(im.naturalHeight*scale));
      const ctx=c.getContext('2d',{willReadFrequently:true});ctx.clearRect(0,0,c.width,c.height);ctx.drawImage(im,0,0,c.width,c.height);
      const pixels=ctx.getImageData(0,0,c.width,c.height);
      if(worker){const id=++traceId;result=await new Promise((resolve,reject)=>{requestMap.set(id,{resolve,reject});worker.postMessage({id,width:c.width,height:c.height,pixels:pixels.data.buffer,options},[pixels.data.buffer]);});}
      else result=await new Promise((resolve,reject)=>setTimeout(()=>{try{resolve(traceRaster(pixels,options));}catch(e){reject(e);}},0));
    }
    if(gen!==traceGeneration||project.activeObjectId!==objectId||object.logoData!==sourceData||JSON.stringify(object.traceOptions)!==optionsKey)return;trace=result;objectSelected=true;
    if(!trace?.rings?.length||!trace.bounds?.width||!trace.bounds?.height)throw new Error('没有识别到有效轮廓，请调整深浅阈值或换一张清晰图');
    if(project.placement.lockRatio&&!preserveSize)project.placement.heightMm=round(project.placement.widthMm*trace.bounds.height/trace.bounds.width,3);
    artworkTraces.set(objectId,{data:sourceData,options:optionsKey,trace});
    if(object.placement.arc?.enabled){if(!preserveSize&&object.placement.lockRatio){const arc=object.placement.arc;arc.designRatio=result.bounds.height/result.bounds.width;arc.angle=clamp(arc.angle,-maxArcAngle(arc.designRatio,arc.mode),maxArcAngle(arc.designRatio,arc.mode));}trace=curveTrace(result,object.placement.arc,object.textLogo?.arcGlyphs);if(object.placement.lockRatio&&!preserveSize)object.placement.heightMm=round(object.placement.widthMm*trace.bounds.height/trace.bounds.width,3);}
    setText('traceStatus',`已整理 ${trace.rings.length} 条闭合轮廓`);syncInputs();syncStatus();renderStage();scheduleSave();
  }catch(e){if(gen!==traceGeneration)return;trace=null;setText('traceStatus',e.message);syncStatus();renderStage();}
  finally{if(gen===traceGeneration){tracePending=false;syncStatus();renderArtworkList();renderStage();}}
}
async function detectArtworkLogoName(object){
  const owner=project,source=object.logoOriginalData||object.logoData;
  if(!source||object.logoSource!=='image'||object.foodMotif||object.logoRecognizedName||logoNameJobs.get(object)?.source===source)return;
  const job={source,pending:true};
  logoNameJobs.set(object,job);syncStatus();
  const isCurrent=()=>project===owner&&owner.objects.includes(object)&&object.logoSource==='image'&&(object.logoOriginalData||object.logoData)===source&&logoNameJobs.get(object)===job;
  try{
    const name=await recognizeLogoName(source,recognizeConnectedMacLogo);
    if(!name||!isCurrent()||owner.confirmed||confirmationPending)return;
    const prior=logoPltFilename(owner);
    object.logoRecognizedName=name;
    if(logoPltFilename(owner)!==prior)edited('已从图案识别LOGO名称');
    else scheduleSave();
    syncInputs();
  }catch(error){console.warn('LOGO名称识别暂不可用',error);}
  finally{
    job.pending=false;
    if(project===owner)syncStatus();
  }
}
async function uploadLogo(file){
  if(!file)return;if(loading||logoPending||tracePending)return toast('正在处理素材，请稍候');
  clearTimeout(traceTimer);logoEditor?.close();textLogoEditor?.close();
  const generation=++logoUploadGeneration,projectId=project.id;
  logoPending=true;syncStatus();
  try {
    const data=await imageDataUrl(file);if(generation!==logoUploadGeneration||project.id!==projectId)return;
    const object=appendArtwork();traceGeneration++;trace=null;project.logoSource='image';project.textLogo=null;project.foodMotif=null;project.logoData=data;project.logoOriginalData=data;project.logoEdit=null;project.logoNeedsCleanup=true;project.logoName=file.name;edited('已添加新图案');
    void detectArtworkLogoName(object);
    $('logoPreview').src=data;$('logoPreview').hidden=false;
    setText('logoFileName',file.name);setText('traceStatus','先抠出需要的图标和文字，再放到产品上');renderStage();await openLogoCleanup();
  }finally{if(generation===logoUploadGeneration&&project.id===projectId){logoPending=false;syncStatus();renderStage();}}
}
async function openLogoCleanup(){
  if(selectedArtworks().length>1)await selectArtwork(project.activeObjectId);
  if(project.logoSource==='text')return openTextLogoEditor();
  const source=project.logoOriginalData||project.logoData;if(!source)return;
  return logoEditor.open({source,settings:project.logoEdit,appearanceMode:project.appearanceMode||'mono',token:{projectId:project.id,objectId:project.activeObjectId,generation:logoUploadGeneration}});
}
function openTextLogoEditor({add=false}={}){
  if(logoPending||tracePending)return;
  logoEditor?.close();textLogoEditor.open({recipe:!add&&project.logoSource==='text'?project.textLogo:null,token:{projectId:project.id,objectId:project.activeObjectId,generation:logoUploadGeneration,add}});
}
async function applyTextLogo({recipe,dataUrl,token}){
  if(token.projectId!==project.id||token.objectId!==project.activeObjectId||token.generation!==logoUploadGeneration)throw new Error('对象已切换，请重新打开当前文字编辑');
  validateTextRecipe(recipe);
  if(!token.add&&project.placement.arc?.mode==='glyphs'){recipe={...recipe,arcGlyphs:await buildTextArcLayout(recipe,dataUrl)};if(token.projectId!==project.id||token.objectId!==project.activeObjectId||token.generation!==logoUploadGeneration)throw new Error('对象已切换，请重新编辑当前文字');}
  clearTimeout(traceTimer);if(token.add)appendArtwork();const generation=++logoUploadGeneration,projectId=project.id,first=!project.logoData;logoPending=true;
  project.foodMotif=null;project.logoSource='text';project.textLogo=clone(recipe);project.logoData=dataUrl;project.logoOriginalData=null;project.logoEdit=null;project.logoNeedsCleanup=false;project.appearanceMode='mono';project.logoColorData=null;project.logoName='文字：'+recipe.content.replaceAll('\n',' ').slice(0,24);project.traceOptions={threshold:200,invert:false,speckle:0,maxSize:2400};
  $('logoPreview').src=dataUrl;$('logoPreview').hidden=false;edited('文字或字体已修改');
  try{await runTrace();if(generation!==logoUploadGeneration||project.id!==projectId)return;if(first&&trace)fitLogo(false);}
  finally{if(generation===logoUploadGeneration&&project.id===projectId){logoPending=false;syncStatus();renderStage();}}
  toast('文字已放入产品图，可自由移动、缩放和旋转');
}
async function applyLogoCleanup({source,settings,token,dataUrl,colorDataUrl,appearanceMode='mono'}){
  if(token.projectId!==project.id||token.objectId!==project.activeObjectId||token.generation!==logoUploadGeneration)throw new Error('对象已切换，请重新打开当前图案的抠图窗口');
  if(!['mono','color'].includes(appearanceMode))throw new Error('彩标效果设置无效');
  if(appearanceMode==='color'&&!colorDataUrl)throw new Error('彩标缺少原色图片，请重新应用抠图');
  if(colorDataUrl&&!/^data:image\/png;base64,/.test(colorDataUrl))throw new Error('彩标图片格式无效');
  const generation=++logoUploadGeneration,projectId=project.id,first=!!project.logoNeedsCleanup;logoPending=true;
  syncStatus();
  try{
    if(appearanceMode==='color')await loadArtworkColor(colorDataUrl);
    if(generation!==logoUploadGeneration||project.id!==projectId||token.objectId!==project.activeObjectId)return;
    project.foodMotif=null;project.logoOriginalData=source;project.logoEdit=settings;project.logoData=dataUrl;project.logoColorData=colorDataUrl||null;project.appearanceMode=appearanceMode;project.logoNeedsCleanup=false;
    const refined=['fine','smooth'].includes(settings.edgeRefinement);
    project.traceOptions={...project.traceOptions,invert:false,threshold:refined?128:200,speckle:0,subpixel:refined,simplify:refined ? .08 : .25};edited('LOGO抠图已修改');
    $('logoPreview').src=appearanceMode==='color'?colorDataUrl:dataUrl;$('logoPreview').hidden=false;
    await runTrace();if(generation!==logoUploadGeneration||project.id!==projectId)return;if(first&&trace)fitLogo(false);
  }
  finally{if(generation===logoUploadGeneration&&project.id===projectId){logoPending=false;syncStatus();renderStage();}}
  toast(appearanceMode==='color'?'已应用原色彩标，可移动、缩放和旋转':'已应用透明背景LOGO，可点击产品任意位置放置或拖动调整');
}
function pasteLogo(event){
  if(event.defaultPrevented||loading||$('workspaceView').hidden||document.querySelector('dialog[open]'))return;
  if(orderTools?.ownsImagePaste(event))return;
  // Keep native paste in order fields, searches and other editable controls.
  const editable=el=>el instanceof Element&&(el.matches('input,textarea,select')||el.isContentEditable);
  if(editable(event.target)||editable(document.activeElement))return;
  const clipboard=event.clipboardData;if(!clipboard)return;
  const supported=file=>file&&['image/png','image/jpeg','image/webp'].includes(file.type);
  const imageItems=Array.from(clipboard.items||[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/'));
  const file=imageItems.map(item=>item.getAsFile()).find(supported)||Array.from(clipboard.files||[]).find(supported);
  if(!file)return;
  event.preventDefault();
  const name=typeof file.name==='string'?file.name.trim():'';
  const meaningfulName=name&&!/^(?:image|blob|clipboard)(?:\.(?:png|jpe?g|webp))?$/i.test(name)&&!isGeneratedLogoName(name);
  const logo=meaningfulName?file:new File([file],'粘贴LOGO.png',{type:file.type});
  uploadLogo(logo).catch(errorToast);
}

function availableProducts(){return [...customProducts.filter(p=>p.temporary),...products,...customProducts.filter(p=>!p.temporary&&p.catalogVersion===catalogVersion)];}
function loadProductSearchImage(src){return new Promise((resolve,reject)=>{const image=new Image();image.crossOrigin='anonymous';image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('产品图片加载失败'));image.src=src;});}
async function selectFoundProduct(id){
  const projectId=project.id,candidate=availableProducts().find(p=>p.id===id);
  if(!candidate)throw new Error('这款产品已不在图库中，请重新查找');
  await loadImage(productView(candidate).image);
  if(project.id!==projectId||loading||logoPending||tracePending||productViewPending)throw new Error('当前订单或制作状态已变化，请重新选择产品');
  if(!availableProducts().some(p=>p.id===id))throw new Error('产品图库已更新，请重新查找');
  await selectProduct(id);
  if(project.id!==projectId||selectedProduct?.id!==id||!productImage)throw new Error('产品底图未能加载，请重试');
  switchView('workspace');
}
async function useTemporaryProduct({imageDataUrl,name}){
  if(loading||logoPending||tracePending||productViewPending)throw new Error('正在处理当前项目，请稍后再添加临时产品');
  if(typeof imageDataUrl!=='string'||!/^data:image\/png;base64,/.test(imageDataUrl))throw new Error('临时产品需要有效的PNG图片');
  const projectId=project.id,image=await loadImage(imageDataUrl);
  const value={id:'custom-temp-'+uid(),name:String(name||'临时产品').trim().slice(0,60)||'临时产品',category:'临时产品',temporary:true,calibrated:false,catalogVersion,image:imageDataUrl,thumbnail:null,imageWidth:image.naturalWidth,imageHeight:image.naturalHeight,area:{x:.15,y:.15,width:.7,height:.7,rotationDeg:0},maxWidthMm:100,maxHeightMm:100,defaultWidthMm:30,placementLabel:'未标定的相对预览区域',notes:'临时产品，仅供效果预览；生产前需实物标定',createdAt:now(),updatedAt:now()};
  validateTemplate(value);await db('put','templates',value);customProducts=customProducts.filter(p=>p.id!==value.id);customProducts.unshift(value);
  if(project.id!==projectId)return;
  $('productSearch').value='';$('productCategory').value='';renderCategories();renderTemplates();renderProductGrid();await selectProduct(value.id);switchView('workspace');await saveProject();toast('临时产品已保存到本机，可以直接加标；当前仅供效果预览');
}
function catalogSearchText(p){return [p.sku,p.name,p.displayName,p.variant,p.category,p.sourceFile,...(p.sourceAliases||[]),...(p.views||[]).map(v=>v.sourceFile)].join(' ').toLowerCase();}
function renderProductGrid(){
  const q=$('productSearch').value.trim().toLowerCase(),cat=$('productCategory').value;
  const matches=availableProducts().filter(p=>(!q||catalogSearchText(p).includes(q))&&(!cat||cat==='all'||p.category===cat));
  const listKey=JSON.stringify([q,cat]);if(productListKey!==listKey){productListKey=listKey;productListLimit=60;}
  $('productGrid').replaceChildren(...matches.slice(0,productListLimit).map(p=>{const b=document.createElement('button');b.className='product-card'+(selectedProduct?.id===p.id?' selected':'');b.type='button';b.dataset.productId=p.id;b.setAttribute('aria-pressed',String(selectedProduct?.id===p.id));
    b.innerHTML=`<img src="${escape(p.thumbnail||p.image)}" alt="${escape(p.name)}" loading="lazy"><span class="product-card-title">${escape(p.sku||p.name)}</span><span class="product-card-meta">${p.temporary?'临时产品 · '+(p.calibrated?'已标定':'仅供预览'):p.catalogEntryKind==='photo'?`${escape(p.category)} · 来源底图`:`${escape(p.variant||p.category)} · ${(p.views||[]).length||1} 个视角`}</span>`;b.onclick=()=>selectProduct(p.id);return b;}));
  if(matches.length>productListLimit){const more=document.createElement('button');more.type='button';more.className='btn btn-secondary full-width';more.style.gridColumn='1 / -1';more.textContent=`显示更多（${productListLimit} / ${matches.length}）`;more.onclick=()=>{productListLimit+=60;renderProductGrid();};$('productGrid').append(more);}
  const temporaryCount=customProducts.filter(p=>p.temporary).length,photoCount=products.filter(p=>p.catalogEntryKind==='photo').length;setText('catalogSummary',`${products.length-photoCount} 款已整理产品${photoCount?' · '+photoCount+' 张新增底图':''} · ${products.reduce((sum,p)=>sum+(p.views?.length||1),0)} 张参考图${temporaryCount?' · '+temporaryCount+' 个临时产品':''}`);
  if($('productEmpty'))$('productEmpty').hidden=matches.length>0;
}
function renderCategories(){
  const old=$('productCategory').value;const categories=[...new Set(availableProducts().map(p=>p.category))];
  $('productCategory').innerHTML='<option value="">全部产品</option>'+categories.map(s=>`<option value="${escape(s)}">${escape(s)}</option>`).join('');
  if(categories.includes(old))$('productCategory').value=old;
}
function renderProductViews(){
  const base=products.find(p=>p.id===selectedProduct?.id&&p.catalogVersion===selectedProduct?.catalogVersion),views=base?.views||[];
  $('productViews').hidden=!views.length;
  $('productViewSelect').hidden=!views.length;$('productViewSelect').replaceChildren(...views.map(v=>{const option=document.createElement('option');option.value=v.id;option.textContent=v.label;return option;}));$('productViewSelect').value=selectedProduct?.viewId||'';
  $('productViewStrip').replaceChildren(...views.map(v=>{const b=document.createElement('button');b.type='button';b.className='product-view-button';b.dataset.viewId=v.id;b.setAttribute('aria-pressed',String(selectedProduct?.viewId===v.id));b.title=v.sourceFile;b.innerHTML=`<img class="product-view-image" src="${escape(v.thumbnail||v.image)}" alt="${escape(v.sourceFile)}"><span class="product-view-name">${escape(v.label)}</span>`;b.onclick=()=>selectProductView(v.id).catch(errorToast);return b;}));
  setText('productPhotoSource',selectedProduct?.sourceFile?`原图：${selectedProduct.sourceFile}`:selectedProduct?'当前订单产品照片':'选择一款商品开始');
}
function productView(base,id){const view=base.views?.find(v=>v.id===(id||base.defaultViewId))||base.views?.[0];return view?{...clone(base),...clone(view),id:base.id,viewId:view.id,viewLabel:view.label,views:base.views}:base;}
function setProductLabels(p){const previewOnly=!!p.temporary&&!p.calibrated;setText('selectedProductName',p.name);setText('stageCaption',previewOnly?'临时产品 · 未标定尺寸 · 当前仅供效果预览':`${p.viewLabel||'产品照片'} · 自由摆放 · ${p.calibrated?'比例已标定':'照片比例待实测'}`);setText('printAreaInfo',previewOnly?'尺寸参数仅为相对预览比例；标定实物尺寸后才能确认并导出生产轮廓。':`参考比例 ${p.maxWidthMm} × ${p.maxHeightMm} mm${p.calibrated?'':'，实际尺寸请按实物标定'}`);$('printAreaInfo').hidden=!previewOnly;$('calibrateTemporaryProduct').hidden=!p.temporary;for(const el of document.querySelectorAll('[data-placement-unit]'))el.textContent=previewOnly?'预览':'mm';renderProductViews();}
async function selectProductView(viewId){
  const base=products.find(p=>p.id===project.productId&&p.catalogVersion===selectedProduct?.catalogVersion);
  if(!base)return;
  if(!base.views.find(v=>v.id===viewId))return;
  if(selectedProduct?.viewId===viewId){if(productViewPending){productGeneration++;productViewPending=false;syncStatus();}return;}
  const generation=++productGeneration,projectId=project.id;productViewPending=true;syncStatus();
  try{
    const p=productView(base,viewId),image=await loadImage(p.image);if(generation!==productGeneration||project.id!==projectId)return;
    const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;c.getContext('2d').drawImage(image,0,0);
    for(const object of project.objects){object.viewPlacements ||= {};if(selectedProduct?.viewId)object.viewPlacements[selectedProduct.viewId]={x:object.placement.x,y:object.placement.y,surfacePreview:clone(object.placement.surfacePreview||null)};const saved=object.viewPlacements[viewId];if(saved&&Number.isFinite(saved.x)&&Number.isFinite(saved.y)){object.placement.x=saved.x;object.placement.y=saved.y;}else if(artworkEntries().length<=1){object.placement.x=0;object.placement.y=0;}if(saved?.surfacePreview)object.placement.surfacePreview=validateSurfacePreview(saved.surfacePreview);else delete object.placement.surfacePreview;}
    project.productViewId=viewId;project.templateSnapshot={...clone(p),image:c.toDataURL('image/jpeg',.94),templateVersion:catalogVersion};selectedProduct=clone(project.templateSnapshot);productImage=image;zoom=1;viewCenter=null;viewPan=null;arcTool?.deactivate();
    edited('产品照片或加工面已更换');setProductLabels(selectedProduct);syncInputs();renderProductGrid();renderStage();toast('已切换照片/加工面，尺寸保留；请核对当前位置');
  }finally{if(generation===productGeneration&&project.id===projectId){productViewPending=false;syncStatus();renderStage();}}
}
async function selectProduct(id,{restore=false,productOverride=null}={}){
  const base=productOverride||availableProducts().find(x=>x.id===id);if(!base)return;const p=restore?base:productView(base);
  const generation=++productGeneration,projectId=project.id;
  productViewPending=false;
  selectedProduct=p;project.productId=id;project.productViewId=p.viewId||null;
  productImage=null;
  zoom=1;viewCenter=null;viewPan=null;
  if(!restore){project.templateSnapshot=null;project.productViewId=p.viewId||null;for(const object of project.objects){object.viewPlacements={};delete object.placement.surfacePreview;}if(artworkEntries().length<=1){project.placement.x=0;project.placement.y=0;project.placement.rotation=0;}edited('产品已更换');}
  syncStatus();renderStage();
  try {const image=await loadImage(p.image);if(generation!==productGeneration||project.id!==projectId)return;productImage=image;
    if(!restore&&artworkEntries().length<=1){if(trace)fitLogo(false);else{project.placement.widthMm=p.defaultWidthMm||Math.min(40,p.maxWidthMm);project.placement.heightMm=Math.min(10,p.maxHeightMm);}}
    if(!restore||!project.templateSnapshot){
      const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;c.getContext('2d').drawImage(image,0,0);
      project.templateSnapshot={...clone(p),image:c.toDataURL(p.temporary||p.image.startsWith('data:image/png;')?'image/png':'image/jpeg',.94),templateVersion:p.updatedAt||p.catalogVersion||'seed-v1'};
    }
    selectedProduct=clone(project.templateSnapshot);
    setProductLabels(selectedProduct);
    syncInputs();renderProductGrid();renderStage();syncStatus();if(!restore)scheduleSave();
  }catch(e){if(generation!==productGeneration||project.id!==projectId)return;productImage=null;project.confirmed=null;errorToast(e);syncStatus();renderStage();}
}
function fitLogo(mark=true){
  if(!trace||!selectedProduct||!productImage)return;
  const p=selectedProduct,ratio=trace.bounds.height/trace.bounds.width;
  let w=Math.min(p.defaultWidthMm||p.maxWidthMm*.7,p.maxWidthMm*.9,p.maxHeightMm*.8/ratio);
  project.placement.widthMm=Math.max(.2,w);project.placement.heightMm=w*ratio;project.placement.lockRatio=true;
  if(!mark){project.placement.rotation=0;moveLogoTo({x:productImage.naturalWidth/2,y:productImage.naturalHeight/2});}
  if(mark)edited('已重置字样大小');syncInputs();syncStatus();renderStage();
}
function dimensions(){
  const p=project.placement,r=p.rotation*Math.PI/180;
  return {width:Math.abs(p.widthMm*Math.cos(r))+Math.abs(p.heightMm*Math.sin(r)),height:Math.abs(p.widthMm*Math.sin(r))+Math.abs(p.heightMm*Math.cos(r))};
}
function productionIssue(){
  if(selectedProduct?.temporary&&!selectedProduct.calibrated)return '临时产品尚未标定尺寸；可下载PNG预览，请先标定后再确认并导出生产轮廓。';
  if(logoNameRecognitionPending())return '正在从图片识别LOGO名称';
  if(!project.logoExportName?.trim()&&project.objects.some(o=>o.logoData&&(o.logoSource||'image')==='image'&&isGeneratedLogoName(o.logoName))&&suggestedLogoName(project)==='LOGO')return '请填写LOGO名称后再确认和导出PLT';
  return '';
}
function updateLogoExportName(){
  if(loading||logoPending||tracePending||productViewPending||confirmationPending)return;
  const value=$('logoExportName').value.slice(0,200);if((project.logoExportName||'')===value)return;
  project.logoExportName=value;edited('LOGO名称已修改');
}
function placementIssue(){
  if(loading)return '正在恢复项目，请稍候';
  if(logoPending)return '正在读取LOGO，请稍候';
  if(tracePending)return '正在描摹轮廓，请稍候';
  if(productViewPending)return '正在切换产品视角，请稍候';
  if(!selectedProduct)return '请先选择产品';if(!productImage)return '产品图片尚未就绪，请重新选择产品';
  const entries=artworkEntries();if(!entries.length)return '先添加文字或图案';
  for(const {object,trace:t} of entries){
    if(object.logoNeedsCleanup)return '有图案尚未完成抠图，请选中后应用';
    if(!t)return '有对象尚未完成描摹，请选中并整理轮廓';
    if(object.appearanceMode==='color'&&!artworkColorImages.has(object.logoColorData))return '彩标图片尚未就绪，请重新打开抠图并应用';
    const p=object.placement;if(!(p.widthMm>0&&p.heightMm>0))return '请输入有效的对象宽高';
    const g=surfaceBounds(geometry(p,t),p.surfacePreview);if(g&&corners(g).some(c=>c.x<0||c.y<0||c.x>g.W||c.y>g.H))return '有对象超出产品照片，移回画面后可导出完整效果';
  }
  return '';
}
function bindOrderInputs(){
  for(const [id,key]of [['customerName','customerName'],['orderNo','orderNo'],['orderNote','note'],['orderDetails','orderDetails']]){
    const input=$(id),state=input.orderInputState={owner:project,composing:false};
    const commit=()=>{
      if(state.owner!==project)return;
      if(loading){state.owner=null;state.composing=false;syncInputs();return;}
      const value=input.value.trim();
      if((project[key]||'')===value)return;
      project[key]=value;edited('订单信息已修改');
    };
    input.onfocus=()=>{if(!state.composing)state.owner=project;};
    input.oncompositionstart=()=>{state.owner=project;state.composing=true;};
    input.oninput=()=>{
      if(state.owner!==project&&!state.composing)state.owner=project;
      commit();
    };
    input.oncompositionend=()=>{
      state.composing=false;commit();
      if(state.owner!==project)syncInputs();
    };
    input.onchange=()=>{
      if(state.composing)return;
      commit();
      if(state.owner===project)input.value=project[key]||'';
    };
  }
}
function syncInputs(){
  const s=project.placement;
  const position=displayPosition();const values={logoWidth:round(s.widthMm),logoHeight:round(s.heightMm),posX:round(position.x),posY:round(position.y),logoRotation:round(s.rotation),logoColor:s.color,logoOpacity:Math.round(s.opacity*100),traceThreshold:project.traceOptions.threshold,traceSpeckle:project.traceOptions.speckle,customerName:project.customerName,orderNo:project.orderNo,orderNote:project.note,orderDetails:project.orderDetails||'',logoExportName:project.logoExportName||recognizedLogoName(project)};
  for(const [id,value]of Object.entries(values)){
    const input=$(id);if(!input)continue;
    const state=input.orderInputState;
    if(state?.owner===project&&(state.composing||document.activeElement===input)&&input.value.trim()===String(value??''))continue;
    input.value=value;
    if(state&&!state.composing)state.owner=project;
  }
  if($('logoExportName')){const name=suggestedLogoName(project);$('logoExportName').placeholder=name==='LOGO'?'填写店名，用于PLT命名':name;}
  $('lockRatio').checked=s.lockRatio;$('traceInvert').checked=project.traceOptions.invert;
  $('logoAppearance').value=project.appearanceMode||'mono';
  $('freePosition').checked=true;
  setText('opacityValue',Math.round(s.opacity*100)+'%');setText('thresholdValue',String(project.traceOptions.threshold));
  const savedSurface=validateSurfacePreview(s.surfacePreview),surface=savedSurface?.enabled?savedSurface:{enabled:false,curve:0,compression:1,perspective:0};$('surfaceEnabled').checked=!!surface.enabled||!!surfaceTool?.active;for(const [id,key]of [['surfaceCurve','curve'],['surfaceCompression','compression'],['surfacePerspective','perspective']]){$(id).value=Math.round(surface[key]*100);setText(id+'Value',Math.round(surface[key]*100)+'%');}
}
function syncStatus(){
  const issue=placementIssue(),production=productionIssue(),confirmed=project.confirmed?.revision===project.revision;
  const busy=loading||logoPending||tracePending||confirmationPending;
  const multiple=selectedArtworks().length>1;
  if($('selectAllArtwork'))$('selectAllArtwork').disabled=busy||productViewPending||!project.objects.some(object=>object.logoData);
  const missingLogoName=production==='请填写LOGO名称后再确认和导出PLT';
  if($('logoExportName')){$('logoExportName').disabled=busy||productViewPending;$('logoExportName').required=missingLogoName;$('logoExportName').setAttribute('aria-invalid',String(missingLogoName));}
  if(!productViewPending&&selectedProduct?.viewId)$('productViewSelect').value=selectedProduct.viewId;
  $('downloadPlt').disabled=!confirmed||!!issue||!!production;$('downloadSvg').disabled=!confirmed||!!issue||!!production;
  $('openConfirm').disabled=confirmationPending||confirmed||!!issue||!!production||!!orderTools?.recognizing;setText('openConfirm',confirmationPending?'正在记录…':confirmed?`已记录确认 · V${project.revision}`:'记录客户确认');$('downloadProof').disabled=confirmationPending||!!issue;
  $('logoDropZone').setAttribute('aria-busy',String(logoPending));
  $('clearLogo').disabled=!canRemoveArtwork();
  $('deleteSelectedArtwork').disabled=!canRemoveArtwork();
  if($('clearAllArtwork'))$('clearAllArtwork').disabled=busy||!project.objects.some(object=>object.logoData);
  $('editLogo').disabled=!project.logoData||busy||multiple;
  for(const id of ['addTextLogo','addImageLogo','addDumpling','addFoodMotif','openTemporaryProduct','calibrateTemporaryProduct'])if($(id))$(id).disabled=busy||(['addFoodMotif','openTemporaryProduct','calibrateTemporaryProduct'].includes(id)&&productViewPending);
  const isText=project.logoSource==='text';$('editLogo').textContent=isText?'编辑选中文字':'描摹选中图案 / 抠图';$('traceSettings').hidden=isText||!!project.foodMotif||!project.logoData;
  const colored=project.appearanceMode==='color'&&!isText;
  $('logoAppearance').disabled=busy||productViewPending||multiple||isText||!!project.foodMotif||!project.logoData||project.logoNeedsCleanup;
  $('logoColor').disabled=busy||multiple||colored;
  for(const id of ['logoWidth','logoHeight','posX','posY','logoRotation','logoOpacity','lockRatio','centerLogo','fitLogo','traceThreshold','traceInvert','traceSpeckle'])$(id).disabled=busy||multiple;
  setText('logoAppearanceHint',isText?'文字可用“效果颜色”设为红色、金色等。':colored?'彩标保留原图颜色；PNG效果图同步保留。':'单色标可指定效果颜色；彩标保留图片原色。');
  if($('transformMode')){$('transformMode').textContent=multiple?`已选 ${selectedArtworks().length} 个 · 一起移动`:objectTransformMode==='rotate'?'旋转模式':'缩放模式';$('transformMode').disabled=busy||multiple;$('transformMode').setAttribute('aria-pressed',String(!multiple&&objectTransformMode==='rotate'));}
  renderArtworkList();arcTool?.sync();surfaceTool?.sync();
  $('bowlSurfacePreview').setAttribute('aria-pressed',String(!!surfaceTool?.active));$('bowlSurfacePreview').disabled=busy||multiple||!trace||!objectSelected;for(const id of ['surfaceEnabled','surfaceCurve','surfaceCompression','surfacePerspective'])$(id).disabled=busy||multiple||!trace||!objectSelected;
  $('zoomLogo').disabled=busy||!productImage||!artworkEntries().some(entry=>entry.trace);$('zoomProduct').disabled=!productImage;
  const warning=issue||production;
  if($('placementWarning')){$('placementWarning').textContent=warning;$('placementWarning').hidden=!warning||!artworkEntries().length;}
  project.confirmationDraft=prepareConfirmationDraft(project);
  if($('confirmedDetails'))$('confirmedDetails').textContent=confirmed?`${project.confirmed.person} · ${readableDate(project.confirmed.at)}${project.confirmed.productionCleanup?.total?` · 已自动优化 ${project.confirmed.productionCleanup.total} 处微小细节`:''}`:'调整内容后，需要重新确认当前版本。';
  setText('logoSizeSummary',trace?`${round(project.placement.widthMm)} × ${round(project.placement.heightMm)} ${selectedProduct?.temporary&&!selectedProduct.calibrated?'预览':'mm'}`:'尚未上传LOGO');
  orderTools?.sync();
  if(typeof syncAILogoControls==='function')syncAILogoControls();
  if(typeof syncOriginalLogoSvgControls==='function')syncOriginalLogoSvgControls();
  if(multiple){$('aiLogoClean').disabled=true;$('aiLogoRestore').disabled=true;}
}

function geometry(s=project.placement,t=trace){
  if(!selectedProduct||!productImage||!t)return null;
  const p=selectedProduct,a=p.area,W=productImage.naturalWidth,H=productImage.naturalHeight;
  const aw=a.width*W,ah=a.height*H,base=(a.rotationDeg||0)*Math.PI/180;
  const px=s.x/p.maxWidthMm*aw,py=s.y/p.maxHeightMm*ah;
  return {W,H,area:{cx:(a.x+a.width/2)*W,cy:(a.y+a.height/2)*H,width:aw,height:ah,angle:base},
    cx:(a.x+a.width/2)*W+px*Math.cos(base)-py*Math.sin(base),cy:(a.y+a.height/2)*H+px*Math.sin(base)+py*Math.cos(base),
    width:s.widthMm/p.maxWidthMm*aw,height:s.heightMm/p.maxHeightMm*ah,angle:base+s.rotation*Math.PI/180};
}
function photoPositionFrame(){
  if(!selectedProduct||!productImage)return null;const a=selectedProduct.area,W=productImage.naturalWidth,H=productImage.naturalHeight;
  return {W,H,cx:(a.x+a.width/2)*W,cy:(a.y+a.height/2)*H,scaleX:a.width*W/selectedProduct.maxWidthMm,scaleY:a.height*H/selectedProduct.maxHeightMm,angle:(a.rotationDeg||0)*Math.PI/180};
}
function displayPosition(){
  const f=photoPositionFrame(),s=project.placement;if(!f)return {x:s.x,y:s.y};const dx=s.x*f.scaleX,dy=s.y*f.scaleY,c=Math.cos(f.angle),t=Math.sin(f.angle);
  return {x:(f.cx+dx*c-dy*t-f.W/2)/f.scaleX,y:(f.cy+dx*t+dy*c-f.H/2)/f.scaleY};
}
function moveLogoTo(point){
  const f=photoPositionFrame();if(!f)return;const dx=point.x-f.cx,dy=point.y-f.cy,c=Math.cos(f.angle),t=Math.sin(f.angle);
  project.placement.x=(dx*c+dy*t)/f.scaleX;project.placement.y=(-dx*t+dy*c)/f.scaleY;
}
function setDisplayPosition(position){
  const f=photoPositionFrame();if(!f){project.placement.x=position.x;project.placement.y=position.y;return;}
  moveLogoTo({x:f.W/2+position.x*f.scaleX,y:f.H/2+position.y*f.scaleY});
}
function drawLogo(ctx,g,{outline=false,itemTrace=trace,placement=project.placement,artwork=activeArtwork(project)}={}){
  const t=itemTrace;if(!t||!g)return;
  const surface=validateSurfacePreview(placement.surfacePreview),colored=artwork?.appearanceMode==='color'&&artwork.logoSource!=='text';
  ctx.save();ctx.translate(g.cx,g.cy);ctx.rotate(g.angle);
  if(!surface?.enabled){ctx.scale(g.width/t.bounds.width,g.height/t.bounds.height);ctx.translate(-t.bounds.minX-t.bounds.width/2,-t.bounds.minY-t.bounds.height/2);}
  if(!outline){if(colored)ctx.globalCompositeOperation='source-over';else if(surface?.enabled)ctx.globalCompositeOperation='multiply';}
  ctx.globalAlpha=placement.opacity;ctx.fillStyle=placement.color;ctx.beginPath();
  for(const ring of t.rings){if(ring.length<3)continue;const points=surface?.enabled?warpSurfaceRing(ring,t.bounds,surface).map(([u,v])=>[u*g.width,v*g.height]):ring;ctx.moveTo(...points[0]);for(let i=1;i<points.length;i++)ctx.lineTo(...points[i]);ctx.closePath();}
  try{
    if(outline){ctx.globalAlpha=1;ctx.strokeStyle='#b94b15';ctx.lineWidth=(surface?.enabled?1:Math.max(t.bounds.width/g.width,t.bounds.height/g.height))*1.1/(scene?.scale||1);ctx.stroke();}
    else if(colored){
      const image=artworkColorImages.get(artwork.logoColorData);
      if(image){const bitmap=getColorArtworkImage(image,sourceTracedArtwork(artwork),t,placement),sx=surface?.enabled?g.width:1,sy=surface?.enabled?g.height:1;ctx.clip('evenodd');ctx.drawImage(bitmap.image,bitmap.x*sx,bitmap.y*sy,bitmap.width*sx,bitmap.height*sy);}
    }else ctx.fill('evenodd');
  }finally{ctx.restore();}
}
function drawArtwork(ctx,{outline=false}={}){for(const {object,trace:t}of artworkEntries())if(t)drawLogo(ctx,geometry(object.placement,t),{outline,itemTrace:t,placement:object.placement,artwork:object});}
function corners(g){const c=Math.cos(g.angle),s=Math.sin(g.angle);return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>({x:g.cx+a*g.width/2*c-b*g.height/2*s,y:g.cy+a*g.width/2*s+b*g.height/2*c}));}
function renderStage(){
  const rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height||$('workspaceView').hidden)return;
  const dpr=Math.min(devicePixelRatio||1,2),width=Math.max(1,rect.width),height=Math.max(1,rect.height);
  if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);}
  context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,width,height);context.fillStyle='#f5f5f7';context.fillRect(0,0,width,height);
  if(!productImage){scene=null;$('stageEmpty').hidden=false;return;}
  $('stageEmpty').hidden=true;
  const W=productImage.naturalWidth,H=productImage.naturalHeight;scene=cameraScene({width,height},{width:W,height:H},{zoom,center:viewCenter});const {scale,ox,oy}=scene;
  setText('previewZoom',Math.round(zoom*100)+'%');context.save();context.translate(ox,oy);context.scale(scale,scale);context.drawImage(productImage,0,0,W,H);
  drawArtwork(context,{outline:outlineView});const g=pickGeometry();if(selectedArtworks().length>1)drawMultipleSelection(context,scale);else if(g&&objectSelected){if(surfaceTool?.active)surfaceTool.draw(context,geometry(),scale);else if(arcTool?.active)arcTool.draw(context,g,scale);else drawPickSelection(context,g,{scale,mode:objectTransformMode});}
  context.restore();
}
function pickGeometry(){return surfaceBounds(geometry(),project.placement.surfacePreview);}
function selectionGeometry(){
  const ids=new Set(selectedArtworks().map(object=>object.id));
  const boxes=artworkEntries().filter(({object,trace})=>ids.has(object.id)&&trace).map(({object,trace})=>surfaceBounds(geometry(object.placement,trace),object.placement.surfacePreview)).filter(Boolean);
  if(!boxes.length)return null;if(boxes.length===1)return boxes[0];
  const points=boxes.flatMap(corners),xs=points.map(point=>point.x),ys=points.map(point=>point.y),left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
  return {cx:(left+right)/2,cy:(top+bottom)/2,width:right-left,height:bottom-top,angle:0};
}
function drawMultipleSelection(ctx,scale){
  const combined=selectionGeometry();if(!combined)return;
  ctx.save();ctx.globalAlpha=1;ctx.lineWidth=1/scale;ctx.strokeStyle='#202020';ctx.setLineDash([5/scale,3/scale]);
  ctx.strokeRect(combined.cx-combined.width/2,combined.cy-combined.height/2,combined.width,combined.height);
  ctx.lineWidth=.75/scale;ctx.setLineDash([2/scale,3/scale]);
  for(const object of selectedArtworks()){
    const g=surfaceBounds(geometry(object.placement,tracedArtwork(object)),object.placement.surfacePreview);if(!g)continue;
    ctx.beginPath();corners(g).forEach((point,i)=>i?ctx.lineTo(point.x,point.y):ctx.moveTo(point.x,point.y));ctx.closePath();ctx.stroke();
  }
  ctx.restore();
}
function updateCamera(camera){zoom=camera.zoom;viewCenter=camera.center;renderStage();}
function zoomPreview(factor,anchor){if(scene&&!drag&&!viewPan&&!arcTool?.dragging&&!surfaceTool?.dragging){updateCamera(zoomCamera(scene,factor,anchor));canvas.focus({preventScroll:true});}}
function fitProductPreview(){endViewGesture();zoom=1;viewCenter=null;renderStage();canvas.focus({preventScroll:true});}
async function focusLogoPreview(){
  if(!scene||!productImage||loading||logoPending||tracePending||productViewPending)return;
  const entries=artworkEntries().filter(entry=>entry.trace),target=entries.find(entry=>entry.object.id===project.activeObjectId)||entries[0];if(!target)return;
  endViewGesture();if(!objectSelected||project.activeObjectId!==target.object.id)await selectArtwork(target.object.id);
  const g=selectedArtworks().length>1?selectionGeometry():surfaceBounds(geometry(target.object.placement,target.trace),target.object.placement.surfacePreview);if(!g)return;objectSelected=true;updateCamera(focusCamera(scene,g));canvas.focus({preventScroll:true});syncStatus();
}
function toggleLargePreview(){previewExpanded=!previewExpanded;$('previewPanel').classList.toggle('is-expanded',previewExpanded);document.body.classList.toggle('preview-expanded-open',previewExpanded);$('expandPreview').textContent=previewExpanded?'退出大图':'大图查看';$('expandPreview').setAttribute('aria-expanded',String(previewExpanded));requestAnimationFrame(renderStage);}
function setSurfacePreview(enabled){
  if(loading||logoPending||tracePending||productViewPending||!trace||!objectSelected)return;
  endDrag();arcTool?.deactivate();const current=validateSurfacePreview(project.placement.surfacePreview);
  if(enabled&&!current){prepareSurfaceEditing();surfaceTool?.activate();$('surfaceSettings').open=true;syncInputs();syncStatus();renderStage();return;}
  if(!enabled&&!current?.enabled){surfaceTool?.deactivate();syncInputs();syncStatus();renderStage();return;}
  const next={...(current||{curve:0,compression:1,perspective:0}),enabled};
  if(current?.enabled===enabled)return;project.placement.surfacePreview=next;if(!enabled)surfaceTool?.deactivate();
  const changesShape=Math.abs(next.curve)>1e-9||Math.abs(next.compression-1)>1e-9||Math.abs(next.perspective)>1e-9;
  $('surfaceSettings').open=true;if(changesShape)edited('碗内贴合预览已调整');else scheduleSave();syncInputs();syncStatus();renderStage();
}
function toggleSurfaceEditing(){
  if(loading||logoPending||tracePending||productViewPending||!trace||!objectSelected)return;
  if(surfaceTool?.active)surfaceTool.deactivate();else{prepareSurfaceEditing();surfaceTool?.activate();}$('surfaceSettings').open=true;syncInputs();syncStatus();renderStage();
}
function prepareSurfaceEditing(){
  endViewGesture();arcTool?.deactivate();editorTool='select';for(const [id,value]of [['toolSelect','select'],['toolPlace','place'],['toolPan','pan']])$(id).setAttribute('aria-pressed',String(value==='select'));canvas.style.cursor='default';
}
function changeSurfacePreview(key,value){
  if(loading||logoPending||tracePending||productViewPending||!trace||!objectSelected)return;
  endDrag();arcTool?.deactivate();const current=validateSurfacePreview(project.placement.surfacePreview),base=current?.enabled?current:{enabled:true,curve:0,compression:1,perspective:0},next=validateSurfacePreview({...base,[key]:value});
  if(['curve','compression','perspective'].every(name=>Math.abs(next[name]-base[name])<1e-9))return;
  project.placement.surfacePreview=next;edited('碗内贴合预览已调整');syncInputs();syncStatus();renderStage();
}
function scenePoint(event){const r=canvas.getBoundingClientRect();return {x:(event.clientX-r.left-scene.ox)/scene.scale,y:(event.clientY-r.top-scene.oy)/scene.scale};}
function hitArtwork(point){
  return artworkEntries().reverse().find(({object,trace:t})=>{const g=surfaceBounds(geometry(object.placement,t),object.placement.surfacePreview);if(!g)return false;const dx=point.x-g.cx,dy=point.y-g.cy;return Math.abs(dx*Math.cos(g.angle)+dy*Math.sin(g.angle))<=g.width/2+5/scene.scale&&Math.abs(-dx*Math.sin(g.angle)+dy*Math.cos(g.angle))<=g.height/2+5/scene.scale;});
}
function selectionHandles(g){return pickHandles(g,{scale:scene?.scale||1,mode:objectTransformMode});}
function handleAt(g,p){if(!g||!objectSelected||selectedArtworks().length>1||arcTool?.active||surfaceTool?.active)return null;const dx=p.x-g.cx,dy=p.y-g.cy,lx=dx*Math.cos(g.angle)+dy*Math.sin(g.angle),ly=-dx*Math.sin(g.angle)+dy*Math.cos(g.angle);if(Math.abs(lx)<g.width*.25&&Math.abs(ly)<g.height*.25)return null;const candidates=selectionHandles(g).map(h=>({h,d:Math.hypot(h.x-p.x,h.y-p.y)})).sort((a,b)=>a.d-b.d);return candidates[0]?.d<8/scene.scale?candidates[0].h:null;}
function startViewPan(event,{clearSelectionOnClick=false}={}){
  if(!scene||viewPan||drag||arcTool?.dragging||surfaceTool?.dragging)return false;
  viewPan={pointerId:event.pointerId,x:event.clientX,y:event.clientY,scene,clearSelectionOnClick,moved:false};
  canvas.focus({preventScroll:true});canvas.setPointerCapture(event.pointerId);canvas.style.cursor='grabbing';event.preventDefault();event.stopImmediatePropagation();return true;
}
canvas.addEventListener('pointerdown',event=>{
  if(!scene||loading||logoPending||tracePending||productViewPending)return;
  if(event.button===1||event.button===0&&(editorTool==='pan'||spacePanning))startViewPan(event);
},true);
canvas.addEventListener('pointerdown',event=>{
  if(!scene||viewPan||drag||loading||logoPending||tracePending||productViewPending)return;
  if(event.button!==0)return;
  const p=scenePoint(event),priorId=project.activeObjectId,wasSelected=objectSelected;let g=pickGeometry(),clickedId=priorId;
  let handle=handleAt(g,p);
  if(event.shiftKey&&editorTool==='select'&&!handle){
    const hit=hitArtwork(p);if(hit){selectArtwork(hit.object.id,{toggle:true}).catch(errorToast);canvas.focus({preventScroll:true});event.preventDefault();return;}
  }
  let rotate=!!(g&&objectSelected&&objectTransformMode==='rotate'&&handle);
  if(editorTool!=='place'&&!handle&&!rotate){
    const hit=hitArtwork(p);if(!hit){startViewPan(event,{clearSelectionOnClick:editorTool==='select'});return;}
    clickedId=hit.object.id;
    if(!selectedArtworks().some(object=>object.id===hit.object.id)){selectArtwork(hit.object.id).catch(errorToast);g=pickGeometry();handle=null;rotate=false;}
  }
  if(!g)return;let placed=false;
  if(editorTool==='place'){moveLogoTo(p);g=pickGeometry();placed=true;}
  objectSelected=true;drag={pointerId:event.pointerId,mode:editorTool==='place'?'move':rotate?'rotate':handle?'resize':'move',handle,start:p,grabOffset:handle?{x:p.x-handle.ax,y:p.y-handle.ay}:{x:0,y:0},startAngle:Math.atan2(p.y-g.cy,p.x-g.cx),placement:clone(project.placement),placements:selectedArtworks().map(object=>({id:object.id,x:object.placement.x,y:object.placement.y})),clickedId,g,moved:placed,edited:placed,wasSelected:wasSelected&&priorId===project.activeObjectId};
  canvas.focus({preventScroll:true});canvas.setPointerCapture(event.pointerId);event.preventDefault();if(placed)edited('对象位置已调整');syncInputs();syncStatus();renderStage();
});
canvas.addEventListener('pointermove',event=>{
  if(!scene)return;if(viewPan){if(event.pointerId!==viewPan.pointerId)return;const dx=event.clientX-viewPan.x,dy=event.clientY-viewPan.y;if(!viewPan.moved&&Math.hypot(dx,dy)<3)return;viewPan.moved=true;event.preventDefault();updateCamera(panCamera(viewPan.scene,dx,dy));return;}if(!drag){const p=scenePoint(event),g=pickGeometry(),h=handleAt(g,p);canvas.style.cursor=editorTool==='pan'||spacePanning?'grab':editorTool==='place'?'crosshair':h?h.cursor:hitArtwork(p)?'move':'grab';return;}if(event.pointerId!==drag.pointerId)return;const p=scenePoint(event),s=project.placement,g=drag.g,a=g.area;
  if(!drag.moved&&Math.hypot(p.x-drag.start.x,p.y-drag.start.y)<.25/scene.scale)return;
  drag.moved=true;if(!drag.edited){drag.edited=true;edited('LOGO位置、大小或旋转已调整');}
  if(drag.mode==='move'){
    const dx=p.x-drag.start.x,dy=p.y-drag.start.y;
    const offsetX=(dx*Math.cos(a.angle)+dy*Math.sin(a.angle))/a.width*selectedProduct.maxWidthMm,offsetY=(-dx*Math.sin(a.angle)+dy*Math.cos(a.angle))/a.height*selectedProduct.maxHeightMm;
    for(const start of drag.placements){const object=project.objects.find(object=>object.id===start.id);if(object){object.placement.x=start.x+offsetX;object.placement.y=start.y+offsetY;}}
  }else if(drag.mode==='rotate'){
    let degrees=drag.placement.rotation+(Math.atan2(p.y-g.cy,p.x-g.cx)-drag.startAngle)*180/Math.PI;if(event.ctrlKey)degrees=Math.round(degrees/15)*15;s.rotation=((degrees+540)%360)-180;
  }else{
    const h=drag.handle,box=resizePickBox({box:g,handle:{x:h.sx,y:h.sy},point:{x:p.x-drag.grabOffset.x,y:p.y-drag.grabOffset.y},fromCenter:event.shiftKey,freeCorner:event.altKey,minWidth:g.width/drag.placement.widthMm*.1,minHeight:g.height/drag.placement.heightMm*.1});
    s.widthMm=drag.placement.widthMm*box.width/g.width;s.heightMm=drag.placement.heightMm*box.height/g.height;
    const dx=box.cx-g.cx,dy=box.cy-g.cy;s.x=drag.placement.x+(dx*Math.cos(a.angle)+dy*Math.sin(a.angle))/a.width*selectedProduct.maxWidthMm;s.y=drag.placement.y+(-dx*Math.sin(a.angle)+dy*Math.cos(a.angle))/a.height*selectedProduct.maxHeightMm;
  }
  syncInputs();syncStatus();renderStage();
});
function endDrag({completedClick=false}={}){if(!drag)return;const changed=drag.moved,multiple=drag.placements?.length>1,clickedId=drag.clickedId,toggle=completedClick&&!changed&&!multiple&&drag.mode==='move'&&drag.wasSelected&&editorTool==='select'&&!arcTool?.active&&!surfaceTool?.active;drag=null;if(completedClick&&!changed&&multiple&&clickedId)selectArtwork(clickedId).catch(errorToast);if(toggle)objectTransformMode=objectTransformMode==='scale'?'rotate':'scale';if(changed)scheduleSave();syncInputs();syncStatus();renderStage();}
function endViewGesture(event){
  const gesture=viewPan||drag;if(event&&gesture&&event.pointerId!==gesture.pointerId)return;
  const pan=viewPan;viewPan=null;
  if(pan){if(event?.type==='pointerup'&&pan.clearSelectionOnClick&&!pan.moved){objectSelected=false;selectedArtworkIds.clear();}try{if(canvas.hasPointerCapture(pan.pointerId))canvas.releasePointerCapture(pan.pointerId);}catch{}syncStatus();renderStage();}
  endDrag({completedClick:event?.type==='pointerup'});canvas.style.cursor=editorTool==='place'?'crosshair':'grab';
}
canvas.addEventListener('pointerenter',()=>{previewPointerInside=true;});canvas.addEventListener('pointerleave',()=>{previewPointerInside=false;});
canvas.addEventListener('pointerup',endViewGesture);canvas.addEventListener('pointercancel',endViewGesture);
canvas.addEventListener('lostpointercapture',endViewGesture);
canvas.addEventListener('wheel',event=>{if(!scene||drag||viewPan||arcTool?.dragging||surfaceTool?.dragging)return;event.preventDefault();const r=canvas.getBoundingClientRect();zoomPreview(Math.exp(-clamp(event.deltaY,-300,300)*.002),{x:event.clientX-r.left,y:event.clientY-r.top});},{passive:false});
canvas.addEventListener('keydown',event=>{if(selectAllArtworkOnKey(event)||deleteArtworkOnKey(event))return;if(!trace||!objectSelected||loading||tracePending||productViewPending||logoPending||confirmationPending||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const objects=selectedArtworks(),before={x:project.placement.x,y:project.placement.y},step=event.shiftKey?1:.1,position=displayPosition();position.x+=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0;position.y+=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0;setDisplayPosition(position);const dx=project.placement.x-before.x,dy=project.placement.y-before.y;for(const object of objects)if(object.id!==project.activeObjectId){object.placement.x+=dx;object.placement.y+=dy;}edited('LOGO位置已调整');syncInputs();renderStage();});

function wrapProofText(ctx,text,maxWidth){
  const lines=[];
  for(const paragraph of String(text).split('\n')){let line='';for(const char of paragraph){if(line&&ctx.measureText(line+char).width>maxWidth){lines.push(line);line=char;}else line+=char;}lines.push(line);}
  return lines;
}
async function proofBlob(){
  const projectId=project.id,revision=project.revision;
  await Promise.all(artworkEntries().filter(({object})=>object.appearanceMode==='color').map(({object})=>loadArtworkColor(object.logoColorData)));
  if(project.id!==projectId||project.revision!==revision)throw new Error('排版已改变，请重新下载当前版本效果图');
  const issue=placementIssue();if(issue)throw new Error(issue);
  const combined=productionArtwork(),count=artworkEntries().length;
  const W=Math.max(1200,productImage.naturalWidth),scale=W/productImage.naturalWidth,H=Math.round(productImage.naturalHeight*scale);
  const c=document.createElement('canvas'),ctx=c.getContext('2d');c.width=W;ctx.font='18px system-ui,sans-serif';
  const uncalibrated=!!selectedProduct?.temporary&&!selectedProduct.calibrated,surface=project.objects.some(o=>o.placement.surfacePreview?.enabled);
  const cleanup=confirmationValid()?project.confirmed.productionCleanup:null;
  const footer=[`${selectedProduct.name}${selectedProduct.viewLabel?' · '+selectedProduct.viewLabel:''}  |  ${count} 个对象  |  ${uncalibrated?'临时产品未标定，尺寸仅为预览比例':`组合尺寸 ${round(combined.bounds.width)} × ${round(combined.bounds.height)} mm`}`,
    `客户：${project.customerName||'未填写'}`,`订单备注：${project.note||'无'}`,project.orderDetails||'',
    cleanup?.total?`生产轮廓已自动优化 ${cleanup.total} 处微小细节（填平 ${cleanup.filledHoles} 个微孔、清理 ${cleanup.removedSpecks} 个微点）；处理精度 ${cleanup.gridMm} mm。`:'',
    uncalibrated?'PNG保留单色及彩标效果；当前临时产品未标定，仅供排版预览，不能作为生产尺寸。':surface?'PNG保留彩标与碗内贴合效果；PLT/SVG为平面单色轮廓，曲面加工需实物标定。':'PNG保留单色及彩标效果；PLT/SVG按毫米尺寸、相对位置和旋转输出单色组合轮廓。'].filter(Boolean).flatMap(text=>wrapProofText(ctx,text,W-60));
  c.height=H+108+footer.length*28;ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
  ctx.fillStyle='#23364a';ctx.font='bold 24px system-ui,sans-serif';ctx.fillText(`定制效果${confirmationValid()?'已确认':'确认稿'}  ${project.orderNo}  V${project.revision}`,30,42);
  ctx.save();ctx.translate(0,66);ctx.scale(scale,scale);ctx.drawImage(productImage,0,0);drawArtwork(ctx);ctx.restore();
  ctx.fillStyle='#526174';ctx.font='18px system-ui,sans-serif';for(let i=0;i<footer.length;i++)ctx.fillText(footer[i],30,H+103+i*28);
  return new Promise((resolve,reject)=>c.toBlob(blob=>blob?resolve(blob):reject(new Error('效果图生成失败，请重试')),'image/png'));
}
function blobDataURL(blob){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('效果图读取失败'));reader.readAsDataURL(blob);});}
async function makeHandoffPacket(){
  const production=productionIssue();if(production)throw new Error(production);
  if(!confirmationValid())throw new Error('请先记录当前版本的客户确认');const issue=placementIssue();if(issue)throw new Error(issue);
  const snapshot=clone(project),orderText=buildOrderText(snapshot);
  if(!orderText)throw new Error('订单信息为空，请先粘贴订单截图或填写订单文字后再一键复制');
  const combined=productionArtwork(),result=toHPGL(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0,smallDetail:'auto'}),pltFilename=logoPltFilename(snapshot);
  const proof=await blobDataURL(await proofBlob());
  return {orderNo:snapshot.orderNo,revision:snapshot.revision,orderText,pltFilename,proof,plt:result.text};
}
function applyRecognizedOrder(parsed){
  const patch=orderFieldsFromRecognition(project,parsed);
  if(parsed.orderNo&&parsed.orderNo!==project.orderNo&&!orderTools?.recognizing)project.orderScreenshot=null;
  if(Object.entries(patch).some(([key,value])=>(project[key]||'')!==value)){Object.assign(project,patch);edited('订单截图信息已更新');}
  syncInputs();syncStatus();
}
function setOrderScreenshot(screenshot){
  project.orderScreenshot=screenshot;scheduleSave();syncStatus();
}
function clearOrderData(){
  const changed=!!(buildOrderText(project)||project.confirmed);
  Object.assign(project,{orderNo:'',customerName:'',note:'',orderDetails:'',orderScreenshot:null});
  delete project.confirmationDraft;
  if(changed)edited('订单信息已清空');else scheduleSave();
  syncInputs();syncStatus();
}

function confirmationValid(){return project.confirmed?.revision===project.revision;}
async function recordCustomerConfirmation(){
  if(confirmationPending)return;
  if(drag||viewPan||arcTool?.dragging||surfaceTool?.dragging)return toast('请先结束拖动，再记录客户确认','error');
  if(loading||logoPending||tracePending||productViewPending)return toast('正在处理当前项目，请稍候再确认','error');
  const production=productionIssue();if(production)return toast(production,'error');
  const issue=placementIssue();if(issue)return toast(issue,'error');
  if(orderTools?.recognizing)return toast('订单截图正在识别，请稍候','error');
  if(confirmationValid())return;
  let combined;try{combined=productionArtwork();}catch(error){return errorToast(error);}
  const target=project,revision=project.revision,snapshot=clone(project);
  snapshot.confirmationDraft=prepareConfirmationDraft(snapshot);
  snapshot.confirmed=recordPreparedConfirmation(snapshot);snapshot.updatedAt=now();
  let record,plt;try{
    const result=toHPGL(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0,smallDetail:'auto'});
    if(result.cleanup?.total)snapshot.confirmed.productionCleanup=clone(result.cleanup);
    plt={filename:logoPltFilename(snapshot),text:result.text};record=buildCustomerRecord(snapshot,selectedProduct);
  }catch(error){return errorToast(error);}
  clearTimeout(saveTimer);confirmationPending=true;syncStatus();
  try{
    await customerRecordStore.commit(snapshot,record,{isCurrent:()=>project===target&&project.revision===revision,plt});
    if(project===target&&project.revision===revision){
      project.confirmationDraft=snapshot.confirmationDraft;project.confirmed=snapshot.confirmed;project.updatedAt=snapshot.updatedAt;
      toast(`已记录 V${revision} 客户确认，并汇入客户数据（含 PLT）${snapshot.confirmed.productionCleanup?.total?`；已自动优化 ${snapshot.confirmed.productionCleanup.total} 处微小细节`:''}`);
    }
  }catch(error){errorToast(new Error(`客户确认未保存：${error.message||String(error)}`));}
  finally{confirmationPending=false;syncStatus();if(project===target&&!confirmationValid())scheduleSave();}
}

function exportPlt(){
  const production=productionIssue();if(production)return toast(production,'error');
  if(!confirmationValid())return toast('请先记录当前版本的客户确认','error');const issue=placementIssue();if(issue)return toast(issue,'error');
  const combined=productionArtwork(),result=toHPGL(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0,smallDetail:'auto'});
  download(result.text,logoPltFilename(project),'application/vnd.hp-hpgl');toast(`已导出当前确认版的闭合轮廓PLT${result.cleanup?.total?`；已自动优化 ${result.cleanup.total} 处微小细节`:''}`);
}
async function exportProject(){
  await saveProject();const packet=clone(project);
  if(selectedProduct&&productImage){const c=document.createElement('canvas');c.width=productImage.naturalWidth;c.height=productImage.naturalHeight;c.getContext('2d').drawImage(productImage,0,0);packet.portableTemplate={...clone(selectedProduct),image:c.toDataURL(selectedProduct.temporary||selectedProduct.image.startsWith('data:image/png;')?'image/png':'image/jpeg',.92)};}
  if(packet.templateSnapshot)delete packet.templateSnapshot.views;if(packet.portableTemplate){delete packet.portableTemplate.views;packet.portableTemplate.exportScope='current-view';}
  download(JSON.stringify(packet,null,2),filename('项目.json'),'application/json');
}
async function importProject(file){
  if(!file)return;if(file.size>40*1024*1024)throw new Error('项目文件过大，请选择40MB以内的项目');
  const value=hydrateProject(JSON.parse(await file.text()));validateProject(value);
  // Import creates a new local record. A carried confirmation remains a historical
  // note; the receiving operator records confirmation again for this copy.
  if(value.portableTemplate){validateTemplate(value.portableTemplate);value.templateSnapshot={...value.portableTemplate,id:value.productId||value.portableTemplate.id||'imported-'+uid()};value.productId=value.templateSnapshot.id;delete value.portableTemplate;}
  value.id=uid();value.importedAt=now();value.confirmed=null;
  await restoreProject(value);await saveProject();renderCategories();renderProductGrid();toast('项目已导入，请核对并重新记录确认');
}
function validateProject(value){
  if(value?.schema!=='logo-workbench/2'||!Array.isArray(value.objects))throw new Error('这不是有效的工作台项目文件');
  for(const [key,max]of [['orderNo',100],['customerName',100],['note',2000],['orderDetails',4000]])if(value[key]!=null&&(typeof value[key]!=='string'||value[key].length>max))throw new Error('项目订单信息格式无效或过长');
  if(value.logoExportName!=null&&(typeof value.logoExportName!=='string'||value.logoExportName.length>200))throw new Error('项目LOGO名称格式无效或过长');
  if(value.orderScreenshot!=null){const s=value.orderScreenshot;if(typeof s.data!=='string'||!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(s.data)||s.data.length>16*1024*1024||typeof s.name!=='string'||s.name.length>200)throw new Error('项目订单截图格式无效或过大');}
  for(const o of value.objects){
    if(o.aiCleanup!=null)validateAILogoMetadata(o.aiCleanup);
    if(o.foodMotif!=null)getFoodMotifAssetTrace(o);
    if(o.logoData&&!/^data:image\/(png|jpeg|webp);base64,/.test(o.logoData))throw new Error('项目图案图片格式不支持');
    if(o.logoOriginalData&&!/^data:image\/(png|jpeg|webp);base64,/.test(o.logoOriginalData))throw new Error('项目图案原图格式不支持');
    if(!['mono','color'].includes(o.appearanceMode))throw new Error('项目标识效果无效');
    if(o.logoColorData!=null&&(typeof o.logoColorData!=='string'||!/^data:image\/png;base64,/.test(o.logoColorData)))throw new Error('项目彩标图片格式不支持');
    if(o.appearanceMode==='color'&&(!o.logoColorData||o.logoSource==='text'))throw new Error('项目彩标缺少原色图片，或文字效果设置无效');
    if(o.logoEdit!=null){
      // Validate persisted recipes without decoding or processing their image.
      try{extractLogoPixels({width:0,height:0,data:new Uint8ClampedArray(0)},o.logoEdit);}
      catch(error){throw new Error(`项目LOGO抠图设置无效：${error.message}`);}
    }
    if(o.logoSource==='text'){validateTextRecipe(o.textLogo);if(!o.logoData)throw new Error('文字项目缺少已生成的字形');if(typeof o.textLogo.fontVersion!=='string'||!/^[0-9a-f]{64}$/.test(o.textLogo.fontVersion))throw new Error('文字项目的字体版本无效');}
    for(const k of ['widthMm','heightMm','x','y','rotation','opacity'])if(!Number.isFinite(o.placement[k]))throw new Error('项目排版参数无效');
    if(o.placement.widthMm<=0||o.placement.heightMm<=0||Math.abs(o.placement.rotation)>360||o.placement.opacity<0||o.placement.opacity>1)throw new Error('项目排版参数超出范围');
    const arc=validateArc(o.placement.arc);if(o.textLogo?.arcGlyphs)validateArcGlyphs(o.textLogo.arcGlyphs,o.textLogo.fontVersion);if(arc?.mode==='glyphs'){if(o.logoSource!=='text')throw new Error('逐字弯排对象必须是文字');validateArcGlyphs(o.textLogo?.arcGlyphs,o.textLogo.fontVersion);}
    validateSurfacePreview(o.placement.surfacePreview);for(const view of Object.values(o.viewPlacements||{}))validateSurfacePreview(view?.surfacePreview);
    if(!/^#[0-9a-f]{6}$/i.test(o.placement.color))throw new Error('项目颜色格式无效');
  }
}
async function restoreProject(value){
  if(typeof cancelAILogoCleanup==='function')cancelAILogoCleanup({quiet:true});
  const restored=hydrateProject(value);validateProject(restored);arcTool?.deactivate();
  const generation=++restoreGeneration,isCurrent=()=>generation===restoreGeneration&&project===restored;
  clearTimeout(traceTimer);logoEditor?.close();textLogoEditor?.close();foodMotifPicker?.close();
  drag=null;selectedArtworkIds.clear();objectSelected=true;objectTransformMode='scale';loading=true;logoPending=false;tracePending=false;productViewPending=false;traceGeneration++;logoUploadGeneration++;productGeneration++;trace=null;artworkTraces.clear();project=restored;restored.placement.freePosition=true;selectedProduct=null;productImage=null;logoImage=null;
  try {
    const snapshot=restored.templateSnapshot?.id===restored.productId?restored.templateSnapshot:null;
    if(snapshot)validateTemplate(snapshot);
    if(restored.confirmed&&!snapshot){restored.confirmed=null;restored.revision++;}
    let p=snapshot||[...products,...customProducts].find(p=>p.id===restored.productId);
    if(!p&&restored.productId){restored.confirmed=null;restored.revision++;toast('原产品模板不可用，请重新选择并确认。','error');}
    if(!restored.productId)p=products[0]||availableProducts()[0];
    if(p){await selectProduct(p.id,{restore:true,productOverride:snapshot||productView(p,restored.productViewId)});if(!isCurrent())return;}
    else{setText('selectedProductName','请选择当前目录中的产品');setText('printAreaInfo','历史产品照片不可用，请重新选择并核对。');setText('stageCaption','等待选择产品');renderProductViews();}
    if(!isCurrent())return;
    $('logoPreview').hidden=!restored.logoData;if(restored.logoData)$('logoPreview').src=restored.logoData;
    setText('logoFileName',restored.logoName||'');syncInputs();syncStatus();renderStage();
    const selectedId=restored.activeObjectId;
    for(const object of restored.objects){if(!isCurrent())return;if(!object.logoData||object.logoNeedsCleanup)continue;restored.activeObjectId=object.id;await runTrace({preserveSize:true});if(!isCurrent())return;}
    restored.activeObjectId=selectedId;trace=tracedArtwork(activeArtwork(restored));
    await Promise.all(restored.objects.filter(object=>object.appearanceMode==='color').map(object=>loadArtworkColor(object.logoColorData)));if(!isCurrent())return;
  }finally{if(isCurrent()){loading=false;tracePending=false;syncArtworkPreview();syncInputs();syncStatus();renderStage();}}
  if(isCurrent()){
    setText('traceStatus',trace?`已整理 ${trace.rings.length} 条闭合轮廓`:restored.logoNeedsCleanup?'请选中图案并完成抠图':'添加文字或图案开始');
    if(!restored.confirmed&&!restored.logoExportName?.trim()&&suggestedLogoName(restored)==='LOGO'){
      const object=restored.objects.find(item=>item.logoData&&item.logoSource==='image'&&!item.foodMotif);
      if(object)void detectArtworkLogoName(object);
    }
  }
}

async function renderDrafts(){
  const list=(await db('getAll','projects')).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  $('draftsList').replaceChildren(...list.map(d=>{const card=document.createElement('article');card.className='draft-card';const p=d.templateSnapshot||[...products,...customProducts].find(p=>p.id===d.productId);
    card.innerHTML=`<div><h3>${escape(d.orderNo||'未命名订单')}</h3><p>${escape(d.customerName||'未填写客户')} · ${escape(p?.name||'未选产品')}</p><p class="muted">V${d.revision} · ${d.confirmed?'已记录确认':'待确认'} · ${escape(readableDate(d.updatedAt))}</p></div><div class="card-actions"><button class="btn btn-secondary" data-open>继续编辑</button><button class="btn btn-quiet" data-delete>删除</button></div>`;
    card.querySelector('[data-open]').onclick=async()=>{
      if(draftOpening||loading||logoPending||tracePending)return;draftOpening=true;
      const sourceProject=project,priorGeneration=restoreGeneration;
      try{
        await saveProject();if(project!==sourceProject||restoreGeneration!==priorGeneration||loading||logoPending||tracePending)return;
        const restoring=restoreProject(d),generation=restoreGeneration;await restoring;if(generation!==restoreGeneration)return;
        await saveProject();if(generation!==restoreGeneration)return;switchView('workspace');toast('已打开本机草稿');
      }catch(error){errorToast(error);}finally{draftOpening=false;}
    };
    card.querySelector('[data-delete]').onclick=async()=>{if(!window.confirm('删除这份本机草稿？已导出的文件不受影响。'))return;await db('delete','projects',d.id);await renderDrafts();};return card;}));
  if($('draftEmpty'))$('draftEmpty').hidden=list.length>0;
}
function switchView(view){
  if(!['workspace','templates','drafts','customers'].includes(view))return;
  for(const v of ['workspace','templates','drafts','customers'])$(v+'View').hidden=v!==view;
  document.querySelectorAll('[data-view]').forEach(b=>{const active=b.dataset.view===view;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  if(view==='templates')renderTemplates();if(view==='drafts')renderDrafts().catch(errorToast);if(view==='customers')customerRecordsView.refresh();if(view==='workspace')requestAnimationFrame(renderStage);
}

// A reusable template includes both the photograph placement area and real-mm
// limits. The photo rectangle is an editable approximation of the printed face.
let templateState=null,templateImage=null,templateDrag=null;
function mountTemplateEditor(){
  const dialog=document.createElement('dialog');dialog.id='templateDialog';dialog.className='template-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>配置产品比例</h2><p>上传产品原图，框选已知尺寸的区域以标定比例。LOGO位置可自由选择。</p></div><button type="button" class="btn btn-quiet" id="templateCancel">关闭</button></div><div class="template-editor-grid"><div class="template-canvas-wrap"><canvas id="templateCanvas" width="900" height="650" aria-label="拖动框选比例标定区域"></canvas><p class="muted" id="templateSelectionHint">先上传一张产品图片</p></div><div class="template-fields"><label>产品名称<input id="templateName" maxlength="60" placeholder="例如：9英寸白盘"></label><label>分类<input id="templateCategory" maxlength="25" placeholder="例如：盘碟"></label><label>产品原图<input id="templateImageInput" type="file" accept="image/png,image/jpeg,image/webp"></label><div class="field-row"><label>参考宽度 mm<input id="templateWidth" type="number" min="0.5" max="1000" step="0.5" value="60"></label><label>参考高度 mm<input id="templateHeight" type="number" min="0.5" max="1000" step="0.5" value="20"></label></div><label>参考区域倾角 °<input id="templateAngle" type="number" min="-180" max="180" step="1" value="0"></label><label>位置说明<input id="templatePlacement" maxlength="80" placeholder="例如：内壁上沿"></label><label class="check-row"><input id="templateCalibrated" type="checkbox">已按实物核对上述参考宽高</label><p class="muted">框选仅用于换算照片比例，LOGO可以自由摆放。尚未实测的模板会标记为待实测。</p><button type="button" class="btn btn-primary" id="templateSave">保存产品模板</button></div></div>`;
  document.body.append(dialog);$('templateCancel').onclick=()=>dialog.close();$('templateImageInput').onchange=async e=>{try{const f=e.target.files[0];if(!f)return;templateState.image=await imageDataUrl(f,1800);templateImage=await loadImage(templateState.image);templateState.area={x:.3,y:.25,width:.4,height:.2,rotationDeg:0};drawTemplateCanvas();}catch(e){errorToast(e);}};
  $('templateSave').onclick=()=>saveTemplate().catch(errorToast);
  $('templateAngle').oninput=()=>{if(templateState){templateState.area.rotationDeg=clamp(number($('templateAngle').value),-180,180);drawTemplateCanvas();}};
  const c=$('templateCanvas');
  c.onpointerdown=e=>{if(!templateImage)return;const pt=templatePoint(e);if(pt.x<0||pt.x>1||pt.y<0||pt.y>1)return;templateDrag=pt;c.setPointerCapture(e.pointerId);};
  c.onpointermove=e=>{if(!templateDrag)return;const pt=templatePoint(e);templateState.area={x:clamp(Math.min(pt.x,templateDrag.x),0,1),y:clamp(Math.min(pt.y,templateDrag.y),0,1),width:clamp(Math.abs(pt.x-templateDrag.x),.005,1),height:clamp(Math.abs(pt.y-templateDrag.y),.005,1),rotationDeg:number($('templateAngle').value)};templateState.area.width=Math.min(templateState.area.width,1-templateState.area.x);templateState.area.height=Math.min(templateState.area.height,1-templateState.area.y);drawTemplateCanvas();};
  c.onpointerup=()=>templateDrag=null;c.onpointercancel=()=>templateDrag=null;
  const add=document.createElement('button');add.id='newTemplate';add.className='btn btn-primary';add.textContent='新增产品模板';add.onclick=()=>openTemplateEditor();
  const help=document.createElement('p');help.className='muted';help.textContent='上传产品照片，框选已知尺寸的区域并填写实测宽高，以标定照片比例。模板保存在本机，可随项目导出交接。';$('templateForm').replaceChildren(help,add);
}
function templateTransform(){const c=$('templateCanvas'),w=templateImage?.naturalWidth||900,h=templateImage?.naturalHeight||650,scale=Math.min((c.width-32)/w,(c.height-32)/h);return {scale,x:(c.width-w*scale)/2,y:(c.height-h*scale)/2,w,h};}
function templatePoint(e){const c=$('templateCanvas'),r=c.getBoundingClientRect(),t=templateTransform();return {x:((e.clientX-r.left)*c.width/r.width-t.x)/t.scale/t.w,y:((e.clientY-r.top)*c.height/r.height-t.y)/t.scale/t.h};}
function drawTemplateCanvas(){
  const c=$('templateCanvas'),ctx=c.getContext('2d');ctx.fillStyle='#f5f5f7';ctx.fillRect(0,0,c.width,c.height);if(!templateImage)return;
  const t=templateTransform(),a=templateState.area;ctx.drawImage(templateImage,t.x,t.y,t.w*t.scale,t.h*t.scale);
  ctx.save();ctx.translate(t.x+(a.x+a.width/2)*t.w*t.scale,t.y+(a.y+a.height/2)*t.h*t.scale);ctx.rotate((a.rotationDeg||0)*Math.PI/180);ctx.fillStyle='rgba(185,75,21,.12)';ctx.strokeStyle='#b94b15';ctx.lineWidth=3;ctx.fillRect(-a.width*t.w*t.scale/2,-a.height*t.h*t.scale/2,a.width*t.w*t.scale,a.height*t.h*t.scale);ctx.strokeRect(-a.width*t.w*t.scale/2,-a.height*t.h*t.scale/2,a.width*t.w*t.scale,a.height*t.h*t.scale);ctx.restore();
  setText('templateSelectionHint','拖动可重新选择比例标定区域；倾角用于贴合产品照片。');
}
async function openTemplateEditor(existing){
  templateState=existing?clone(existing):{id:'custom-'+uid(),name:'',category:'自定义',image:'',area:{x:.3,y:.25,width:.4,height:.2,rotationDeg:0},maxWidthMm:60,maxHeightMm:20,calibrated:false,placementLabel:'自定义参考区域'};
  if(existing&&!existing.id.startsWith('custom-')){templateState.id='custom-'+uid();delete templateState.views;templateState.viewId=null;templateState.viewLabel='';}
  templateImage=templateState.image?await loadImage(templateState.image):null;
  for(const [id,v]of Object.entries({templateName:templateState.name,templateCategory:templateState.category,templateWidth:templateState.maxWidthMm,templateHeight:templateState.maxHeightMm,templateAngle:templateState.area.rotationDeg||0,templatePlacement:templateState.placementLabel}))$(id).value=v;
  $('templateCalibrated').checked=!!templateState.calibrated;$('templateImageInput').value='';$('templateDialog').showModal();drawTemplateCanvas();
}
function validateTemplate(t){
  if(!t||typeof t.image!=='string'||!/^data:image\/(png|jpeg|webp);base64,/.test(t.image))throw new Error('产品图片格式无效');
  if(!t.area||!['x','y','width','height'].every(k=>Number.isFinite(t.area[k])))throw new Error('比例标定参数无效');
  if(t.area.width<=0||t.area.height<=0||t.area.x<0||t.area.y<0||t.area.x+t.area.width>1.001||t.area.y+t.area.height>1.001)throw new Error('标定区域超出产品图片');
  if(!(t.maxWidthMm>0&&t.maxWidthMm<=1000&&t.maxHeightMm>0&&t.maxHeightMm<=1000))throw new Error('请输入有效的参考宽高毫米数');
}
async function saveTemplate(){
  if(!templateImage||!templateState?.image)throw new Error('请先上传产品图片');const name=$('templateName').value.trim();if(!name)throw new Error('请填写产品名称');
  const c=document.createElement('canvas');c.width=templateImage.naturalWidth;c.height=templateImage.naturalHeight;c.getContext('2d').drawImage(templateImage,0,0);
  const value={...templateState,catalogVersion,thumbnail:null,image:c.toDataURL(templateState.temporary||templateState.image.startsWith('data:image/png;')?'image/png':'image/jpeg',.94),name,category:$('templateCategory').value.trim()||'自定义',maxWidthMm:number($('templateWidth').value),maxHeightMm:number($('templateHeight').value),calibrated:$('templateCalibrated').checked,placementLabel:$('templatePlacement').value.trim()||'自定义参考区域',notes:'自定义产品模板',imageWidth:c.width,imageHeight:c.height,updatedAt:now()};
  if(templateState.temporary)value.temporary=!value.calibrated;
  value.defaultWidthMm=Math.min(value.maxWidthMm*.7,50);validateTemplate(value);await db('put','templates',value);customProducts=customProducts.filter(p=>p.id!==value.id);customProducts.unshift(value);
  $('templateDialog').close();renderCategories();renderTemplates();renderProductGrid();await selectProduct(value.id);toast('产品模板已保存，可在工作台选择使用');
}
function renderTemplates(){
  const all=availableProducts();$('templatesList').replaceChildren(...all.slice(0,templateListLimit).map(p=>{const card=document.createElement('article');card.className='template-card';card.innerHTML=`<img src="${escape(p.thumbnail||p.image)}" alt="${escape(p.name)}" loading="lazy"><div><h3>${escape(p.name)}</h3><p>${escape(p.category)} · ${escape(p.placementLabel||'自定义参考区域')}</p><p class="muted">${p.temporary&&!p.calibrated?'临时产品 · 未标定，仅供效果预览':`${p.maxWidthMm} × ${p.maxHeightMm} mm · ${p.calibrated?'已按实物标定':'试用尺寸，待实测'}`}</p><button class="btn btn-secondary">${p.temporary?'标定并转正式模板':p.id.startsWith('custom-')?'调整比例':'复制并标定比例'}</button></div>`;card.querySelector('button').onclick=()=>openTemplateEditor(p).catch(errorToast);return card;}));
  if(all.length>templateListLimit){const more=document.createElement('button');more.type='button';more.className='btn btn-secondary';more.textContent=`显示更多（${templateListLimit} / ${all.length}）`;more.onclick=()=>{templateListLimit+=60;renderTemplates();};$('templatesList').append(more);}
  if($('templatesEmpty'))$('templatesEmpty').hidden=availableProducts().length>0;
}

function bindControls(){
  for(const type of ['pointerdown','click','keydown','paste','drop'])document.addEventListener(type,event=>{if(!confirmationPending)return;event.preventDefault();event.stopImmediatePropagation();},true);
  $('findProduct').onclick=()=>productFinder.isOpen?productFinder.close():productFinder.open();
  $('openTemporaryProduct').onclick=()=>temporaryProductEditor.open().catch(errorToast);
  $('calibrateTemporaryProduct').onclick=()=>openTemplateEditor(selectedProduct).catch(errorToast);
  $('addImageLogo').onclick=()=>$('logoInput').click();$('addTextLogo').onclick=()=>openTextLogoEditor({add:true});$('addDumpling').onclick=()=>addDumpling().catch(errorToast);
  $('addFoodMotif').onclick=openFoodMotifs;
  $('logoInput').onchange=e=>uploadLogo(e.target.files[0]).catch(errorToast);
  $('editLogo').onclick=()=>openLogoCleanup().catch(errorToast);
  document.addEventListener('paste',pasteLogo);
  const dz=$('logoDropZone');for(const event of ['dragover','dragenter'])dz.addEventListener(event,e=>{e.preventDefault();dz.classList.add('drag-over');});for(const event of ['dragleave','drop'])dz.addEventListener(event,e=>{e.preventDefault();dz.classList.remove('drag-over');});dz.addEventListener('drop',e=>uploadLogo(e.dataTransfer.files[0]).catch(errorToast));
  dz.addEventListener('click',e=>{if(project.logoData&&e.target!==$('logoInput')){e.preventDefault();openLogoCleanup().catch(errorToast);}});
  dz.addEventListener('keydown',e=>{if(e.target!==dz||!['Enter',' '].includes(e.key))return;e.preventDefault();if(loading||logoPending||tracePending)return;if(project.logoData)openLogoCleanup().catch(errorToast);else $('logoInput').click();});
  for(const [id,tool]of [['toolSelect','select'],['toolPlace','place'],['toolPan','pan']])$(id).onclick=()=>{endViewGesture();arcTool?.deactivate();surfaceTool?.deactivate();editorTool=tool;if(tool==='place')selectedArtworkIds.clear();for(const [button,value]of [['toolSelect','select'],['toolPlace','place'],['toolPan','pan']])$(button).setAttribute('aria-pressed',String(value===tool));canvas.style.cursor=tool==='place'?'crosshair':'grab';canvas.focus({preventScroll:true});syncStatus();renderStage();};
  $('selectAllArtwork').onclick=selectAllArtwork;
  $('outlineView').onchange=()=>{outlineView=$('outlineView').checked;renderStage();};
  $('clearLogo').onclick=()=>removeArtwork().catch(errorToast);
  $('deleteSelectedArtwork').onclick=()=>removeArtwork().catch(errorToast);
  $('artworkList').addEventListener('keydown',event=>{if(!selectAllArtworkOnKey(event))deleteArtworkOnKey(event);});
  if($('clearAllArtwork'))$('clearAllArtwork').onclick=clearAllArtwork;
  $('transformMode').onclick=()=>{endDrag();arcTool?.deactivate();surfaceTool?.deactivate();objectTransformMode=objectTransformMode==='scale'?'rotate':'scale';objectSelected=true;syncStatus();renderStage();};
  for(const id of ['traceThreshold','traceInvert','traceSpeckle'])$(id).addEventListener('input',()=>{traceGeneration++;trace=null;artworkTraces.delete(project.activeObjectId);project.traceOptions={...project.traceOptions,threshold:clamp(number($('traceThreshold').value,200),1,254),invert:$('traceInvert').checked,speckle:clamp(number($('traceSpeckle').value,0),0,200),maxSize:2400};setText('thresholdValue',String(project.traceOptions.threshold));edited('轮廓参数已调整');clearTimeout(traceTimer);traceTimer=setTimeout(runTrace,250);});
  $('productSearch').oninput=renderProductGrid;$('productCategory').onchange=renderProductGrid;
  $('productViewSelect').onchange=e=>selectProductView(e.target.value).catch(errorToast);
  for(const [id,key]of [['logoWidth','widthMm'],['logoHeight','heightMm'],['posX','x'],['posY','y'],['logoRotation','rotation']])$(id).addEventListener('change',()=>{
    const position=displayPosition(),ratio=project.placement.heightMm/project.placement.widthMm;let n=number($(id).value,key==='x'||key==='y'?position[key]:project.placement[key]);if(key==='widthMm'||key==='heightMm')n=clamp(n,.1,1000);if(key==='rotation')n=clamp(n,-180,180);if(key==='x'||key==='y'){position[key]=n;setDisplayPosition(position);}else project.placement[key]=n;
    if(trace&&project.placement.lockRatio){if(key==='widthMm')project.placement.heightMm=n*ratio;if(key==='heightMm')project.placement.widthMm=n/ratio;}
    edited();syncInputs();syncStatus();renderStage();});
  $('lockRatio').onchange=()=>{project.placement.lockRatio=$('lockRatio').checked;syncInputs();scheduleSave();};
  $('logoAppearance').onchange=()=>setArtworkAppearance($('logoAppearance').value).catch(errorToast);
  $('logoExportName').oninput=updateLogoExportName;
  $('logoColor').oninput=()=>{project.placement.color=$('logoColor').value;edited('预览颜色已调整');renderStage();};
  $('logoOpacity').oninput=()=>{project.placement.opacity=clamp(number($('logoOpacity').value,80)/100,.05,1);setText('opacityValue',Math.round(project.placement.opacity*100)+'%');edited('预览深浅已调整');renderStage();};
  $('fitLogo').onclick=()=>fitLogo();$('centerLogo').onclick=()=>{if(!productImage||!trace)return;moveLogoTo({x:productImage.naturalWidth/2,y:productImage.naturalHeight/2});objectSelected=true;edited('已在画面中居中');syncInputs();renderStage();};
  $('resetPlacement').onclick=fitProductPreview;$('fitProductView').onclick=fitProductPreview;$('zoomIn').onclick=()=>zoomPreview(1.25);$('zoomOut').onclick=()=>zoomPreview(.8);
  $('zoomProduct').onclick=()=>{if(!productImage)return;endViewGesture();zoom=1.8;viewCenter={x:productImage.naturalWidth/2,y:productImage.naturalHeight/2};renderStage();canvas.focus({preventScroll:true});};$('zoomLogo').onclick=()=>focusLogoPreview().catch(errorToast);$('expandPreview').onclick=toggleLargePreview;
  $('bowlSurfacePreview').onclick=toggleSurfaceEditing;$('surfaceEnabled').onchange=()=>setSurfacePreview($('surfaceEnabled').checked);
  for(const [id,key]of [['surfaceCurve','curve'],['surfaceCompression','compression'],['surfacePerspective','perspective']])$(id).oninput=()=>changeSurfacePreview(key,Number($(id).value)/100);
  bindOrderInputs();
  $('downloadProof').onclick=()=>proofBlob().then(blob=>download(blob,filename('效果确认.png'))).catch(errorToast);
  $('openConfirm').onclick=()=>recordCustomerConfirmation().catch(errorToast);
  $('downloadPlt').onclick=()=>{try{exportPlt();}catch(e){errorToast(e);}};
  $('originalLogoSvg').onclick=()=>exportOriginalLogoSvg().catch(errorToast);
  $('aiLogoClean').onclick=()=>cleanArtworkWithAI().catch(errorToast);
  $('aiLogoCancel').onclick=()=>cancelAILogoCleanup();
  $('aiLogoRestore').onclick=()=>restoreAIOriginal().catch(errorToast);
  $('aiLogoRetry').onclick=()=>refreshAILogoStatus();
  $('downloadSvg').onclick=()=>{if(productionIssue()||!confirmationValid()||placementIssue())return;try{const combined=productionArtwork();download(toSVG(combined,{widthMm:combined.bounds.width,heightMm:combined.bounds.height,rotation:0,fill:'#000000',smallDetail:'auto'}),filename('组合轮廓.svg'),'image/svg+xml');}catch(error){errorToast(error);}};
  document.querySelectorAll('[data-view]').forEach(el=>el.onclick=()=>switchView(el.dataset.view));
  new ResizeObserver(()=>requestAnimationFrame(renderStage)).observe(canvas.parentElement);
  window.addEventListener('keydown',e=>{if(e.key==='Escape'){endViewGesture();surfaceTool?.deactivate();if(previewExpanded)toggleLargePreview();}const focused=document.activeElement,editing=focused?.isContentEditable||focused?.matches?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]');if(e.code==='Space'&&(focused===canvas||previewPointerInside)&&!editing&&!document.querySelector('dialog[open]')){e.preventDefault();spacePanning=true;canvas.style.cursor='grab';canvas.focus({preventScroll:true});}});
  window.addEventListener('keyup',e=>{if(e.code==='Space'){spacePanning=false;if(!viewPan)canvas.style.cursor=editorTool==='pan'?'grab':'default';}});window.addEventListener('blur',()=>{spacePanning=false;endViewGesture();});
}

async function init(){
  foodMotifPicker=createFoodMotifPicker({onChoose:applyFoodMotif,onError:errorToast});
  temporaryProductEditor=createTemporaryProductEditor({loadImage,onUse:useTemporaryProduct,onError:errorToast});
  logoEditor=createLogoEditor({loadImage,onApply:applyLogoCleanup,onError:errorToast});
  textLogoEditor=createTextLogoEditor({onApply:applyTextLogo,onError:errorToast});
  surfaceTool=createSurfaceEditor({canvas,getState:()=>({object:activeArtwork(project),geometry:geometry(),scene,busy:loading||logoPending||tracePending||productViewPending||confirmationPending||selectedArtworks().length>1||editorTool==='pan'||spacePanning,dragging:!!drag||!!viewPan,projectId:project.id,selected:objectSelected}),onChange:(settings,reason,mark)=>{project.placement.surfacePreview=settings;if(mark)edited(reason);syncInputs();syncStatus();renderStage();},onFinish:()=>{syncInputs();syncStatus();renderStage();scheduleSave();},onError:errorToast});
  arcTool=createArcEditor({canvas,getState:()=>({object:activeArtwork(project),sourceTrace:sourceTracedArtwork(activeArtwork(project)),trace,geometry:geometry(),photoFrame:photoPositionFrame(),scene,projectId:project.id,busy:loading||logoPending||tracePending||productViewPending||confirmationPending||selectedArtworks().length>1||editorTool==='pan'||spacePanning||!!project.placement.surfacePreview?.enabled||!!surfaceTool?.active,dragging:!!drag||!!viewPan}),prepareText:buildTextArcLayout,onBusy:busy=>{logoPending=busy;syncStatus();},onError:errorToast,onChange:(placement,reason,mark)=>{project.placement=placement;trace=tracedArtwork(activeArtwork(project));objectSelected=true;if(mark)edited(reason);syncInputs();syncStatus();renderStage();},onFinish:()=>{syncStatus();renderStage();scheduleSave();}});
  const warning=document.createElement('p');warning.id='placementWarning';warning.hidden=true;$('printAreaInfo').after(warning);
  const output=$('downloadPlt').closest('.output-panel'),order=$('customerName').closest('.order-panel');if(output&&order)output.before(order);
  const positionHint=document.createElement('p');positionHint.className='muted';positionHint.textContent='位置自由选择；以画面中心为0，向右、向下为正。方向键微调，Shift加快移动。';$('centerLogo').parentElement.after(positionHint);
  orderTools=createOrderTools({getState:()=>({project,issue:productionIssue()||placementIssue(),busy:loading||logoPending||tracePending||productViewPending||confirmationPending}),readImage:imageDataUrl,applyOrder:applyRecognizedOrder,setScreenshot:setOrderScreenshot,clearOrder:clearOrderData,makePacket:makeHandoffPacket,onStateChange:syncStatus,onError:errorToast,onNotice:toast});
  productFinder=createProductFinder({anchor:$('findProduct'),getProducts:availableProducts,getState:()=>({projectId:project.id,busy:loading||logoPending||tracePending||productViewPending||confirmationPending}),loadImage:loadProductSearchImage,readImage:imageDataUrl,onSelect:selectFoundProduct,onError:errorToast,canReceivePaste:event=>!orderTools.ownsImagePaste(event)});
  customerRecordsView=createCustomerRecordsView({root:$('customerRecordsContent'),loadRecords:async()=>{
    if(!customerRecordsMigrated){await customerRecordStore.backfill(await db('getAll','projects'));customerRecordsMigrated=true;}
    return customerRecordStore.list();
  },onExport:records=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    download(exportCustomerWorkbook(records),`客户数据_${date}.xlsx`,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  },onDownloadPlt:async record=>{
    const file=await customerRecordStore.getPlt(record.id);
    if(!file)throw new Error('此确认记录没有保存 PLT 文件');
    download(file.text,file.filename,'application/vnd.hp-hpgl');
  },onDeleteRecord:async record=>{
    await customerRecordStore.remove(record.id);toast('已删除客户记录和归档 PLT');
  },onError:errorToast});
  bindControls();mountTemplateEditor();
  bindAILogoCandidateControls();
  refreshAILogoStatus();
  products=await fetch('./products.json?v=20261130-products',{cache:'no-store'}).then(r=>{if(!r.ok)throw new Error('产品模板加载失败');return r.json();});
  catalogVersion=products[0]?.catalogVersion||'legacy-v1';
  try{customProducts=await db('getAll','templates');}catch{toast('浏览器存储不可用，请及时导出项目文件。','error');}
  renderCategories();renderProductGrid();let last,previousCatalog;
  try{const setting=await db('get','settings','lastProject');if(setting?.value)last=await db('get','projects',setting.value);previousCatalog=(await db('get','settings','catalogVersion'))?.value;}catch{}
  const changed=previousCatalog!==catalogVersion;
  await restoreProject(changed?blankProject():last||project);syncInputs();syncStatus();switchView('workspace');
  await saveProject();if(changed){try{await db('put','settings',{id:'catalogVersion',value:catalogVersion});}catch{}toast(`产品目录已更新：${products.length}款，支持按货号查找`);}
  setText('appReady','已就绪');
}
init().catch(error=>{errorToast(error);setText('traceStatus','初始化失败，请刷新页面重试');});
