import {catalogueReferences,rankProductMatches,normalizeProductCrop} from './product-match-core.js?v=8c024d287246';
import {connectOrderHelper,indexProductImages,availableProductImages,matchProductImage,recognizeProductScreenshot,locateProductSubject} from './order-helper-client.js?v=bbb1336737b3';
import {decodeSkuIndex,skuPixels,skuContentCrop,rankSkuMatches,skuQuerySummary,skuMatchLabel,skuSearchStatus} from './sku-search-core.js?v=d810149aa9da';
import {detectSkuFrame,detectSkuSubject,refineSkuSubject,subjectDescriptor} from './subject-search-core.js?v=aa34aaf7555b';
import {detailFeatures,decodeDetailIndex,findDetailMatches} from './detail-search-core.js?v=5756c7715c32';

const supported=file=>file&&['image/png','image/jpeg','image/webp'].includes(file.type);
const aborted=()=>new DOMException('已取消查找','AbortError');

export function createProductFinder({anchor=null,getProducts,getState,loadImage,readImage,onSelect,onError,fetchReference,services={connectOrderHelper,indexProductImages,availableProductImages,matchProductImage,recognizeProductScreenshot,locateProductSubject}}){
  const dialog=document.createElement('dialog');dialog.id='productFinderDialog';dialog.className='product-finder-dialog';
  dialog.innerHTML=`<div class="finder-heading"><h2 id="finderHeading">按图片搜索</h2><button id="finderClose" class="finder-close" type="button" aria-label="关闭识图找产品">×</button></div>
    <div class="finder-layout"><section class="finder-query"><div id="finderDrop" class="finder-drop" tabindex="0" role="button" aria-label="上传、粘贴或拖入商品图片"><svg class="finder-camera" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-camera"/></svg><strong>点击上传商品图片</strong><span>或拖入、Ctrl+V / ⌘V 粘贴</span></div><div id="finderControls" class="finder-actions" hidden><button id="finderChoose" class="text-button" type="button">更换图片</button><button id="finderZoom" class="text-button" type="button" disabled>放大框选</button><button id="finderResetCrop" class="text-button" type="button" disabled>恢复整图</button></div><input id="finderInput" type="file" accept="image/png,image/jpeg,image/webp" hidden>
    <div id="finderImageWrap" class="finder-image-wrap" hidden><canvas id="finderSource" aria-label="拖动框选要查找的商品"></canvas></div><p id="finderCropHint" class="muted" hidden>保留 SKU 图文字和规格，可框去聊天窗口等外框。</p><input id="finderFeatures" aria-label="补充商品关键特征" placeholder="补充特征（可选）：四格、不锈钢、18寸" hidden><p id="finderEvidence" class="muted" hidden></p><div class="finder-submit-row"><button id="finderSearch" class="btn btn-primary finder-submit" type="button" disabled>搜索</button></div>
    <p id="finderStatus" class="finder-status muted" role="status" aria-live="polite"></p><div id="finderHelper" class="finder-helper" hidden><p>大图库使用本机图片缓存。请退出旧版定制交接助手，下载并打开 1.4.0 或更新版本，再点击查找。</p><a href="./downloads/order-helper-macos.zip?v=1.4.0" download>下载 Mac 助手</a><a href="logo-studio-helper://open">打开已安装的助手</a></div></section>
    <section id="finderResultsSection" class="finder-results-section" hidden><h3>相似产品</h3><p id="finderLibrary" class="muted"></p><p class="muted">核对款式、花色和尺寸后选择。</p><div id="finderEmpty" class="finder-empty">放入商品图后，点击“搜索”。</div><div id="finderResults" class="finder-results"></div></section></div>`;
  dialog.setAttribute('aria-labelledby','finderHeading');
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),canvas=$('finderSource');
  const prepared=new Map(),identities=new Map(),indexed=new Set();let helperSession='',state=null,generation=0,controller=null,searching=false,selecting=false,gesture=null,skuIndexData=null,detailIndexData=null;
  const fetchPhoto=fetchReference||services.fetchReference||((url,options)=>fetch(url,{credentials:'omit',cache:'no-cache',...options}));
  function position(){
    if(!anchor||!dialog.open)return;const view=globalThis.window,viewportWidth=view.innerWidth,viewportHeight=view.innerHeight,pad=12;
    const r=anchor.getBoundingClientRect(),row=anchor.parentElement?.getBoundingClientRect()||r,width=Math.min(360,viewportWidth-pad*2);
    dialog.style.width=`${width}px`;dialog.style.left=`${Math.max(pad,Math.min(row.left,viewportWidth-width-pad))}px`;
    const below=Math.max(0,viewportHeight-r.bottom-8-pad),above=Math.max(0,r.top-8-pad),up=below<240&&above>below;
    const available=Math.max(80,Math.min(viewportHeight-pad*2,up?above:below));dialog.style.maxHeight=`${available}px`;
    const height=Math.min(dialog.getBoundingClientRect().height,available);
    dialog.style.top=`${Math.max(pad,Math.min(up?r.top-8-height:r.bottom+8,viewportHeight-height-pad))}px`;
  }
  const status=(text,error=false)=>{$('finderStatus').textContent=text;$('finderStatus').classList.toggle('error',error);};
  function invalidate(){generation++;controller?.abort();controller=null;searching=false;}
  function active(op){if(op!==generation||!dialog.open||controller?.signal.aborted)throw aborted();}
  function sync(){
    $('finderSearch').disabled=!state?.image||searching||selecting||!!gesture;
    $('finderSearch').textContent=searching?'搜索中…':'搜索';
    $('finderDrop').hidden=!!state?.image;$('finderControls').hidden=!state?.image;$('finderCropHint').hidden=!state?.image;
    $('finderFeatures').hidden=!state?.image;$('finderFeatures').disabled=selecting;
    $('finderChoose').disabled=selecting;$('finderInput').disabled=selecting;$('finderResetCrop').disabled=!state?.image||selecting;
    $('finderZoom').disabled=!state?.image||selecting;$('finderClose').disabled=selecting;dialog.setAttribute('aria-busy',String(searching||selecting));
    for(const button of $('finderResults').querySelectorAll('button'))button.disabled=selecting;
    position();
  }
  function clearResults(message='图片已更新，请点击“搜索”。'){$('finderResults').replaceChildren();$('finderResultsSection').hidden=!searching;$('finderEmpty').hidden=false;$('finderEmpty').textContent=message;$('finderEvidence').hidden=true;$('finderEvidence').textContent='';}
  function draw(){
    if(!state?.image)return;const im=state.image;canvas.width=im.naturalWidth;canvas.height=im.naturalHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(im,0,0);const c=gesture?rect(gesture.start,gesture.end):state.crop;
    ctx.fillStyle='#1d1d1f70';ctx.fillRect(0,0,canvas.width,c.y);ctx.fillRect(0,c.y+c.height,canvas.width,canvas.height-c.y-c.height);ctx.fillRect(0,c.y,c.x,c.height);ctx.fillRect(c.x+c.width,c.y,canvas.width-c.x-c.width,c.height);
    ctx.strokeStyle='#b94b15';ctx.lineWidth=Math.max(2,canvas.width/350);ctx.strokeRect(c.x,c.y,c.width,c.height);
  }
  const rect=(a,b)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
  function point(event){const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(canvas.width,(event.clientX-r.left)/r.width*canvas.width)),y:Math.max(0,Math.min(canvas.height,(event.clientY-r.top)/r.height*canvas.height))};}
  function updateCropHint(){const c=state.crop;$('finderCropHint').textContent=c.x===0&&c.y===0&&c.width===canvas.width&&c.height===canvas.height?'保留 SKU 图文字和规格，可框去聊天窗口等外框。':'已框选范围，建议保留 SKU 图文字和规格。';}
  canvas.addEventListener('pointerdown',event=>{
    if(!state?.image||selecting||gesture||event.button!==0)return;event.preventDefault();invalidate();clearResults();
    const p=point(event);gesture={pointerId:event.pointerId,start:p,end:p};canvas.setPointerCapture(event.pointerId);sync();
  });
  canvas.addEventListener('pointermove',event=>{if(gesture?.pointerId!==event.pointerId)return;gesture.end=point(event);draw();});
  canvas.addEventListener('pointerup',event=>{
    if(gesture?.pointerId!==event.pointerId)return;gesture.end=point(event);const box=rect(gesture.start,gesture.end);
    if(box.width>=2&&box.height>=2)state.crop=normalizeProductCrop(box,canvas.width,canvas.height);
    gesture=null;draw();updateCropHint();status('范围已更新，请点击搜索。');sync();
  });
  const cancelGesture=()=>{if(!gesture)return;gesture=null;draw();sync();};
  canvas.addEventListener('pointercancel',cancelGesture);canvas.addEventListener('lostpointercapture',cancelGesture);
  function imageForVision(image,crop=null,maximum=512){
    const c=crop||{x:0,y:0,width:image.naturalWidth,height:image.naturalHeight},ratio=Math.min(1,maximum/Math.max(c.width,c.height));
    const out=document.createElement('canvas');out.width=Math.max(1,Math.round(c.width*ratio));out.height=Math.max(1,Math.round(c.height*ratio));
    const ctx=out.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,out.width,out.height);ctx.drawImage(image,c.x,c.y,c.width,c.height,0,0,out.width,out.height);return out.toDataURL('image/jpeg',.88);
  }
  function skuQuerySamples(image,crop,foreground=null){
    const out=document.createElement('canvas');out.width=16;out.height=16;
    const ctx=out.getContext('2d',{willReadFrequently:true});if(typeof ctx?.getImageData!=='function')return[];
    const sample=box=>{ctx.fillStyle='#ffffff';ctx.fillRect(0,0,16,16);ctx.drawImage(image,box.x,box.y,box.width,box.height,0,0,16,16);return{width:box.width,height:box.height,crop:box,rgb:skuPixels(ctx.getImageData(0,0,16,16))};};
    const original=sample(crop),samples=[original];
    // Also compare a version without a uniform screenshot border. Keep the
    // original sample: the SKU's own typography and background remain useful.
    const trimmed=skuContentCrop(original,crop);if(trimmed)samples.push(sample(trimmed));
    const preview=document.createElement('canvas');preview.width=128;preview.height=128;
    const context=preview.getContext('2d',{willReadFrequently:true});context.fillStyle='#ffffff';context.fillRect(0,0,128,128);
    context.drawImage(image,crop.x,crop.y,crop.width,crop.height,0,0,128,128);
    const pixels=context.getImageData(0,0,128,128),frame=detectSkuFrame(pixels),proposal=foreground?{x:foreground.x*128,y:foreground.y*128,width:foreground.width*128,height:foreground.height*128}:detectSkuSubject(pixels),subject=refineSkuSubject(pixels,proposal);
    if(frame){const descriptor=subjectDescriptor(pixels,frame,crop.width,crop.height);samples.push({...descriptor,kind:'frame',crop:{x:crop.x+frame.x/128*crop.width,y:crop.y+frame.y/128*crop.height,width:descriptor.width,height:descriptor.height}});}
    if(subject){
      const descriptor=subjectDescriptor(pixels,subject,crop.width,crop.height);
      samples.push({...descriptor,kind:'subject',crop:{x:crop.x+subject.x/128*crop.width,y:crop.y+subject.y/128*crop.height,width:descriptor.width,height:descriptor.height}});
    }
    return samples;
  }
  async function prepareSkuSearch(references,op,useForeground=false){
    const queries=skuQuerySamples(state.image,state.crop);if(!queries.length)return{queries,index:null,text:'',warning:''};
    const signal=controller.signal;
    const tasks=await Promise.allSettled([
      (async()=>{
        if(!skuIndexData){
          if(services.loadSkuIndex)skuIndexData=await services.loadSkuIndex({signal});
          else{const response=await fetch('./sku-search-index.json?v=4b1946be28e1',{signal,cache:'no-cache'});if(!response.ok)throw new Error('SKU 图库索引加载失败');skuIndexData=await response.json();}
        }
        active(op);return decodeSkuIndex(skuIndexData,references);
      })(),
      services.recognizeProductScreenshot?services.recognizeProductScreenshot(imageForVision(state.image,state.crop,1200),{signal}):Promise.reject(new Error('SKU 文字识别不可用')),
      useForeground&&services.locateProductSubject?services.locateProductSubject(imageForVision(state.image,state.crop,1200),{signal}):Promise.resolve(null)
    ]);active(op);
    const index=tasks[0].status==='fulfilled'?tasks[0].value:null,text=tasks[1].status==='fulfilled'?tasks[1].value.text:'';
    const warnings=[];if(!index?.size)warnings.push('SKU 图库索引暂不可用，仅按外观查找');else if(tasks[1].status!=='fulfilled')warnings.push('文字识别未完成，规格未参与排序');
    if(useForeground&&tasks[2].status==='rejected')warnings.push('商品主体识别未完成，暂按原有外观查找');
    const region=tasks[2].status==='fulfilled'?tasks[2].value?.subject:null;
    const foreground=!!region&&!![...(index?.values()||[])].some(entry=>entry.foreground);
    const samples=foreground?skuQuerySamples(state.image,state.crop,region):queries;
    return{queries:samples,subjects:samples.filter(sample=>sample.kind==='subject'),foreground,index,text,warning:warnings.join('；')};
  }
  async function prepareDetailSearch(references,op){
    // Older embedders without pixel access retain the existing visual search.
    if(!services.loadDetailIndex&&typeof fetch!=='function')return{matches:new Map(),warning:''};
    const signal=controller.signal;
    try{
      const c=state.crop,scale=320/Math.max(c.width,c.height),out=document.createElement('canvas');out.width=Math.max(1,Math.round(c.width*scale));out.height=Math.max(1,Math.round(c.height*scale));
      const ctx=out.getContext('2d',{willReadFrequently:true});if(typeof ctx?.getImageData!=='function')return{matches:new Map(),warning:''};
      ctx.fillStyle='#ffffff';ctx.fillRect(0,0,out.width,out.height);ctx.drawImage(state.image,c.x,c.y,c.width,c.height,0,0,out.width,out.height);
      const query=detailFeatures(ctx.getImageData(0,0,out.width,out.height),120);
      if(!detailIndexData){
        if(services.loadDetailIndex)detailIndexData=await services.loadDetailIndex({signal});
        else{const response=await fetch('./detail-search-index.json?v=cffcad06c443',{signal,cache:'no-cache'});if(!response.ok)throw new Error('局部结构索引加载失败');detailIndexData=await response.json();}
      }
      active(op);const index=decodeDetailIndex(detailIndexData,references),matches=await findDetailMatches([query],index,{signal});active(op);
      return{matches,warning:''};
    }catch(error){active(op);if(error.name==='AbortError')throw error;return{matches:new Map(),warning:'局部结构比对暂不可用，本次仅按整体外观和文字查找'};}
  }
  const preparedKey=reference=>reference.searchId?'sha256:'+reference.searchId:reference.sourceKey;
  const hex=buffer=>Array.from(new Uint8Array(buffer),v=>v.toString(16).padStart(2,'0')).join('');
  function rawPhotoType(bytes){
    if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return'image/jpeg';
    if([137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return'image/png';
    if(String.fromCharCode(...bytes.subarray(0,4))==='RIFF'&&String.fromCharCode(...bytes.subarray(8,12))==='WEBP')return'image/webp';
    throw new Error('产品参考图不是有效的 PNG、JPEG 或 WebP 图片');
  }
  function rawDataURL(bytes,mime){
    const parts=[];for(let i=0;i<bytes.length;i+=8192)parts.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
    return`data:${mime};base64,${btoa(parts.join(''))}`;
  }
  function dataURLBytes(data){
    const binary=atob(data.slice(data.indexOf(',')+1)),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    return bytes;
  }
  async function prepare(reference,op){
    active(op);const key=preparedKey(reference),saved=prepared.get(key);
    if(saved&&!saved.signal?.aborted){prepared.delete(key);prepared.set(key,saved);const asset=await saved.promise;active(op);identities.set(reference.sourceKey,asset.id);return asset;}
    if(saved)prepared.delete(key);const signal=controller.signal;
    const promise=(async()=>{
      if(reference.searchId){
        const response=await fetchPhoto(reference.thumbnail||reference.image,{signal});active(op);
        if(response?.ok===false||typeof response?.arrayBuffer!=='function')throw new Error('产品参考图加载失败，请重试');
        const bytes=new Uint8Array(await response.arrayBuffer());active(op);
        if(!bytes.length||bytes.length>8*1024*1024)throw new Error('产品参考图过大或为空，请重新准备缩略图');
        const id=hex(await crypto.subtle.digest('SHA-256',bytes));active(op);
        if(id!==reference.searchId)throw new Error('产品参考图校验不一致，请刷新图库后重试');
        return{id,image:rawDataURL(bytes,rawPhotoType(bytes))};
      }
      const image=await loadImage(reference.thumbnail||reference.image);active(op);const data=imageForVision(image);
      // The helper persists only identities of the supplied image bytes. Hash
      // the JPEG payload, not its data-URL transport string, so custom images
      // can reuse their native feature cache across helper restarts as well.
      const id=hex(await crypto.subtle.digest('SHA-256',dataURLBytes(data)));active(op);return{id,image:data};
    })();
    prepared.set(key,{promise,signal});while(prepared.size>256)prepared.delete(prepared.keys().next().value);
    try{const asset=await promise;active(op);identities.set(reference.sourceKey,asset.id);return asset;}
    catch(error){if(prepared.get(key)?.promise===promise)prepared.delete(key);throw error;}
  }
  async function indexBatches(references,op){
    for(let i=0;i<references.length;i+=12){active(op);const batch=references.slice(i,i+12);status(`正在准备产品图库 ${Math.min(i+batch.length,references.length)} / ${references.length}…`);
      await services.indexProductImages(batch.map(({id,image})=>({id,image})),{signal:controller.signal});active(op);for(const ref of batch)indexed.add(ref.id);
    }
  }
  async function cachedIDs(ids,op){
    active(op);if(!ids.length)return new Set();
    const result=await services.availableProductImages(ids,{signal:controller.signal});active(op);
    for(const id of result.missing)indexed.delete(id);for(const id of result.indexed)indexed.add(id);
    return new Set(result.indexed);
  }
  function renderResults(results,limit=5){
    $('finderResults').replaceChildren();$('finderResultsSection').hidden=false;$('finderEmpty').hidden=!!results.length;
    if(!results.length)$('finderEmpty').textContent='没有可显示的候选。请确认图库里有这款产品，或缩小框选范围后重试。';
    for(const result of results.slice(0,limit)){
      const card=document.createElement('article');card.className='finder-card';card.dataset.productId=result.productId;
      const image=document.createElement('img');image.src=result.thumbnail||result.image;image.alt=[result.sku,result.variant,result.productName].filter(Boolean).join(' ');
      const info=document.createElement('div'),title=document.createElement('strong'),details=document.createElement('p'),view=document.createElement('span'),choose=document.createElement('button');
      title.textContent=result.sku||result.productName;title.title=title.textContent;details.textContent=[['reference-photo','photo'].includes(result.catalogEntryKind)?'参考照片':'',result.variant||result.category].filter(Boolean).join(' · ')||result.productName;details.title=[details.textContent,result.sourceFile].filter(Boolean).join(' · ');view.textContent=result.sourceFile||result.label||'产品底图';view.title=view.textContent;view.className='muted';
      choose.className='btn btn-secondary';choose.type='button';choose.textContent='选用';if(result.matchStatus==='conflict')choose.title='规格或用途不符，请核对后选用';
      choose.onclick=async()=>{
        if(selecting||getState().busy)return;if(getState().projectId!==state.projectId)return status('订单已切换，请关闭后重新查找。',true);
        selecting=true;invalidate();sync();
        try{await onSelect(result.productId);dialog.close();anchor?.setAttribute('aria-expanded','false');}catch(error){status(error.message||String(error),true);onError(error);}finally{selecting=false;sync();}
      };
      info.append(title,details,view);
      const matchLabel=document.createElement('span');matchLabel.className='finder-match-label '+(result.matchStatus==='conflict'?'error':'muted');matchLabel.textContent=skuMatchLabel(result);info.append(matchLabel);
      if(result.matchReasons?.length||result.specConflicts?.length||result.specCoverage?.required){const evidence=document.createElement('span');evidence.className=result.specConflicts?.length?'error':'muted';evidence.textContent=[...(result.matchReasons||[]),...(result.specConflicts||[]),...(result.specCoverage?.required>result.specCoverage?.matched&&!result.specConflicts?.length?['尺寸信息不全']:[])].join(' · ');info.append(evidence);}
      card.append(image,info,choose);$('finderResults').append(card);
    }
    if(results.length>limit){const more=document.createElement('button');more.type='button';more.className='btn btn-quiet full-width';more.textContent='查看更多相似产品';more.onclick=()=>renderResults(results,limit+5);$('finderResults').append(more);}
    position();
  }
  async function search(){
    if(!state?.image||searching||selecting||gesture)return;invalidate();const op=generation;controller=new AbortController();searching=true;clearResults('正在与图库中的产品比较…');status('正在连接本机助手…');sync();
    try{
      const references=catalogueReferences(getProducts());if(!references.length)throw new Error('产品图库里还没有可用于识别的底图，请先添加产品。');
      if(references.length>10000)throw new Error('本次参考图超过 10000 张，请缩小产品图库后重试。');
      const needsCache=references.length>2000||references.some(ref=>ref.searchId);
      const health=await services.connectOrderHelper({forProductSearch:true,forProductCache:needsCache,signal:controller.signal});active(op);$('finderHelper').hidden=true;
      const useCache=Array.isArray(health.capabilities)&&health.capabilities.includes('product-image-cache');
      if(needsCache&&!useCache)throw new Error('大图库与产品图片缓存需要定制交接助手 1.3.0 或更新版本，请退出旧助手并打开新版。');
      if(health.session!==helperSession){helperSession=health.session;indexed.clear();}
      const knownIDs=[...new Set(references.map(ref=>ref.searchId||identities.get(ref.sourceKey)).filter(Boolean))];
      const available=useCache?await cachedIDs(knownIDs,op):new Set(indexed),checked=new Set(knownIDs);
      const ready=[];let skipped=0,firstFailure=null;
      // Keep only metadata in ready. At most twelve image payloads are held by
      // a batch; the 256-entry image LRU never controls identity availability.
      for(let i=0;i<references.length;i+=12){active(op);const chunk=references.slice(i,i+12),entries=[];
        status(`正在准备参考图 ${Math.min(i+chunk.length,references.length)} / ${references.length}…`);
        for(let j=0;j<chunk.length;j+=3){
          const batch=await Promise.allSettled(chunk.slice(j,j+3).map(async ref=>{
            const id=ref.searchId||identities.get(ref.sourceKey);
            if(id&&available.has(id))return{reference:{...ref,id},asset:null};
            const asset=await prepare(ref,op);return{reference:{...ref,id:asset.id},asset};
          }));active(op);
          for(const item of batch)if(item.status==='fulfilled')entries.push(item.value);else{skipped++;firstFailure ||= item.reason;}
        }
        const assets=[...new Map(entries.filter(entry=>entry.asset).map(entry=>[entry.asset.id,entry.asset])).values()];
        const unknown=assets.filter(asset=>!checked.has(asset.id)).map(asset=>asset.id);
        if(useCache&&unknown.length){for(const id of await cachedIDs(unknown,op))available.add(id);for(const id of unknown)checked.add(id);}
        const pending=assets.filter(asset=>!available.has(asset.id));
        await indexBatches(pending,op);for(const asset of pending)available.add(asset.id);
        ready.push(...entries.map(entry=>entry.reference));
      }
      if(!ready.length)throw new Error(firstFailure?.message||'产品图加载失败，请检查网络后重试。');
      const unique=[...new Map(ready.map(ref=>[ref.id,ref])).values()];
      active(op);status('正在比对商品局部结构、文字和规格…');
      const [skuSearch,detailSearch]=await Promise.all([prepareSkuSearch(ready,op,health.capabilities?.includes('product-image-subject')),prepareDetailSearch(ready,op)]);active(op);
      const extra=$('finderFeatures').value.trim();
      const summary=skuQuerySummary(skuSearch.text,extra),subjectLocated=!!skuSearch.subjects?.length;
      $('finderEvidence').textContent=[subjectLocated?'已定位商品主体，按形状、颜色和花纹比对。':'',summary?`识别到：${summary}`:''].filter(Boolean).join(' ');$('finderEvidence').hidden=!summary&&!subjectLocated;
      const queries=[{image:imageForVision(state.image,state.crop),kind:'poster'},...skuSearch.queries.slice(1).map(sample=>({image:imageForVision(state.image,sample.crop),kind:sample.kind==='subject'?'subject':'poster'}))],ids=unique.map(ref=>ref.id);
      const compareQueries=async()=>{
        const matches=new Map(),posters=new Map(),subjects=new Map(),missing=new Set();
        for(const query of queries){const result=await services.matchProductImage(query.image,ids,{signal:controller.signal});active(op);
          for(const match of result.matches){for(const bucket of [matches,query.kind==='subject'?subjects:posters])if(!bucket.has(match.id)||bucket.get(match.id).distance>match.distance)bucket.set(match.id,match);}
          for(const id of result.missing)missing.add(id);
        }
        return{matches:[...matches.values()],posterMatches:[...posters.values()],subjectMatches:subjects.size?[...subjects.values()]:undefined,missing:[...missing]};
      };
      let response=await compareQueries();active(op);
      if(response.missing.length){const missing=new Set(response.missing);for(const id of missing)indexed.delete(id);
        const absent=unique.filter(ref=>missing.has(ref.id));
        for(let i=0;i<absent.length;i+=12){const assets=[];for(const ref of absent.slice(i,i+12)){
            const asset=await prepare(ref,op);if(asset.id!==ref.id)throw new Error('参考图已更新，请重新查找产品。');assets.push(asset);
          }await indexBatches(assets,op);}
        response=await compareQueries();active(op);
        if(response.missing.length)throw new Error('产品图库准备未完成，请重新查找。');
      }
      const results=rankSkuMatches(ready,response.matches,{...skuSearch,detailMatches:detailSearch.matches,posterMatches:response.posterMatches,subjectMatches:response.subjectMatches,queryText:skuSearch.text,queryFeatures:extra,limit:new Set(ready.map(ref=>ref.productId)).size});
      renderResults(results);
      status(`已比较 ${new Set(ready.map(ref=>ref.productId)).size} 个可选条目、${ready.length} 张参考图。${skipped?`另有 ${skipped} 张加载失败，结果可能不完整。`:''}${[skuSearch.warning,detailSearch.warning].filter(Boolean).map(w=>w+'。').join('')}${skuSearchStatus(results)}`);
    }catch(error){if(op!==generation||error.name==='AbortError')return;clearResults('查找未完成，可检查提示后重试。');status(error.message||String(error),true);$('finderHelper').hidden=!/助手|连接|1\.[23]\.0/.test(error.message||'');}
    finally{if(op===generation){searching=false;controller=null;sync();}}
  }
  async function loadFile(file){
    if(selecting)return;if(!supported(file))return status('请选择 PNG、JPG 或 WebP 商品图片。',true);
    invalidate();const op=generation;state.image=null;gesture=null;$('finderFeatures').value='';clearResults();$('finderImageWrap').hidden=true;status('正在读取图片…');sync();
    try{const data=await readImage(file,2200);active(op);const image=await loadImage(data);active(op);
      state.image=image;state.crop=normalizeProductCrop(null,image.naturalWidth,image.naturalHeight);$('finderImageWrap').classList.remove('finder-zoomed');$('finderZoom').textContent='放大框选';$('finderImageWrap').hidden=false;draw();updateCropHint();status('图片已就绪，点击搜索或先框选商品。');
    }catch(error){if(op===generation&&error.name!=='AbortError')status(error.message||String(error),true);}finally{if(op===generation)sync();}
  }
  $('finderDrop').onclick=()=>{$('finderDrop').focus();$('finderInput').click();};
  $('finderDrop').addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();$('finderInput').click();}});
  const pastedFile=event=>{const data=event.clipboardData;return Array.from(data?.items||[]).filter(i=>i.kind==='file').map(i=>i.getAsFile()).find(supported)||Array.from(data?.files||[]).find(supported);};
  dialog.addEventListener('paste',event=>{if(!dialog.open||selecting||event.defaultPrevented)return;const file=pastedFile(event);if(file){event.preventDefault();event.stopPropagation();loadFile(file);}});
  dialog.addEventListener('dragover',event=>{event.preventDefault();});dialog.addEventListener('drop',event=>{event.preventDefault();event.stopPropagation();const file=Array.from(event.dataTransfer?.files||[]).find(supported);if(file)loadFile(file);});
  $('finderChoose').onclick=()=>$('finderInput').click();$('finderInput').onchange=event=>{const file=event.target.files[0];event.target.value='';if(file)loadFile(file);};
  $('finderResetCrop').onclick=()=>{if(!state?.image||selecting)return;invalidate();gesture=null;state.crop=normalizeProductCrop(null,state.image.naturalWidth,state.image.naturalHeight);clearResults();draw();updateCropHint();status('已恢复整图，请重新查找。');sync();};
  $('finderZoom').onclick=()=>{const enlarged=$('finderImageWrap').classList.toggle('finder-zoomed');$('finderZoom').textContent=enlarged?'适合窗口':'放大框选';position();};
  $('finderFeatures').oninput=()=>{if(!state?.image||selecting)return;invalidate();clearResults('商品特征已更新，请重新搜索。');sync();};
  function close({restoreFocus=true}={}){if(selecting||!dialog.open)return;invalidate();gesture=null;dialog.close();anchor?.setAttribute('aria-expanded','false');if(restoreFocus)anchor?.focus({preventScroll:true});}
  $('finderSearch').onclick=search;$('finderClose').onclick=()=>close();
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!selecting)close();});dialog.addEventListener('close',()=>{if(dialog.open)return;invalidate();gesture=null;anchor?.setAttribute('aria-expanded','false');sync();});
  if(anchor){
    let hovering=false;anchor.addEventListener('pointerenter',()=>{hovering=true;});anchor.addEventListener('pointerleave',()=>{hovering=false;});
    document.addEventListener('pointerdown',event=>{if(!dialog.open||dialog.contains(event.target))return;if(selecting){event.preventDefault();event.stopPropagation();return;}if(!anchor.contains(event.target))close({restoreFocus:false});},true);
    document.addEventListener('click',event=>{if(dialog.open&&selecting&&!dialog.contains(event.target)){event.preventDefault();event.stopPropagation();}},true);
    document.addEventListener('keydown',event=>{if(!dialog.open)return;if(selecting||event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!selecting)close();}},true);
    document.addEventListener('paste',event=>{
      if(dialog.open||selecting||getState().busy||event.defaultPrevented||document.querySelector('dialog[open]'))return;
      const row=anchor.closest('.product-search-row'),focused=document.activeElement;
      if(!hovering&&!anchor.contains(event.target)&&!row?.contains(focused))return;
      const file=pastedFile(event);if(!file)return;event.preventDefault();event.stopPropagation();open();loadFile(file);
    },true);
    window.addEventListener('resize',position);window.addEventListener('scroll',event=>{if(!dialog.contains(event.target))position();},true);
  }
  function open(){if(getState().busy)return onError(new Error('正在处理当前项目，请稍候再查找产品。'));invalidate();const references=catalogueReferences(getProducts());
      const currentKeys=new Set(references.map(ref=>ref.sourceKey)),currentPrepared=new Set(references.map(preparedKey));
      for(const key of prepared.keys())if(!currentPrepared.has(key))prepared.delete(key);
      for(const key of identities.keys())if(!currentKeys.has(key))identities.delete(key);
      state={projectId:getState().projectId,image:null,crop:null};gesture=null;$('finderInput').value='';$('finderFeatures').value='';$('finderImageWrap').hidden=true;$('finderHelper').hidden=true;clearResults('放入商品图后，点击“搜索”。');status('');
      $('finderLibrary').textContent=`当前图库 ${new Set(references.map(ref=>ref.productId)).size} 个可选条目 · ${references.length} 张参考图`;
      if(!dialog.open)dialog.show();anchor?.setAttribute('aria-expanded','true');sync();$('finderDrop').focus();
  }
  return{open,close,get isOpen(){return dialog.open;}};
}
