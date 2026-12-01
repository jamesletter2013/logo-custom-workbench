import test from 'node:test';
import assert from 'node:assert/strict';
import {createTemporaryProductEditor} from '../web/temporary-product-editor.js';

function photo(width=40,height=30){
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let y=8;y<22&&y<height;y++)for(let x=10;x<30&&x<width;x++)data.set([185,135,75,255],(y*width+x)*4);
  if(width>16&&height>13)data.set([20,20,20,255],(12*width+15)*4);
  return{naturalWidth:width,naturalHeight:height,data};
}
function platform(t,options={}){
  const keys=['document','ImageData','requestAnimationFrame','cancelAnimationFrame','URL'],originals=Object.fromEntries(keys.map(key=>[key,globalThis[key]]));
  const controls=new Map(),files=new Map(),frames=new Map(),used=[],errors=[],revoked=[];let dialog,urlId=0,frameId=0;
  function element(tag){
    const el={tagName:tag.toUpperCase(),id:'',type:'',value:'',textContent:'',disabled:false,open:false,width:640,height:420,style:{},listeners:{},
      addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);},setAttribute(name,value){this[name]=value;},
      matches(){return this.tagName==='INPUT'&&this.type!=='file';},
      dispatch(type,values={}){const event={button:0,pointerId:1,target:this,currentTarget:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...values};for(const fn of this.listeners[type]||[])fn(event);this['on'+type]?.(event);return event;},
      setPointerCapture(){},showModal(){this.open=true;},close(){this.open=false;this.dispatch('close');},
      querySelector(selector){return controls.get(selector.slice(1));},querySelectorAll(){return [...controls.values()].filter(child=>['INPUT','BUTTON'].includes(child.tagName));},
      getBoundingClientRect(){return{left:10,top:20,width:240,height:240*this.height/this.width};},
      getContext(){return this.context??={target:this,
        drawImage(source){const input=source.bitmap||source.context?.target.bitmap||source,sw=input.width||source.naturalWidth,sh=input.height||source.naturalHeight,data=input.data;if(!data)return;const width=this.target.width,height=this.target.height,output=new Uint8ClampedArray(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const sx=Math.min(sw-1,Math.floor(x*sw/width)),sy=Math.min(sh-1,Math.floor(y*sh/height));output.set(data.slice((sy*sw+sx)*4,(sy*sw+sx+1)*4),(y*width+x)*4);}this.target.bitmap={width,height,data:output};},
        getImageData(){return{width:this.target.bitmap.width,height:this.target.bitmap.height,data:this.target.bitmap.data.slice()};},
        putImageData(pixels){this.target.bitmap={width:pixels.width,height:pixels.height,data:pixels.data.slice()};},fillRect(){},strokeRect(){},
      };},
      toDataURL(type){assert.equal(type,'image/png');const bitmap=this.bitmap;return'data:image/png;base64,'+Buffer.from(JSON.stringify({...bitmap,data:Array.from(bitmap.data)})).toString('base64');},
    };
    Object.defineProperty(el,'innerHTML',{set(html){for(const match of html.matchAll(/<([a-z]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)){const child=element(match[1]);child.id=match[3];child.type=/\btype="([^"]+)"/.exec(match[2])?.[1]||'';child.value=/\bvalue="([^"]*)"/.exec(match[2])?.[1]||'';controls.set(child.id,child);}}});return el;
  }
  globalThis.document={createElement:element,body:{append(value){dialog=value;}}};
  globalThis.ImageData=class{constructor(data,width,height){Object.assign(this,{data,width,height});}};
  globalThis.requestAnimationFrame=fn=>{frames.set(++frameId,fn);return frameId;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
  globalThis.URL={createObjectURL(file){const url='test-file:'+ ++urlId;files.set(url,file);return url;},revokeObjectURL(url){revoked.push(url);}};
  const editor=createTemporaryProductEditor({loadImage:url=>options.loadImage?options.loadImage(files.get(url),url):Promise.resolve(files.get(url).image),onUse:async payload=>{used.push(payload);return options.onUse?.(payload);},onError:error=>errors.push(error)});
  t.after(()=>{editor.close();for(const key of keys){if(originals[key]===undefined)delete globalThis[key];else globalThis[key]=originals[key];}});
  const click=id=>controls.get(id).onclick(),set=(id,value,type='input')=>{controls.get(id).value=String(value);return controls.get(id).dispatch(type);};
  const pointer=(type,x,y)=>{const canvas=controls.get('temporaryProductSource'),rect=canvas.getBoundingClientRect();return canvas.dispatch(type,{clientX:rect.left+x/canvas.width*rect.width,clientY:rect.top+y/canvas.height*rect.height});};
  const select=(x,y,right,bottom)=>{pointer('pointerdown',x,y);pointer('pointerup',right,bottom);};
  const upload=file=>controls.get('temporaryProductFile').onchange({target:{files:[file]}});
  const paste=async(file,values={})=>{const event=dialog.dispatch('paste',{clipboardData:{items:[{kind:'file',type:file.type,getAsFile:()=>file}]},...values});await new Promise(resolve=>setImmediate(resolve));return event;};
  const bitmap=()=>controls.get('temporaryProductPreview').bitmap,output=payload=>JSON.parse(Buffer.from(payload.imageDataUrl.split(',')[1],'base64').toString());
  return{editor,controls,used,errors,revoked,click,set,pointer,select,upload,paste,bitmap,output,get dialog(){return dialog;}};
}
const file=(image=photo(),overrides={})=>({name:'临时商品.png',type:'image/png',size:200,image,...overrides});
const rgba=(bitmap,x,y)=>Array.from(bitmap.data.slice((y*bitmap.width+x)*4,(y*bitmap.width+x+1)*4));

test('upload, crop, background attempt and use freeze one transparent PNG while preserving the original product print',async t=>{
  const p=platform(t);await p.editor.open();assert.equal(p.controls.get('temporaryProductUse').disabled,true);
  await p.upload(file());p.select(8,6,32,24);p.click('temporaryProductAuto');
  const bitmap=p.bitmap();assert.deepEqual([bitmap.width,bitmap.height],[24,18]);assert.equal(rgba(bitmap,0,0)[3],0);
  assert.deepEqual(rgba(bitmap,7,6),[20,20,20,255],'the original printed mark is preserved, not treated as background');assert.deepEqual(rgba(bitmap,10,10),[185,135,75,255]);
  p.set('temporaryProductName','急用木托盘');await p.click('temporaryProductUse');
  assert.equal(p.used.length,1);assert.equal(p.used[0].name,'急用木托盘');assert.ok(p.used[0].imageDataUrl.startsWith('data:image/png;base64,'));
  assert.deepEqual(p.output(p.used[0]),{...bitmap,data:Array.from(bitmap.data)});assert.equal(p.dialog.open,false);assert.equal(p.revoked.length,1);assert.deepEqual(p.errors,[]);
});

test('erase and restore rectangles use original coordinates and can be undone after the crop',async t=>{
  const p=platform(t);await p.editor.open({file:file()});p.select(8,6,32,24);p.click('temporaryProductAuto');
  p.click('temporaryProductErase');p.select(14,10,20,16);assert.equal(rgba(p.bitmap(),8,6)[3],0);
  p.click('temporaryProductRestore');p.select(16,12,19,15);assert.deepEqual(rgba(p.bitmap(),8,6),[185,135,75,255]);
  p.click('temporaryProductUndo');assert.equal(rgba(p.bitmap(),8,6)[3],0);
  p.click('temporaryProductUndo');assert.equal(rgba(p.bitmap(),8,6)[3],255);
  assert.deepEqual(p.errors,[]);
});

test('using the cropped original is an immediate fallback that restores original RGB and alpha',async t=>{
  const image=photo();image.data.set([180,200,220,80],(7*40+9)*4);
  const p=platform(t);await p.editor.open({file:file(image)});p.select(8,6,32,24);p.click('temporaryProductAuto');
  p.click('temporaryProductErase');p.select(14,10,20,16);
  p.click('temporaryProductOriginal');
  assert.deepEqual(rgba(p.bitmap(),0,0),[255,255,255,255]);assert.deepEqual(rgba(p.bitmap(),1,1),[180,200,220,80]);assert.deepEqual(rgba(p.bitmap(),8,6),[185,135,75,255]);
  assert.match(p.controls.get('temporaryProductStatus').textContent,/使用框选原图/);await p.click('temporaryProductUse');assert.equal(p.used.length,1);assert.deepEqual(p.errors,[]);
});

test('paste is handled only inside the open dialog and never consumes text-name editing',async t=>{
  const p=platform(t);await p.editor.open();
  const editable=await p.paste(file(),{target:p.controls.get('temporaryProductName')});assert.equal(editable.defaultPrevented,false);assert.equal(p.controls.get('temporaryProductUse').disabled,true);
  const pasted=await p.paste(file());assert.equal(pasted.defaultPrevented,true);assert.equal(p.controls.get('temporaryProductUse').disabled,false);
  p.editor.close();const closed=await p.paste(file());assert.equal(closed.defaultPrevented,false);assert.deepEqual(p.errors,[]);
});

test('invalid file types and oversized uploads preserve the current image instead of replacing it',async t=>{
  const p=platform(t);await p.editor.open({file:file()});const before=structuredClone(p.bitmap());
  await p.upload(file(photo(),{type:'image/gif'}));await p.upload(file(photo(),{size:25*1024*1024+1}));
  assert.equal(p.errors.length,2);assert.deepEqual(p.bitmap(),before);assert.equal(p.controls.get('temporaryProductUse').disabled,false);
});

test('large images are proportionally reduced to a 2400-pixel edge without losing transparency',async t=>{
  const image=photo(3000,6);for(let x=0;x<3000;x++)image.data[(x*4)+3]=0;
  const p=platform(t);await p.editor.open({file:file(image)});
  assert.deepEqual([p.bitmap().width,p.bitmap().height],[2400,5]);assert.equal(rgba(p.bitmap(),100,0)[3],0);assert.equal(rgba(p.bitmap(),100,2)[3],255);
  await p.click('temporaryProductUse');assert.deepEqual([p.output(p.used[0]).width,p.output(p.used[0]).height],[2400,5]);assert.deepEqual(p.errors,[]);
});

test('a stale image load cannot replace a newer photo or reopen a closed dialog',async t=>{
  let resolve;const delayed=new Promise(done=>resolve=done),p=platform(t,{loadImage:upload=>upload.name==='slow.png'?delayed:Promise.resolve(upload.image)});
  await p.editor.open();const old=p.upload(file(photo(),{name:'slow.png'}));await p.upload(file(photo(10,8),{name:'new.png'}));resolve(photo());await old;
  assert.deepEqual([p.bitmap().width,p.bitmap().height],[10,8]);assert.equal(p.controls.get('temporaryProductName').value,'new');
  p.editor.close();assert.equal(p.dialog.open,false);assert.equal(p.controls.get('temporaryProductUse').disabled,true);assert.equal(p.used.length,0);assert.deepEqual(p.errors,[]);
});

test('saving freezes editing and cancellation until the host has accepted the temporary product',async t=>{
  let resolve;const p=platform(t,{onUse:()=>new Promise(done=>resolve=done)});await p.editor.open({file:file()});
  const pending=p.click('temporaryProductUse');for(const id of ['temporaryProductUse','temporaryProductFile','temporaryProductAuto','temporaryProductOriginal','temporaryProductCancel'])assert.equal(p.controls.get(id).disabled,true,id);
  p.click('temporaryProductCancel');assert.equal(p.dialog.open,true);assert.equal(p.dialog.dispatch('cancel').defaultPrevented,true);p.editor.close();assert.equal(p.dialog.open,true);
  const paste=await p.paste(file());assert.equal(paste.defaultPrevented,false);assert.equal(p.used.length,1);
  resolve();await pending;assert.equal(p.dialog.open,false);assert.deepEqual(p.errors,[]);
});

test('an unsafe automatic attempt falls back to the original and a failed host save can be retried',async t=>{
  let fail=true;const p=platform(t,{onUse:async()=>{if(fail)throw new Error('本机保存失败');}}),image=photo(8,8);
  await p.editor.open({file:file(image)});p.click('temporaryProductAuto');assert.equal(p.controls.get('temporaryProductUse').disabled,false);assert.deepEqual(rgba(p.bitmap(),0,0),[255,255,255,255]);
  p.click('temporaryProductOriginal');assert.equal(p.controls.get('temporaryProductUse').disabled,false);
  await p.click('temporaryProductUse');assert.equal(p.dialog.open,true);assert.equal(p.controls.get('temporaryProductUse').disabled,false);assert.equal(p.errors.length,1);
  fail=false;await p.click('temporaryProductUse');assert.equal(p.dialog.open,false);assert.equal(p.used.length,2);
});
