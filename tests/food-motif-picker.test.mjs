import test from 'node:test';
import assert from 'node:assert/strict';
import {createFoodMotifPicker} from '../web/food-motif-picker.js';
import {FOOD_MOTIFS,FOOD_MOTIF_CATEGORIES} from '../web/food-motifs.js';

function platform(t,{onChoose}={}){
  const oldDocument=globalThis.document,chosen=[],errors=[];let dialog;
  const matches=(node,selector)=>selector.split(',').some(tag=>node.tagName===tag.toUpperCase());
  function element(tag){
    return {tagName:tag.toUpperCase(),children:[],dataset:{},listeners:{},value:'',open:false,disabled:false,isConnected:true,
      setAttribute(key,value){this[key]=value;},append(...children){this.children.push(...children);},replaceChildren(...children){this.children=[...children];},
      querySelectorAll(selector){return this.children.flatMap(child=>[...(matches(child,selector)?[child]:[]),...child.querySelectorAll(selector)]);},
      addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);},
      dispatch(type,values={}){const event={target:this,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...values};for(const fn of this.listeners[type]||[])fn(event);return event;},
      focus(){document.activeElement=this;},showModal(){this.open=true;},close(){this.open=false;},remove(){this.isConnected=false;},
      getBoundingClientRect(){return {left:10,top:10,right:500,bottom:500};},
    };
  }
  const opener=element('button');
  globalThis.document={activeElement:opener,createElement:element,body:{append(node){dialog=node;}}};
  const picker=createFoodMotifPicker({onChoose:async payload=>{chosen.push(payload);await onChoose?.(payload);},onError:error=>errors.push(error)});
  t.after(()=>{picker.destroy();if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;});
  const descendants=()=>{const gather=node=>[node,...node.children.flatMap(gather)];return gather(dialog);};
  const byClass=name=>descendants().find(node=>node.className===name),cards=()=>descendants().filter(node=>node.className==='food-motif-card');
  return {picker,chosen,errors,opener,cards,byClass,get dialog(){return dialog;},categories:()=>descendants().filter(node=>node.className==='food-motif-category')};
}

test('library filters the actual catalog by category and searchable name, then clears an empty search',t=>{
  const p=platform(t);p.picker.open();assert.equal(p.cards().length,FOOD_MOTIFS.length);
  const first=FOOD_MOTIF_CATEGORIES[0];p.categories().find(button=>button.dataset.category===first.id).onclick();
  assert.equal(p.cards().length,FOOD_MOTIFS.filter(motif=>motif.category===first.id).length);
  assert.equal(p.categories().find(button=>button.dataset.category===first.id)['aria-pressed'],'true');
  p.categories()[0].onclick();const search=p.byClass('food-motif-search');search.value=FOOD_MOTIFS[0].name;search.dispatch('input');
  assert.ok(p.cards().some(card=>card.dataset.motifId===FOOD_MOTIFS[0].id));
  search.value='找不到这个餐饮图案';search.dispatch('input');assert.equal(p.cards().length,0);
  p.byClass('food-motif-reset').onclick();assert.equal(search.value,'');assert.equal(p.cards().length,FOOD_MOTIFS.length);
});

test('one asynchronous selection carries its opening token and freezes controls until accepted',async t=>{
  let resolve;const p=platform(t,{onChoose:()=>new Promise(done=>resolve=done)}),token={projectId:'order-123',revision:4};p.picker.open({token});
  const card=p.cards()[0],pending=card.onclick();assert.deepEqual(p.chosen,[{id:card.dataset.motifId,token}]);
  assert.equal(p.dialog['aria-busy'],'true');assert.ok(p.dialog.querySelectorAll('button,input').every(node=>node.disabled));
  await card.onclick();assert.equal(p.chosen.length,1);assert.equal(p.dialog.dispatch('cancel').defaultPrevented,true);assert.equal(p.dialog.open,true);
  p.byClass('food-motif-close').onclick();assert.equal(p.dialog.open,true);
  resolve();await pending;assert.equal(p.dialog.open,false);assert.equal(document.activeElement,p.opener);assert.deepEqual(p.errors,[]);
});

test('a rejected selection remains open with its error and can be retried',async t=>{
  let fail=true;const p=platform(t,{onChoose:()=>{if(fail)throw new Error('当前产品已切换');}});p.picker.open();
  await p.cards()[0].onclick();assert.equal(p.dialog.open,true);assert.equal(p.errors.length,1);
  assert.equal(p.byClass('food-motif-status').textContent,'当前产品已切换');assert.equal(p.byClass('food-motif-status').hidden,false);
  assert.ok(p.dialog.querySelectorAll('button,input').every(node=>!node.disabled));
  fail=false;await p.cards()[1].onclick();assert.equal(p.dialog.open,false);assert.equal(p.chosen.length,2);
});

test('an older asynchronous selection cannot close a newly opened library',async t=>{
  let resolve;const p=platform(t,{onChoose:()=>new Promise(done=>resolve=done)});p.picker.open({token:'old'});
  const pending=p.cards()[0].onclick();p.picker.close();p.picker.open({token:'new'});resolve();await pending;
  assert.equal(p.dialog.open,true);assert.equal(p.dialog['aria-busy'],'false');assert.ok(p.dialog.querySelectorAll('button,input').every(node=>!node.disabled));
  const event=p.dialog.dispatch('cancel');assert.equal(event.defaultPrevented,true);assert.equal(p.dialog.open,false);
});
