import {extractLogoPixels} from './cutout-core.js';

export function createLogoEditor({loadImage,onApply,onError}){
  const dialog=document.createElement('dialog');dialog.id='logoEditorDialog';dialog.className='logo-editor-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>抠出客户 LOGO</h2><p>框选需要的图标和文字，去掉底色；用擦除框去掉电话、小字和杂物。</p></div><button id="cutoutCancel" class="btn btn-quiet" type="button">取消</button></div>
    <div class="cutout-toolbar" role="group" aria-label="抠图工具"><button id="cutoutCropTool" class="btn btn-secondary" type="button">框选保留范围</button><button id="cutoutEraseTool" class="btn btn-secondary" type="button">框选擦除杂物</button><button id="cutoutPickTool" class="btn btn-secondary" type="button">取色</button><button id="cutoutUndo" class="btn btn-quiet" type="button">撤销擦除</button><button id="cutoutReset" class="btn btn-quiet" type="button">恢复全图</button></div>
    <div class="cutout-images"><section><h3>原图 · 在这里框选</h3><canvas id="cutoutSource" width="800" height="400" aria-label="框选保留范围或擦除杂物"></canvas></section><section><h3>抠图预览 · 棋盘格表示透明</h3><div class="cutout-checker"><canvas id="cutoutPreview" width="800" height="400" aria-label="透明背景LOGO预览"></canvas></div></section></div>
    <div class="cutout-controls"><label>去底方式<select id="cutoutMode"><option value="auto">自动识别深浅</option><option value="light">保留浅色字（红底白字等）</option><option value="dark">保留深色字（白底黑字等）</option><option value="color">保留取样颜色</option><option value="background">去掉取样底色</option></select></label><label>深浅阈值 <output id="cutoutThresholdValue">180</output><input id="cutoutThreshold" type="range" min="1" max="254" value="180"></label><label>取色容差 <output id="cutoutToleranceValue">80</output><input id="cutoutTolerance" type="range" min="1" max="440" value="80"></label><label>取样颜色<input id="cutoutColor" type="color" value="#ffffff"></label></div>
    <details class="cutout-coordinate-fields"><summary>精确调整保留范围（原图像素）</summary><div class="cutout-coordinates"><label>左 X<input id="cutoutX" type="number" min="0" step="1"></label><label>上 Y<input id="cutoutY" type="number" min="0" step="1"></label><label>宽<input id="cutoutWidth" type="number" min="1" step="1"></label><label>高<input id="cutoutHeight" type="number" min="1" step="1"></label></div></details>
    <p id="cutoutStatus" class="muted" role="status"></p><p class="muted">仅保留你选中的字形，不会自动补字。模糊门头需要核对笔画；应用后可在产品上自由移动、缩放和旋转。</p><div class="dialog-actions"><button id="cutoutApply" class="btn btn-primary" type="button">应用抠图并放到产品</button></div>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),source=$('cutoutSource'),preview=$('cutoutPreview');
  let state=null,pixels=null,image=null,result=null,tool='crop',gesture=null,openGeneration=0;
  const maskCanvas=document.createElement('canvas');
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  const rectangle=(a,b)=>{const x=Math.floor(Math.min(a.x,b.x)),y=Math.floor(Math.min(a.y,b.y));return {x,y,width:Math.max(1,Math.ceil(Math.max(a.x,b.x))-x),height:Math.max(1,Math.ceil(Math.max(a.y,b.y))-y)};};
  function selectTool(value){tool=value;for(const [id,name] of [['cutoutCropTool','crop'],['cutoutEraseTool','erase'],['cutoutPickTool','pick']])$(id).setAttribute('aria-pressed',String(name===tool));source.style.cursor=tool==='pick'?'crosshair':tool==='erase'?'cell':'crosshair';}
  function sync(){
    const s=state.settings;for(const [id,key]of [['cutoutX','x'],['cutoutY','y'],['cutoutWidth','width'],['cutoutHeight','height']])$(id).value=s.crop[key];
    $('cutoutMode').value=s.mode;$('cutoutThreshold').value=s.threshold;$('cutoutTolerance').value=s.tolerance;
    $('cutoutThresholdValue').textContent=s.threshold;$('cutoutToleranceValue').textContent=s.tolerance;
    $('cutoutColor').value='#'+s.color.map(v=>v.toString(16).padStart(2,'0')).join('');$('cutoutUndo').disabled=!s.eraseRects.length;
  }
  function draw(){
    if(!state||!pixels)return;
    const ctx=source.getContext('2d');source.width=pixels.width;source.height=pixels.height;ctx.drawImage(image,0,0);
    const c=state.settings.crop,line=Math.max(1,pixels.width/650);ctx.fillStyle='#14213d66';ctx.fillRect(0,0,source.width,c.y);ctx.fillRect(0,c.y+c.height,source.width,source.height-c.y-c.height);ctx.fillRect(0,c.y,c.x,c.height);ctx.fillRect(c.x+c.width,c.y,source.width-c.x-c.width,c.height);
    ctx.strokeStyle='#b94b15';ctx.lineWidth=line*2;ctx.strokeRect(c.x,c.y,c.width,c.height);
    for(const e of state.settings.eraseRects){ctx.fillStyle='#e85d6255';ctx.fillRect(e.x,e.y,e.width,e.height);ctx.strokeStyle='#d73d4e';ctx.lineWidth=line;ctx.strokeRect(e.x,e.y,e.width,e.height);}
    if(gesture){const r=rectangle(gesture.start,gesture.end);ctx.strokeStyle=tool==='erase'?'#d73d4e':'#b94b15';ctx.lineWidth=line*2;ctx.strokeRect(r.x,r.y,r.width,r.height);}
  }
  function refresh(){
    if(!state||!pixels)return;sync();draw();
    try{result=extractLogoPixels(pixels,state.settings);if(!result.width||!result.height)throw new Error('请在原图内选择有效的保留范围');
      maskCanvas.width=result.width;maskCanvas.height=result.height;maskCanvas.getContext('2d').putImageData(new ImageData(result.data,result.width,result.height),0,0);
      preview.width=result.width;preview.height=result.height;const ctx=preview.getContext('2d'),tile=Math.max(4,Math.round(result.width/55));
      for(let y=0;y<result.height;y+=tile)for(let x=0;x<result.width;x+=tile){ctx.fillStyle=(Math.floor(x/tile)+Math.floor(y/tile))%2?'#e2e7ed':'#ffffff';ctx.fillRect(x,y,tile,tile);}ctx.drawImage(maskCanvas,0,0);
      $('cutoutApply').disabled=!result.foregroundCount;$('cutoutStatus').textContent=result.foregroundCount?`已去底色 · ${result.width} × ${result.height} 像素 · 擦除 ${state.settings.eraseRects.length} 处。请核对右侧字形。`:'没有提取到字形，请更换去底方式、调整阈值或保留范围。';
    }catch(error){result=null;$('cutoutApply').disabled=true;$('cutoutStatus').textContent=error.message;}
  }
  function point(e){const r=source.getBoundingClientRect();return {x:clamp((e.clientX-r.left)/r.width*source.width,0,source.width),y:clamp((e.clientY-r.top)/r.height*source.height,0,source.height)};}
  source.addEventListener('pointerdown',e=>{
    if(!state||!pixels)return;const p=point(e);e.preventDefault();source.setPointerCapture(e.pointerId);
    if(tool==='pick'){const at=(Math.min(pixels.height-1,Math.floor(p.y))*pixels.width+Math.min(pixels.width-1,Math.floor(p.x)))*4;state.settings.color=Array.from(pixels.data.slice(at,at+3));if(!['color','background'].includes(state.settings.mode))state.settings.mode='color';selectTool('crop');refresh();return;}
    gesture={start:p,end:p};draw();
  });
  source.addEventListener('pointermove',e=>{if(gesture){gesture.end=point(e);draw();}});
  source.addEventListener('pointerup',e=>{if(!gesture)return;gesture.end=point(e);const r=rectangle(gesture.start,gesture.end),distance=Math.hypot(gesture.end.x-gesture.start.x,gesture.end.y-gesture.start.y);gesture=null;if(distance<2){draw();return;}if(tool==='erase')state.settings.eraseRects.push(r);else state.settings.crop=r;refresh();});
  source.addEventListener('pointercancel',()=>{gesture=null;draw();});
  for(const [id,value]of [['cutoutCropTool','crop'],['cutoutEraseTool','erase'],['cutoutPickTool','pick']])$(id).onclick=()=>selectTool(value);
  $('cutoutCancel').onclick=()=>dialog.close();dialog.addEventListener('close',()=>{openGeneration++;gesture=null;});
  $('cutoutUndo').onclick=()=>{state.settings.eraseRects.pop();refresh();};$('cutoutReset').onclick=()=>{state.settings.crop={x:0,y:0,width:pixels.width,height:pixels.height};state.settings.eraseRects=[];refresh();};
  $('cutoutMode').onchange=()=>{state.settings.mode=$('cutoutMode').value;refresh();};
  for(const [id,key]of [['cutoutThreshold','threshold'],['cutoutTolerance','tolerance']])$(id).oninput=()=>{state.settings[key]=Number($(id).value);refresh();};
  $('cutoutColor').oninput=()=>{state.settings.color=$('cutoutColor').value.match(/[a-f0-9]{2}/gi).map(v=>parseInt(v,16));refresh();};
  for(const id of ['cutoutX','cutoutY','cutoutWidth','cutoutHeight'])$(id).onchange=()=>{const x=clamp(Math.round(Number($('cutoutX').value)||0),0,pixels.width-1),y=clamp(Math.round(Number($('cutoutY').value)||0),0,pixels.height-1);state.settings.crop={x,y,width:clamp(Math.round(Number($('cutoutWidth').value)||1),1,pixels.width-x),height:clamp(Math.round(Number($('cutoutHeight').value)||1),1,pixels.height-y)};refresh();};
  $('cutoutApply').onclick=async()=>{
    if(!result?.foregroundCount||!state)return;const current=state,generation=openGeneration;const payload={source:current.source,settings:structuredClone(current.settings),token:current.token,dataUrl:maskCanvas.toDataURL('image/png')};$('cutoutApply').disabled=true;
    try{await onApply(payload);if(generation===openGeneration&&current===state)dialog.close();}catch(error){onError(error);}finally{if(dialog.open&&generation===openGeneration&&current===state)refresh();}
  };
  return {async open({source:src,settings=null,token}){
    const generation=++openGeneration,im=await loadImage(src);if(generation!==openGeneration)return;
    image=im;const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;c.getContext('2d').drawImage(im,0,0);pixels=c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,c.width,c.height);
    const defaults={mode:'auto',threshold:180,tolerance:80,color:[255,255,255],crop:{x:0,y:0,width:c.width,height:c.height},eraseRects:[]};state={source:src,token,settings:{...defaults,...structuredClone(settings||{})}};selectTool('crop');refresh();if(!dialog.open)dialog.showModal();
  },close(){openGeneration++;if(dialog.open)dialog.close();}};
}
