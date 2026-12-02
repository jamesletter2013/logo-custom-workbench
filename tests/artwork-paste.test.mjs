import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {File} from 'node:buffer';
import {createArtwork,hydrateProject,activeArtwork} from '../web/project-artwork.js';
import {isGeneratedLogoName,suggestedLogoName,recognizedLogoName,logoPltFilename} from '../web/order-core.js';
import {validateArc,validateArcGlyphs} from '../web/arc-core.js';
import {validateSurfacePreview} from '../web/preview-core.js';
import {extractLogoPixels} from '../web/cutout-core.js';
import {getFoodMotifAssetTrace} from '../web/food-motif-artwork.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;
  const end=next.exec(tail);return tail.slice(0,end?end.index:tail.length);
}
const script=['detectArtworkLogoName','pasteLogo','logoNameRecognitionPending','productionIssue','updateLogoExportName','validateProject','edited','selectedArtworks','removeArtwork','clearAllArtwork'].map(appFunction).join('\n');
const png='data:image/png;base64,AA==';
class Element {
  constructor(tag='DIV'){this.tag=tag;this.isContentEditable=false;this.value='';this.hidden=false;}
  matches(){return ['INPUT','TEXTAREA','SELECT'].includes(this.tag);}
  removeAttribute(name){delete this[name];}
}
function fixture(){
  const elements=new Map(),uploads=[],calls=[];let dialog=false;
  const $=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const project=hydrateProject({schema:'logo-workbench/2',id:'paste-project',objects:[createArtwork({id:'logo',logoData:png,logoName:'门店原稿.png'})],activeObjectId:'logo',revision:8,confirmed:{revision:8},logoExportName:''});
  const context=vm.createContext({project,$,File,Element,createArtwork,activeArtwork,structuredClone,
    isGeneratedLogoName,suggestedLogoName,recognizedLogoName,logoPltFilename,logoNameJobs:new WeakMap(),recognizeConnectedMacLogo:()=>'',validateArc,validateArcGlyphs,validateSurfacePreview,extractLogoPixels,getFoodMotifAssetTrace,
    loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,logoUploadGeneration:0,traceGeneration:0,orderTools:null,
    selectedProduct:{calibrated:true},imageCache:new Map(),artworkTraces:new Map(),trace:null,logoImage:null,objectSelected:true,selectedArtworkIds:new Set(),objectTransformMode:'scale',traceTimer:null,
    document:{activeElement:new Element('CANVAS'),querySelector:()=>dialog?{}:null},
    uploadLogo:async file=>{uploads.push(file);},errorToast:error=>calls.push(['error',error.message]),
    now:()=> '2026-12-02T02:00:00Z',toast:(text)=>calls.push(['toast',text]),scheduleSave:()=>calls.push('save'),
    syncStatus:()=>calls.push('status'),syncInputs:()=>calls.push('inputs'),renderStage:()=>calls.push('stage'),syncArtworkPreview:()=>calls.push('preview'),
    canRemoveArtwork:()=>true,endDrag:()=>calls.push('end-drag'),clearTimeout(){},sourceTracedArtwork:()=>null,tracedArtwork:()=>null,runTrace:async()=>{},
    logoEditor:{close(){}},textLogoEditor:{close(){}},arcTool:{deactivate(){}},
  });
  vm.runInContext(script,context,{filename:'actual-artwork-paste-and-name-functions.js'});
  return {context,$,uploads,calls,dialog:value=>{dialog=value;},event(file,overrides={}){return {target:new Element('CANVAS'),clipboardData:{items:[{kind:'file',type:file.type,getAsFile:()=>file}],files:[file]},preventDefault(){this.defaultPrevented=true;},...overrides};}};
}

test('pasting a meaningful image filename retains the actual File name and object',()=>{
  for(const [name,type] of [['杜阿姨美食铺.png','image/png'],['门店原标.v2.JPG','image/jpeg'],['餐厅LOGO.webp','image/webp']]){
    const f=fixture(),file=new File(['image'],name,{type}),event=f.event(file);f.context.pasteLogo(event);
    assert.equal(f.uploads[0],file);assert.equal(f.uploads[0].name,name);assert.equal(event.defaultPrevented,true);
  }
});

test('anonymous clipboard images use one stable label without a generated timestamp',()=>{
  for(const name of ['', 'image.png','blob.png','clipboard.png','IMAGE.JPG','粘贴LOGO-1796177828886.png','粘贴LOGO.png','4ddf1d5ae340163afe94e8e5f1b98d5e.png','23b93be3-74a8-4359-b296-484755f7edca.png']){
    const f=fixture(),file=new File(['image'],name,{type:'image/png'});f.context.pasteLogo(f.event(file));
    assert.equal(f.uploads.length,1);assert.equal(f.uploads[0].name,'粘贴LOGO.png');assert.equal(f.uploads[0].type,'image/png');
    assert.doesNotMatch(f.uploads[0].name,/\d{10,}/);
  }
});

test('logo paste preserves native input editing and ignores already handled or modal pastes',()=>{
  const image=new File(['image'],'门店.png',{type:'image/png'});
  for(const setup of [f=>({target:new Element('INPUT')}),f=>{f.context.document.activeElement=new Element('TEXTAREA');return {};},f=>{f.dialog(true);return {};},f=>{f.$('workspaceView').hidden=true;return {};},f=>({defaultPrevented:true})]){
    const f=fixture();f.context.pasteLogo(f.event(image,setup(f)));assert.equal(f.uploads.length,0);
  }
});

test('an order-directed screenshot never falls back to LOGO upload even when its event targets the canvas',()=>{
  const f=fixture(),image=new File(['order screenshot'],'image.png',{type:'image/png'});
  f.context.orderTools={ownsImagePaste:()=>true};
  for(const clipboardData of [{items:[{kind:'file',type:image.type,getAsFile:()=>image}]},{files:[image]}]){
    f.context.pasteLogo(f.event(image,{clipboardData}));
  }
  assert.equal(f.uploads.length,0);
  assert.equal(f.context.project.objects.length,1);
});

test('anonymous legacy and new pasted logos require a real name without guessing the recipient',()=>{
  for(const name of ['粘贴LOGO-1796177828886.png','粘贴LOGO.png','4ddf1d5ae340163afe94e8e5f1b98d5e.png','23b93be3-74a8-4359-b296-484755f7edca.png']){
    const f=fixture(),c=f.context;c.project.logoName=name;c.project.customerName='收货人姓名不可当LOGO名称';
    assert.match(c.productionIssue(),/请填写LOGO名称/);
    c.project.logoExportName='杜阿姨美食铺';assert.equal(c.productionIssue(),'');
    c.project.logoExportName='';c.project.objects.push(createArtwork({id:'shop-text',logoData:png,logoSource:'text',textLogo:{content:'真正店名'}}));
    assert.equal(c.productionIssue(),'','a meaningful shop text can supply an automatic name');
  }
  const normal=fixture();assert.equal(normal.context.productionIssue(),'');
});

test('restored uploaded hash filenames require a real LOGO name and keep saved artwork unchanged',()=>{
  const f=fixture(),c=f.context;
  c.project.logoName='4ddf1d5ae340163afe94e8e5f1b98d5e.png';
  const saved=JSON.stringify(c.project),restored=hydrateProject(JSON.parse(saved));
  c.validateProject(restored);c.project=restored;
  assert.match(c.productionIssue(),/请填写LOGO名称/);
  assert.equal(c.project.logoName,'4ddf1d5ae340163afe94e8e5f1b98d5e.png','the original upload metadata is retained');
  f.$('logoExportName').value='520 Bar';c.updateLogoExportName();
  assert.equal(c.productionIssue(),'');assert.equal(c.project.confirmed,null);
  assert.equal(hydrateProject(JSON.parse(JSON.stringify(c.project))).logoExportName,'520 Bar');
});

test('the actual name input leaves an opaque source ID out of both its value and suggestion',()=>{
  const f=fixture(),c=f.context;
  Object.assign(c,{round:value=>value,displayPosition:()=>({x:0,y:0}),surfaceTool:null,setText:(id,value)=>{f.$(id).textContent=value;}});
  vm.runInContext(appFunction('syncInputs'),c,{filename:'actual-sync-inputs.js'});
  c.project.logoName='4ddf1d5ae340163afe94e8e5f1b98d5e.png';
  c.syncInputs();
  assert.equal(f.$('logoExportName').value,'','automatic filenames are suggestions, not stored manual names');
  assert.equal(f.$('logoExportName').placeholder,'填写店名，用于PLT命名');
  c.project.logoName='520 Bar.png';c.syncInputs();
  assert.equal(f.$('logoExportName').placeholder,'520 Bar','meaningful original source names still supply the suggestion');
  c.project.logoExportName='客户明确名称';c.syncInputs();
  assert.equal(f.$('logoExportName').value,'客户明确名称','the actual manual value is never replaced');
});

test('editing the LOGO name immediately invalidates confirmation and schedules its saved draft',()=>{
  const f=fixture(),c=f.context;f.$('logoExportName').value='杜阿姨美食铺';c.updateLogoExportName();
  assert.equal(c.project.logoExportName,'杜阿姨美食铺');assert.equal(c.project.confirmed,null);assert.equal(c.project.revision,9);assert.ok(f.calls.includes('save'));
  c.updateLogoExportName();assert.equal(c.project.revision,9,'unchanged input must not create another revision');
  c.confirmationPending=true;f.$('logoExportName').value='确认写入期间不得改名';c.updateLogoExportName();assert.equal(c.project.logoExportName,'杜阿姨美食铺');
});

test('LOGO export names survive serialization and hydration, and invalid imported names are rejected',()=>{
  const f=fixture(),c=f.context;c.project.logoExportName='杜阿姨美食铺.v2';
  const restored=hydrateProject(JSON.parse(JSON.stringify(c.project)));c.validateProject(restored);assert.equal(restored.logoExportName,'杜阿姨美食铺.v2');
  for(const bad of [12,{},'名'.repeat(201)])assert.throws(()=>c.validateProject({...restored,logoExportName:bad}),/LOGO名称/);
  const declaration=source.match(/^const blankProject = .*$/m)?.[0];assert.ok(declaration);
  vm.runInContext(declaration,c);c.uid=()=> 'new-project';c.moneylessOrder=()=> 'ORDER';
  assert.equal(vm.runInContext('blankProject().logoExportName',c),'');
});

test('clearing all artwork or removing the final logo clears its name, while partial deletion keeps it',async()=>{
  const f=fixture(),c=f.context;c.project.logoExportName='上一位客户';
  c.project.objects.push(createArtwork({id:'second',logoData:png,logoName:'第二图案.png'}));
  await c.removeArtwork();assert.equal(c.project.logoExportName,'上一位客户');
  await c.removeArtwork();assert.equal(c.project.logoExportName,'');
  const g=fixture();g.context.project.logoExportName='上一位客户';g.context.clearAllArtwork();
  assert.equal(g.context.project.logoExportName,'');assert.equal(g.context.project.objects.filter(o=>o.logoData).length,0);
});

test('an image waits for OCR, fills the editable LOGO name, and keeps its source filename',async()=>{
  const f=fixture(),c=f.context,object=activeArtwork(c.project);
  c.project.confirmed=null;object.logoName='粘贴LOGO.png';
  let finish;c.recognizeLogoName=()=>new Promise(resolve=>{finish=resolve;});
  Object.assign(c,{round:value=>value,displayPosition:()=>({x:0,y:0}),surfaceTool:null,setText(){}});
  vm.runInContext(appFunction('syncInputs'),c);
  const job=c.detectArtworkLogoName(object);
  assert.match(c.productionIssue(),/正在从图片识别/);
  finish('郑远元');await job;
  assert.equal(f.$('logoExportName').value,'郑远元');
  assert.equal(c.project.logoExportName,'','OCR is distinct from the manually edited field');
  assert.equal(object.logoName,'粘贴LOGO.png');
  assert.equal(logoPltFilename(c.project),'郑远元.plt');
  assert.equal(c.productionIssue(),'');
});

test('a late logo result cannot rename a confirmed, deleted, or manually named project',async()=>{
  for(const mutate of [
    c=>{c.project.confirmed={revision:c.project.revision};},
    c=>{c.project.objects=[];},
    c=>{c.project.logoExportName='手工校正的名称';},
  ]){
    const {context:c}=fixture(),object=activeArtwork(c.project);
    c.project.confirmed=null;
    let finish;c.recognizeLogoName=()=>new Promise(resolve=>{finish=resolve;});
    const job=c.detectArtworkLogoName(object);mutate(c);
    finish('迟到的OCR名称');await job;
    assert.notEqual(logoPltFilename(c.project),'迟到的OCR名称.plt');
    if(c.project.confirmed||!c.project.objects.length)assert.equal(object.logoRecognizedName,'');
  }
});
