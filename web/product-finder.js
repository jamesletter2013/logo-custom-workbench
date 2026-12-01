import {catalogueReferences,rankProductMatches,normalizeProductCrop} from './product-match-core.js?v=5cd1274025aa';
import {connectOrderHelper,indexProductImages,matchProductImage} from './order-helper-client.js?v=d43b6d30ef2a';

const supported=file=>file&&['image/png','image/jpeg','image/webp'].includes(file.type);
const aborted=()=>new DOMException('已取消查找','AbortError');

export function createProductFinder({getProducts,getState,loadImage,readImage,onSelect,onError,services={connectOrderHelper,indexProductImages,matchProductImage}}){
  const dialog=document.createElement('dialog');dialog.id='productFinderDialog';dialog.className='product-finder-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>识图找产品</h2><p>放入客户商品图或订单截图，从已有底图中找款。截图可先框选商品。</p></div><button id="finderClose" class="btn btn-quiet" type="button">关闭</button></div>
    <div class="finder-layout"><section class="finder-query"><div id="finderDrop" class="finder-drop" tabindex="0" role="button" aria-label="粘贴或拖入商品图片"><strong>粘贴或拖入客户商品图</strong><span>点击这里后按 ⌘V / Ctrl+V，也可选择图片</span></div><div class="finder-actions"><button id="finderChoose" class="btn btn-secondary" type="button">选择图片</button><button id="finderZoom" class="text-button" type="button" disabled>放大框选</button><button id="finderResetCrop" class="text-button" type="button" disabled>恢复整图</button><input id="finderInput" type="file" accept="image/png,image/jpeg,image/webp" hidden></div>
    <div id="finderImageWrap" class="finder-image-wrap" hidden><canvas id="finderSource" aria-label="拖动框选要查找的商品"></canvas></div><p id="finderCropHint" class="muted">框选商品可以减少订单文字、背景和其他商品的干扰。</p><button id="finderSearch" class="btn btn-primary full-width" type="button" disabled>查找产品</button>
    <p id="finderStatus" class="finder-status muted" role="status" aria-live="polite"></p><div id="finderHelper" class="finder-helper" hidden><p>识图使用本机定制交接助手。请退出旧版，下载并打开 1.2.0 或更新版本，再点击查找。</p><a href="./downloads/order-helper-macos.zip?v=1.2.0" download>下载 Mac 助手</a><a href="logo-studio-helper://open">打开已安装的助手</a></div></section>
    <section class="finder-results-section"><h3>相似产品</h3><p id="finderLibrary" class="muted"></p><p class="muted">请核对款式、花色和尺寸，再选择产品继续定制。</p><div id="finderEmpty" class="finder-empty">放入商品图后，点击“查找产品”。</div><div id="finderResults" class="finder-results"></div></section></div>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),canvas=$('finderSource');
  const prepared=new Map(),indexed=new Set();let helperSession='',state=null,generation=0,controller=null,searching=false,selecting=false,gesture=null;
  const status=(text,error=false)=>{$('finderStatus').textContent=text;$('finderStatus').classList.toggle('error',error);};
  function invalidate(){generation++;controller?.abort();controller=null;searching=false;}
  function active(op){if(op!==generation||!dialog.open||controller?.signal.aborted)throw aborted();}
  function sync(){
    $('finderSearch').disabled=!state?.image||searching||selecting||!!gesture;
    $('finderSearch').textContent=searching?'正在查找…':'查找产品';
    $('finderChoose').disabled=selecting;$('finderInput').disabled=selecting;$('finderResetCrop').disabled=!state?.image||selecting;
    $('finderZoom').disabled=!state?.image||selecting;$('finderClose').disabled=selecting;dialog.setAttribute('aria-busy',String(searching||selecting));
    for(const button of $('finderResults').querySelectorAll('button'))button.disabled=selecting;
  }
  function clearResults(message='图片已更新，请点击“查找产品”。'){$('finderResults').replaceChildren();$('finderEmpty').hidden=false;$('finderEmpty').textContent=message;}
  function draw(){
    if(!state?.image)return;const im=state.image;canvas.width=im.naturalWidth;canvas.height=im.naturalHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(im,0,0);const c=gesture?rect(gesture.start,gesture.end):state.crop;
    ctx.fillStyle='#1d1d1f70';ctx.fillRect(0,0,canvas.width,c.y);ctx.fillRect(0,c.y+c.height,canvas.width,canvas.height-c.y-c.height);ctx.fillRect(0,c.y,c.x,c.height);ctx.fillRect(c.x+c.width,c.y,canvas.width-c.x-c.width,c.height);
    ctx.strokeStyle='#b94b15';ctx.lineWidth=Math.max(2,canvas.width/350);ctx.strokeRect(c.x,c.y,c.width,c.height);
  }
  const rect=(a,b)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
  function point(event){const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(canvas.width,(event.clientX-r.left)/r.width*canvas.width)),y:Math.max(0,Math.min(canvas.height,(event.clientY-r.top)/r.height*canvas.height))};}
  function updateCropHint(){const c=state.crop;$('finderCropHint').textContent=c.x===0&&c.y===0&&c.width===canvas.width&&c.height===canvas.height?'当前查找整图；订单截图请拖动框选其中的商品。':`已框选 ${c.width} × ${c.height} 像素；可重新框选或恢复整图。`;}
  canvas.addEventListener('pointerdown',event=>{
    if(!state?.image||selecting||gesture||event.button!==0)return;event.preventDefault();invalidate();clearResults();
    const p=point(event);gesture={pointerId:event.pointerId,start:p,end:p};canvas.setPointerCapture(event.pointerId);sync();
  });
  canvas.addEventListener('pointermove',event=>{if(gesture?.pointerId!==event.pointerId)return;gesture.end=point(event);draw();});
  canvas.addEventListener('pointerup',event=>{
    if(gesture?.pointerId!==event.pointerId)return;gesture.end=point(event);const box=rect(gesture.start,gesture.end);
    if(box.width>=2&&box.height>=2)state.crop=normalizeProductCrop(box,canvas.width,canvas.height);
    gesture=null;draw();updateCropHint();status('范围已更新，请点击查找产品。');sync();
  });
  const cancelGesture=()=>{if(!gesture)return;gesture=null;draw();sync();};
  canvas.addEventListener('pointercancel',cancelGesture);canvas.addEventListener('lostpointercapture',cancelGesture);
  function imageForVision(image,crop=null){
    const c=crop||{x:0,y:0,width:image.naturalWidth,height:image.naturalHeight},ratio=Math.min(1,512/Math.max(c.width,c.height));
    const out=document.createElement('canvas');out.width=Math.max(1,Math.round(c.width*ratio));out.height=Math.max(1,Math.round(c.height*ratio));
    const ctx=out.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,out.width,out.height);ctx.drawImage(image,c.x,c.y,c.width,c.height,0,0,out.width,out.height);return out.toDataURL('image/jpeg',.88);
  }
  async function prepare(reference){
    if(prepared.has(reference.sourceKey)){const saved=prepared.get(reference.sourceKey);prepared.delete(reference.sourceKey);prepared.set(reference.sourceKey,saved);return saved;}
    const promise=(async()=>{const image=await loadImage(reference.thumbnail||reference.image),data=imageForVision(image);
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
      return{id:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join(''),image:data};})();
    prepared.set(reference.sourceKey,promise);while(prepared.size>256)prepared.delete(prepared.keys().next().value);try{return await promise;}catch(error){prepared.delete(reference.sourceKey);throw error;}
  }
  async function indexBatches(references,op){
    for(let i=0;i<references.length;i+=12){active(op);const batch=references.slice(i,i+12);status(`正在准备产品图库 ${Math.min(i+batch.length,references.length)} / ${references.length}…`);
      await services.indexProductImages(batch.map(({id,image})=>({id,image})),{signal:controller.signal});active(op);for(const ref of batch)indexed.add(ref.id);
    }
  }
  function renderResults(results,limit=5){
    $('finderResults').replaceChildren();$('finderEmpty').hidden=!!results.length;
    if(!results.length)$('finderEmpty').textContent='没有可显示的候选。请确认图库里有这款产品，或缩小框选范围后重试。';
    for(const result of results.slice(0,limit)){
      const card=document.createElement('article');card.className='finder-card';card.dataset.productId=result.productId;
      const image=document.createElement('img');image.src=result.thumbnail||result.image;image.alt=[result.sku,result.variant,result.productName].filter(Boolean).join(' ');
      const info=document.createElement('div'),title=document.createElement('strong'),details=document.createElement('p'),view=document.createElement('span'),choose=document.createElement('button');
      title.textContent=result.sku||result.productName;details.textContent=result.variant||result.productName||result.category;view.textContent=result.label||'产品底图';view.className='muted';
      choose.className='btn btn-secondary';choose.type='button';choose.textContent='使用此产品';
      choose.onclick=async()=>{
        if(selecting||getState().busy)return;if(getState().projectId!==state.projectId)return status('订单已切换，请关闭后重新查找。',true);
        selecting=true;invalidate();sync();
        try{await onSelect(result.productId);dialog.close();}catch(error){status(error.message||String(error),true);onError(error);}finally{selecting=false;sync();}
      };
      info.append(title,details,view);card.append(image,info,choose);$('finderResults').append(card);
    }
    if(results.length>limit){const more=document.createElement('button');more.type='button';more.className='btn btn-quiet full-width';more.textContent='查看更多相似产品';more.onclick=()=>renderResults(results,limit+5);$('finderResults').append(more);}
  }
  async function search(){
    if(!state?.image||searching||selecting||gesture)return;invalidate();const op=generation;controller=new AbortController();searching=true;clearResults('正在与图库中的产品比较…');status('正在连接本机助手…');sync();
    try{
      const references=catalogueReferences(getProducts());if(!references.length)throw new Error('产品图库里还没有可用于识别的底图，请先添加产品。');
      if(references.length>2000)throw new Error('本次参考图超过 2000 张，请缩小产品图库后重试。');
      const health=await services.connectOrderHelper({forProductSearch:true,signal:controller.signal});active(op);$('finderHelper').hidden=true;
      if(health.session!==helperSession){helperSession=health.session;indexed.clear();}
      const ready=[];let skipped=0;
      for(let i=0;i<references.length;i+=3){active(op);status(`正在读取产品图 ${Math.min(i+3,references.length)} / ${references.length}…`);
        const batch=await Promise.allSettled(references.slice(i,i+3).map(async ref=>({...ref,...await prepare(ref)})));active(op);
        for(const item of batch)if(item.status==='fulfilled')ready.push(item.value);else skipped++;
      }
      if(!ready.length)throw new Error('产品图加载失败，请检查网络后重试。');
      const unique=[...new Map(ready.map(ref=>[ref.id,ref])).values()];
      await indexBatches(unique.filter(ref=>!indexed.has(ref.id)),op);active(op);status('正在比较商品外观…');
      const query=imageForVision(state.image,state.crop),ids=unique.map(ref=>ref.id);
      let response=await services.matchProductImage(query,ids,{signal:controller.signal});active(op);
      if(response.missing.length){const missing=new Set(response.missing);for(const id of missing)indexed.delete(id);
        await indexBatches(unique.filter(ref=>missing.has(ref.id)),op);response=await services.matchProductImage(query,ids,{signal:controller.signal});active(op);
        if(response.missing.length)throw new Error('产品图库准备未完成，请重新查找。');
      }
      renderResults(rankProductMatches(ready,response.matches,{limit:new Set(ready.map(ref=>ref.productId)).size}));
      status(`已比较 ${new Set(ready.map(ref=>ref.productId)).size} 款产品、${ready.length} 张参考图。${skipped?`另有 ${skipped} 张加载失败，结果可能不完整。`:''}请确认右侧候选；未看到目标款式时，可查看更多或重新框选商品。`);
    }catch(error){if(op!==generation||error.name==='AbortError')return;clearResults('查找未完成，可检查提示后重试。');status(error.message||String(error),true);$('finderHelper').hidden=!/助手|连接|1\.2\.0/.test(error.message||'');}
    finally{if(op===generation){searching=false;controller=null;sync();}}
  }
  async function loadFile(file){
    if(selecting)return;if(!supported(file))return status('请选择 PNG、JPG 或 WebP 商品图片。',true);
    invalidate();const op=generation;state.image=null;gesture=null;clearResults();$('finderImageWrap').hidden=true;status('正在读取图片…');sync();
    try{const data=await readImage(file,2200);active(op);const image=await loadImage(data);active(op);
      state.image=image;state.crop=normalizeProductCrop(null,image.naturalWidth,image.naturalHeight);$('finderImageWrap').classList.remove('finder-zoomed');$('finderZoom').textContent='放大框选';$('finderImageWrap').hidden=false;draw();updateCropHint();status('图片已就绪，可框选商品后点击查找。');
    }catch(error){if(op===generation&&error.name!=='AbortError')status(error.message||String(error),true);}finally{if(op===generation)sync();}
  }
  $('finderDrop').onclick=()=>{$('finderDrop').focus();status('现在可按 ⌘V / Ctrl+V 粘贴商品图，或选择图片。');};
  $('finderDrop').addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)){event.preventDefault();$('finderInput').click();}});
  dialog.addEventListener('paste',event=>{if(!dialog.open||selecting)return;const data=event.clipboardData,file=Array.from(data?.items||[]).filter(i=>i.kind==='file').map(i=>i.getAsFile()).find(supported)||Array.from(data?.files||[]).find(supported);if(file){event.preventDefault();event.stopPropagation();loadFile(file);}});
  dialog.addEventListener('dragover',event=>{event.preventDefault();});dialog.addEventListener('drop',event=>{event.preventDefault();event.stopPropagation();const file=Array.from(event.dataTransfer?.files||[]).find(supported);if(file)loadFile(file);});
  $('finderChoose').onclick=()=>$('finderInput').click();$('finderInput').onchange=event=>{const file=event.target.files[0];event.target.value='';if(file)loadFile(file);};
  $('finderResetCrop').onclick=()=>{if(!state?.image||selecting)return;invalidate();gesture=null;state.crop=normalizeProductCrop(null,state.image.naturalWidth,state.image.naturalHeight);clearResults();draw();updateCropHint();status('已恢复整图，请重新查找。');sync();};
  $('finderZoom').onclick=()=>{const enlarged=$('finderImageWrap').classList.toggle('finder-zoomed');$('finderZoom').textContent=enlarged?'适合窗口':'放大框选';};
  $('finderSearch').onclick=search;$('finderClose').onclick=()=>{if(!selecting)dialog.close();};
  dialog.addEventListener('cancel',event=>{if(selecting)event.preventDefault();});dialog.addEventListener('close',()=>{invalidate();gesture=null;sync();});
  return{open(){if(getState().busy)return onError(new Error('正在处理当前项目，请稍候再查找产品。'));invalidate();const references=catalogueReferences(getProducts());
      const currentKeys=new Set(references.map(ref=>ref.sourceKey));for(const key of prepared.keys())if(!currentKeys.has(key))prepared.delete(key);
      state={projectId:getState().projectId,image:null,crop:null};gesture=null;$('finderInput').value='';$('finderImageWrap').hidden=true;$('finderHelper').hidden=true;clearResults('放入商品图后，点击“查找产品”。');status('照片在本机比较，首次查找会准备产品图库。');
      $('finderLibrary').textContent=`当前图库 ${new Set(references.map(ref=>ref.productId)).size} 款产品 · ${references.length} 张参考图`;
      if(!dialog.open)dialog.showModal();sync();$('finderDrop').focus();
    },close(){if(!selecting)dialog.close();}};
}
