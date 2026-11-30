import assert from 'node:assert/strict';
import test from 'node:test';
import {pickHandles,drawPickSelection} from '../dist/pick-handles.js';

const box = {cx:100,cy:200,width:40,height:20,angle:0};
const near = (actual,expected) => assert.ok(Math.abs(actual-expected)<1e-9,`${actual} != ${expected}`);
const at = (handles,sx,sy) => handles.find(h=>h.sx===sx&&h.sy===sy);

function context() {
  const calls=[];const state={};const stack=[];
  const ctx={calls};
  for(const property of ['fillStyle','strokeStyle','lineWidth','lineCap','lineJoin','globalAlpha'])Object.defineProperty(ctx,property,{get:()=>state[property],set:value=>{state[property]=value;}});
  for(const method of ['beginPath','moveTo','lineTo','closePath','arc','fill','stroke','fillRect','setLineDash'])ctx[method]=(...args)=>calls.push({method,args,fill:state.fillStyle,stroke:state.strokeStyle,lineWidth:state.lineWidth});
  ctx.save=()=>{stack.push({...state});calls.push({method:'save'});};
  ctx.restore=()=>{const previous=stack.pop();for(const key of Object.keys(state))delete state[key];Object.assign(state,previous);calls.push({method:'restore'});};
  return ctx;
}

test('all eight scale handles survive even an extremely small glyph box',()=>{
  for(const [width,height]of [[40,20],[.001,.002],[300,.1]]){
    const handles=pickHandles({...box,width,height},{scale:2});
    assert.equal(handles.length,8);assert.equal(new Set(handles.map(h=>`${h.sx},${h.sy}`)).size,8);
    assert.equal(handles.filter(h=>h.sx===0||h.sy===0).length,4);
  }
});

test('edge/corner anchors are on the true box while display points are displaced',()=>{
  const handles=pickHandles(box,{scale:2});
  assert.deepEqual(at(handles,-1,-1),{sx:-1,sy:-1,x:77,y:187,ax:80,ay:190,cursor:'nwse-resize'});
  assert.deepEqual(at(handles,1,-1),{sx:1,sy:-1,x:123,y:187,ax:120,ay:190,cursor:'nesw-resize'});
  assert.deepEqual(at(handles,0,-1),{sx:0,sy:-1,x:100,y:187,ax:100,ay:190,cursor:'ns-resize'});
});

test('rotated anchors and display points transform in the local box axes',()=>{
  const handles=pickHandles({...box,angle:Math.PI/2},{scale:2});const nw=at(handles,-1,-1),n=at(handles,0,-1);
  near(nw.ax,110);near(nw.ay,180);near(nw.x,113);near(nw.y,177);
  near(n.ax,110);near(n.ay,200);near(n.x,113);near(n.y,200);
});

test('outward display displacement is six CSS pixels per local axis at every zoom',()=>{
  for(const scale of [.2,.75,1,3,8])for(const angle of [0,.37,Math.PI/2,-2.4]){
    for(const h of pickHandles({...box,angle},{scale})){
      const dx=(h.x-h.ax)*scale,dy=(h.y-h.ay)*scale,c=Math.cos(angle),s=Math.sin(angle);
      near(dx*c+dy*s,h.sx*6);near(-dx*s+dy*c,h.sy*6);
    }
  }
});

test('diagonal corners and edge normals get their correct rotated resize cursors',()=>{
  const plain=pickHandles(box,{scale:1});
  assert.deepEqual(plain.map(h=>h.cursor),['nwse-resize','ns-resize','nesw-resize','ew-resize','nwse-resize','ns-resize','nesw-resize','ew-resize']);
  const quarter=pickHandles({...box,angle:Math.PI/4},{scale:1});
  assert.equal(at(quarter,-1,-1).cursor,'ns-resize');assert.equal(at(quarter,1,-1).cursor,'ew-resize');
  assert.equal(at(quarter,1,0).cursor,'nwse-resize');assert.equal(at(quarter,0,-1).cursor,'nesw-resize');
  const rightAngle=pickHandles({...box,angle:Math.PI/2},{scale:1});
  assert.equal(at(rightAngle,1,0).cursor,'ns-resize');assert.equal(at(rightAngle,0,-1).cursor,'ew-resize');
  assert.equal(at(rightAngle,-1,-1).cursor,'nesw-resize');
});

test('rotation mode has only four corner descriptors with crosshair cursors',()=>{
  const handles=pickHandles(box,{scale:1,mode:'rotate'});
  assert.equal(handles.length,4);assert.ok(handles.every(h=>h.sx&&h.sy&&h.cursor==='crosshair'));
});

test('drawing uses true anchors for the thin dashed rectangle and eight fixed-CSS squares',()=>{
  const ctx=context();const handles=drawPickSelection(ctx,box,{scale:2});
  assert.equal(handles.length,8);
  const firstStroke=ctx.calls.find(c=>c.method==='stroke');assert.equal(firstStroke.lineWidth,.375);assert.equal(firstStroke.stroke,'rgba(0,0,0,0.55)');
  assert.deepEqual(ctx.calls.find(c=>c.method==='setLineDash').args,[[1.5,1.5]]);
  assert.deepEqual(ctx.calls.filter(c=>c.method==='moveTo')[0].args,[80,190]);
  const squares=ctx.calls.filter(c=>c.method==='fillRect');assert.equal(squares.length,16);
  for(let i=0;i<squares.length;i+=2){
    assert.equal(squares[i].fill,'#ffffff');near(squares[i].args[2]*2,10);near(squares[i].args[3]*2,10);
    assert.equal(squares[i+1].fill,'#000000');near(squares[i+1].args[2]*2,8);near(squares[i+1].args[3]*2,8);
  }
});

test('rotate drawing has four curved arrows and a center circle, without scale squares or a top knob',()=>{
  const ctx=context();drawPickSelection(ctx,box,{scale:1,mode:'rotate'});
  assert.equal(ctx.calls.filter(c=>c.method==='fillRect').length,0);
  assert.equal(ctx.calls.filter(c=>c.method==='arc').length,5);
  assert.equal(ctx.calls.filter(c=>c.method==='fill').length,4);
  assert.ok(ctx.calls.filter(c=>c.method==='fill'||c.method==='stroke').every(c=>['#000000','#ffffff','rgba(0,0,0,0.55)'].includes(c.method==='fill'?c.fill:c.stroke)));
});

test('selection drawing restores caller state and leaves source geometry untouched',()=>{
  const ctx=context();ctx.fillStyle='purple';ctx.strokeStyle='orange';ctx.globalAlpha=.4;const before=structuredClone(box);
  drawPickSelection(ctx,box,{scale:1});
  assert.equal(ctx.fillStyle,'purple');assert.equal(ctx.strokeStyle,'orange');assert.equal(ctx.globalAlpha,.4);assert.deepEqual(box,before);
  assert.equal(ctx.calls[0].method,'save');assert.equal(ctx.calls.at(-1).method,'restore');
});

test('invalid geometry, scale and modes are rejected before drawing',()=>{
  for(const g of [{...box,width:0},{...box,angle:NaN},{...box,cx:Infinity}])assert.throws(()=>pickHandles(g));
  assert.throws(()=>pickHandles(box,{scale:0}));assert.throws(()=>pickHandles(box,{scale:Infinity}));assert.throws(()=>pickHandles(box,{mode:'other'}));
});
