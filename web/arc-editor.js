import {curveTrace,validateArc,maxArcAngle,arcPoint,arcSagitta,angleFromSagitta} from './arc-core.js?v=61419bb55483';

const RAD=Math.PI/180;
const clone=value=>structuredClone(value);
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));

export function createArcEditor({canvas,getState,onChange,onFinish,onBusy,prepareText,onError}){
  const toolbar=document.querySelector('.editor-tools'),button=document.createElement('button');button.id='toolArc';button.type='button';button.className='editor-tool-button';button.textContent='弧形排版';button.setAttribute('aria-pressed','false');toolbar.querySelector('.editor-tool-help')?.before(button);
  const controls=document.createElement('div');controls.className='arc-controls';controls.hidden=true;controls.innerHTML='<label>弧度<input id="arcAngle" aria-label="弧度" type="range" min="-150" max="150" step="1"><output id="arcAngleValue"></output></label><button id="arcFlip" class="editor-tool-button" type="button">切换方向</button><button id="arcStraight" class="editor-tool-button" type="button">恢复直排</button><p id="arcHelp">拖两端调整范围，拖中点调整弧度；拖动图案可移动整组。尺寸为当前弯排后的外框。</p>';toolbar.after(controls);
  const $=id=>controls.querySelector('#'+id);let active=false,gesture=null,preparing=false,lastId=null;
  const state=()=>getState();
  function sync(){
    const s=state(),id=s.object?.id;if(id!==lastId){active=false;gesture=null;lastId=id;}
    const arc=validateArc(s.object?.placement?.arc);button.disabled=preparing||s.busy||!s.sourceTrace;button.setAttribute('aria-pressed',String(active));controls.hidden=!active||!arc;
    if(arc){const limit=Math.floor(maxArcAngle(arc.designRatio,arc.mode));$('arcAngle').min=-limit;$('arcAngle').max=limit;$('arcAngle').value=arc.angle;$('arcAngleValue').textContent=Math.round(arc.angle)+'°';$('arcHelp').textContent=(arc.mode==='glyphs'?'文字逐字沿弧排列。':'图片 LOGO 整体弯曲。')+'拖两端调整范围，拖中点调整弧度；尺寸为当前弯排后的外框，PLT同步输出弧形轮廓。';}
    for(const el of controls.querySelectorAll('input,button'))el.disabled=preparing||s.busy||(!s.trace&&el.id!=='arcStraight');
  }
  const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-9*Math.max(1,Math.abs(a),Math.abs(b));
  function samePlacement(a,b){
    if(!a||!b||!['x','y','widthMm','heightMm','rotation'].every(k=>near(a[k],b[k])))return false;
    const aa=validateArc(a.arc),bb=validateArc(b.arc);return !aa||!bb?aa===bb:aa.mode===bb.mode&&near(aa.angle,bb.angle)&&near(aa.designRatio,bb.designRatio);
  }
  function notify(placement,reason,mark=true){if(samePlacement(state().object?.placement,placement))return false;onChange(placement,reason,mark);sync();return true;}
  // Use the same photo transform as drawing and hit-testing. A millimetre frame
  // does not pin the visible chord when photo X/Y scales differ and ink rotates.
  function photoArcFrame(s,b){
    const g=s.geometry;if(!g||!s.photoFrame)throw new Error('请等待产品照片加载完成后再调整弧形。');
    const scaleX=g.width/b.width,scaleY=g.height/b.height,c=Math.cos(g.angle),sn=Math.sin(g.angle),dx=(b.minX+b.width/2)*scaleX,dy=(b.minY+b.height/2)*scaleY;
    return {x:g.cx-dx*c+dy*sn,y:g.cy-dx*sn-dy*c,scaleX,scaleY,angle:g.angle,rotation:s.object.placement.rotation};
  }
  function placePhotoFrame(p,frame,b,s){
    const a=s.geometry?.area,base=s.photoFrame;if(!a||!base)throw new Error('请等待产品照片加载完成后再调整弧形。');
    const c=Math.cos(frame.angle),sn=Math.sin(frame.angle),dx=(b.minX+b.width/2)*frame.scaleX,dy=(b.minY+b.height/2)*frame.scaleY;
    const px=frame.x+dx*c-dy*sn-a.cx,py=frame.y+dx*sn+dy*c-a.cy,ca=Math.cos(a.angle),sa=Math.sin(a.angle);
    return {...p,widthMm:b.width*frame.scaleX/base.scaleX,heightMm:b.height*frame.scaleY/base.scaleY,x:(px*ca+py*sa)/base.scaleX,y:(-px*sa+py*ca)/base.scaleY,rotation:frame.rotation};
  }
  async function enable(){
    const s=state();if(s.busy||preparing||!s.sourceTrace)return;
    if(s.object.placement.arc?.enabled){active=!active;lastId=s.object.id;sync();onFinish();return;}
    const object=s.object,token={projectId:s.projectId,objectId:object.id,data:object.logoData};preparing=true;onBusy(true);sync();
    try{
      if(object.logoSource==='text'&&!object.textLogo?.arcGlyphs){
        const layout=await prepareText(object.textLogo,object.logoData),current=state();
        if(current.projectId!==token.projectId||current.object?.id!==token.objectId||current.object.logoData!==token.data)return;
        object.textLogo.arcGlyphs=layout;
      }
      const current=state();if(current.projectId!==token.projectId||current.object?.id!==token.objectId||current.object.logoData!==token.data)return;
      const p=clone(object.placement),mode=object.logoSource==='text'?'glyphs':'warp',designRatio=p.heightMm/p.widthMm,angle=Math.min(35,maxArcAngle(designRatio,mode));
      if(angle<.1)throw new Error('图案比例过窄，请先调整宽高再开启弧形排版。');
      const arc={enabled:true,mode,angle,designRatio},straight=curveTrace(current.sourceTrace,{...arc,angle:0},object.textLogo?.arcGlyphs),next=curveTrace(current.sourceTrace,arc,object.textLogo?.arcGlyphs),frame=photoArcFrame(current,straight.bounds);
      active=true;lastId=object.id;notify({...placePhotoFrame(p,frame,next.bounds,current),arc},'已开启弧形排版');
    }catch(error){onError(error);}finally{preparing=false;onBusy(false);sync();onFinish();}
  }
  function changeAngle(angle,mark=true,frameOverride=null){
    const s=state(),p=s.object?.placement,old=validateArc(p?.arc);if(!old||!s.sourceTrace)return;if(!s.trace)throw new Error('请先恢复直排，整理原稿后重新开启弧形排版。');
    const arc={...old,angle:clamp(angle,-maxArcAngle(old.designRatio,old.mode),maxArcAngle(old.designRatio,old.mode))},next=curveTrace(s.sourceTrace,arc,s.object.textLogo?.arcGlyphs),frame=frameOverride||photoArcFrame(s,s.trace.bounds);
    return notify({...placePhotoFrame(p,frame,next.bounds,s),arc},'弧形排版已调整',mark);
  }
  button.onclick=()=>enable();$('arcAngle').oninput=()=>{try{changeAngle(Number($('arcAngle').value));}catch(error){onError(error);}};
  $('arcFlip').onclick=()=>{try{const arc=state().object?.placement.arc;if(arc)changeAngle(-arc.angle||-Math.min(35,maxArcAngle(arc.designRatio,arc.mode)));}catch(error){onError(error);}};
  $('arcStraight').onclick=()=>{
    try{const s=state(),p=s.object?.placement,arc=validateArc(p?.arc);if(!arc)return;const straight=curveTrace(s.sourceTrace,{...arc,angle:0},s.object.textLogo?.arcGlyphs),next=s.trace?placePhotoFrame(p,photoArcFrame(s,s.trace.bounds),straight.bounds,s):{...p,heightMm:p.widthMm*arc.designRatio};delete next.arc;active=false;notify(next,'已恢复直排');onFinish();}catch(error){onError(error);}
  };
  function toPhoto(point,g,b){const x=(point[0]-b.minX-b.width/2)/b.width*g.width,y=(point[1]-b.minY-b.height/2)/b.height*g.height,c=Math.cos(g.angle),s=Math.sin(g.angle);return {x:g.cx+x*c-y*s,y:g.cy+x*s+y*c};}
  function fromPhoto(point,g,b){const dx=point.x-g.cx,dy=point.y-g.cy,c=Math.cos(g.angle),s=Math.sin(g.angle);return {x:(dx*c+dy*s)/g.width*b.width+b.minX+b.width/2,y:(-dx*s+dy*c)/g.height*b.height+b.minY+b.height/2};}
  function handles(s){const arc=validateArc(s.object?.placement.arc),g=s.geometry,b=s.trace?.bounds;if(!active||!arc||!g||!b)return [];return [[-.5,0,'start'],[0,arcSagitta(arc.angle),'middle'],[.5,0,'end']].map(([x,y,id])=>({...toPhoto([x,y],g,b),id}));}
  function pointer(event,s){const r=canvas.getBoundingClientRect();return {x:(event.clientX-r.left-s.scene.ox)/s.scene.scale,y:(event.clientY-r.top-s.scene.oy)/s.scene.scale};}
  function nearest(point,s){return handles(s).map(h=>({...h,d:Math.hypot(h.x-point.x,h.y-point.y)})).sort((a,b)=>a.d-b.d)[0];}
  function consume(event){event.preventDefault();event.stopImmediatePropagation();}
  canvas.addEventListener('pointerdown',event=>{
    const s=state();if(!active||s.busy||!s.scene||!s.geometry)return;const p=pointer(event,s),hit=nearest(p,s);if(!hit||hit.d>12/s.scene.scale)return;
    gesture={id:hit.id,point:p,g:clone(s.geometry),trace:s.trace,source:s.sourceTrace,placement:clone(s.object.placement),objectId:s.object.id,frame:photoArcFrame(s,s.trace.bounds),moved:false,grab:{x:p.x-hit.x,y:p.y-hit.y},opposite:handles(s).find(h=>h.id===(hit.id==='start'?'end':'start'))};canvas.focus({preventScroll:true});canvas.setPointerCapture(event.pointerId);consume(event);
  },true);
  canvas.addEventListener('pointermove',event=>{
    const s=state();if(!active||!s.scene)return;
    if(!gesture){if(s.dragging)return;const hit=nearest(pointer(event,s),s);if(hit&&hit.d<=12/s.scene.scale){canvas.style.cursor=hit.id==='middle'?'ns-resize':'crosshair';event.stopImmediatePropagation();}return;}
    if(s.object?.id!==gesture.objectId||s.busy){gesture=null;return;}
    consume(event);const raw=pointer(event,s),p={x:raw.x-gesture.grab.x,y:raw.y-gesture.grab.y},mark=!gesture.moved;
    if(!gesture.moved&&Math.hypot(raw.x-gesture.point.x,raw.y-gesture.point.y)<.5/s.scene.scale)return;
    try{
      let changed=false;
      if(gesture.id==='middle'){
        const local=fromPhoto(p,gesture.g,gesture.trace.bounds),arc=gesture.placement.arc;changed=changeAngle(angleFromSagitta(local.y,arc.designRatio,arc.mode),mark,gesture.frame);
      }else{
        const other=gesture.opposite,dx=(gesture.id==='end'?p.x-other.x:other.x-p.x),dy=(gesture.id==='end'?p.y-other.y:other.y-p.y),chord=Math.hypot(dx,dy),startChord=gesture.frame.scaleX;
        if(chord<8/s.scene.scale)return;
        const factor=chord/startChord,angle=Math.atan2(dy,dx),arc=gesture.placement.arc,b=gesture.trace.bounds;
        const frame={x:(p.x+other.x)/2,y:(p.y+other.y)/2,scaleX:gesture.frame.scaleX*factor,scaleY:gesture.frame.scaleY*factor,angle,rotation:(((angle-gesture.g.area.angle)/RAD+540)%360)-180};
        changed=notify({...placePhotoFrame(gesture.placement,frame,b,s),arc},'弧形范围已调整',mark);
      }
      if(changed)gesture.moved=true;
    }catch(error){gesture=null;onError(error);}
  },true);
  function end(event){if(!gesture)return;const moved=gesture.moved;gesture=null;event.stopImmediatePropagation();if(moved)onFinish();}
  canvas.addEventListener('pointerup',end,true);canvas.addEventListener('pointercancel',end,true);canvas.addEventListener('lostpointercapture',end,true);
  function draw(ctx,g,scale){
    const s=state(),arc=validateArc(s.object?.placement.arc);if(!active||!arc||!g)return;const b=s.trace.bounds;ctx.save();ctx.strokeStyle='#b94b15';ctx.fillStyle='#fff';ctx.lineWidth=1.5/scale;ctx.setLineDash([4/scale,3/scale]);ctx.beginPath();for(let i=0;i<=80;i++){const p=toPhoto(arcPoint(i/80-.5,0,arc.angle),g,b);if(i)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);}ctx.stroke();ctx.setLineDash([]);
    for(const h of handles({...s,geometry:g})){ctx.beginPath();ctx.arc(h.x,h.y,6/scale,0,Math.PI*2);ctx.fillStyle=h.id==='middle'?'#b94b15':'#fff';ctx.fill();ctx.stroke();}ctx.restore();
  }
  return {sync,draw,get active(){return active;},get dragging(){return !!gesture;},deactivate(){active=false;gesture=null;sync();},get preparing(){return preparing;}};
}
