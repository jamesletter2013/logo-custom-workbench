import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createArtwork,activeArtwork,hydrateProject} from '../web/project-artwork.js';
import {traceOriginalLogo,toEditableSVG} from '../web/original-svg.js';
import {curveTrace} from '../web/arc-core.js';
import {toHPGL} from '../web/trace-core.js';
import {logoPltFilename} from '../web/order-core.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;const end=next.exec(tail);
  return tail.slice(0,end?end.index:tail.length);
}
const script=['originalLogoSvgIssue','syncOriginalLogoSvgControls','originalLogoSvgCurrent','exportOriginalLogoSvg'].map(appFunction).join('\n');
const uri=name=>'data:image/png;base64,'+Buffer.from(name).toString('base64');
const pixels=()=>{
  const width=32,height=16,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<15;y++)for(let x=1;x<21;x++)if(!(x===12&&y===8))data[(y*width+x)*4+3]=255;
  for(let y=3;y<14;y++)data[(y*width+28)*4+3]=255;
  return {width,height,data};
};
function fixture(){
  const elements=new Map(),downloads=[],errors=[],calls=[],hooks={},decoded=pixels();
  const $=id=>{if(!elements.has(id))elements.set(id,{id,disabled:false,textContent:''});return elements.get(id);};
  const object=createArtwork({id:'source',logoData:uri('stored cutout'),logoOriginalData:uri('original photo'),logoName:'郑远元.png',appearanceMode:'mono',logoNeedsCleanup:false,traceOptions:{threshold:128,invert:false,speckle:100,maxSize:4,simplify:3},placement:{...createArtwork().placement,widthMm:40,heightMm:12,x:7,y:-4,rotation:17,arc:{enabled:true,mode:'warp',angle:30,designRatio:.4},surfacePreview:{enabled:true,curve:.1,compression:.9,perspective:.05}}});
  const other=createArtwork({id:'other',logoData:uri('other cutout'),logoName:'别的店名.png'});
  const project=hydrateProject({schema:'logo-workbench/2',id:'project',objects:[object,other],activeObjectId:object.id,logoExportName:'',revision:8,confirmed:{revision:8,person:'客户'},customerName:'private customer',orderNo:'private order'});
  const cache=new Map([['source',{unchanged:true}]]),oldTrace={original:true};
  const c=vm.createContext({project,activeArtwork,hydrateProject,clone:structuredClone,Number,Object,JSON,traceOriginalLogo,toEditableSVG,curveTrace,logoPltFilename,
    loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,drag:null,viewPan:null,objectSelected:true,
    logoUploadGeneration:3,traceGeneration:6,productGeneration:2,originalLogoSvgJob:null,originalLogoSvgNotice:null,
    arcTool:{dragging:false},surfaceTool:{dragging:false},selectedProduct:{temporary:true,calibrated:false},trace:oldTrace,artworkTraces:cache,
    $,setText:(id,text)=>{$(id).textContent=text;},syncStatus:()=>{calls.push('status');c.syncOriginalLogoSvgControls();},
    toast:(text,type)=>calls.push(['toast',text,type]),errorToast:error=>errors.push(error),download:(text,name,type)=>downloads.push({text,name,type}),
    document:{createElement:()=>{calls.push('canvas');return {width:0,height:0,getContext:()=>({drawImage(){},getImageData:()=>structuredClone(decoded)})};}},
    loadImage:async data=>{calls.push(['decode',data]);if(hooks.decode)return hooks.decode(data);return {...decoded,naturalWidth:decoded.width,naturalHeight:decoded.height};},
    fetch(){throw new Error('local SVG conversion must not use network');},requestAILogoCleanup(){throw new Error('local SVG conversion must not call AI');},
    productionIssue(){throw new Error('editable SVG must not use production gates');},confirmationValid(){throw new Error('editable SVG must not use confirmation gates');},
  });
  vm.runInContext(script,c,{filename:'actual-original-svg-app-functions.js'});
  return {c,$,downloads,errors,calls,hooks,decoded,cache,oldTrace};
}

test('the local CDR editing entry sits beside the current preview and remains separate from optional AI',()=>{
  assert.match(html,/id="originalLogoSvg"[^>]*>原图转矢量（CDR用）/);assert.match(html,/id="originalLogoSvgState"[^>]*[^<]*保留当前已抠图轮廓，无需AI额度/);
  assert.ok(html.indexOf('id="originalLogoSvg"')>html.indexOf('id="logoPreview"'));
  assert.match(source,/\$\('originalLogoSvg'\)\.onclick=\(\)=>exportOriginalLogoSvg\(\)/);
  assert.match(source,/\$\('aiLogoClean'\)\.onclick=/,'the optional AI path is retained by the latest user steering');
});

test('local export needs neither confirmation nor calibration, makes editable paths and leaves project/cache/layout unchanged',async()=>{
  const f=fixture(),c=f.c;c.project.confirmed=null;const before=structuredClone(c.project),cache=c.artworkTraces.get('source');
  await c.exportOriginalLogoSvg();assert.equal(f.errors.length,0);assert.equal(f.downloads.length,1);assert.equal(f.downloads[0].type,'image/svg+xml');assert.equal(f.downloads[0].name,'郑远元.svg');
  assert.match(f.downloads[0].text,/<path /);assert.doesNotMatch(f.downloads[0].text,/<(?:image|text)\b/i);
  const raw=traceOriginalLogo(f.decoded,c.project.traceOptions),flat=curveTrace(raw,c.project.placement.arc);
  assert.equal(f.downloads[0].text,toEditableSVG(flat,{widthMm:40,heightMm:12,rotation:-17,fill:'#000000'}));
  assert.deepEqual(structuredClone(c.project),before);assert.equal(c.artworkTraces.get('source'),cache);assert.equal(c.trace,f.oldTrace);assert.equal(c.logoPending,false);assert.equal(c.originalLogoSvgJob,null);
  assert.match(f.$('originalLogoSvgState').textContent,/原稿与排版未改变/);
});

test('tiny counters and long thin original details survive SVG even when PLT quantization rejects them',async()=>{
  const f=fixture(),c=f.c;delete c.project.placement.arc;Object.assign(c.project.placement,{widthMm:.1,heightMm:.05,rotation:0});
  const raw=traceOriginalLogo(f.decoded,c.project.traceOptions);assert.equal(raw.stats.holes,1);assert.equal(raw.stats.foregroundComponents,2);
  assert.throws(()=>toHPGL(raw,{widthMm:.1,heightMm:.05,smallDetail:'auto'}),error=>error.code==='DETAIL_TOO_SMALL');
  const before=structuredClone(c.project);await c.exportOriginalLogoSvg();assert.equal(f.errors.length,0);assert.equal(f.downloads.length,1);
  assert.equal((f.downloads[0].text.match(/ Z/g)||[]).length,raw.rings.length);assert.deepEqual(structuredClone(c.project),before);
});

test('the exported SVG rotation matches the clockwise canvas placement without a surface warp',async()=>{
  const f=fixture(),c=f.c;delete c.project.placement.arc;c.project.placement.rotation=90;await c.exportOriginalLogoSvg();
  const svg=f.downloads[0].text,matrix=svg.match(/matrix\(([^)]+)\)/)[1].split(/\s+/).map(Number),raw=traceOriginalLogo(f.decoded,c.project.traceOptions);
  const coordinates=raw.rings.flatMap(r=>r.slice(0,-1)),b=raw.bounds;
  const expected=coordinates.map(([x,y])=>[-(y-b.minY)/b.height*12,(x-b.minX)/b.width*40]);
  const minX=Math.min(...expected.map(p=>p[0])),minY=Math.min(...expected.map(p=>p[1]));
  coordinates.forEach(([x,y],i)=>{const [a,b,c,d,e,g]=matrix;assert.ok(Math.abs(a*x+c*y+e-(expected[i][0]-minX))<1e-9);assert.ok(Math.abs(b*x+d*y+g-(expected[i][1]-minY))<1e-9);});
});

test('editing filenames use the selected LOGO, a manual store name or LOGO.svg without a production naming gate',async()=>{
  for(const [manual,name,expected] of [['','', 'LOGO.svg'],['同一家店','郑远元.png','同一家店.svg'],['','另一家.png','另一家.svg']]){
    const f=fixture(),c=f.c;c.project.logoExportName=manual;c.project.logoName=name;await c.exportOriginalLogoSvg();assert.equal(f.downloads[0].name,expected);assert.ok(f.downloads[0].name.endsWith('.svg'));assert.ok(!f.downloads[0].name.endsWith('.cdr'));
  }
});

test('busy, multi-selection, no selection, color and unfinished cutout states disable export without decoding',async()=>{
  for(const change of [c=>{c.loading=true;},c=>{c.objectSelected=false;},c=>{c.project.activeObjectId='missing';},c=>{c.project.appearanceMode='color';},c=>{c.project.logoNeedsCleanup=true;},c=>{c.project.logoSource='text';},c=>{c.selectedArtworks=()=>c.project.objects;}]){
    const f=fixture(),c=f.c;change(c);c.syncOriginalLogoSvgControls();assert.equal(f.$('originalLogoSvg').disabled,true);assert.ok(f.$('originalLogoSvgState').textContent);await c.exportOriginalLogoSvg();assert.equal(f.downloads.length,0);assert.equal(f.calls.some(call=>Array.isArray(call)&&call[0]==='decode'),false);
  }
});

test('a duplicate click cannot download twice while one original image is decoding',async()=>{
  const f=fixture(),c=f.c;let release;f.hooks.decode=()=>new Promise(resolve=>{release=()=>resolve({...f.decoded,naturalWidth:32,naturalHeight:16});});
  const pending=c.exportOriginalLogoSvg();assert.equal(c.logoPending,true);assert.equal(f.$('originalLogoSvg').disabled,true);await c.exportOriginalLogoSvg();assert.equal(f.calls.filter(call=>Array.isArray(call)&&call[0]==='decode').length,1);
  release();await pending;assert.equal(f.downloads.length,1);assert.equal(c.logoPending,false);
});

test('old project, selection, content, dimensions, crop/options and generation results cannot download an outdated LOGO',async()=>{
  for(const change of [
    c=>{c.project=hydrateProject({...structuredClone(c.project),id:'other-project'});c.logoPending=false;},c=>{c.project.id='renamed';},c=>{c.project.revision++;},
    c=>{c.project.activeObjectId='other';},c=>{c.objectSelected=false;},c=>{c.project.logoData=uri('new cutout');},c=>{c.project.placement.widthMm=41;},
    c=>{c.project.traceOptions.threshold=200;},c=>{c.project.logoEdit={crop:{x:1,y:1,width:20,height:10}};},c=>{c.logoUploadGeneration++;c.logoPending=false;},
    c=>{c.traceGeneration++;},c=>{c.productGeneration++;},c=>{c.selectedArtworks=()=>c.project.objects;},
  ]){
    const f=fixture(),c=f.c;let release;f.hooks.decode=()=>new Promise(resolve=>{release=()=>resolve({...f.decoded,naturalWidth:32,naturalHeight:16});});
    const pending=c.exportOriginalLogoSvg();change(c);const changed=structuredClone(c.project);release();await pending;
    assert.equal(f.downloads.length,0);assert.deepEqual(structuredClone(c.project),changed);assert.equal(f.errors.length,0);assert.equal(c.originalLogoSvgJob,null);
  }
});

test('decode, tracing and SVG errors preserve the original and confirmation without substitute artwork',async()=>{
  for(const setup of [
    f=>{f.hooks.decode=async()=>{throw new Error('decode failed');};},f=>{f.c.traceOriginalLogo=()=>{throw new Error('trace failed');};},
    f=>{f.c.toEditableSVG=()=>{throw new Error('SVG failed');};},f=>{f.hooks.decode=async()=>({naturalWidth:20000,naturalHeight:1});},
  ]){
    const f=fixture(),c=f.c;setup(f);const before=structuredClone(c.project);await c.exportOriginalLogoSvg();assert.deepEqual(structuredClone(c.project),before);assert.equal(f.downloads.length,0);assert.equal(f.errors.length,1);assert.equal(c.logoPending,false);
  }
});
