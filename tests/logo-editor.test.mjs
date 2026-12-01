import test from 'node:test';
import assert from 'node:assert/strict';
import {createLogoEditor} from '../web/logo-editor.js';

function platform(t,{onApply,loadImage}={}){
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
    Object.defineProperty(el,'innerHTML',{set(html){for(const m of html.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){const child=element(m[1]);child.id=m[3];child.checked=/\bchecked\b/.test(m[2]);const value=/\bvalue="([^"]*)"/.exec(m[2]);if(value)child.value=value[1];if(['cutoutSource','cutoutPreview'].includes(child.id)){const wrap=scrolls[child.id==='cutoutPreview'?1:0];child.parentElement=wrap;wrap.canvas=child;}controls.set(child.id,child);}}});
    return el;
  }
  globalThis.document={createElement:element,body:{append:el=>dialog=el}};
  globalThis.ImageData=class{constructor(data,width,height){Object.assign(this,{data,width,height});}};
  globalThis.requestAnimationFrame=fn=>{frames.set(++nextFrame,fn);return nextFrame;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
  const editor=createLogoEditor({loadImage:loadImage||(async()=>image),onApply:async payload=>{applied.push(payload);return onApply?.(payload);},onError:error=>errors.push(error)});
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
  const submitted=p.click('cutoutApply');assert.equal(p.controls.get('cutoutApply').disabled,true);assert.equal(p.controls.get('cutoutCancel').disabled,true);assert.equal(p.controls.get('cutoutFlip').disabled,true);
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
