import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextLogoEditor} from '../dist/text-logo.js';

test('font editor loads metadata lazily, uses exact faces, and preserves unavailable or rapidly changed selections',async t=>{
  const originals=Object.fromEntries(['document','FontFace','fetch'].map(key=>[key,globalThis[key]]));
  t.after(()=>{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
  const controls=new Map(),faces=[],drawnFonts=[],applied=[],errors=[];let dialog,fetches=0,releaseCustom;
  const customLoading=new Promise(resolve=>releaseCustom=resolve);
  const fixture={version:2,fonts:[
    {id:'sans-regular',family:'sans',fullName:'原黑体 常规',weight:400,url:'assets/fonts/sans.woff2',sha256:'a'.repeat(64),coverage:[[32,126],[0x4e00,0x9fff]]},
    {id:'customer-heavy-italic',family:'客户字库',familyName:'客户字体',fullName:'客户字体 Heavy Italic',sourceFile:'客户专用.otf',weight:900,style:'italic',url:'assets/fonts/custom.woff2',sha256:'b'.repeat(64),coverage:[[32,126],[0x4e00,0x9fff]],licenseUrl:'https://example.com/customer-license'},
  ]};
  function element(tagName){
    const el={tagName:tagName.toUpperCase(),value:'',textContent:'',disabled:false,hidden:false,children:[],listeners:{},width:800,height:420,open:false,
      addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);},
      dispatch(type){for(const fn of this.listeners[type]||[])fn({target:this});},
      replaceChildren(...children){this.children=children;},removeAttribute(name){delete this[name];},focus(){},
      showModal(){this.open=true;},close(){this.open=false;this.dispatch('close');},
      querySelector(selector){return controls.get(selector.slice(1));},
      querySelectorAll(){return [...controls.values()].filter(c=>['INPUT','TEXTAREA','SELECT','BUTTON'].includes(c.tagName));},
      getContext(){return this.context??={font:'',clearRect(){},fillRect(){},drawImage(){},setTransform(){},getImageData(){return {width:el.width,height:el.height,data:new Uint8ClampedArray(el.width*el.height*4)};},putImageData(){},measureText(){return {width:512,actualBoundingBoxLeft:0,actualBoundingBoxRight:480,actualBoundingBoxAscent:400,actualBoundingBoxDescent:0};},fillText(){drawnFonts.push(this.font);},strokeText(){drawnFonts.push(this.font);}};},
      toDataURL(){return 'data:image/png;base64,AA==';},
    };
    Object.defineProperty(el,'innerHTML',{set(html){for(const match of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"/g)){const child=element(match[1]);child.id=match[2];controls.set(child.id,child);}}});
    return el;
  }
  globalThis.document={createElement:tag=>element(tag),body:{append:el=>dialog=el},fonts:{add(){}}};
  globalThis.fetch=async url=>{fetches++;assert.match(String(url),/manifest\.json$/);return {ok:true,json:async()=>fixture};};
  globalThis.FontFace=class{
    constructor(family,url,descriptors){Object.assign(this,{family,url,descriptors});faces.push(this);}
    async load(){if(this.descriptors.weight==='900')await customLoading;return this;}
  };
  const editor=createTextLogoEditor({onApply:payload=>applied.push(payload),onError:error=>errors.push(error)}),tick=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
  t.after(()=>editor.close());

  editor.open({token:{id:1}});await tick();
  assert.equal(fetches,1);assert.equal(faces.length,0,'opening an empty draft must not download font files');
  assert.equal(controls.get('textLogoFont').value,'sans-regular');
  assert.equal(controls.get('textLogoWeight').value,'400');assert.equal(controls.get('textLogoWeight').disabled,true);
  controls.get('textLogoFontSearch').value='客户专用';controls.get('textLogoFontSearch').dispatch('input');
  assert.deepEqual(controls.get('textLogoFont').children.map(o=>o.value),['sans-regular','customer-heavy-italic']);
  assert.equal(faces.length,0,'searching must not preload fonts');

  editor.open({recipe:{content:'店名',fontId:'customer-heavy-italic',fontFamily:'stale family',weight:400},token:{id:2}});await tick();
  assert.equal(faces.length,1);assert.deepEqual(faces[0].descriptors,{weight:'900',style:'italic'});
  editor.close();editor.open({recipe:{content:'店名',fontFamily:'sans',weight:400},token:{id:3}});await tick();
  assert.equal(controls.get('textLogoFont').value,'sans-regular');assert.equal(controls.get('textLogoApply').disabled,false);
  releaseCustom();await tick();
  assert.equal(controls.get('textLogoFont').value,'sans-regular','late custom font result must not change the reopened editor');
  await controls.get('textLogoApply').onclick();
  assert.equal(applied[0].recipe.fontId,'sans-regular');assert.equal(applied[0].recipe.weight,400);

  const beforeMissing=faces.length;
  editor.open({recipe:{content:'冻结字样',fontId:'no-longer-installed',fontFamily:'已经删除的字体',weight:500},token:{id:4}});await tick();
  assert.equal(controls.get('textLogoFont').value,'no-longer-installed');assert.equal(controls.get('textLogoApply').disabled,true);
  assert.equal(controls.get('textLogoFont').children[0].disabled,true);assert.match(controls.get('textLogoStatus').textContent,/暂不可用/);
  assert.equal(faces.length,beforeMissing,'missing stored face must not fall back to another font');
  editor.close();assert.equal(applied.length,1,'cancel does not replace the previously committed artwork');

  editor.open({recipe:{content:'店名',fontId:'customer-heavy-italic',weight:400},token:{id:5}});await tick();
  assert.equal(controls.get('textLogoWeight').value,'900');assert.equal(controls.get('textFontLicense').href,'https://example.com/customer-license');
  controls.get('textLogoFontSearch').value='完全不匹配';controls.get('textLogoFontSearch').dispatch('input');
  assert.equal(controls.get('textLogoFont').value,'customer-heavy-italic');assert.deepEqual(controls.get('textLogoFont').children.map(o=>o.value),['customer-heavy-italic']);
  await controls.get('textLogoApply').onclick();
  assert.equal(applied[1].recipe.fontId,'customer-heavy-italic');assert.equal(applied[1].recipe.weight,900);assert.equal(applied[1].recipe.fontStyle,'italic');assert.equal(applied[1].recipe.fontFamily,'客户字库');
  assert.equal(applied[1].recipe.fontVersion,'b'.repeat(64));assert.ok(drawnFonts.some(font=>font.startsWith('italic 900 512px ')));assert.deepEqual(errors,[]);assert.equal(dialog.open,false);
});
