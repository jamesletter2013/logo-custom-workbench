import {prepareTemporaryProductPixels} from './temporary-product-core.js?v=979039768c6f';

/** A browser-local, disposable photo editor for one temporary product view. */
export function createTemporaryProductEditor({loadImage,onUse,onError}) {
  const dialog=document.createElement('dialog');dialog.id='temporaryProductDialog';dialog.className='logo-editor-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>临时产品底图</h2><p>先框选一个商品和一个视角，排除广告、尺寸文字和其他商品；保存到本机后即可加标。</p></div><button id="temporaryProductCancel" class="btn btn-quiet" type="button">取消</button></div>
    <div class="cutout-view-controls"><label>上传商品图<input id="temporaryProductFile" type="file" accept="image/png,image/jpeg,image/webp"></label><label>临时名称<input id="temporaryProductName" maxlength="60" placeholder="例如：临时木托盘"></label><label>去底容差 <output id="temporaryProductToleranceValue">42</output><input id="temporaryProductTolerance" type="range" min="0" max="180" value="42"></label></div>
    <p class="muted">也可以在此窗口直接粘贴 PNG / JPG / WebP 图片。最大 25 MB，长边超过 2400 像素时等比缩小，保留透明度。</p>
    <div class="cutout-toolbar" role="group" aria-label="临时产品修正工具"><button id="temporaryProductCrop" class="btn btn-secondary" type="button">框选商品</button><button id="temporaryProductErase" class="btn btn-secondary" type="button">框选擦除</button><button id="temporaryProductRestore" class="btn btn-secondary" type="button">框选恢复</button><button id="temporaryProductAuto" class="btn btn-secondary" type="button">尝试自动去背景</button><button id="temporaryProductOriginal" class="btn btn-secondary" type="button">使用框选原图</button><button id="temporaryProductUndo" class="btn btn-quiet" type="button">撤销</button></div>
    <div class="cutout-images"><section><h3>原图 · 拖动框选或修正</h3><div class="cutout-scroll"><canvas id="temporaryProductSource" width="640" height="420" aria-label="框选单个商品，或框选擦除和恢复"></canvas></div></section><section><h3>当前底图预览</h3><div class="cutout-scroll cutout-checker"><canvas id="temporaryProductPreview" width="640" height="420" aria-label="临时商品底图，棋盘格表示透明"></canvas></div></section></div>
    <p id="temporaryProductStatus" class="muted" role="status">上传或粘贴一张商品图开始。</p><p class="muted">自动去背景只是按边缘底色和连通区域尝试分离，不会识别商品语义，也不会自动清除原有印字。复杂厨房、广告图或多件商品请先框选并核对；去底不理想时，点击「使用框选原图」继续，不必等待完整抠图。</p>
    <div class="dialog-actions"><button id="temporaryProductUse" class="btn btn-primary" type="button" disabled>直接加标</button></div>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),source=$('temporaryProductSource'),preview=$('temporaryProductPreview');
  const output=document.createElement('canvas');
  const clone=value=>structuredClone(value),clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  const tools=[['temporaryProductCrop','crop'],['temporaryProductErase','erase'],['temporaryProductRestore','restore']];
  let pixels=null,original=null,state=null,result=null,tool='crop',gesture=null,history=[],generation=0,loading=false,applying=false,frame=0,rangeBefore=null;
  const error=reason=>onError(reason instanceof Error?reason:new Error(String(reason)));
  function sync(){
    const busy=loading||applying,ready=!!pixels;
    for(const el of dialog.querySelectorAll('button,input'))el.disabled=busy;
    for(const id of ['temporaryProductCrop','temporaryProductErase','temporaryProductRestore','temporaryProductAuto','temporaryProductOriginal','temporaryProductTolerance'])$(id).disabled=busy||!ready;
    $('temporaryProductUndo').disabled=busy||!history.length;
    $('temporaryProductUse').disabled=busy||!result||!result.stats.foregroundPixels;
    for(const[id,value]of tools)$(id).setAttribute('aria-pressed',String(tool===value));
    $('temporaryProductAuto').setAttribute('aria-pressed',String(!!state?.removeBackground));
    if(state){$('temporaryProductName').value=state.name;$('temporaryProductTolerance').value=state.tolerance;$('temporaryProductToleranceValue').textContent=state.tolerance;}
  }
  function remember(before){if(JSON.stringify(before)===JSON.stringify(state))return;history.push(before);if(history.length>20)history.shift();}
  function draw(){
    if(!pixels||!original)return;source.width=pixels.width;source.height=pixels.height;const ctx=source.getContext('2d');ctx.drawImage(original,0,0);
    const crop=state.crop;ctx.fillStyle='#14213d66';ctx.fillRect(0,0,source.width,crop.y);ctx.fillRect(0,crop.y+crop.height,source.width,source.height-crop.y-crop.height);ctx.fillRect(0,crop.y,crop.x,crop.height);ctx.fillRect(crop.x+crop.width,crop.y,source.width-crop.x-crop.width,crop.height);
    ctx.strokeStyle='#b94b15';ctx.lineWidth=Math.max(1,pixels.width/600);ctx.strokeRect(crop.x,crop.y,crop.width,crop.height);
    if(gesture){const r=rectangle(gesture.start,gesture.end);ctx.strokeStyle=tool==='erase'?'#bc3048':tool==='restore'?'#18715b':'#b94b15';ctx.strokeRect(r.x,r.y,r.width,r.height);}
  }
  function refresh(){
    if(!pixels||!state){sync();return;}
    try{
      result=prepareTemporaryProductPixels(pixels,state);
      if(!result.width||!result.height)throw new Error('请框选原图内有效的商品范围。');
      output.width=result.width;output.height=result.height;output.getContext('2d').putImageData(new ImageData(result.data,result.width,result.height),0,0);
      preview.width=result.width;preview.height=result.height;preview.getContext('2d').drawImage(output,0,0);
      const status=state.removeBackground?'已尝试按边缘底色去背景':'使用框选原图';
      $('temporaryProductStatus').textContent=`${status} · ${result.width} × ${result.height} px · ${state.edits.length} 处手工修正。${result.stats.warning||'请核对商品、原有印字及透明边缘后直接加标。'}`;
    }catch(reason){result=null;preview.width=1;preview.height=1;$('temporaryProductStatus').textContent=reason.message;}
    sync();draw();
  }
  function flush(){if(frame)cancelAnimationFrame(frame);frame=0;refresh();}
  function point(event){const box=source.getBoundingClientRect();return{x:clamp((event.clientX-box.left)/box.width*source.width,0,source.width),y:clamp((event.clientY-box.top)/box.height*source.height,0,source.height)};}
  function rectangle(a,b){const x=Math.floor(Math.min(a.x,b.x)),y=Math.floor(Math.min(a.y,b.y));return{x,y,width:Math.max(1,Math.ceil(Math.max(a.x,b.x))-x),height:Math.max(1,Math.ceil(Math.max(a.y,b.y))-y)};}
  function end(event,cancel=false){
    if(!gesture)return;const current=gesture;gesture=null;
    if(!cancel&&event){const end=point(event);if(Math.hypot(end.x-current.start.x,end.y-current.start.y)>=2){const rect=rectangle(current.start,end),before=clone(state);if(tool==='crop')state.crop=rect;else state.edits.push({mode:tool,rect});remember(before);}}
    refresh();
  }
  for(const[id,value]of tools)$(id).onclick=()=>{if(loading||applying||!pixels)return;gesture=null;tool=value;source.style.cursor='crosshair';sync();draw();};
  source.addEventListener('pointerdown',event=>{if(!pixels||loading||applying||gesture||event.button!==0)return;event.preventDefault();source.setPointerCapture(event.pointerId);const start=point(event);gesture={start,end:start};draw();});
  source.addEventListener('pointermove',event=>{if(!gesture)return;gesture.end=point(event);draw();});
  source.addEventListener('pointerup',event=>end(event));source.addEventListener('pointercancel',event=>end(event,true));source.addEventListener('lostpointercapture',event=>end(event,true));
  $('temporaryProductAuto').onclick=()=>{if(!state||loading||applying)return;const before=clone(state);state.removeBackground=true;remember(before);refresh();};
  $('temporaryProductOriginal').onclick=()=>{if(!state||loading||applying)return;const before=clone(state);state.removeBackground=false;state.edits=[];remember(before);refresh();};
  $('temporaryProductUndo').onclick=()=>{if(loading||applying||!history.length)return;state=history.pop();refresh();};
  $('temporaryProductTolerance').addEventListener('input',()=>{if(!state||loading||applying)return;if(!rangeBefore)rangeBefore=clone(state);state.tolerance=clamp(Number($('temporaryProductTolerance').value)||0,0,180);$('temporaryProductToleranceValue').textContent=state.tolerance;if(!frame)frame=requestAnimationFrame(()=>{frame=0;refresh();});});
  $('temporaryProductTolerance').addEventListener('change',()=>{if(rangeBefore){remember(rangeBefore);rangeBefore=null;}flush();});
  $('temporaryProductName').addEventListener('input',()=>{if(state&&!loading&&!applying)state.name=$('temporaryProductName').value.slice(0,60);});
  async function receive(file){
    if(!file||applying)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('请上传 PNG、JPG 或 WebP 商品图。');
    if(file.size>25*1024*1024)throw new Error('商品图不能超过 25 MB。');
    const request=++generation;loading=true;sync();const url=URL.createObjectURL(file);
    try{
      const image=await loadImage(url);if(request!==generation)return;
      const width=Number(image.naturalWidth),height=Number(image.naturalHeight);if(!(width>0&&height>0))throw new Error('商品图片尺寸无效，请重新上传。');
      const scale=Math.min(1,2400/Math.max(width,height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      const next=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height);
      pixels=next;original=canvas;state={crop:{x:0,y:0,width:next.width,height:next.height},removeBackground:false,tolerance:42,edits:[],name:String(file.name||'临时商品').replace(/\.[^.]+$/,'').slice(0,60)};history=[];gesture=null;rangeBefore=null;tool='crop';refresh();
    }finally{URL.revokeObjectURL(url);if(request===generation){loading=false;sync();}}
  }
  $('temporaryProductFile').onchange=event=>receive(event.target.files?.[0]).catch(error);
  dialog.addEventListener('paste',event=>{
    if(!dialog.open||applying||event.defaultPrevented)return;
    if(event.target?.matches?.('input:not([type="file"]),textarea,[contenteditable="true"]'))return;
    const clipboard=event.clipboardData,items=Array.from(clipboard?.items||[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/'));
    const file=items.map(item=>item.getAsFile()).find(Boolean)||Array.from(clipboard?.files||[]).find(item=>item.type?.startsWith('image/'));
    if(!file)return;event.preventDefault();receive(file).catch(error);
  });
  $('temporaryProductUse').onclick=async()=>{
    if(loading||applying||!pixels)return;gesture=null;flush();if(!result?.stats.foregroundPixels)return;
    const request=generation,payload={imageDataUrl:output.toDataURL('image/png'),name:state.name.trim()||'临时商品'};applying=true;sync();
    try{await onUse(payload);if(request===generation)dialog.close();}catch(reason){error(reason);}finally{applying=false;sync();}
  };
  $('temporaryProductCancel').onclick=()=>{if(!applying)dialog.close();};dialog.addEventListener('cancel',event=>{if(applying)event.preventDefault();});
  dialog.addEventListener('close',()=>{generation++;loading=false;gesture=null;if(frame)cancelAnimationFrame(frame);frame=0;pixels=null;original=null;state=null;result=null;history=[];rangeBefore=null;for(const canvas of [source,preview,output]){canvas.width=1;canvas.height=1;}sync();});
  return {async open({file}={}){if(applying)return;generation++;loading=false;pixels=null;original=null;state=null;result=null;history=[];gesture=null;rangeBefore=null;$('temporaryProductFile').value='';$('temporaryProductName').value='';$('temporaryProductStatus').textContent='上传或粘贴一张商品图开始。';source.width=640;source.height=420;preview.width=640;preview.height=420;sync();if(!dialog.open)dialog.showModal();if(file)await receive(file);},close(){if(!applying){generation++;if(dialog.open)dialog.close();}}};
}
