import {FOOD_MOTIF_CATEGORIES,FOOD_MOTIFS,foodMotifSvg} from './food-motifs.js?v=b8cd51560230';

let pickerSequence=0;

/** A native dialog keeps keyboard focus inside the pattern library. */
export function createFoodMotifPicker({onChoose,onError=()=>{}}={}){
  if(typeof onChoose!=='function')throw new Error('缺少图案选择处理');
  const make=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
  const dialog=make('dialog','food-motif-dialog');
  const title=make('h2','food-motif-title',`餐饮小图案 · ${FOOD_MOTIFS.length}款`);title.id=`food-motif-title-${++pickerSequence}`;
  dialog.setAttribute('aria-labelledby',title.id);
  const head=make('div','food-motif-head'),search=make('input','food-motif-search');
  search.type='search';search.placeholder='搜索图案';search.setAttribute('aria-label','搜索餐饮图案');
  const dismiss=make('button','food-motif-close','×');dismiss.type='button';dismiss.setAttribute('aria-label','关闭餐饮图案库');
  head.append(title,search,dismiss);
  const categories=make('div','food-motif-categories');categories.setAttribute('role','group');categories.setAttribute('aria-label','餐饮类别');
  const grid=make('div','food-motif-grid');grid.setAttribute('aria-label','可选餐饮图案');
  const status=make('p','food-motif-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.hidden=true;
  const toolbar=make('div','food-motif-toolbar');toolbar.append(head,categories);
  dialog.append(toolbar,grid,status);document.body.append(dialog);
  const previewMarkup=new Map();
  let category='',token=null,applying=false,session=0,opener=null;
  const categoryButtons=[{id:'',name:'全部'},...FOOD_MOTIF_CATEGORIES].map(item=>{
    const button=make('button','food-motif-category',item.name);button.type='button';button.dataset.category=item.id;
    button.onclick=()=>{if(applying)return;category=item.id;render();};categories.append(button);return button;
  });
  function controlsDisabled(value){dialog.querySelectorAll('button,input').forEach(node=>{node.disabled=value;});dialog.setAttribute('aria-busy',String(value));}
  function render(){
    const query=search.value.trim().normalize('NFKC').toLocaleLowerCase();
    categoryButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.category===category)));
    const visible=FOOD_MOTIFS.filter(item=>{
      if(category&&item.category!==category)return false;
      const categoryName=FOOD_MOTIF_CATEGORIES.find(entry=>entry.id===item.category)?.name||'';
      const terms=[item.name,categoryName,...(Array.isArray(item.keywords)?item.keywords:[item.keywords||''])].join(' ').normalize('NFKC').toLocaleLowerCase();
      return !query||terms.includes(query);
    });
    grid.replaceChildren(...visible.map(item=>{
      const button=make('button','food-motif-card');button.type='button';button.dataset.motifId=item.id;button.setAttribute('aria-label',`添加${item.name}`);
      const preview=make('span','food-motif-preview');preview.setAttribute('aria-hidden','true');if(!previewMarkup.has(item.id))previewMarkup.set(item.id,foodMotifSvg(item.id));preview.innerHTML=previewMarkup.get(item.id);
      button.append(preview,make('span','food-motif-name',item.name));button.onclick=()=>choose(item.id);return button;
    }));
    if(!visible.length){
      const empty=make('div','food-motif-empty'),message=make('p','','没有找到图案'),reset=make('button','food-motif-reset','清除筛选');reset.type='button';
      reset.onclick=()=>{if(applying)return;category='';search.value='';render();search.focus();};empty.append(message,reset);grid.append(empty);
    }
    dialog.scrollTop=0;controlsDisabled(applying);
  }
  async function choose(id){
    if(applying||!dialog.open)return;
    const current=session,payload={id,token};applying=true;status.hidden=true;controlsDisabled(true);
    try{
      await onChoose(payload);
      if(current!==session)return;
      finishClose();
    }catch(error){
      if(current!==session)return;
      status.textContent=error?.message||'图案添加失败，请重试';status.hidden=false;onError(error);
    }finally{
      if(current===session){applying=false;controlsDisabled(false);}
    }
  }
  function finishClose(){
    if(!dialog.open)return;
    session++;token=null;applying=false;dialog.close();controlsDisabled(false);
    if(opener?.isConnected!==false)opener?.focus?.();opener=null;
  }
  search.addEventListener('input',()=>{if(!applying)render();});
  dismiss.onclick=()=>{if(!applying)finishClose();};
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!applying)finishClose();});
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog||applying)return;
    const box=dialog.getBoundingClientRect();
    if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)finishClose();
  });
  return {
    open(options={}){
      if(applying)return false;
      if(!dialog.open)opener=document.activeElement;
      session++;token=options.token??null;category='';search.value='';status.hidden=true;render();
      if(!dialog.open)dialog.showModal();dialog.scrollTop=0;search.focus();return true;
    },
    close:finishClose,
    destroy(){finishClose();dialog.remove();},
  };
}
