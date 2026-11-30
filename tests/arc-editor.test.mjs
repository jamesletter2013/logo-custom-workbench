import test from 'node:test';
import assert from 'node:assert/strict';
import {createArcEditor} from '../web/arc-editor.js';
import {curveTrace,arcSagitta,arcFrame} from '../web/arc-core.js';

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const raw={rings:[rect(0,0,100,20),rect(20,6,60,8)],bounds:{minX:0,minY:0,maxX:100,maxY:20,width:100,height:20}};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
function fixture(t,{placement={},photoFrame={}}={}){
  const original=globalThis.document;t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
  const controls=new Map();let button;
  const toolbar={querySelector(){return {before(el){button=el;}};},after(){}};
  const element=tag=>({tagName:tag.toUpperCase(),disabled:false,hidden:false,value:'',textContent:'',setAttribute(name,value){this[name]=value;},querySelector(selector){return controls.get(selector.slice(1));},querySelectorAll(){return [...controls.values()].filter(el=>['INPUT','BUTTON'].includes(el.tagName));},set innerHTML(html){for(const match of html.matchAll(/<([a-z]+)\b[^>]*\bid="([^"]+)"/g))controls.set(match[2],element(match[1]));}});
  globalThis.document={querySelector(){return toolbar;},createElement:element};
  const handlers={},canvas={addEventListener(name,fn){handlers[name]=fn;},getBoundingClientRect(){return {left:0,top:0};},focus(){},setPointerCapture(){}};
  let object={id:'test',logoData:'source',logoSource:'image',placement:{widthMm:100,heightMm:20,x:0,y:0,rotation:0,...placement}},busy=false,marks=0,finishes=0,errors=[],confirmed=false;
  const photo={scaleX:1,scaleY:1,angle:0,cx:0,cy:0,...photoFrame};
  const state=()=>{
    const trace=curveTrace(raw,object.placement.arc,object.textLogo?.arcGlyphs),p=object.placement,c=Math.cos(photo.angle),s=Math.sin(photo.angle);
    return {object,sourceTrace:raw,trace,geometry:{cx:photo.cx+p.x*photo.scaleX*c-p.y*photo.scaleY*s,cy:photo.cy+p.x*photo.scaleX*s+p.y*photo.scaleY*c,width:p.widthMm*photo.scaleX,height:p.heightMm*photo.scaleY,angle:photo.angle+p.rotation*Math.PI/180,area:{cx:photo.cx,cy:photo.cy,width:100,height:100,angle:photo.angle}},scene:{scale:1,ox:0,oy:0},photoFrame:photo,projectId:'project',busy,dragging:false};
  };
  const editor=createArcEditor({canvas,getState:state,onChange(p,reason,mark){object.placement=p;if(mark){marks++;confirmed=false;}},onFinish(){finishes++;},onBusy(value){busy=value;},onError(error){errors.push(error);},prepareText:async()=>{throw new Error('unexpected font request');}});
  const pointer=(type,x,y)=>{const event={clientX:x,clientY:y,pointerId:1,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;}};handlers[type](event);return event;};
  editor.sync();return {editor,controls,state,pointer,confirm(){confirmed=true;},get confirmed(){return confirmed;},get button(){return button;},get marks(){return marks;},get finishes(){return finishes;},errors};
}

function photoPoint(s,u,v=0){
  const g=s.geometry,b=s.trace.bounds;
  const px=s.object.placement.arc?.enabled?u:b.minX+(u+.5)*b.width,py=s.object.placement.arc?.enabled?v:b.minY+b.height/2+v*b.width;
  const x=(px-b.minX-b.width/2)/b.width*g.width,y=(py-b.minY-b.height/2)/b.height*g.height,c=Math.cos(g.angle),sn=Math.sin(g.angle);
  return {x:g.cx+x*c-y*sn,y:g.cy+x*sn+y*c};
}
const ends=s=>[-.5,.5].map(u=>photoPoint(s,u));
const sameEnds=(actual,expected)=>actual.forEach((p,i)=>{near(p.x,expected[i].x);near(p.y,expected[i].y);});

test('middle handle changes signed curvature while retaining chord endpoints and marking one revision per gesture',async t=>{
  const f=fixture(t);await f.button.onclick();assert.equal(f.errors.length,0);assert.equal(f.editor.active,true);const old=f.state(),arc=old.object.placement.arc;
  assert.equal(f.pointer('pointerdown',0,100*arcSagitta(arc.angle)).stopped,true);
  f.pointer('pointermove',0,30);f.pointer('pointermove',0,25);f.pointer('pointerup',0,25);
  near(f.state().object.placement.arc.angle,4*Math.atan(.5)*180/Math.PI);assert.equal(f.marks,2);
  const frame=arcFrame(f.state().object.placement,f.state().trace.bounds);near(frame.x,0);near(frame.y,0);near(frame.scaleX,100);near(frame.scaleY,100);
});
test('endpoint dragging changes span and rotation while pinning the other endpoint; straight restores the same reference',async t=>{
  const f=fixture(t);await f.button.onclick();f.pointer('pointerdown',-50,0);f.pointer('pointermove',-80,-10);f.pointer('pointerup',-80,-10);
  const s=f.state(),frame=arcFrame(s.object.placement,s.trace.bounds),a=frame.rotation*Math.PI/180;
  near(frame.x+frame.scaleX/2*Math.cos(a),50);near(frame.y+frame.scaleX/2*Math.sin(a),0);
  near(frame.x-frame.scaleX/2*Math.cos(a),-80);near(frame.y-frame.scaleX/2*Math.sin(a),-10);
  f.controls.get('arcStraight').onclick();assert.equal(f.state().object.placement.arc,undefined);near(f.state().object.placement.x,-15);near(f.state().object.placement.y,-5);assert.equal(f.editor.active,false);assert.deepEqual(f.errors,[]);
});
test('flip and zero curvature use the same stored frame and source is unchanged',async t=>{
  const f=fixture(t),before=structuredClone(raw);await f.button.onclick();const original=f.state().object.placement.arc.angle;
  f.controls.get('arcFlip').onclick();near(f.state().object.placement.arc.angle,-original);
  f.controls.get('arcAngle').value='0';f.controls.get('arcAngle').oninput();near(f.state().object.placement.heightMm,20);near(f.state().object.placement.widthMm,100);near(f.state().object.placement.x,0);near(f.state().object.placement.y,0);assert.deepEqual(raw,before);
});

test('a rejected first endpoint move does not consume the confirmation invalidation for the next valid move',async t=>{
  const f=fixture(t);await f.button.onclick();f.confirm();const before=structuredClone(f.state().object.placement),marks=f.marks;
  f.pointer('pointerdown',50,0);f.pointer('pointermove',-49,0);
  assert.equal(f.confirmed,true);assert.equal(f.marks,marks);assert.deepEqual(f.state().object.placement,before);
  f.pointer('pointermove',80,0);assert.equal(f.confirmed,false);assert.equal(f.marks,marks+1);assert.ok(f.state().object.placement.widthMm>120);
  f.pointer('pointermove',90,0);f.pointer('pointerup',90,0);assert.equal(f.marks,marks+1);assert.deepEqual(f.errors,[]);
});

test('a clamped no-op middle move keeps the first edit mark available for a later real bend',async t=>{
  const f=fixture(t);await f.button.onclick();f.controls.get('arcAngle').value='150';f.controls.get('arcAngle').oninput();f.confirm();
  const s=f.state(),marks=f.marks,middle=photoPoint(s,0,arcSagitta(150)),beyond=photoPoint(s,0,5),valid=photoPoint(s,0,arcSagitta(90));
  f.pointer('pointerdown',middle.x,middle.y);f.pointer('pointermove',beyond.x,beyond.y);assert.equal(f.confirmed,true);assert.equal(f.marks,marks);
  f.pointer('pointermove',valid.x,valid.y);f.pointer('pointerup',valid.x,valid.y);assert.equal(f.confirmed,false);assert.equal(f.marks,marks+1);near(f.state().object.placement.arc.angle,90);assert.deepEqual(f.errors,[]);
});

test('rotated nonuniform product scales keep both photo endpoints fixed through enabling, bending, flipping and straightening',async t=>{
  const f=fixture(t,{placement:{widthMm:50,heightMm:10,x:12,y:-8,rotation:37},photoFrame:{scaleX:8.32,scaleY:19.2,angle:-65*Math.PI/180,cx:800,cy:700}});
  const original=structuredClone(f.state().object.placement),chord=ends(f.state());await f.button.onclick();sameEnds(ends(f.state()),chord);
  const s=f.state(),middle=photoPoint(s,0,arcSagitta(s.object.placement.arc.angle)),target=photoPoint(s,0,arcSagitta(90));
  f.pointer('pointerdown',middle.x,middle.y);f.pointer('pointermove',target.x,target.y);f.pointer('pointerup',target.x,target.y);
  near(f.state().object.placement.arc.angle,90);sameEnds(ends(f.state()),chord);
  f.controls.get('arcFlip').onclick();sameEnds(ends(f.state()),chord);
  f.controls.get('arcStraight').onclick();sameEnds(ends(f.state()),chord);
  for(const key of ['widthMm','heightMm','x','y','rotation'])near(f.state().object.placement[key],original[key]);
  assert.equal(f.state().object.placement.arc,undefined);assert.deepEqual(f.errors,[]);
});

test('an endpoint rotation under unequal photo scales pins the other end and the following bend uses that same chord',async t=>{
  const f=fixture(t,{placement:{widthMm:40,heightMm:8,x:-5,y:3,rotation:-28},photoFrame:{scaleX:8,scaleY:2,angle:-25*Math.PI/180,cx:400,cy:300}});await f.button.onclick();
  const [start,opposite]=ends(f.state()),target={x:start.x-60,y:start.y+45};f.pointer('pointerdown',start.x,start.y);f.pointer('pointermove',target.x,target.y);f.pointer('pointerup',target.x,target.y);
  sameEnds(ends(f.state()),[target,opposite]);const chord=ends(f.state());f.controls.get('arcAngle').value='100';f.controls.get('arcAngle').oninput();sameEnds(ends(f.state()),chord);
  f.controls.get('arcStraight').onclick();sameEnds(ends(f.state()),chord);assert.deepEqual(f.errors,[]);
});
