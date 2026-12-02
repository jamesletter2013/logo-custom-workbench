import {extractLogoPixels,suggestLogoColor,suggestLogoToneThreshold,suggestLogoAutoSettings,colorizeLogoMask} from './cutout-core.js?v=a28b97bc6400';
import {renderCutoutPreview} from './cutout-preview.js';

export function createLogoEditor({loadImage,onApply,onError,renderPreview=renderCutoutPreview}){
  const dialog=document.createElement('dialog');dialog.id='logoEditorDialog';dialog.className='logo-editor-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>抠图与字形精修</h2><p>先框选 LOGO。单色标可提取字形或同色系轮廓；彩标点「彩标去底」保留原色，再核对透明预览并应用。</p></div><button id="cutoutCancel" class="btn btn-quiet" type="button">取消</button></div>
    <div class="cutout-toolbar" role="group" aria-label="抠图工具"><button id="cutoutCropTool" class="btn btn-secondary" type="button">框选保留</button><button id="cutoutColorCutout" class="btn btn-secondary" type="button" title="透明 PNG 保留全部颜色；白底多色图先去白底">彩标去底</button><button id="cutoutTexture" class="btn btn-secondary" type="button" title="局部抑制木纹和缓变阴影，辅助初选暗色笔画">木纹 / 阴影辅助</button><button id="cutoutColorAuto" class="btn btn-secondary" type="button" title="按主色系保留图案的深色、浅色和渐变，排除白灰背景">提取彩色图案</button><button id="cutoutEraseTool" class="btn btn-secondary" type="button">框选擦除</button><button id="cutoutBrushErase" class="btn btn-secondary" type="button">画笔擦除</button><button id="cutoutBrushAdd" class="btn btn-secondary" type="button">补笔 / 描摹</button><button id="cutoutPickTool" class="btn btn-secondary" type="button">取色</button><button id="cutoutFlip" class="btn btn-secondary" type="button" title="图案和背景反了时，切换保留深色或浅色">切换深浅</button><button id="cutoutUndo" class="btn btn-quiet" type="button">撤销</button><button id="cutoutRedo" class="btn btn-quiet" type="button">重做</button></div>
    <div class="cutout-view-controls"><label>标记效果<select id="cutoutAppearanceMode"><option value="mono">单色标</option><option value="color">彩标（保留原色）</option></select></label><label>轮廓精修<select id="cutoutRefinement"><option value="fine">细节优先（推荐）</option><option value="smooth">柔和边缘</option><option value="none">原始像素</option></select></label><label>放大查看<select id="cutoutZoom"><option value="1">适合窗口</option><option value="2">2 倍</option><option value="4">4 倍</option><option value="8">8 倍</option></select></label><label>画笔直径 <output id="cutoutBrushValue">8 px</output><input id="cutoutBrushSize" type="range" min="1" max="100" step="1" value="8"></label><label>补笔颜色<input id="cutoutPaintColor" type="color" value="#000000"></label><label class="cutout-check-label"><input id="cutoutOverlay" type="checkbox" checked>原图叠加青色蒙版</label><label class="cutout-check-label"><input id="cutoutBlank" type="checkbox">从空白底稿描摹</label><button id="cutoutReset" class="btn btn-quiet" type="button">恢复原图设置</button></div>
    <div class="cutout-images"><section><h3>原图 · 青色表示保留笔画</h3><div class="cutout-scroll"><canvas id="cutoutSource" width="800" height="400" aria-label="原图：框选、取色或手工描摹"></canvas></div></section><section><h3>透明底预览 · 可直接擦除或补笔</h3><div class="cutout-scroll cutout-checker"><canvas id="cutoutPreview" width="800" height="400" aria-label="透明背景LOGO：可手工擦除和补笔"></canvas></div></section></div>
    <div class="cutout-controls"><label>去底方式<select id="cutoutMode"><option value="auto">自动识别深浅</option><option value="alpha">保留透明图案（含白色）</option><option value="light">保留浅色字（红底白字）</option><option value="dark">保留深色字（白底黑字）</option><option value="texture">木纹与阴影（暗字辅助）</option><option value="hue">保留同色系（含渐变）</option><option value="color">保留取样颜色</option><option value="background">去掉取样底色</option></select></label><label>深浅阈值 <output id="cutoutThresholdValue">180</output><input id="cutoutThreshold" type="range" min="0.5" max="254.5" step="0.5" value="180"></label><label>过滤半透明杂点 <output id="cutoutAlphaValue">128</output><input id="cutoutAlpha" type="range" min="1" max="255" value="128"></label><label>取色容差 <output id="cutoutToleranceValue">80</output><input id="cutoutTolerance" type="range" min="1" max="440" value="80"></label><label>取样颜色<input id="cutoutColor" type="color" value="#ffffff"></label></div>
    <div id="cutoutTextureControls" class="cutout-hue-controls" hidden><label>笔画对比分界 <output id="cutoutTextureContrastValue">70%</output><input id="cutoutTextureContrast" type="range" min="20" max="100" value="70"></label><p>这是局部背景抑制初选。调高分界会保留更多笔画和木纹，调低会收紧暗色笔画；反光亮面和立体笔画可能不完整，请核对字孔，擦除杂纹并补笔。</p></div>
    <div id="cutoutHueControls" class="cutout-hue-controls" hidden><label>色系范围 <output id="cutoutHueValue">65°</output><input id="cutoutHueTolerance" type="range" min="1" max="180" value="65"></label><label>排除接近白灰的颜色 <output id="cutoutSaturationValue">12%</output><input id="cutoutSaturation" type="range" min="1" max="80" value="12"></label><label>浅色纹路分界 <output id="cutoutMaxLuminanceValue">255</output><input id="cutoutMaxLuminance" type="range" min="0" max="255" value="255"></label><p>分界调低可留出浅色纹路，调高可保留更多高光，255 保留所有同色系亮部。可用「取色」更换目标颜色；先框选排除窗口按钮等同色杂物，再核对预览。</p></div>
    <details class="cutout-coordinate-fields"><summary>精确调整保留范围（原图像素）</summary><div class="cutout-coordinates"><label>左 X<input id="cutoutX" type="number" min="0" step="1"></label><label>上 Y<input id="cutoutY" type="number" min="0" step="1"></label><label>宽<input id="cutoutWidth" type="number" min="1" step="1"></label><label>高<input id="cutoutHeight" type="number" min="1" step="1"></label></div></details>
    <div class="cutout-refinement"><p id="cutoutRefinementHint" class="muted"></p></div>
    <p id="cutoutStatus" class="muted" role="status"></p><button id="cutoutAutoDetect" class="btn btn-secondary" type="button" hidden>重新自动识别</button><p id="cutoutQuality" class="cutout-quality" hidden></p><p id="cutoutAppearanceHint" class="muted"></p><p class="muted">棋盘格表示透明。彩标去底对透明 PNG 保留含白色的全部笔画，对白底多色图先去白底；请先框出图案，避免把整张照片贴上。复杂背景仍需取色、擦除和核对。</p><div class="dialog-actions"><button id="cutoutApply" class="btn btn-primary" type="button">应用抠图并放到产品</button></div>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),source=$('cutoutSource'),preview=$('cutoutPreview');
  const tools=[['cutoutCropTool','crop'],['cutoutEraseTool','erase'],['cutoutBrushErase','brushErase'],['cutoutBrushAdd','brushAdd'],['cutoutPickTool','pick']];
  const maskCanvas=document.createElement('canvas'),colorCanvas=document.createElement('canvas'),overlayCanvas=document.createElement('canvas');
  let state=null,pixels=null,image=null,result=null,traceablePixels=0,tool='crop',gesture=null,openGeneration=0,applying=false,frame=0,history=[],future=[],rangeBefore=null;
  const clone=s=>structuredClone(s),clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  const rectangle=(a,b)=>{const x=Math.floor(Math.min(a.x,b.x)),y=Math.floor(Math.min(a.y,b.y));return {x,y,width:Math.max(1,Math.ceil(Math.max(a.x,b.x))-x),height:Math.max(1,Math.ceil(Math.max(a.y,b.y))-y)};};
  const isBrush=()=>tool==='brushErase'||tool==='brushAdd';
  function remember(before){if(JSON.stringify(before)===JSON.stringify(state.settings))return;history.push(before);if(history.length>30)history.shift();future=[];}
  function change(fn){if(!state||applying)return;const before=clone(state.settings);fn();remember(before);refresh();}
  function selectTool(value){if(applying)return;tool=value;for(const[id,name]of tools)$(id).setAttribute('aria-pressed',String(name===tool));source.style.cursor='crosshair';preview.style.cursor=isBrush()?'crosshair':'default';}
  function sync(){
    const s=state.settings;for(const[id,key]of[['cutoutX','x'],['cutoutY','y'],['cutoutWidth','width'],['cutoutHeight','height']])$(id).value=s.crop[key];
    $('cutoutAlpha').value=s.alphaThreshold;$('cutoutAlphaValue').textContent=s.alphaThreshold;$('cutoutMode').value=s.mode;$('cutoutThreshold').value=s.threshold;$('cutoutTolerance').value=s.tolerance;$('cutoutThresholdValue').textContent=s.threshold;$('cutoutToleranceValue').textContent=s.tolerance;
    $('cutoutColor').value='#'+s.color.map(v=>v.toString(16).padStart(2,'0')).join('');$('cutoutBlank').checked=s.blankBase;
    $('cutoutAppearanceMode').value=s._appearanceMode;$('cutoutPaintColor').value='#'+s.paintColor.map(v=>v.toString(16).padStart(2,'0')).join('');
    $('cutoutRefinement').value=s.edgeRefinement;
    $('cutoutRefinementHint').textContent=s.edgeRefinement==='none'?'保留原有像素选区。可切换「细节优先」改善边缘，再放大核对。':s.edgeRefinement==='smooth'?'扩大边缘过渡，使边缘更柔和。请放大核对细线、小字和字孔。':'保留边缘过渡并精细描摹轮廓。缺失的笔画仍需原稿或手工补笔。';
    preview.className=s.edgeRefinement==='none'?'cutout-pixel-preview':'cutout-refined-preview';
    $('cutoutAppearanceHint').textContent=s._appearanceMode==='color'?'彩标预览保留原图 RGB，透明范围与描摹蒙版一致；补到透明处的笔画使用补笔颜色。':'黑色表示将要描摹的字形，单色标使用效果颜色。';
    const hue=s.mode==='hue';$('cutoutHueControls').hidden=!hue;$('cutoutHueTolerance').value=s.hueTolerance;$('cutoutHueValue').textContent=s.hueTolerance+'°';$('cutoutSaturation').value=Math.round(s.saturationThreshold*100);$('cutoutSaturationValue').textContent=Math.round(s.saturationThreshold*100)+'%';$('cutoutMaxLuminance').value=s.maxLuminance;$('cutoutMaxLuminanceValue').textContent=s.maxLuminance;
    const texture=s.mode==='texture';$('cutoutTextureControls').hidden=!texture;$('cutoutTextureContrast').value=Math.round(s.textureContrast*100);$('cutoutTextureContrastValue').textContent=Math.round(s.textureContrast*100)+'%';
    for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=applying;
    $('cutoutUndo').disabled=applying||!history.length;$('cutoutRedo').disabled=applying||!future.length;
    for(const id of ['cutoutMode','cutoutThreshold','cutoutAlpha','cutoutTolerance','cutoutColor'])$(id).disabled=applying||s.blankBase;
    $('cutoutApply').disabled=applying||!traceablePixels;
    const coverage=result?.width&&result?.height?traceablePixels/(result.width*result.height):0;
    $('cutoutAutoDetect').hidden=coverage>=.01;$('cutoutAutoDetect').disabled=applying||s.blankBase;
    $('cutoutFlip').disabled=applying||s.blankBase||!['light','dark'].includes(result?.mode);
    $('cutoutColorAuto').disabled=applying||s.blankBase;
    $('cutoutTexture').disabled=applying||s.blankBase;$('cutoutTextureContrast').disabled=applying||s.blankBase||!texture;
    $('cutoutColorCutout').disabled=applying||s.blankBase;
    for(const id of ['cutoutHueTolerance','cutoutSaturation','cutoutMaxLuminance'])$(id).disabled=applying||s.blankBase||!hue;
    if(hue||texture||s.mode==='alpha'){$('cutoutThreshold').disabled=true;$('cutoutTolerance').disabled=true;}
  }
  function zoom(center=false){if(result)renderPreview(preview,{mask:result,colorCanvas,maskCanvas,appearanceMode:state.settings._appearanceMode,edgeRefinement:state.settings.edgeRefinement,zoom:Number($('cutoutZoom').value)});for(const canvas of [source,preview]){canvas.style.width=`${Number($('cutoutZoom').value)*100}%`;if(center&&state){const wrap=canvas.parentElement,r=canvas.getBoundingClientRect(),c=state.settings.crop,cx=canvas===source?(c.x+c.width/2)/source.width:.5,cy=canvas===source?(c.y+c.height/2)/source.height:.5;wrap.scrollLeft=Math.max(0,cx*r.width-wrap.clientWidth/2);wrap.scrollTop=Math.max(0,cy*r.height-wrap.clientHeight/2);}}}
  function draw(){
    if(!state||!pixels)return;const ctx=source.getContext('2d');source.width=pixels.width;source.height=pixels.height;ctx.drawImage(image,0,0);
    const c=state.settings.crop,line=Math.max(.5,pixels.width/900);
    if(result&&$('cutoutOverlay').checked){overlayCanvas.width=maskCanvas.width;overlayCanvas.height=maskCanvas.height;const o=overlayCanvas.getContext('2d');o.drawImage(maskCanvas,0,0);o.globalCompositeOperation='source-in';o.fillStyle='#00bcd499';o.fillRect(0,0,overlayCanvas.width,overlayCanvas.height);ctx.drawImage(overlayCanvas,c.x,c.y);}
    ctx.fillStyle='#14213d66';ctx.fillRect(0,0,source.width,c.y);ctx.fillRect(0,c.y+c.height,source.width,source.height-c.y-c.height);ctx.fillRect(0,c.y,c.x,c.height);ctx.fillRect(c.x+c.width,c.y,source.width-c.x-c.width,c.height);
    ctx.strokeStyle='#b94b15';ctx.lineWidth=line*2;ctx.strokeRect(c.x,c.y,c.width,c.height);
    if(gesture&&!gesture.stroke){const r=rectangle(gesture.start,gesture.end);ctx.strokeStyle=tool==='erase'?'#d73d4e':'#b94b15';ctx.lineWidth=line*2;ctx.strokeRect(r.x,r.y,r.width,r.height);}
  }
  function refresh(){
    if(!state||!pixels)return;
    try{
      const s=state.settings;if(s.mode==='auto'&&(s.autoModeVersion!==2||!['dark','light'].includes(s.autoMode))){s.autoMode=extractLogoPixels(pixels,{...s,mode:'auto',threshold:127.5,manualStrokes:[],blankBase:false}).mode;s.autoModeVersion=2;}
      result=extractLogoPixels(pixels,{...s,mode:s.mode==='auto'?s.autoMode:s.mode});if(!result.width||!result.height)throw new Error('请在原图内选择有效的保留范围');
      traceablePixels=0;for(let at=3;at<result.data.length;at+=4)if(result.data[at]>=128)traceablePixels++;
      maskCanvas.width=result.width;maskCanvas.height=result.height;maskCanvas.getContext('2d').putImageData(new ImageData(result.data,result.width,result.height),0,0);
      const colored=colorizeLogoMask(pixels,result,{crop:s.crop,paintColor:s.paintColor,blankBase:s.blankBase});colorCanvas.width=colored.width;colorCanvas.height=colored.height;colorCanvas.getContext('2d').putImageData(new ImageData(colored.data,colored.width,colored.height),0,0);
      zoom();
      const manual=s.manualStrokes.length,mode=s.blankBase?'空白底稿':result.mode==='texture'?'木纹 / 阴影初选':result.mode==='alpha'?'保留透明图案':result.mode==='light'?'保留浅色':result.mode==='dark'?'保留深色':result.mode==='hue'?'保留同色系渐变':'按取样颜色';
      const empty=s.blankBase?'当前为空白底稿，请用「补笔 / 描摹」画出需要的字形。':s.mode==='texture'?'当前没有匹配的暗色笔画。可点「重新自动识别」按当前范围重新识别，或用「补笔 / 描摹」修正；亮色反光笔画可能需要手工保留。':'当前没有识别到笔画，浅色图案可能被阈值过滤。点「重新自动识别」会按当前范围识别，并保留裁切、擦除和补笔。';
      $('cutoutStatus').textContent=traceablePixels?`${mode} · ${result.width} × ${result.height} px · 手工 ${manual} 笔 · 框选擦除 ${s.eraseRects.length} 处`:result.foregroundCount?'当前只有很淡的边缘，没有可描摹的笔画。可点「重新自动识别」识别浅色图案；若原稿很透明，请降低半透明过滤值。':empty;
      const dense=result.foregroundCount/(result.width*result.height)>.58;$('cutoutQuality').hidden=!dense;$('cutoutQuality').textContent=dense?(s.mode==='texture'?'当前初选保留区域较多；请调节对比分界、缩小框选范围或用画笔擦除，核对反光和字孔。':'当前保留区域较多，可能包含整块底色。若图案被挖空、背景变黑，请点「切换深浅」；外框或杂物可用「框选保留」排除。请对照原图核对笔画。'):'';
    }catch(error){result=null;traceablePixels=0;preview.width=1;preview.height=1;$('cutoutStatus').textContent=error.message;$('cutoutQuality').hidden=true;}
    sync();draw();
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;refresh();});}
  function flush(){if(frame){cancelAnimationFrame(frame);frame=0;}refresh();}
  function point(e,canvas){const r=canvas.getBoundingClientRect(),p={x:clamp((e.clientX-r.left)/r.width*canvas.width,0,canvas.width),y:clamp((e.clientY-r.top)/r.height*canvas.height,0,canvas.height)};if(canvas===preview){const c=state.settings.crop;p.x=p.x/canvas.width*c.width+c.x;p.y=p.y/canvas.height*c.height+c.y;}return p;}
  function endGesture(e,cancel=false){
    if(!gesture)return;const g=gesture;if(e&&g.canvas!==e.currentTarget)return;
    if(cancel){state.settings=g.before;}else if(g.stroke){if(e){const p=point(e,g.canvas);g.stroke.points.push([p.x,p.y]);}remember(g.before);}else if(e){g.end=point(e,g.canvas);if(Math.hypot(g.end.x-g.start.x,g.end.y-g.start.y)>=2){const r=rectangle(g.start,g.end);if(tool==='erase'){state.settings.eraseRects.push(r);state.settings.manualStrokes.push({shape:'rect',mode:'erase',rect:r});}else{state.settings.crop=r;delete state.settings.autoMode;}remember(g.before);}}
    gesture=null;flush();
  }
  for(const canvas of [source,preview]){
    canvas.addEventListener('pointerdown',e=>{
      if(!state||!pixels||applying||e.button!==0||gesture||(canvas===preview&&!isBrush()))return;e.preventDefault();canvas.setPointerCapture(e.pointerId);const p=point(e,canvas),before=clone(state.settings);
      if(tool==='pick'){const at=(Math.min(pixels.height-1,Math.floor(p.y))*pixels.width+Math.min(pixels.width-1,Math.floor(p.x)))*4;state.settings.color=Array.from(pixels.data.slice(at,at+3));if(!['color','background','hue'].includes(state.settings.mode))state.settings.mode='color';remember(before);selectTool('crop');refresh();return;}
      gesture={canvas,start:p,end:p,before};if(isBrush()){const stroke={mode:tool==='brushAdd'?'add':'erase',radius:Number($('cutoutBrushSize').value)/2,points:[[p.x,p.y]]};state.settings.manualStrokes.push(stroke);gesture.stroke=stroke;schedule();}else draw();
    });
    canvas.addEventListener('pointermove',e=>{if(!gesture||gesture.canvas!==canvas)return;const p=point(e,canvas);gesture.end=p;if(gesture.stroke){const points=gesture.stroke.points,last=points.at(-1);if(points.length<9999&&Math.hypot(p.x-last[0],p.y-last[1])>=.3){points.push([p.x,p.y]);schedule();}}else draw();});
    canvas.addEventListener('pointerup',e=>endGesture(e));canvas.addEventListener('pointercancel',e=>endGesture(e,true));canvas.addEventListener('lostpointercapture',e=>endGesture(e,true));
  }
  for(const[id,value]of tools)$(id).onclick=()=>selectTool(value);
  $('cutoutCancel').onclick=()=>{if(!applying)dialog.close();};dialog.addEventListener('cancel',e=>{if(applying)e.preventDefault();});dialog.addEventListener('close',()=>{openGeneration++;if(frame)cancelAnimationFrame(frame);frame=0;gesture=null;});
  $('cutoutUndo').onclick=()=>{if(applying||!history.length)return;future.push(clone(state.settings));state.settings=history.pop();refresh();};$('cutoutRedo').onclick=()=>{if(applying||!future.length)return;history.push(clone(state.settings));state.settings=future.pop();refresh();};
  const defaults=(detect=true)=>{const settings={mode:'auto',threshold:180,alphaThreshold:128,edgeRefinement:'fine',tolerance:80,color:[255,255,255],paintColor:[0,0,0],hueTolerance:65,saturationThreshold:.12,maxLuminance:255,textureContrast:.70,crop:{x:0,y:0,width:pixels.width,height:pixels.height},eraseRects:[],manualStrokes:[],blankBase:false,_appearanceMode:state?.settings._appearanceMode||'mono'};return detect?{...settings,...suggestLogoAutoSettings(pixels,{crop:settings.crop,alphaThreshold:settings.alphaThreshold})}:settings;};
  function detectArtwork(){
    if(!state||applying||state.settings.blankBase)return;
    try{const s=state.settings,suggestion=suggestLogoAutoSettings(pixels,{crop:s.crop,alphaThreshold:s.alphaThreshold});
      change(()=>{s.mode='auto';s.threshold=suggestion.threshold;s.autoMode=suggestion.autoMode;s.autoModeVersion=suggestion.autoModeVersion;if(suggestion.toneEdgeWidth===undefined)delete s.toneEdgeWidth;else s.toneEdgeWidth=suggestion.toneEdgeWidth;});
    }catch(error){onError(error);}
  }
  $('cutoutAutoDetect').onclick=detectArtwork;
  function extractColorArtwork(){
    if(!state||applying||state.settings.blankBase)return;
    try{const s=state.settings,color=suggestLogoColor(pixels,{crop:s.crop,alphaThreshold:s.alphaThreshold}),maxLuminance=suggestLogoToneThreshold(pixels,{crop:s.crop,alphaThreshold:s.alphaThreshold,color,hueTolerance:s.hueTolerance,saturationThreshold:s.saturationThreshold});change(()=>{state.settings.mode='hue';state.settings.color=color;state.settings.maxLuminance=maxLuminance;});}
    catch(error){onError(error);}
  }
  $('cutoutColorAuto').onclick=extractColorArtwork;
  $('cutoutTexture').onclick=()=>{if($('cutoutTexture').disabled)return;change(()=>{state.settings.mode='texture';});};
  $('cutoutColorCutout').onclick=()=>{
    if(!state||applying||state.settings.blankBase)return;const c=state.settings.crop;let transparent=false;
    for(let y=c.y;y<c.y+c.height&&!transparent;y++)for(let x=c.x;x<c.x+c.width;x++)if(pixels.data[(y*pixels.width+x)*4+3]<255){transparent=true;break;}
    change(()=>{state.settings._appearanceMode='color';state.settings.mode=transparent?'alpha':'background';if(!transparent){state.settings.color=[255,255,255];state.settings.tolerance=40;}});
  };
  $('cutoutAppearanceMode').onchange=()=>change(()=>{state.settings._appearanceMode=$('cutoutAppearanceMode').value==='color'?'color':'mono';});
  $('cutoutRefinement').onchange=()=>change(()=>{state.settings.edgeRefinement=$('cutoutRefinement').value;});
  $('cutoutReset').onclick=()=>change(()=>{state.settings=defaults();});
  $('cutoutMode').onchange=()=>{if($('cutoutMode').value==='hue'){extractColorArtwork();sync();return;}change(()=>{state.settings.mode=$('cutoutMode').value;if(state.settings.mode==='auto'){delete state.settings.autoMode;delete state.settings.autoModeVersion;}});};
  $('cutoutFlip').onclick=()=>{if($('cutoutFlip').disabled)return;change(()=>{state.settings.mode=result.mode==='light'?'dark':'light';});};
  $('cutoutBlank').onchange=()=>change(()=>{state.settings.blankBase=$('cutoutBlank').checked;});
  for(const[id,key]of[['cutoutThreshold','threshold'],['cutoutAlpha','alphaThreshold'],['cutoutTolerance','tolerance'],['cutoutColor','color'],['cutoutPaintColor','paintColor'],['cutoutHueTolerance','hueTolerance'],['cutoutSaturation','saturationThreshold'],['cutoutMaxLuminance','maxLuminance'],['cutoutTextureContrast','textureContrast']]){
    $(id).addEventListener('input',()=>{if(applying)return;if(!rangeBefore)rangeBefore=clone(state.settings);state.settings[key]=['color','paintColor'].includes(key)?$(id).value.match(/[a-f0-9]{2}/gi).map(v=>parseInt(v,16)):Number($(id).value)/(['saturationThreshold','textureContrast'].includes(key)?100:1);refresh();});
    $(id).addEventListener('change',()=>{if(rangeBefore){remember(rangeBefore);rangeBefore=null;sync();}});
  }
  $('cutoutZoom').onchange=()=>zoom(true);$('cutoutOverlay').onchange=draw;$('cutoutBrushSize').oninput=()=>{$('cutoutBrushValue').textContent=`${$('cutoutBrushSize').value} px`;};
  for(const id of ['cutoutX','cutoutY','cutoutWidth','cutoutHeight'])$(id).onchange=()=>change(()=>{const x=clamp(Math.round(Number($('cutoutX').value)||0),0,pixels.width-1),y=clamp(Math.round(Number($('cutoutY').value)||0),0,pixels.height-1);state.settings.crop={x,y,width:clamp(Math.round(Number($('cutoutWidth').value)||1),1,pixels.width-x),height:clamp(Math.round(Number($('cutoutHeight').value)||1),1,pixels.height-y)};delete state.settings.autoMode;});
  $('cutoutApply').onclick=async()=>{
    if(applying||!state)return;if(gesture)endGesture(null,true);flush();if(!traceablePixels)return;
    const current=state,generation=openGeneration,settings=clone(current.settings),appearanceMode=settings._appearanceMode;delete settings._appearanceMode;delete settings.appearanceMode;
    const payload={source:current.source,settings,appearanceMode,token:current.token,dataUrl:maskCanvas.toDataURL('image/png'),colorDataUrl:colorCanvas.toDataURL('image/png')};applying=true;sync();
    try{await onApply(payload);if(generation===openGeneration&&current===state)dialog.close();}catch(error){onError(error);}finally{applying=false;if(dialog.open&&generation===openGeneration&&current===state)refresh();}
  };
  return {async open({source:src,settings=null,token,appearanceMode='mono'}){
    if(applying)return;const generation=++openGeneration,im=await loadImage(src);if(generation!==openGeneration)return;
    if(!['mono','color'].includes(appearanceMode))throw new Error('请选择单色标或彩标');
    image=im;const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;c.getContext('2d').drawImage(im,0,0);pixels=c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,c.width,c.height);
    state={source:src,token,settings:{...defaults(settings==null),...clone(settings||{}),alphaThreshold:settings?(settings.alphaThreshold??1):128,edgeRefinement:settings?(settings.edgeRefinement??'none'):'fine',_appearanceMode:appearanceMode}};delete state.settings.appearanceMode;const crop=state.settings.crop,left=clamp(Math.floor(crop.x),0,pixels.width),top=clamp(Math.floor(crop.y),0,pixels.height);state.settings.crop={x:left,y:top,width:Math.max(0,clamp(Math.ceil(crop.x+crop.width),0,pixels.width)-left),height:Math.max(0,clamp(Math.ceil(crop.y+crop.height),0,pixels.height)-top)};history=[];future=[];rangeBefore=null;gesture=null;$('cutoutZoom').value='1';$('cutoutBrushSize').value='8';$('cutoutBrushValue').textContent='8 px';selectTool('crop');refresh();if(!dialog.open)dialog.showModal();zoom();for(const wrap of dialog.querySelectorAll('.cutout-scroll')){wrap.scrollTop=0;wrap.scrollLeft=0;}
  },close(){if(applying)return;openGeneration++;if(dialog.open)dialog.close();}};
}
