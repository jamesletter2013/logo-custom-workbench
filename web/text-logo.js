import {cleanTextMask} from './text-mask.js?v=411cc1680eb2';
import {traceRaster} from './trace-core.js';
import {normalizeFontSelection,validateFontCatalog,validateCoverage,resolveFontFace,fontFaceLabel,filterFontFaces,fontLicenseInfo} from './font-catalog.js?v=3c7191806d20';

export const TEXT_LAYOUT_VERSION='text-raster/3';
const MAX_CHARACTERS=120,MAX_LINES=8;

export function validateTextRecipe(input={}){
  if(typeof input.content!=='string')throw new Error('请输入需要加标的文字');
  const content=input.content.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').normalize('NFC');
  if(!content.trim())throw new Error('请输入店名或需要加标的文字');
  if(Array.from(content).length>MAX_CHARACTERS)throw new Error('文字最多120个字符，请减少字数');
  if(content.split('\n').length>MAX_LINES)throw new Error('文字最多8行');
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content))throw new Error('文字含有不支持的控制字符');
  const selection=normalizeFontSelection(input),letterSpacingEm=input.letterSpacingEm??.03,lineHeightEm=input.lineHeightEm??1.35,align=input.align??'center',style=input.style??'solid',strokeEm=input.strokeEm??.035;
  if(!Number.isFinite(letterSpacingEm)||letterSpacingEm<-.1||letterSpacingEm>.8)throw new Error('字距应在-10%到80%之间');
  if(!Number.isFinite(lineHeightEm)||lineHeightEm<.8||lineHeightEm>3)throw new Error('行距应在0.8到3倍之间');
  if(!['left','center','right'].includes(align)||!['solid','outline'].includes(style))throw new Error('文字排版方式无效');
  if(!Number.isFinite(strokeEm)||strokeEm<.01||strokeEm>.15)throw new Error('描边粗细应在1%到15%之间');
  return {content,...selection,letterSpacingEm,lineHeightEm,align,style,strokeEm,layoutVersion:TEXT_LAYOUT_VERSION};
}

export function unsupportedCharacters(content,coverage){
  const contains=cp=>{let lo=0,hi=coverage.length-1;while(lo<=hi){const mid=(lo+hi)>>1,[start,end]=coverage[mid];if(cp<start)hi=mid-1;else if(cp>end)lo=mid+1;else return true;}return false;};
  return [...new Set(Array.from(content).filter(c=>c!=='\n'&&c!=='\t'&&!contains(c.codePointAt(0))))];
}

let manifestPromise;
const fontCache=new Map();
const coverageCache=new Map();
async function manifest(){
  if(!manifestPromise)manifestPromise=fetch(new URL('./assets/fonts/manifest.json',import.meta.url),{cache:'no-store'}).then(r=>{if(!r.ok)throw new Error('字库暂未加载，请稍后重试');return r.json();}).then(validateFontCatalog).catch(e=>{manifestPromise=null;throw e;});
  return manifestPromise;
}
async function coverage(font){
  if(font.coverage)return font.coverage;
  const key=font.sha256+':'+font.coverageUrl;
  if(!coverageCache.has(key))coverageCache.set(key,fetch(new URL(font.coverageUrl,import.meta.url)).then(r=>{if(!r.ok)throw new Error('字体字形资料暂未加载，请重试');return r.json();}).then(validateCoverage).catch(error=>{coverageCache.delete(key);throw error;}));
  return coverageCache.get(key);
}
async function loadFont(recipe){
  const catalog=await manifest(),font=resolveFontFace(catalog,recipe);
  const missing=unsupportedCharacters(recipe.content,await coverage(font));if(missing.length)throw new Error(`当前字体没有这些字：${missing.slice(0,12).join(' ')}。请换字体，或上传文字图案。`);
  const key=`${font.sha256}:${font.weight}:${font.style}`;
  if(!fontCache.has(key)){
    const family=`LogoText_${font.sha256.slice(0,20)}_${font.weight}_${font.style}`,url=new URL(font.url,import.meta.url);url.searchParams.set('v',font.sha256.slice(0,12));
    const promise=new FontFace(family,`url("${url.href}")`,{weight:String(font.weight),style:font.style}).load().then(face=>{document.fonts.add(face);return {family};}).catch(error=>{fontCache.delete(key);throw new Error('字体加载未完成，请检查网络后重新选择字体');});fontCache.set(key,promise);
  }
  return {...await fontCache.get(key),font,catalogVersion:catalog.version};
}
const graphemes=line=>typeof Intl.Segmenter==='function'?Array.from(new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(line),s=>s.segment):Array.from(line);

async function renderText(input){
  const recipe=validateTextRecipe(input),loaded=await loadFont(recipe),size=512;
  const measure=document.createElement('canvas').getContext('2d');measure.font=`${loaded.font.style} ${loaded.font.weight} ${size}px "${loaded.family}"`;measure.textBaseline='alphabetic';
  const lines=recipe.content.split('\n').map(line=>{let cursor=0;const glyphs=graphemes(line).map((char,i,array)=>{const metrics=measure.measureText(char),glyph={char,x:cursor,metrics};cursor+=metrics.width+(i<array.length-1?recipe.letterSpacingEm*size:0);return glyph;});return {glyphs,width:cursor};});
  const maxWidth=Math.max(...lines.map(l=>l.width));let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(let lineIndex=0;lineIndex<lines.length;lineIndex++){
    const line=lines[lineIndex],offset=recipe.align==='right'?maxWidth-line.width:recipe.align==='center'?(maxWidth-line.width)/2:0,baseline=size+lineIndex*recipe.lineHeightEm*size;
    for(const glyph of line.glyphs){glyph.x+=offset;glyph.y=baseline;const m=glyph.metrics;if(!glyph.char.trim())continue;minX=Math.min(minX,glyph.x-m.actualBoundingBoxLeft);maxX=Math.max(maxX,glyph.x+m.actualBoundingBoxRight);minY=Math.min(minY,baseline-m.actualBoundingBoxAscent);maxY=Math.max(maxY,baseline+m.actualBoundingBoxDescent);}
  }
  if(!Number.isFinite(minX)||maxX<=minX||maxY<=minY)throw new Error('没有生成有效字形，请检查输入文字');
  const padding=Math.ceil(recipe.style==='outline'?size*recipe.strokeEm/2+6:6),W=maxX-minX+padding*2,H=maxY-minY+padding*2,scale=Math.min(1,2400/W,2400/H);
  if(recipe.style==='outline'&&size*recipe.strokeEm*scale<1.5)throw new Error('描边太细，生成轮廓会丢失细节。请增粗描边、减少每行字数或分行。');
  const mask=document.createElement('canvas');mask.width=Math.max(1,Math.ceil(W*scale));mask.height=Math.max(1,Math.ceil(H*scale));const ctx=mask.getContext('2d');ctx.setTransform(scale,0,0,scale,0,0);ctx.font=measure.font;ctx.textBaseline='alphabetic';ctx.fillStyle='#000';ctx.strokeStyle='#000';ctx.lineWidth=size*recipe.strokeEm;ctx.lineJoin='round';
  for(const line of lines)for(const glyph of line.glyphs){const x=glyph.x-minX+padding,y=glyph.y-minY+padding;if(recipe.style==='outline')ctx.strokeText(glyph.char,x,y);else ctx.fillText(glyph.char,x,y);}
  const pixels=ctx.getImageData(0,0,mask.width,mask.height),clean=cleanTextMask(pixels);pixels.data.set(clean.data);ctx.putImageData(pixels,0,0);const filledHoles=clean.filledHoles;
  return {mask,filledHoles,glyphSource:{lines,size,scale,minX,minY,padding,font:measure.font},recipe:{...recipe,fontId:loaded.font.id,fontFamily:loaded.font.family||loaded.font.familyName||'',weight:loaded.font.weight,fontStyle:loaded.font.style,fontVersion:loaded.font.sha256,fontCatalogVersion:loaded.catalogVersion},dataUrl:mask.toDataURL('image/png')};
}

// Capture each original glyph only when arc layout is requested. The frozen
// lettering is checked first, so a missing/updated font never silently changes
// an imported customer's artwork. Saved glyph rings need no font to reopen.
export async function buildTextArcLayout(recipe,expectedDataUrl){
  const next=await renderText(recipe);
  if(recipe.fontVersion&&recipe.fontVersion!==next.recipe.fontVersion)throw new Error('原文字的字体版本已变化，请先点预览编辑文字、核对字样后再开启弧形。');
  if(expectedDataUrl){
    const image=await new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=()=>reject(new Error('原文字图片加载失败'));im.src=expectedDataUrl;});
    if(image.naturalWidth!==next.mask.width||image.naturalHeight!==next.mask.height)throw new Error('原文字的排版版本不同，请先编辑文字并核对后再开启弧形。');
    const check=document.createElement('canvas');check.width=next.mask.width;check.height=next.mask.height;const ctx=check.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
    const a=ctx.getImageData(0,0,check.width,check.height).data,b=next.mask.getContext('2d').getImageData(0,0,check.width,check.height).data;
    const ink=(p,i)=>Math.round((p[i]*.299+p[i+1]*.587+p[i+2]*.114)*p[i+3]/255+255-p[i+3])<200;
    for(let i=0;i<a.length;i+=4)if(ink(a,i)!==ink(b,i))throw new Error('原文字与当前字形不同，请先编辑文字并核对后再开启弧形。');
  }
  const {lines,size,scale,minX,minY,padding,font}=next.glyphSource,glyphs=[],stroke=next.recipe.style==='outline'?size*next.recipe.strokeEm/2:0;
  for(const line of lines)for(const glyph of line.glyphs){
    if(!glyph.char.trim())continue;const m=glyph.metrics,x=glyph.x-minX+padding,y=glyph.y-minY+padding;
    const left=Math.max(0,Math.floor((x-m.actualBoundingBoxLeft-stroke)*scale)-2),top=Math.max(0,Math.floor((y-m.actualBoundingBoxAscent-stroke)*scale)-2),right=Math.min(next.mask.width,Math.ceil((x+m.actualBoundingBoxRight+stroke)*scale)+2),bottom=Math.min(next.mask.height,Math.ceil((y+m.actualBoundingBoxDescent+stroke)*scale)+2);
    const c=document.createElement('canvas');c.width=Math.max(1,right-left);c.height=Math.max(1,bottom-top);const ctx=c.getContext('2d',{willReadFrequently:true});ctx.setTransform(scale,0,0,scale,-left,-top);ctx.font=font;ctx.textBaseline='alphabetic';ctx.fillStyle='#000';ctx.strokeStyle='#000';ctx.lineWidth=size*(recipe.strokeEm??.035);ctx.lineJoin='round';
    if(next.recipe.style==='outline')ctx.strokeText(glyph.char,x,y);else ctx.fillText(glyph.char,x,y);
    const pixels=ctx.getImageData(0,0,c.width,c.height),clean=cleanTextMask(pixels);pixels.data.set(clean.data);
    const traced=traceRaster(pixels,{threshold:200,invert:false,speckle:0,maxSize:2400});
    glyphs.push({anchorX:(glyph.x+m.width/2-minX+padding)*scale,rings:traced.rings.map(ring=>ring.map(([px,py])=>[px+left,py+top]))});
  }
  return {version:1,width:next.mask.width,height:next.mask.height,fontVersion:next.recipe.fontVersion,glyphs};
}

export function createTextLogoEditor({onApply,onError}){
  const dialog=document.createElement('dialog');dialog.id='textLogoDialog';dialog.className='text-logo-dialog';
  dialog.innerHTML=`<div class="dialog-head"><div><h2>直接打字加标</h2><p>输入店名或文字，生成可继续编辑的字样。实际宽高在工作台按毫米调整。</p></div><button id="textLogoCancel" class="btn btn-quiet" type="button">取消</button></div>
    <div class="text-logo-grid"><div class="text-logo-fields"><label>加标文字<textarea id="textLogoContent" rows="4" maxlength="240" placeholder="例如：聚宝盆柴火桩&#10;支持换行输入"></textarea></label><label>查找字体<input id="textLogoFontSearch" type="search" placeholder="输入字体名称或原文件名" autocomplete="off"></label><label>字体文件<select id="textLogoFont" aria-label="选择具体字体文件"></select></label><label>字体原字重<input id="textLogoWeight" type="text" readonly disabled aria-label="所选字体实际字重"></label><p id="textLogoFontInfo" class="muted"></p><label>字距（字宽 %）<input id="textLogoSpacing" type="number" min="-10" max="80" step="1" value="3"></label><label>行距（倍）<input id="textLogoLineHeight" type="number" min="0.8" max="3" step="0.05" value="1.35"></label><label>对齐<select id="textLogoAlign"><option value="left">左对齐</option><option value="center" selected>居中</option><option value="right">右对齐</option></select></label><label>文字样式<select id="textLogoStyle"><option value="solid">实心文字</option><option value="outline">空心描边</option></select></label><label>描边粗细（字宽 %）<input id="textLogoStroke" type="number" min="1" max="15" step="0.5" value="3.5"></label></div>
    <div class="text-logo-preview-wrap"><h3>字样预览</h3><canvas id="textLogoPreview" width="800" height="420" aria-label="生成文字字形预览"></canvas><p class="muted">字形生成后与图片LOGO一样自由移动、缩放和旋转；可随时回来修改文字。</p></div></div>
    <p id="textLogoStatus" class="muted" role="status">请输入需要加标的文字。</p><div class="dialog-actions"><div class="text-font-information"><a id="textFontLicense" class="text-font-license" target="_blank" rel="noopener" hidden>字体资料 / 许可</a><small id="textFontNotice" class="muted"></small></div><button id="textLogoApply" class="btn btn-primary" type="button" disabled>应用文字到产品</button></div>`;
  document.body.append(dialog);const $=id=>dialog.querySelector('#'+id),preview=$('textLogoPreview');let state=null,result=null,generation=0,timer=null,composing=false,applying=false,catalog=null;
  function selectedFace(){return catalog?.fonts.find(font=>font.id===state?.fontId)||null;}
  function updateFontInfo(){
    const font=selectedFace(),info=fontLicenseInfo(font);$('textLogoWeight').value=font?String(font.weight):'';$('textLogoWeight').disabled=true;
    $('textLogoFontInfo').textContent=font?[fontFaceLabel(font),font.style==='italic'?'斜体':font.style==='oblique'?'倾斜字形':'',font.sourceFile?`原文件：${font.sourceFile}`:'',font.notice||''].filter(Boolean).join(' · '):catalog?'原字体暂不可用。请选另一款字体后核对字样，当前产品效果保持不变。':'正在读取字体清单…';
    $('textFontLicense').hidden=!info.href;if(info.href)$('textFontLicense').href=info.href;else $('textFontLicense').removeAttribute('href');$('textFontLicense').textContent=info.label;$('textFontNotice').textContent=info.notice;
  }
  function renderFontOptions(){
    const select=$('textLogoFont'),chosen=state?.fontId||'',fonts=catalog?filterFontFaces(catalog.fonts,$('textLogoFontSearch').value,chosen):[],options=[];
    if(!catalog||!catalog.fonts.some(font=>font.id===chosen)){const option=document.createElement('option');option.value=chosen;option.textContent=catalog?`保存字体不可用：${chosen}`:'正在读取字体清单…';option.disabled=true;options.push(option);}
    for(const font of fonts){const option=document.createElement('option');option.value=font.id;option.textContent=fontFaceLabel(font);option.title=font.sourceFile||fontFaceLabel(font);options.push(option);}
    select.replaceChildren(...options);select.value=chosen;select.disabled=applying||!catalog;$('textLogoFontSearch').disabled=applying||!catalog;updateFontInfo();
  }
  function setApplying(value){
    applying=value;dialog.querySelectorAll('input,textarea,select,button').forEach(el=>el.disabled=value);
    if(!value){$('textLogoWeight').disabled=true;$('textLogoFont').disabled=!catalog;$('textLogoFontSearch').disabled=!catalog;$('textLogoStroke').disabled=$('textLogoStyle').value!=='outline';$('textLogoApply').disabled=!result;}
  }
  function values(){return {content:$('textLogoContent').value,fontId:state?.fontId,letterSpacingEm:Number($('textLogoSpacing').value)/100,lineHeightEm:Number($('textLogoLineHeight').value),align:$('textLogoAlign').value,style:$('textLogoStyle').value,strokeEm:Number($('textLogoStroke').value)/100};}
  function draw(mask){const ctx=preview.getContext('2d');ctx.clearRect(0,0,preview.width,preview.height);for(let y=0;y<preview.height;y+=20)for(let x=0;x<preview.width;x+=20){ctx.fillStyle=((x+y)/20)%2?'#edf0f2':'#fff';ctx.fillRect(x,y,20,20);}if(mask){const scale=Math.min((preview.width-64)/mask.width,(preview.height-64)/mask.height);ctx.drawImage(mask,(preview.width-mask.width*scale)/2,(preview.height-mask.height*scale)/2,mask.width*scale,mask.height*scale);}}
  async function refresh(){
    const gen=++generation;result=null;$('textLogoApply').disabled=true;$('textLogoStroke').disabled=$('textLogoStyle').value!=='outline';
    if(!catalog){draw();$('textLogoStatus').textContent='正在读取字体清单…';return;}
    if(!$('textLogoContent').value.trim()){draw();$('textLogoStatus').textContent='请输入店名或需要加标的文字。';return;}
    $('textLogoStatus').textContent='正在生成字形…首次使用此字体需加载字库，请稍候。';
    try{const next=await renderText(values());if(gen!==generation||!dialog.open)return;result=next;draw(next.mask);$('textLogoApply').disabled=false;const changedFont=state?.originalFontId===next.recipe.fontId&&state?.fontVersion&&state.fontVersion!==next.recipe.fontVersion;$('textLogoStatus').textContent=changedFont?'字体版本已更新，本次编辑将使用新版字形。请核对预览后再应用。':`已生成字样 · ${Array.from(next.recipe.content.replaceAll('\n','')).length} 个字符。应用后可在产品任意位置摆放。`;}
    catch(error){if(gen!==generation||!dialog.open)return;draw();$('textLogoStatus').textContent=error.message;}
  }
  function schedule(){if(applying)return;generation++;result=null;$('textLogoApply').disabled=true;clearTimeout(timer);if(!composing)timer=setTimeout(refresh,180);}
  for(const id of ['textLogoContent','textLogoSpacing','textLogoLineHeight','textLogoAlign','textLogoStyle','textLogoStroke']){const el=$(id);el.addEventListener('input',schedule);if(el.tagName==='SELECT')el.addEventListener('change',schedule);}
  const chooseFont=()=>{if(applying||!state)return;state.fontId=$('textLogoFont').value;updateFontInfo();schedule();};$('textLogoFont').addEventListener('input',chooseFont);$('textLogoFont').addEventListener('change',chooseFont);
  $('textLogoFontSearch').addEventListener('input',()=>{if(state&&!applying)renderFontOptions();});
  $('textLogoContent').addEventListener('compositionstart',()=>{composing=true;schedule();});$('textLogoContent').addEventListener('compositionend',()=>{composing=false;schedule();});
  $('textLogoCancel').onclick=()=>dialog.close();dialog.addEventListener('close',()=>{generation++;clearTimeout(timer);result=null;composing=false;});
  dialog.addEventListener('cancel',event=>{if(applying)event.preventDefault();});
  $('textLogoApply').onclick=async()=>{
    if(!result||!state||applying)return;const current=state,gen=generation,payload={recipe:structuredClone(result.recipe),dataUrl:result.dataUrl,token:current.token};setApplying(true);
    try{await onApply(payload);if(current===state&&gen===generation)dialog.close();}catch(error){onError(error);}finally{if(current===state&&gen===generation)setApplying(false);}
  };
  async function loadMenu(current){
    try{const next=await manifest();if(current!==state||!dialog.open)return;catalog=next;renderFontOptions();await refresh();}
    catch(error){if(current!==state||!dialog.open)return;result=null;draw();$('textLogoApply').disabled=true;$('textLogoStatus').textContent=error.message;}
  }
  return {open({recipe=null,token}){
    const selection=normalizeFontSelection(recipe||{});generation++;clearTimeout(timer);state={token,fontVersion:recipe?.fontVersion,fontId:selection.fontId,originalFontId:selection.fontId};result=null;catalog=null;setApplying(false);const s=recipe||{content:'',letterSpacingEm:.03,lineHeightEm:1.35,align:'center',style:'solid',strokeEm:.035};
    const v={textLogoContent:s.content,textLogoFontSearch:'',textLogoSpacing:Math.round((s.letterSpacingEm??.03)*10000)/100,textLogoLineHeight:s.lineHeightEm??1.35,textLogoAlign:s.align||'center',textLogoStyle:s.style||'solid',textLogoStroke:Math.round((s.strokeEm??.035)*10000)/100};for(const [id,value]of Object.entries(v))$(id).value=value;
    renderFontOptions();draw();$('textLogoStatus').textContent='正在读取字体清单…';if(!dialog.open)dialog.showModal();loadMenu(state);$('textLogoContent').focus();
  },close(){generation++;clearTimeout(timer);if(dialog.open)dialog.close();}};
}
