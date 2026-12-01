import test from 'node:test';
import assert from 'node:assert/strict';
import {createLogoEditor} from '../web/logo-editor.js';

function platform(t,{onApply,loadImage,renderPreview}={}){
  const originals=Object.fromEntries(['document','ImageData','requestAnimationFrame','cancelAnimationFrame'].map(key=>[key,globalThis[key]]));
  t.after(()=>{for(const[key,value]of Object.entries(originals)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  const controls=new Map(),frames=new Map(),applied=[],errors=[],scrolls=Array.from({length:2},()=>{
    let left=0,top=0;return {clientWidth:200,clientHeight:180,
      get scrollWidth(){return Math.max(this.clientWidth,this.clientWidth*Number.parseFloat(this.canvas?.style.width||'100%')/100);},
      get scrollHeight(){return Math.max(this.clientHeight,this.scrollWidth*(this.canvas?.height||1)/(this.canvas?.width||1));},
      get scrollLeft(){return left;},set scrollLeft(value){left=Math.max(0,Math.min(value,this.scrollWidth-this.clientWidth));},
      get scrollTop(){return top;},set scrollTop(value){top=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight));},
    };
  });let dialog,nextFrame=0;
  const image={naturalWidth:20,naturalHeight:12,data:new Uint8ClampedArray(20*12*4).fill(255)};
  for(let y=4;y<8;y++)for(let x=9;x<11;x++){const i=(y*20+x)*4;image.data[i]=image.data[i+1]=image.data[i+2]=0;}
  function element(tag){
    const el={tagName:tag.toUpperCase(),value:'',checked:false,disabled:false,hidden:false,open:false,width:800,height:400,style:{},listeners:{},
      addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);},setAttribute(name,value){this[name]=value;},
      dispatch(type,values={}){const event={button:0,pointerId:1,currentTarget:this,target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...values};for(const fn of this.listeners[type]||[])fn(event);this['on'+type]?.(event);return event;},
      setPointerCapture(){},showModal(){this.open=true;},close(){this.open=false;this.dispatch('close');},
      querySelector(selector){return controls.get(selector.slice(1));},querySelectorAll(selector){return selector==='.cutout-scroll'?scrolls:[...controls.values()].filter(c=>['INPUT','SELECT','BUTTON'].includes(c.tagName));},
      getBoundingClientRect(){const wrap=this.parentElement||scrolls[0],width=wrap.clientWidth*Number.parseFloat(this.style.width||'100%')/100;return {left:10-wrap.scrollLeft,top:20-wrap.scrollTop,width,height:width*this.height/this.width};},
      getContext(){return this.context??={drawImage(source){if(source.data)this.image=source;else if(source.bitmap)this.target.bitmap={data:source.bitmap.data.slice(),width:source.bitmap.width,height:source.bitmap.height};},getImageData(x,y,width,height){return {width,height,data:this.image?.data.slice()||new Uint8ClampedArray(width*height*4)};},putImageData(pixels){this.target.bitmap={width:pixels.width,height:pixels.height,data:pixels.data.slice()};},fillRect(){},strokeRect(){},target:this};},
      toDataURL(){const b=this.bitmap||{width:this.width,height:this.height,data:[]};return 'data:image/png;base64,'+Buffer.from(JSON.stringify({...b,data:Array.from(b.data)})).toString('base64');},
    };
    Object.defineProperty(el,'innerHTML',{set(html){for(const m of html.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){const child=element(m[1]);child.id=m[3];child.checked=/\bchecked\b/.test(m[2]);child.hidden=/\bhidden\b/.test(m[2]);for(const key of ['value','min','max','step']){const value=new RegExp('\\b'+key+'="([^"]*)"').exec(m[2]);if(value)child[key]=value[1];}if(['cutoutSource','cutoutPreview'].includes(child.id)){const wrap=scrolls[child.id==='cutoutPreview'?1:0];child.parentElement=wrap;wrap.canvas=child;}controls.set(child.id,child);}}});
    return el;
  }
  globalThis.document={createElement:element,body:{append:el=>dialog=el}};
  globalThis.ImageData=class{constructor(data,width,height){Object.assign(this,{data,width,height});}};
  globalThis.requestAnimationFrame=fn=>{frames.set(++nextFrame,fn);return nextFrame;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
  // This fixture inspects extraction pixels; the renderer has separate path
  // tests and browser coverage with a real Canvas implementation.
  const editor=createLogoEditor({loadImage:loadImage||(async()=>image),renderPreview:renderPreview||((canvas,{mask,colorCanvas,maskCanvas,appearanceMode})=>{canvas.width=mask.width;canvas.height=mask.height;canvas.getContext('2d').drawImage(appearanceMode==='color'?colorCanvas:maskCanvas,0,0);}),onApply:async payload=>{applied.push(payload);return onApply?.(payload);},onError:error=>errors.push(error)});
  t.after(()=>editor.close());
  const pointer=(id,type,x,y,extra={})=>{const canvas=controls.get(id),r=canvas.getBoundingClientRect();return canvas.dispatch(type,{clientX:r.left+x/canvas.width*r.width,clientY:r.top+y/canvas.height*r.height,...extra});};
  const click=id=>controls.get(id).onclick(),set=(id,value,event='change')=>{controls.get(id).value=String(value);controls.get(id).dispatch(event);};
  const output=payload=>JSON.parse(Buffer.from(payload.dataUrl.split(',')[1],'base64').toString());
  const alpha=(bitmap,x,y)=>bitmap.data[(y*bitmap.width+x)*4+3];
  return {editor,controls,scrolls,applied,errors,image,pointer,click,set,output,alpha,get dialog(){return dialog;}};
}

test('crop, zoomed/scrolled preview painting, undo and redo retain original-image coordinates',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{projectId:'project',objectId:'logo'}});
  p.pointer('cutoutSource','pointerdown',6,2);p.pointer('cutoutSource','pointerup',14,10);
  assert.equal(p.controls.get('cutoutPreview').width,8);assert.equal(p.controls.get('cutoutPreview').height,8);
  p.set('cutoutZoom',4);p.scrolls[1].scrollLeft=85;p.scrolls[1].scrollTop=60;
  p.click('cutoutBrushAdd');p.set('cutoutBrushSize',2,'input');
  p.pointer('cutoutPreview','pointerdown',1.5,1.5);p.pointer('cutoutPreview','pointerup',1.5,1.5);
  assert.match(p.controls.get('cutoutStatus').textContent,/手工 1 笔/);
  p.click('cutoutUndo');assert.match(p.controls.get('cutoutStatus').textContent,/手工 0 笔/);assert.equal(p.controls.get('cutoutRedo').disabled,false);
  p.click('cutoutRedo');assert.match(p.controls.get('cutoutStatus').textContent,/手工 1 笔/);
  await p.click('cutoutApply');
  const result=p.applied[0],bitmap=p.output(result);assert.deepEqual(result.settings.crop,{x:6,y:2,width:8,height:8});assert.equal(result.settings.manualStrokes.length,1);
  assert.deepEqual(result.settings.manualStrokes[0].points[0],[7.5,3.5]);assert.equal(result.settings.manualStrokes[0].radius,1);
  assert.equal(p.alpha(bitmap,1,1),255);assert.equal(result.source,'source-A');assert.deepEqual(result.token,{projectId:'project',objectId:'logo'});assert.deepEqual(p.errors,[]);
  await p.editor.open({source:result.source,settings:JSON.parse(JSON.stringify(result.settings)),token:{reopened:true}});await p.click('cutoutApply');
  assert.deepEqual(p.output(p.applied[1]),bitmap,'saved crop and brush edits must reconstruct exactly on reopening');
});

test('cancel discards local crop and hand edits without mutating the supplied recipe',async t=>{
  const p=platform(t),settings={crop:{x:0,y:0,width:20,height:12},eraseRects:[],manualStrokes:[],mode:'dark',threshold:180,tolerance:80,color:[255,255,255],blankBase:false},before=structuredClone(settings);
  await p.editor.open({source:'source-A',settings,token:{}});p.click('cutoutBrushErase');p.pointer('cutoutSource','pointerdown',9.5,5.5);p.pointer('cutoutSource','pointerup',10.5,5.5);p.click('cutoutCancel');
  assert.equal(p.dialog.open,false);assert.deepEqual(p.applied,[]);assert.deepEqual(settings,before);
});

test('zoom centres the retained crop and preview while subsequent painting preserves the scroll position',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{}});
  p.pointer('cutoutSource','pointerdown',9,2);p.pointer('cutoutSource','pointerup',17,10);p.set('cutoutZoom',4);
  assert.equal(p.scrolls[0].scrollLeft,420,'source viewport centres the crop at original x=13');
  assert.equal(p.scrolls[0].scrollTop,150);assert.equal(p.scrolls[1].scrollLeft,300);assert.equal(p.scrolls[1].scrollTop,310);
  p.scrolls[0].scrollLeft=380;p.scrolls[0].scrollTop=130;p.scrolls[1].scrollLeft=180;p.scrolls[1].scrollTop=200;
  const positions=p.scrolls.map(wrap=>[wrap.scrollLeft,wrap.scrollTop]);p.click('cutoutBrushAdd');p.set('cutoutBrushSize',2,'input');
  p.pointer('cutoutPreview','pointerdown',5.5,2.5);p.pointer('cutoutPreview','pointerup',5.5,2.5);
  assert.deepEqual(p.scrolls.map(wrap=>[wrap.scrollLeft,wrap.scrollTop]),positions,'refreshing the mask must not jump either viewport');
  await p.click('cutoutApply');assert.deepEqual(p.applied[0].settings.manualStrokes[0].points[0],[14.5,4.5]);
});

test('lost pointer capture rolls back its unfinished stroke and permits the next gesture',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{}});p.click('cutoutBrushAdd');p.set('cutoutBrushSize',2,'input');
  p.pointer('cutoutSource','pointerdown',2.5,2.5);p.pointer('cutoutSource','pointermove',3.5,2.5);p.controls.get('cutoutSource').dispatch('lostpointercapture');
  p.pointer('cutoutSource','pointerdown',15.5,8.5);p.pointer('cutoutSource','pointerup',16.5,8.5);await p.click('cutoutApply');
  assert.equal(p.applied[0].settings.manualStrokes.length,1);assert.deepEqual(p.applied[0].settings.manualStrokes[0].points[0],[15.5,8.5]);
  assert.equal(p.alpha(p.output(p.applied[0]),2,2),0);assert.equal(p.alpha(p.output(p.applied[0]),15,8),255);
});

test('a rectangle erasure after hand painting removes that paint and undo restores it',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{}});p.click('cutoutBrushAdd');p.set('cutoutBrushSize',2,'input');
  p.pointer('cutoutSource','pointerdown',4.5,5.5);p.pointer('cutoutSource','pointerup',4.5,5.5);
  p.click('cutoutEraseTool');p.pointer('cutoutSource','pointerdown',2,3);p.pointer('cutoutSource','pointerup',7,8);
  p.click('cutoutUndo');p.click('cutoutRedo');await p.click('cutoutApply');
  const payload=p.applied[0],bitmap=p.output(payload);assert.equal(p.alpha(bitmap,4,5),0);assert.equal(p.alpha(bitmap,9,5),255);
  assert.deepEqual(payload.settings.eraseRects.at(-1),{x:2,y:3,width:5,height:5});
});

test('asynchronous apply freezes controls and blocks cancellation until its submitted mask finishes',async t=>{
  let resolve;const p=platform(t,{onApply:()=>new Promise(done=>resolve=done)});await p.editor.open({source:'source-A',token:{generation:3}});
  const submitted=p.click('cutoutApply');assert.equal(p.controls.get('cutoutApply').disabled,true);assert.equal(p.controls.get('cutoutCancel').disabled,true);assert.equal(p.controls.get('cutoutFlip').disabled,true);assert.equal(p.controls.get('cutoutColorAuto').disabled,true);assert.equal(p.controls.get('cutoutColorCutout').disabled,true);assert.equal(p.controls.get('cutoutAppearanceMode').disabled,true);assert.equal(p.controls.get('cutoutPaintColor').disabled,true);assert.equal(p.controls.get('cutoutTexture').disabled,true);assert.equal(p.controls.get('cutoutTextureContrast').disabled,true);
  p.click('cutoutCancel');assert.equal(p.dialog.open,true);assert.equal(p.dialog.dispatch('cancel').defaultPrevented,true);p.editor.close();assert.equal(p.dialog.open,true);
  resolve();await submitted;assert.equal(p.applied.length,1);assert.equal(p.dialog.open,false);assert.deepEqual(p.applied[0].token,{generation:3});assert.deepEqual(p.errors,[]);
});

test('a stale image load cannot reopen or replace a newer editor session',async t=>{
  let release;const delayed=new Promise(done=>release=done),images={a:{naturalWidth:20,naturalHeight:12,data:new Uint8ClampedArray(20*12*4).fill(255)},b:{naturalWidth:10,naturalHeight:8,data:new Uint8ClampedArray(10*8*4).fill(255)}};
  for(const im of Object.values(images)){im.data[0]=im.data[1]=im.data[2]=0;}
  const p=platform(t,{loadImage:src=>src==='a'?delayed:Promise.resolve(images.b)}),old=p.editor.open({source:'a',token:{id:'a'}});
  await p.editor.open({source:'b',token:{id:'b'}});release(images.a);await old;
  assert.equal(p.controls.get('cutoutSource').width,10);assert.equal(p.controls.get('cutoutSource').height,8);await p.click('cutoutApply');assert.equal(p.applied[0].source,'b');assert.deepEqual(p.applied[0].token,{id:'b'});
});

test('flipping a reversed mask preserves crop and manual edits through undo, redo, saving, and reopening',async t=>{
  const p=platform(t),settings={
    mode:'light',threshold:180,alphaThreshold:128,tolerance:80,color:[255,255,255],
    crop:{x:2,y:1,width:16,height:10},eraseRects:[{x:9,y:4,width:1,height:1}],
    manualStrokes:[{mode:'add',radius:.25,points:[[6.5,6.5]]}],blankBase:false,
  },original=structuredClone(settings);
  await p.editor.open({source:'reversed-mask',settings,token:{id:'fix'}});
  const reversed=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(p.alpha(reversed,1,1),255,'the wrong polarity retains the white rectangular background');
  assert.equal(p.alpha(reversed,8,5),0,'the dark logo is incorrectly transparent before the repair');
  assert.equal(p.controls.get('cutoutFlip').disabled,false);
  p.click('cutoutFlip');
  const corrected=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(p.controls.get('cutoutMode').value,'dark');
  assert.equal(p.alpha(corrected,1,1),0,'the repaired background must be transparent');
  assert.equal(p.alpha(corrected,8,5),255,'the repaired dark logo must remain ink');
  assert.equal(p.alpha(corrected,7,3),0,'explicit rectangle erasures remain in effect');
  assert.equal(p.alpha(corrected,4,5),255,'explicit added strokes remain in effect');
  p.click('cutoutUndo');assert.equal(p.controls.get('cutoutMode').value,'light');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,reversed);
  p.click('cutoutRedo');assert.equal(p.controls.get('cutoutMode').value,'dark');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,corrected);
  await p.click('cutoutApply');
  const saved=p.applied[0];assert.equal(saved.settings.mode,'dark');
  for(const key of ['crop','eraseRects','manualStrokes'])assert.deepEqual(saved.settings[key],original[key],key);
  assert.deepEqual(settings,original,'opening and repairing must not mutate the caller-owned recipe');
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{id:'reopen'}});
  assert.equal(p.controls.get('cutoutMode').value,'dark');await p.click('cutoutApply');
  assert.deepEqual(p.output(p.applied[1]),p.output(saved));assert.deepEqual(p.errors,[]);
});

test('flipping automatic dark artwork selects explicit light and a second flip restores the original ink',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{}});
  const original=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(p.controls.get('cutoutMode').value,'auto');
  p.click('cutoutFlip');assert.equal(p.controls.get('cutoutMode').value,'light');
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),255);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,9,4),0);
  p.click('cutoutFlip');assert.equal(p.controls.get('cutoutMode').value,'dark');
  assert.deepEqual(p.controls.get('cutoutPreview').bitmap,original);assert.deepEqual(p.errors,[]);
});

test('unversioned and obsolete automatic polarity caches are recomputed without changing supplied recipes',async t=>{
  const p=platform(t);
  for(const autoModeVersion of [undefined,1]){
    const settings={mode:'auto',autoMode:'light',...(autoModeVersion===undefined?{}:{autoModeVersion})},before=structuredClone(settings);
    await p.editor.open({source:'source-A',settings,token:{autoModeVersion}});
    assert.match(p.controls.get('cutoutStatus').textContent,/保留深色/);
    assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),0);
    assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,9,4),255);
    await p.click('cutoutApply');const saved=p.applied.at(-1).settings;
    assert.equal(saved.mode,'auto');assert.equal(saved.autoMode,'dark');assert.equal(saved.autoModeVersion,2);
    assert.deepEqual(settings,before);
  }
  assert.deepEqual(p.errors,[]);
});

test('an explicit light selection is retained and choosing automatic again discards its stale cached polarity',async t=>{
  const p=platform(t);
  await p.editor.open({source:'source-A',settings:{mode:'light',autoMode:'light'},token:{id:'manual'}});
  assert.equal(p.controls.get('cutoutMode').value,'light');
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),255);
  await p.click('cutoutApply');assert.equal(p.applied[0].settings.mode,'light');
  await p.editor.open({source:'source-A',settings:{mode:'auto',autoMode:'light',autoModeVersion:2},token:{id:'cached'}});
  assert.match(p.controls.get('cutoutStatus').textContent,/保留浅色/,'a current cache remains stable until the user requests recalculation');
  p.set('cutoutMode','light');p.set('cutoutMode','auto');
  assert.match(p.controls.get('cutoutStatus').textContent,/保留深色/);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),0);
  await p.click('cutoutApply');const saved=p.applied.at(-1).settings;
  assert.equal(saved.mode,'auto');assert.equal(saved.autoMode,'dark');assert.equal(saved.autoModeVersion,2);
  assert.deepEqual(p.errors,[]);
});

test('threshold dragging adjusts retained pixels without switching an automatic light polarity',async t=>{
  const p=platform(t);
  for(let i=0;i<p.image.data.length;i+=4){const value=p.image.data[i]===0?255:100;p.image.data[i]=p.image.data[i+1]=p.image.data[i+2]=value;}
  await p.editor.open({source:'gray-background-white-logo',token:{}});
  assert.match(p.controls.get('cutoutStatus').textContent,/保留浅色/);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),0);
  p.set('cutoutThreshold',80,'input');
  assert.match(p.controls.get('cutoutStatus').textContent,/保留浅色/);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),255);
  p.set('cutoutThreshold',140,'input');
  assert.match(p.controls.get('cutoutStatus').textContent,/保留浅色/);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0),0);
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,9,4),255);
  p.controls.get('cutoutThreshold').dispatch('change');
  await p.click('cutoutApply');const saved=p.applied[0].settings;
  assert.equal(saved.mode,'auto');assert.equal(saved.autoMode,'light');assert.equal(saved.autoModeVersion,2);assert.equal(saved.threshold,140);
  assert.deepEqual(p.errors,[]);
});

test('flipping is available only for brightness extraction and is disabled on a blank tracing base',async t=>{
  const p=platform(t);await p.editor.open({source:'source-A',token:{}});
  for(const mode of ['auto','light','dark']){p.set('cutoutMode',mode);assert.equal(p.controls.get('cutoutFlip').disabled,false,mode);}
  for(const mode of ['color','background']){p.set('cutoutMode',mode);assert.equal(p.controls.get('cutoutFlip').disabled,true,mode);}
  p.set('cutoutMode','dark');p.controls.get('cutoutBlank').checked=true;p.controls.get('cutoutBlank').dispatch('change');
  assert.equal(p.controls.get('cutoutFlip').disabled,true);
  p.controls.get('cutoutBlank').checked=false;p.controls.get('cutoutBlank').dispatch('change');assert.equal(p.controls.get('cutoutFlip').disabled,false);
  assert.deepEqual(p.errors,[]);
});

function coloredImage(){
  const image={naturalWidth:80,naturalHeight:60,data:new Uint8ClampedArray(80*60*4)};
  for(let y=0;y<60;y++)for(let x=0;x<80;x++){
    let color=[255,255,255];
    if(y<8)color=[220,220,220];
    if(y>=2&&y<5&&x>=35&&x<45)color=[30,30,30];
    if(y>=8&&y<=57&&(x===2||x===77||y===8||y===57))color=[230,50,60];
    if(y>=10&&y<15&&((x>=5&&x<12)||(x>=68&&x<75)))color=[192,167,70];
    if(x>=18&&x<62&&y>=18&&y<50){const tone=(x-18)/43;color=[Math.round(20+135*tone),Math.round(160+90*tone),Math.round(60+105*tone)];}
    if(x>=30&&x<36&&y>=19&&y<23)color=[129,197,199];
    if(x>=30&&x<46&&y>=44&&y<49)color=[176,214,115];
    if(x>=45&&x<48&&y>=26&&y<43)color=[210,247,215];
    if(x>=36&&x<41&&y>=30&&y<34)color=[255,255,255];
    image.data.set([...color,255],(y*80+x)*4);
  }
  return image;
}

test('extracting the main color retains cyan highlights and yellow-green shading while excluding window UI, red border, and gold corners',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image});
  // The color-family action must still repair a saved brightness selection;
  // fresh uploads now learn their own threshold rather than starting at 180.
  await p.editor.open({source:'colored-gradient-logo',settings:{threshold:180,edgeRefinement:'fine'},token:{id:'color'}});
  const old=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.ok(p.alpha(old,32,20)<128,'brightness extraction misses the cyan highlight at the production boundary');
  assert.equal(p.alpha(old,35,46),0,'brightness extraction misses the pale yellow-green base');
  assert.equal(p.alpha(old,2,20),255,'brightness extraction mistakenly retains the red frame');
  p.click('cutoutColorAuto');
  assert.equal(p.controls.get('cutoutMode').value,'hue');
  assert.equal(p.controls.get('cutoutHueControls').hidden,false);
  const corrected=p.controls.get('cutoutPreview').bitmap;
  for(const [x,y]of [[25,25],[32,20],[35,46]])assert.equal(p.alpha(corrected,x,y),255,`${x},${y}: the complete same-color gradient remains ink`);
  for(const [x,y]of [[1,1],[38,3],[2,20],[7,12],[10,30],[38,31],[46,28]])assert.equal(p.alpha(corrected,x,y),0,`${x},${y}: UI, unrelated colors, background and light interior channels remain transparent`);
  for(const id of ['cutoutThreshold','cutoutTolerance','cutoutFlip'])assert.equal(p.controls.get(id).disabled,true,id);
  for(const id of ['cutoutAlpha','cutoutColor'])assert.equal(p.controls.get(id).disabled,false,id);
  await p.click('cutoutApply');
  assert.equal(p.applied[0].settings.mode,'hue');
  assert.equal(p.applied[0].settings.hueTolerance,65);
  assert.equal(p.applied[0].settings.saturationThreshold,.12);
  assert.ok(p.applied[0].settings.maxLuminance>=199&&p.applied[0].settings.maxLuminance<235,'suggested light-channel separation retains darker highlights without filling the brightest grooves');
  assert.deepEqual(p.errors,[]);
});

test('color extraction preserves crop and hand edits and reopens the exact frozen mask',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image}),settings={
    mode:'dark',threshold:180,alphaThreshold:128,tolerance:80,color:[255,255,255],
    crop:{x:10,y:10,width:60,height:44},eraseRects:[{x:20,y:20,width:1,height:1}],
    manualStrokes:[{mode:'add',radius:.25,points:[[13.5,20.5]]}],blankBase:false,
  },before=structuredClone(settings);
  await p.editor.open({source:'cropped-color-logo',settings,token:{id:'preserve'}});
  const old=structuredClone(p.controls.get('cutoutPreview').bitmap);
  p.click('cutoutColorAuto');
  const corrected=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(p.alpha(corrected,10,10),0,'the explicit erase operation is preserved');
  assert.equal(p.alpha(corrected,3,10),255,'explicit added ink outside the selected color is preserved');
  assert.equal(p.alpha(corrected,22,10),255,'cyan highlight is restored in crop-relative coordinates');
  p.click('cutoutUndo');assert.equal(p.controls.get('cutoutMode').value,'dark');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,old);
  p.click('cutoutRedo');assert.equal(p.controls.get('cutoutMode').value,'hue');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,corrected);
  await p.click('cutoutApply');
  const saved=p.applied[0];for(const key of ['crop','eraseRects','manualStrokes'])assert.deepEqual(saved.settings[key],before[key],key);
  assert.deepEqual(settings,before,'the caller-owned original recipe stays unchanged');
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{id:'reopened-color'}});
  assert.equal(p.controls.get('cutoutMode').value,'hue');await p.click('cutoutApply');
  assert.deepEqual(p.output(p.applied[1]),p.output(saved));assert.deepEqual(p.errors,[]);
});

test('hue range and saturation controls adjust the selection, support undo and redo, and persist their values',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'color-range',token:{}});p.set('cutoutMode','hue');
  assert.equal(p.controls.get('cutoutMode').value,'hue');
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,32,20),255);
  p.set('cutoutHueTolerance',10,'input');p.controls.get('cutoutHueTolerance').dispatch('change');
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,32,20),0,'a narrower hue range removes the cyan end of the gradient');
  p.click('cutoutUndo');assert.equal(Number(p.controls.get('cutoutHueTolerance').value),65);assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,32,20),255);
  p.click('cutoutRedo');assert.equal(Number(p.controls.get('cutoutHueTolerance').value),10);
  p.set('cutoutHueTolerance',65,'input');p.controls.get('cutoutHueTolerance').dispatch('change');
  p.set('cutoutSaturation',50,'input');p.controls.get('cutoutSaturation').dispatch('change');
  const bitmap=p.controls.get('cutoutPreview').bitmap;
  assert.equal(p.alpha(bitmap,25,25),255,'saturated main ink remains');
  assert.equal(p.alpha(bitmap,32,20),0,'raising minimum saturation removes the pale highlight');
  assert.equal(p.alpha(bitmap,35,46),0,'raising minimum saturation removes the pale base');
  await p.click('cutoutApply');const saved=p.applied[0].settings;
  assert.equal(saved.hueTolerance,65);assert.equal(saved.saturationThreshold,.5);
  await p.editor.open({source:'color-range',settings:saved,token:{id:'restore-controls'}});
  assert.equal(Number(p.controls.get('cutoutHueTolerance').value),65);assert.equal(Number(p.controls.get('cutoutSaturation').value),50);
  p.set('cutoutMode','dark');assert.equal(p.controls.get('cutoutHueControls').hidden,true);
  assert.equal(p.controls.get('cutoutThreshold').disabled,false);assert.deepEqual(p.errors,[]);
});

test('taking a new color sample in hue mode retains the hue workflow and saves the exact sampled color',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'color-pick',token:{}});p.click('cutoutColorAuto');
  p.click('cutoutPickTool');p.pointer('cutoutSource','pointerdown',32.5,20.5);
  assert.equal(p.controls.get('cutoutMode').value,'hue');
  assert.equal(p.controls.get('cutoutColor').value,'#81c5c7');
  assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,32,20),255);
  await p.click('cutoutApply');assert.deepEqual(p.applied[0].settings.color,[129,197,199]);assert.equal(p.applied[0].settings.mode,'hue');assert.deepEqual(p.errors,[]);
});

test('a color suggestion failure on grayscale artwork preserves the valid mask and existing settings',async t=>{
  const p=platform(t);await p.editor.open({source:'black-and-white',token:{}});
  const original=structuredClone(p.controls.get('cutoutPreview').bitmap),mode=p.controls.get('cutoutMode').value;
  p.click('cutoutColorAuto');
  assert.equal(p.errors.length,1);assert.equal(p.controls.get('cutoutMode').value,mode);
  assert.deepEqual(p.controls.get('cutoutPreview').bitmap,original);
  assert.equal(p.controls.get('cutoutApply').disabled,false);
  p.set('cutoutMode','hue');
  assert.equal(p.errors.length,2);assert.equal(p.controls.get('cutoutMode').value,mode,'a failed dropdown selection must restore the previously active extraction mode');
  assert.deepEqual(p.controls.get('cutoutPreview').bitmap,original);
  await p.click('cutoutApply');assert.equal(p.applied[0].settings.mode,'auto');assert.deepEqual(p.output(p.applied[0]),{width:original.width,height:original.height,data:Array.from(original.data)});
});

test('automatic color extraction is unavailable on a blank tracing base',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'blank-color',token:{}});
  p.controls.get('cutoutBlank').checked=true;p.controls.get('cutoutBlank').dispatch('change');
  assert.equal(p.controls.get('cutoutColorAuto').disabled,true);
  p.controls.get('cutoutBlank').checked=false;p.controls.get('cutoutBlank').dispatch('change');
  assert.equal(p.controls.get('cutoutColorAuto').disabled,false);assert.deepEqual(p.errors,[]);
});

test('light-channel separation is adjustable and preserves its mask through undo, redo, and saved reopening',async t=>{
  const image=coloredImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'light-color-channels',token:{}});p.click('cutoutColorAuto');
  const control=p.controls.get('cutoutMaxLuminance'),suggested=Number(control.value),separated=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(control.disabled,false);assert.ok(suggested<235&&suggested>=199);
  assert.equal(p.alpha(separated,46,28),0,'a very pale same-color channel stays open');
  assert.equal(p.alpha(separated,32,20),255,'the darker cyan highlight remains ink');
  p.set('cutoutMaxLuminance',255,'input');control.dispatch('change');
  const filled=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.equal(p.alpha(filled,46,28),255,'the maximum setting restores all colors in the selected family');
  p.click('cutoutUndo');assert.equal(Number(control.value),suggested);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,separated);
  p.click('cutoutRedo');assert.equal(Number(control.value),255);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,filled);
  await p.click('cutoutApply');const saved=p.applied[0];assert.equal(saved.settings.maxLuminance,255);
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{id:'restore-light-channel'}});
  assert.equal(Number(control.value),255);await p.click('cutoutApply');assert.deepEqual(p.output(p.applied[1]),p.output(saved));
  assert.deepEqual(p.errors,[]);
});

test('automatically suggested separation retains every pixel of a solid bright yellow logo',async t=>{
  const image={naturalWidth:40,naturalHeight:30,data:new Uint8ClampedArray(40*30*4).fill(255)};
  for(let y=6;y<24;y++)for(let x=8;x<32;x++)image.data.set([250,240,20,255],(y*40+x)*4);
  const p=platform(t,{loadImage:async()=>image});await p.editor.open({source:'bright-yellow-logo',token:{}});p.click('cutoutColorAuto');
  assert.equal(p.controls.get('cutoutMode').value,'hue');
  const bitmap=p.controls.get('cutoutPreview').bitmap;
  let foreground=0;for(let i=3;i<bitmap.data.length;i+=4)if(bitmap.data[i])foreground++;
  assert.equal(foreground,24*18,'a uniform bright color must not be mistaken for a light interior channel');
  assert.equal(p.alpha(bitmap,0,0),0);assert.equal(p.controls.get('cutoutApply').disabled,false);
  await p.click('cutoutApply');assert.equal(p.applied[0].settings.mode,'hue');assert.deepEqual(p.errors,[]);
});

function multicolorImage(transparent=true){
  const image={naturalWidth:40,naturalHeight:30,data:new Uint8ClampedArray(40*30*4)};
  if(!transparent)image.data.fill(255);
  for(let y=6;y<24;y++)for(let x=6;x<26;x++){
    if((x>=14&&x<17)||(y>=14&&y<16))continue;
    const color=y<14?x<14?[230,30,40]:[20,210,60]:x<14?[25,60,235]:[255,255,255];
    image.data.set([...color,255],(y*40+x)*4);
  }
  image.data.set(transparent?[88,77,66,0]:[255,255,255,255],(9*40+10)*4);
  return image;
}
const colorOutput=payload=>JSON.parse(Buffer.from(payload.colorDataUrl.split(',')[1],'base64').toString());
const rgba=(bitmap,x,y)=>Array.from(bitmap.data.slice((y*bitmap.width+x)*4,(y*bitmap.width+x+1)*4));
function sameAlpha(mask,color){
  assert.deepEqual([color.width,color.height],[mask.width,mask.height]);
  for(let at=3;at<mask.data.length;at+=4)assert.equal(color.data[at],mask.data[at],`alpha at ${at}`);
}

test('appearance selection changes only the preview RGB, supports undo, and emits two frozen assets with the same alpha',async t=>{
  const image=multicolorImage(),p=platform(t,{loadImage:async()=>image}),settings={mode:'alpha',appearanceMode:'color',_appearanceMode:'color'},before=structuredClone(settings);
  await p.editor.open({source:'multicolor-transparent',settings,appearanceMode:'mono',token:{id:'appearance'}});
  assert.equal(p.controls.get('cutoutAppearanceMode').value,'mono','the explicit object style overrides stale recipe copies');
  assert.deepEqual(rgba(p.controls.get('cutoutPreview').bitmap,8,8),[0,0,0,255]);
  p.set('cutoutAppearanceMode','color');
  const colored=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.deepEqual(rgba(colored,8,8),[230,30,40,255]);assert.deepEqual(rgba(colored,20,8),[20,210,60,255]);assert.deepEqual(rgba(colored,8,20),[25,60,235,255]);assert.deepEqual(rgba(colored,20,20),[255,255,255,255]);
  assert.deepEqual(rgba(colored,10,9),[0,0,0,0],'the transparent hole remains clear');
  p.click('cutoutUndo');assert.equal(p.controls.get('cutoutAppearanceMode').value,'mono');assert.deepEqual(rgba(p.controls.get('cutoutPreview').bitmap,8,8),[0,0,0,255]);
  p.click('cutoutRedo');assert.equal(p.controls.get('cutoutAppearanceMode').value,'color');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,colored);
  await p.click('cutoutApply');const saved=p.applied[0],mask=p.output(saved),color=colorOutput(saved);
  assert.equal(saved.appearanceMode,'color');assert.equal(Object.hasOwn(saved.settings,'appearanceMode'),false);assert.equal(Object.hasOwn(saved.settings,'_appearanceMode'),false);
  sameAlpha(mask,color);assert.deepEqual(rgba(mask,20,20),[0,0,0,255]);assert.deepEqual(rgba(color,20,20),[255,255,255,255]);assert.deepEqual(settings,before);
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),appearanceMode:saved.appearanceMode,token:{id:'reopen-color'}});
  assert.equal(p.controls.get('cutoutAppearanceMode').value,'color');await p.click('cutoutApply');assert.deepEqual(p.output(p.applied[1]),mask);assert.deepEqual(colorOutput(p.applied[1]),color);
  await p.editor.open({source:saved.source,settings:saved.settings,token:{id:'default-mono'}});assert.equal(p.controls.get('cutoutAppearanceMode').value,'mono','opening another object defaults to mono rather than inheriting the previous style');
  assert.deepEqual(p.errors,[]);
});

test('the color-cutout action uses alpha for transparent artwork and retains white as well as red green and blue ink',async t=>{
  const image=multicolorImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'transparent-palette',token:{}});p.click('cutoutColorCutout');
  assert.equal(p.controls.get('cutoutMode').value,'alpha');assert.equal(p.controls.get('cutoutAppearanceMode').value,'color');
  assert.equal(p.controls.get('cutoutThreshold').disabled,true);assert.equal(p.controls.get('cutoutTolerance').disabled,true);
  const bitmap=p.controls.get('cutoutPreview').bitmap;
  assert.deepEqual(rgba(bitmap,20,20),[255,255,255,255]);assert.deepEqual(rgba(bitmap,8,20),[25,60,235,255]);assert.deepEqual(rgba(bitmap,0,0),[0,0,0,0]);
  await p.click('cutoutApply');const saved=p.applied[0];assert.equal(saved.settings.mode,'alpha');sameAlpha(p.output(saved),colorOutput(saved));assert.deepEqual(p.errors,[]);
});

test('the color-cutout action removes white from opaque multicolor artwork without choosing only one hue family',async t=>{
  const image=multicolorImage(false),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'white-background-palette',token:{}});p.click('cutoutColorCutout');
  assert.equal(p.controls.get('cutoutMode').value,'background');assert.equal(p.controls.get('cutoutAppearanceMode').value,'color');
  const bitmap=structuredClone(p.controls.get('cutoutPreview').bitmap);
  for(const [x,y,color]of [[8,8,[230,30,40,255]],[20,8,[20,210,60,255]],[8,20,[25,60,235,255]]])assert.deepEqual(rgba(bitmap,x,y),color);
  assert.deepEqual(rgba(bitmap,0,0),[0,0,0,0]);assert.deepEqual(rgba(bitmap,10,9),[0,0,0,0]);
  p.click('cutoutUndo');assert.equal(p.controls.get('cutoutAppearanceMode').value,'mono');assert.equal(p.controls.get('cutoutMode').value,'auto');
  p.click('cutoutRedo');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,bitmap);
  await p.click('cutoutApply');const saved=p.applied[0];assert.equal(saved.appearanceMode,'color');assert.equal(saved.settings.tolerance,40);assert.deepEqual(saved.settings.color,[255,255,255]);sameAlpha(p.output(saved),colorOutput(saved));assert.deepEqual(p.errors,[]);
});

test('color crop and manual additions keep the final mask coverage even over transparent source pixels and a blank base',async t=>{
  const image=multicolorImage(),p=platform(t,{loadImage:async()=>image}),settings={
    mode:'alpha',crop:{x:4,y:4,width:24,height:22},paintColor:[10,20,230],
    eraseRects:[{x:8,y:8,width:1,height:1}],manualStrokes:[{mode:'add',radius:.25,points:[[5.5,5.5]]}],
  },before=structuredClone(settings);
  await p.editor.open({source:'manual-color',settings,appearanceMode:'color',token:{}});
  let bitmap=p.controls.get('cutoutPreview').bitmap;
  assert.deepEqual([bitmap.width,bitmap.height],[24,22]);assert.deepEqual(rgba(bitmap,1,1),[10,20,230,255]);assert.deepEqual(rgba(bitmap,4,4),[0,0,0,0]);
  p.set('cutoutPaintColor','#dc1e28','input');p.controls.get('cutoutPaintColor').dispatch('change');
  assert.deepEqual(rgba(p.controls.get('cutoutPreview').bitmap,1,1),[220,30,40,255]);
  await p.click('cutoutApply');let saved=p.applied[0];sameAlpha(p.output(saved),colorOutput(saved));assert.deepEqual(saved.settings.paintColor,[220,30,40]);assert.deepEqual(settings,before);
  const blank={...settings,blankBase:true,eraseRects:[],manualStrokes:[{mode:'add',radius:.25,points:[[8.5,8.5]]}]};
  await p.editor.open({source:'manual-color',settings:blank,appearanceMode:'color',token:{id:'blank-color'}});
  assert.equal(p.controls.get('cutoutColorCutout').disabled,true);bitmap=p.controls.get('cutoutPreview').bitmap;
  assert.deepEqual(rgba(bitmap,4,4),[10,20,230,255],'blank tracing paints explicitly rather than resurrecting original red RGB');assert.deepEqual(rgba(bitmap,5,5),[0,0,0,0]);
  await p.click('cutoutApply');saved=p.applied[1];sameAlpha(p.output(saved),colorOutput(saved));assert.deepEqual(p.errors,[]);
});

test('mono applications still include a color asset and invalid object styles are rejected',async t=>{
  const image=multicolorImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'mono-with-color-asset',settings:{mode:'alpha'},token:{}});await p.click('cutoutApply');
  const saved=p.applied[0];assert.equal(saved.appearanceMode,'mono');assert.deepEqual(rgba(p.output(saved),8,8),[0,0,0,255]);assert.deepEqual(rgba(colorOutput(saved),8,8),[230,30,40,255]);sameAlpha(p.output(saved),colorOutput(saved));
  await assert.rejects(()=>p.editor.open({source:'mono-with-color-asset',appearanceMode:'other',token:{}}),/单色标或彩标/);
  assert.deepEqual(p.errors,[]);
});

function woodTextureImage(){
  const image={naturalWidth:64,naturalHeight:32,data:new Uint8ClampedArray(64*32*4)};
  for(let y=0;y<32;y++)for(let x=0;x<64;x++){
    const shade=Math.round(140+x*80/63)-(y%10===5?8:0);
    const ink=x>=22&&x<=42&&y>=8&&y<=24&&!(x>=28&&x<=36&&y>=12&&y<=20);
    image.data.set(ink?[0,0,0,255]:[shade,shade,shade,255],(y*64+x)*4);
  }
  return image;
}

test('new cutouts retain edge coverage and refinement survives undo, redo and reopening while legacy recipes stay binary',async t=>{
  const p=platform(t);p.image.data.set([176,176,176,255],(5*20+8)*4);
  await p.editor.open({source:'antialiased-ink',token:{}});
  assert.equal(p.controls.get('cutoutRefinement').value,'fine');
  p.set('cutoutThreshold',180,'input');p.controls.get('cutoutThreshold').dispatch('change');
  const refined=structuredClone(p.controls.get('cutoutPreview').bitmap),coverage=p.alpha(refined,8,5);
  assert.ok(coverage>128&&coverage<255,'threshold-adjacent ink keeps its fractional edge coverage');
  assert.equal(p.controls.get('cutoutPreview').className,'cutout-refined-preview');
  p.set('cutoutRefinement','none');assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,8,5),255);
  p.click('cutoutUndo');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,refined);
  p.click('cutoutRedo');assert.equal(p.controls.get('cutoutRefinement').value,'none');
  p.set('cutoutRefinement','smooth');await p.click('cutoutApply');const saved=p.applied[0];
  assert.equal(saved.settings.edgeRefinement,'smooth');sameAlpha(p.output(saved),colorOutput(saved));
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{}});
  assert.equal(p.controls.get('cutoutRefinement').value,'smooth');await p.click('cutoutApply');
  assert.deepEqual(p.output(p.applied[1]),p.output(saved));
  const legacy={mode:'dark',threshold:180};await p.editor.open({source:'antialiased-ink',settings:legacy,token:{}});
  assert.equal(p.controls.get('cutoutRefinement').value,'none');assert.equal(p.alpha(p.controls.get('cutoutPreview').bitmap,8,5),255);
  assert.deepEqual(legacy,{mode:'dark',threshold:180});assert.deepEqual(p.errors,[]);
});

test('a refined preview containing only weak edge coverage cannot be applied as an empty production outline',async t=>{
  const p=platform(t);for(let at=0;at<p.image.data.length;at+=4)p.image.data.set([181,181,181,255],at);
  await p.editor.open({source:'weak-edge-only',settings:{mode:'dark',threshold:180,edgeRefinement:'fine'},token:{}});
  assert.ok(p.alpha(p.controls.get('cutoutPreview').bitmap,0,0)>0);
  assert.equal(p.controls.get('cutoutApply').disabled,true);assert.match(p.controls.get('cutoutStatus').textContent,/没有可描摹/);
  await p.click('cutoutApply');assert.equal(p.applied.length,0);assert.equal(p.dialog.open,true);
  p.click('cutoutBrushAdd');p.pointer('cutoutPreview','pointerdown',10,6);p.pointer('cutoutPreview','pointerup',10,6);
  assert.equal(p.controls.get('cutoutApply').disabled,false);await p.click('cutoutApply');assert.equal(p.applied.length,1);assert.deepEqual(p.errors,[]);
});

test('painting on a high resolution contour preview maps back to the original cropped pixels at every zoom',async t=>{
  const p=platform(t,{renderPreview:(canvas,{mask})=>{canvas.width=mask.width*3;canvas.height=mask.height*3;}});
  await p.editor.open({source:'retina-preview',settings:{crop:{x:4,y:2,width:12,height:8},edgeRefinement:'fine'},token:{}});
  assert.equal(p.controls.get('cutoutPreview').width,36);
  p.set('cutoutZoom',4);p.scrolls[1].scrollLeft=65;p.scrolls[1].scrollTop=40;
  p.click('cutoutBrushAdd');p.pointer('cutoutPreview','pointerdown',10.5,4.5);p.pointer('cutoutPreview','pointerup',10.5,4.5);
  await p.click('cutoutApply');assert.deepEqual(p.applied[0].settings.manualStrokes[0].points[0],[7.5,3.5]);
  assert.deepEqual(p.applied[0].settings.crop,{x:4,y:2,width:12,height:8});assert.deepEqual(p.errors,[]);
});
const inkCount=bitmap=>{let count=0;for(let at=3;at<bitmap.data.length;at+=4)if(bitmap.data[at])count++;return count;};

test('wood-and-shadow assistance is explicitly selected and keeps dark ring strokes while opening the genuine inner hole',async t=>{
  const image=woodTextureImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'wood-gradient-ring',settings:{textureRadius:6},token:{}});
  assert.equal(p.controls.get('cutoutMode').value,'auto');assert.equal(p.controls.get('cutoutTextureControls').hidden,true);
  p.click('cutoutTexture');
  assert.equal(p.controls.get('cutoutMode').value,'texture');assert.equal(p.controls.get('cutoutTextureControls').hidden,false);assert.equal(p.controls.get('cutoutHueControls').hidden,true);
  assert.equal(Number(p.controls.get('cutoutTextureContrast').value),70);assert.equal(p.controls.get('cutoutTextureContrastValue').textContent,'70%');
  const bitmap=p.controls.get('cutoutPreview').bitmap;
  assert.equal(p.alpha(bitmap,30,9),255,'dark ring strokes survive the local-background initial selection');
  assert.equal(p.alpha(bitmap,32,16),0,'a genuine inner counter stays open');
  assert.equal(p.alpha(bitmap,5,15),0,'the weak background grain is excluded');
  for(const id of ['cutoutThreshold','cutoutTolerance','cutoutHueTolerance','cutoutFlip'])assert.equal(p.controls.get(id).disabled,true,id);
  for(const id of ['cutoutAlpha','cutoutBrushErase','cutoutBrushAdd'])assert.equal(p.controls.get(id).disabled,false,id);
  await p.click('cutoutApply');assert.equal(p.applied[0].settings.mode,'texture');assert.equal(p.applied[0].settings.textureContrast,.7);assert.equal(p.applied[0].settings.textureRadius,6);assert.deepEqual(p.errors,[]);
});

test('wood-and-shadow contrast changes are undoable and restore the same saved mask and percentage',async t=>{
  const image=woodTextureImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'wood-contrast',settings:{textureRadius:6},token:{}});p.set('cutoutMode','texture');
  const original=structuredClone(p.controls.get('cutoutPreview').bitmap);
  p.set('cutoutTextureContrast',40,'input');p.controls.get('cutoutTextureContrast').dispatch('change');
  const narrow=structuredClone(p.controls.get('cutoutPreview').bitmap);assert.ok(inkCount(narrow)>0);assert.ok(inkCount(narrow)<=inkCount(original));
  p.click('cutoutUndo');assert.equal(Number(p.controls.get('cutoutTextureContrast').value),70);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,original);
  p.click('cutoutRedo');assert.equal(Number(p.controls.get('cutoutTextureContrast').value),40);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,narrow);
  await p.click('cutoutApply');const saved=p.applied[0];assert.equal(saved.settings.textureContrast,.4);
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{id:'wood-reopen'}});
  assert.equal(p.controls.get('cutoutMode').value,'texture');assert.equal(Number(p.controls.get('cutoutTextureContrast').value),40);assert.equal(p.controls.get('cutoutTextureContrastValue').textContent,'40%');
  await p.click('cutoutApply');assert.deepEqual(p.output(p.applied[1]),p.output(saved));
  await p.editor.open({source:saved.source,settings:saved.settings,token:{id:'wood-switch'}});p.set('cutoutMode','dark');assert.equal(p.controls.get('cutoutTextureControls').hidden,true);assert.equal(p.controls.get('cutoutTextureContrast').disabled,true);assert.equal(p.controls.get('cutoutThreshold').disabled,false);
  assert.deepEqual(p.errors,[]);
});

test('wood assistance preserves crop, manual correction and the shared alpha of mono and original-color assets',async t=>{
  const image=woodTextureImage(),p=platform(t,{loadImage:async()=>image}),settings={textureRadius:6,crop:{x:8,y:2,width:48,height:28},eraseRects:[{x:29,y:8,width:3,height:3}],manualStrokes:[{mode:'add',radius:.25,points:[[12.5,5.5]]}]},before=structuredClone(settings);
  await p.editor.open({source:'wood-manual',settings,appearanceMode:'color',token:{}});p.click('cutoutTexture');
  const bitmap=p.controls.get('cutoutPreview').bitmap;assert.deepEqual([bitmap.width,bitmap.height],[48,28]);
  assert.equal(p.alpha(bitmap,22,7),0,'explicit erasure still removes the top ring stroke');assert.equal(p.alpha(bitmap,4,3),255,'explicit added ink remains over an otherwise excluded background');assert.equal(p.alpha(bitmap,24,14),0,'the genuine hole remains transparent');
  await p.click('cutoutApply');const saved=p.applied[0];sameAlpha(p.output(saved),colorOutput(saved));for(const key of ['crop','eraseRects','manualStrokes'])assert.deepEqual(saved.settings[key],before[key],key);assert.deepEqual(settings,before);
  await p.editor.open({source:saved.source,settings:saved.settings,appearanceMode:'color',token:{id:'wood-blank'}});p.controls.get('cutoutBlank').checked=true;p.controls.get('cutoutBlank').dispatch('change');assert.equal(p.controls.get('cutoutTexture').disabled,true);assert.equal(p.controls.get('cutoutTextureContrast').disabled,true);
  assert.deepEqual(p.errors,[]);
});

function goldLogoImage(){
  const image={naturalWidth:64,naturalHeight:40,data:new Uint8ClampedArray(64*40*4).fill(255)};
  for(let y=0;y<40;y++)for(let x=0;x<64;x++){
    const frame=x>=8&&x<49&&y>=6&&y<34&&!(x>=14&&x<43&&y>=12&&y<28);
    const fineStroke=x>=52&&x<55&&y>=6&&y<34;
    if(frame||fineStroke)image.data.set([245,193,31,255],(y*64+x)*4);
  }
  return image;
}

test('a new gold-on-white logo learns its initial threshold and keeps clear background, counters and fine strokes',async t=>{
  const image=goldLogoImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'new-gold-logo',token:{}});
  const threshold=Number(p.controls.get('cutoutThreshold').value),mask=p.controls.get('cutoutPreview').bitmap;
  assert.equal(p.controls.get('cutoutMode').value,'auto');assert.ok(threshold>192&&threshold<255);
  assert.equal(threshold*2,Math.round(threshold*2));
  assert.equal(p.controls.get('cutoutThreshold').min,'0.5');assert.equal(p.controls.get('cutoutThreshold').max,'254.5');assert.equal(p.controls.get('cutoutThreshold').step,'0.5');
  assert.equal(p.alpha(mask,0,0),0,'the white image border stays transparent');
  assert.equal(p.alpha(mask,25,20),0,'the genuine white counter remains open');
  assert.equal(p.alpha(mask,10,10),255,'gold ink is retained rather than thresholded away');
  assert.equal(p.alpha(mask,53,20),255,'the narrow gold stroke is also retained');
  assert.equal(p.controls.get('cutoutApply').disabled,false);assert.equal(p.controls.get('cutoutAutoDetect').hidden,true);
  await p.click('cutoutApply');const saved=p.applied[0];
  assert.equal(saved.settings.threshold,threshold);assert.equal(saved.settings.autoMode,'dark');assert.equal(saved.settings.autoModeVersion,2);
  assert.ok(saved.settings.toneEdgeWidth>=.125);sameAlpha(p.output(saved),colorOutput(saved));assert.deepEqual(p.errors,[]);
});

test('legacy gold threshold 180 stays blank until explicit re-detection, preserving crop and ordered hand edits through undo and reopening',async t=>{
  const image=goldLogoImage(),p=platform(t,{loadImage:async()=>image}),settings={
    mode:'auto',threshold:180,autoMode:'dark',autoModeVersion:2,alphaThreshold:128,edgeRefinement:'fine',toneEdgeWidth:3,
    crop:{x:4,y:4,width:54,height:32},eraseRects:[{x:8,y:6,width:3,height:3}],
    manualStrokes:[{mode:'add',radius:.6,points:[[6.5,6.5]]},{shape:'rect',mode:'erase',rect:{x:6,y:6,width:1,height:1}}],blankBase:false,
  },before=structuredClone(settings);
  await p.editor.open({source:'legacy-gold-logo',settings,token:{}});
  assert.equal(Number(p.controls.get('cutoutThreshold').value),180);assert.equal(p.controls.get('cutoutApply').disabled,true);
  assert.equal(p.controls.get('cutoutAutoDetect').hidden,false);assert.equal(p.controls.get('cutoutAutoDetect').disabled,false);
  assert.match(p.controls.get('cutoutStatus').textContent,/浅色.*阈值.*重新自动识别/);
  p.click('cutoutAutoDetect');const learned=Number(p.controls.get('cutoutThreshold').value),recovered=structuredClone(p.controls.get('cutoutPreview').bitmap);
  assert.ok(learned>192&&learned<255);assert.equal(p.controls.get('cutoutApply').disabled,false);
  assert.deepEqual([recovered.width,recovered.height],[54,32]);
  assert.equal(p.alpha(recovered,6,6),255,'original gold strokes recover within the retained crop');
  assert.equal(p.alpha(recovered,4,2),0,'rectangle erasure is not undone by re-detection');
  assert.equal(p.alpha(recovered,2,2),0,'a later hand erase still follows its earlier added stroke');
  assert.equal(p.alpha(recovered,21,16),0,'the original white counter stays open');
  p.click('cutoutUndo');assert.equal(Number(p.controls.get('cutoutThreshold').value),180);assert.equal(p.controls.get('cutoutApply').disabled,true);
  p.click('cutoutRedo');assert.equal(Number(p.controls.get('cutoutThreshold').value),learned);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,recovered);
  await p.click('cutoutApply');const saved=p.applied[0];
  for(const key of ['crop','eraseRects','manualStrokes','blankBase'])assert.deepEqual(saved.settings[key],before[key],key);
  assert.deepEqual(settings,before,'re-detection must not mutate a caller-owned old recipe');
  await p.editor.open({source:saved.source,settings:JSON.parse(JSON.stringify(saved.settings)),token:{}});await p.click('cutoutApply');
  assert.equal(p.applied[1].settings.threshold,learned);assert.deepEqual(p.output(p.applied[1]),p.output(saved));assert.deepEqual(p.errors,[]);
});

test('manual half-step thresholds and a custom edge width survive refreshes and saved reopening without automatic retuning',async t=>{
  const image=goldLogoImage(),p=platform(t,{loadImage:async()=>image}),settings={
    mode:'auto',threshold:221.5,toneEdgeWidth:2.5,autoMode:'dark',autoModeVersion:2,edgeRefinement:'fine',
  },before=structuredClone(settings);
  await p.editor.open({source:'manual-gold-recipe',settings,token:{}});
  assert.equal(Number(p.controls.get('cutoutThreshold').value),221.5);
  p.set('cutoutThreshold',210.5,'input');p.controls.get('cutoutThreshold').dispatch('change');
  p.set('cutoutPaintColor','#203040','input');p.controls.get('cutoutPaintColor').dispatch('change');
  p.set('cutoutAlpha',150,'input');p.controls.get('cutoutAlpha').dispatch('change');
  p.set('cutoutZoom',2);p.controls.get('cutoutOverlay').dispatch('change');
  assert.equal(Number(p.controls.get('cutoutThreshold').value),210.5);
  await p.click('cutoutApply');const saved=p.applied[0];assert.equal(saved.settings.threshold,210.5);assert.equal(saved.settings.toneEdgeWidth,2.5);
  await p.editor.open({source:saved.source,settings:saved.settings,token:{}});await p.click('cutoutApply');
  assert.equal(p.applied[1].settings.threshold,210.5);assert.equal(p.applied[1].settings.toneEdgeWidth,2.5);assert.deepEqual(p.output(p.applied[1]),p.output(saved));
  assert.deepEqual(settings,before);assert.deepEqual(p.errors,[]);
});

test('reset learns the source again once, retains the selected appearance, and undo restores the old cropped recipe',async t=>{
  const image=goldLogoImage(),p=platform(t,{loadImage:async()=>image}),settings={
    mode:'auto',threshold:180,toneEdgeWidth:3,crop:{x:4,y:4,width:54,height:32},eraseRects:[{x:8,y:6,width:3,height:3}],manualStrokes:[],
  },before=structuredClone(settings);
  await p.editor.open({source:'reset-gold',settings,appearanceMode:'color',token:{}});
  assert.equal(p.controls.get('cutoutApply').disabled,true);p.click('cutoutReset');
  const learned=Number(p.controls.get('cutoutThreshold').value);assert.ok(learned>192&&learned<255);assert.equal(p.controls.get('cutoutApply').disabled,false);
  assert.equal(p.controls.get('cutoutAppearanceMode').value,'color');
  p.click('cutoutUndo');assert.equal(Number(p.controls.get('cutoutThreshold').value),180);assert.equal(p.controls.get('cutoutApply').disabled,true);
  assert.deepEqual([p.controls.get('cutoutPreview').width,p.controls.get('cutoutPreview').height],[54,32]);
  p.click('cutoutRedo');await p.click('cutoutApply');const saved=p.applied[0];
  assert.equal(saved.settings.threshold,learned);assert.deepEqual(saved.settings.crop,{x:0,y:0,width:64,height:40});assert.deepEqual(saved.settings.eraseRects,[]);assert.deepEqual(saved.settings.manualStrokes,[]);
  assert.equal(saved.appearanceMode,'color');assert.deepEqual(settings,before);assert.deepEqual(p.errors,[]);
});

test('blank tracing disables re-detection and keeps its intentional empty base until the operator turns it off',async t=>{
  const image=goldLogoImage(),p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'blank-gold',settings:{mode:'auto',threshold:180,blankBase:true},token:{}});
  assert.equal(p.controls.get('cutoutAutoDetect').disabled,true);assert.match(p.controls.get('cutoutStatus').textContent,/空白底稿/);
  p.click('cutoutAutoDetect');assert.equal(Number(p.controls.get('cutoutThreshold').value),180);assert.equal(p.controls.get('cutoutApply').disabled,true);
  p.controls.get('cutoutBlank').checked=false;p.controls.get('cutoutBlank').dispatch('change');
  assert.equal(p.controls.get('cutoutAutoDetect').disabled,false);p.click('cutoutAutoDetect');assert.equal(p.controls.get('cutoutApply').disabled,false);assert.deepEqual(p.errors,[]);
});

test('explicit re-detection samples the retained crop and current alpha filter rather than outside or faint artwork',async t=>{
  const image={naturalWidth:30,naturalHeight:12,data:new Uint8ClampedArray(30*12*4).fill(255)};
  for(let y=3;y<9;y++)for(let x=2;x<10;x++)image.data.set([245,193,31,255],(y*30+x)*4);
  for(let y=3;y<9;y++){
    image.data.set([248,248,248,100],(y*30+12)*4);
    for(let x=20;x<27;x++)image.data.set([248,248,248,255],(y*30+x)*4);
  }
  const p=platform(t,{loadImage:async()=>image}),crop={x:0,y:0,width:15,height:12};
  await p.editor.open({source:'cropped-gold-with-faint-distractor',settings:{mode:'auto',threshold:180,alphaThreshold:200,crop},token:{}});
  assert.equal(p.controls.get('cutoutApply').disabled,true);p.click('cutoutAutoDetect');
  const threshold=Number(p.controls.get('cutoutThreshold').value);assert.ok(threshold>215&&threshold<235,'outside pale-gray art and alpha-rejected pixels must not drive the gold threshold near white');
  const mask=p.controls.get('cutoutPreview').bitmap;assert.deepEqual([mask.width,mask.height],[15,12]);assert.equal(p.alpha(mask,3,4),255);assert.equal(p.alpha(mask,12,4),0);
  await p.click('cutoutApply');assert.deepEqual(p.applied[0].settings.crop,crop);assert.equal(p.applied[0].settings.alphaThreshold,200);assert.deepEqual(p.errors,[]);
});

test('a nearly empty legacy gold mask still offers re-detection when a dark speck passes its old threshold',async t=>{
  const image=goldLogoImage();image.data.set([0,0,0,255],(1*64+1)*4);
  const p=platform(t,{loadImage:async()=>image});
  await p.editor.open({source:'old-gold-with-dark-speck',settings:{mode:'auto',threshold:180,autoMode:'dark',autoModeVersion:2,edgeRefinement:'fine'},token:{}});
  const initial=p.controls.get('cutoutPreview').bitmap;
  assert.equal(inkCount(initial),1);assert.equal(p.alpha(initial,1,1),255);assert.equal(p.alpha(initial,10,10),0);
  assert.equal(p.controls.get('cutoutAutoDetect').hidden,false,'one surviving speck must not conceal the recovery action');
  p.click('cutoutAutoDetect');const recovered=structuredClone(p.controls.get('cutoutPreview').bitmap),learned=Number(p.controls.get('cutoutThreshold').value);
  assert.ok(learned>192&&learned<255);assert.equal(p.alpha(recovered,10,10),255);assert.equal(p.alpha(recovered,0,0),0);assert.equal(p.alpha(recovered,25,20),0);
  assert.equal(p.controls.get('cutoutAutoDetect').hidden,true,'the restored gold artwork is no longer nearly blank');
  p.click('cutoutUndo');assert.equal(Number(p.controls.get('cutoutThreshold').value),180);assert.deepEqual(p.controls.get('cutoutPreview').bitmap,initial);assert.equal(p.controls.get('cutoutAutoDetect').hidden,false);
  p.click('cutoutRedo');assert.deepEqual(p.controls.get('cutoutPreview').bitmap,recovered);assert.deepEqual(p.errors,[]);
});
