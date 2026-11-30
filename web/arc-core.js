import {TraceError} from './trace-core.js';
import polygonClipping from './vendor/polygon-clipping.js';

const RAD=Math.PI/180,MAX_POINTS=250000;
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const fontSHA=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const cache=new WeakMap();
function ringArea(ring){
  const [ox,oy]=ring[0];let area=0;
  for(let i=1;i<ring.length-1;i++)area+=(ring[i][0]-ox)*(ring[i+1][1]-oy)-(ring[i+1][0]-ox)*(ring[i][1]-oy);
  return area/2;
}

export function maxArcAngle(ratio,mode='warp'){
  return mode==='glyphs'?150:Math.min(150,2*Math.asin(Math.min(1,1/(1.1*ratio)))/RAD);
}
export function validateArc(input){
  if(input==null)return null;
  if(typeof input!=='object'||Array.isArray(input)||typeof input.enabled!=='boolean')throw new TraceError('弧形配置无效。','INVALID_ARC');
  if(!input.enabled)return null;
  const {angle,designRatio,mode}=input;
  if(!finite(angle)||!finite(designRatio)||designRatio<=0||designRatio>10000||!['warp','glyphs'].includes(mode)||Math.abs(angle)>maxArcAngle(designRatio,mode)+1e-8)throw new TraceError('弧度或原稿比例超出可用范围。','INVALID_ARC');
  return {enabled:true,angle,designRatio,mode};
}
export function validateArcGlyphs(layout,expectedFontVersion){
  if(!layout||layout.version!==1||!finite(layout.width)||!finite(layout.height)||layout.width<=0||layout.height<=0||layout.width>2400||layout.height>2400||!Array.isArray(layout.glyphs)||!layout.glyphs.length||layout.glyphs.length>120)throw new TraceError('文字缺少逐字轮廓，请重新编辑文字后开启弧形排版。','INVALID_ARC_GLYPHS');
  if(!fontSHA(layout.fontVersion))throw new TraceError('逐字轮廓缺少有效字体版本，请重新编辑文字并核对字样。','INVALID_ARC_GLYPHS');
  if(expectedFontVersion!==undefined&&(!fontSHA(expectedFontVersion)||layout.fontVersion!==expectedFontVersion))throw new TraceError('逐字轮廓的字体版本与原文字不一致，请重新编辑文字并核对字样。','INVALID_ARC_GLYPHS');
  let count=0;
  for(const glyph of layout.glyphs){
    if(!glyph||!finite(glyph.anchorX)||!Array.isArray(glyph.rings)||!glyph.rings.length)throw new TraceError('逐字轮廓无效。','INVALID_ARC_GLYPHS');
    for(const ring of glyph.rings){
      if(!Array.isArray(ring)||ring.length<4||(count+=ring.length)>MAX_POINTS)throw new TraceError('逐字轮廓过于复杂或不完整。','INVALID_ARC_GLYPHS');
      for(const p of ring)if(!Array.isArray(p)||p.length!==2||!p.every(finite)||p[0]<-1e-6||p[0]>layout.width+1e-6||p[1]<-1e-6||p[1]>layout.height+1e-6)throw new TraceError('逐字轮廓坐标无效。','INVALID_ARC_GLYPHS');
      if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw new TraceError('逐字轮廓必须闭合。','INVALID_ARC_GLYPHS');
      if(ringArea(ring)===0)throw new TraceError('逐字轮廓没有有效面积，请重新编辑文字并核对字样。','INVALID_ARC_GLYPHS');
    }
  }
  return layout;
}
export function arcSagitta(angle){const a=angle*RAD;return Math.abs(a)<1e-8?0:.5*Math.tan(a/4);}
export function angleFromSagitta(y,ratio,mode='warp'){return clamp(4*Math.atan(2*y)/RAD,-maxArcAngle(ratio,mode),maxArcAngle(ratio,mode));}

// The two end points are always (-.5,0),(.5,0). Positive angles bend down
// in the shared y-down design plane; normals retain internal counters.
export function arcPoint(u,v,angle){
  const a=angle*RAD;if(Math.abs(a)<1e-8)return [u,v];
  const r=1/(2*Math.sin(a/2)),theta=a*u,c=Math.cos(theta),s=Math.sin(theta);
  return [r*s+v*s,r*2*Math.sin((a/2+theta)/2)*Math.sin((a/2-theta)/2)+v*c];
}
function makeTrace(rings,source){
  if(!Array.isArray(rings)||!rings.length)throw new TraceError('弧形排版没有生成有效轮廓，请检查字样或减小弧度。','EMPTY_ARC');
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,points=0;
  for(const ring of rings){
    if(!Array.isArray(ring)||ring.length<4)throw new TraceError('弧形轮廓不完整，请检查原稿。','INVALID_ARC_TRACE');
    for(const p of ring){
      if(!Array.isArray(p)||p.length!==2||!p.every(finite))throw new TraceError('弧形轮廓坐标无效，请检查原稿。','INVALID_ARC_TRACE');
      const [x,y]=p;minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      if(++points>MAX_POINTS)throw new TraceError('弧形轮廓过于复杂，请减少原稿杂点。','ARC_TOO_COMPLEX');
    }
    const area=ringArea(ring);
    if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1]||!finite(area)||area===0)throw new TraceError('弧形轮廓未闭合或没有有效面积，请检查原稿。','INVALID_ARC_TRACE');
  }
  const bounds={minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY};
  if(!Object.values(bounds).every(finite)||bounds.width<=0||bounds.height<=0)throw new TraceError('弧形轮廓尺寸无效，请检查原稿。','INVALID_ARC_TRACE');
  return {...source,rings,bounds,stats:{...source.stats,points,arcLayout:true}};
}
function flattenSegment(a,b,map,out,depth=0){
  const m=[(a[0]+b[0])/2,(a[1]+b[1])/2],pa=map(a),pb=map(b),pm=map(m);
  // <=.01mm even at 1000mm artwork width. Keep long straight source edges
  // from becoming chords in the production file after a nonlinear bend.
  if(depth<14&&Math.hypot(pm[0]-(pa[0]+pb[0])/2,pm[1]-(pa[1]+pb[1])/2)>1e-5){flattenSegment(a,m,map,out,depth+1);flattenSegment(m,b,map,out,depth+1);}
  else out.push(pb);
  if(out.length>MAX_POINTS)throw new TraceError('弧形轮廓过于复杂。','ARC_TOO_COMPLEX');
}
export function curveTrace(source,input,glyphLayout=null){
  const arc=validateArc(input);if(!arc)return source;
  if(!source?.rings?.length||!source.bounds||![source.bounds.width,source.bounds.height].every(n=>finite(n)&&n>0))throw new TraceError('请先生成有效轮廓。','NO_TRACE');
  const key=JSON.stringify(arc),fontVersion=glyphLayout?.fontVersion,prior=cache.get(source);if(prior?.key===key&&prior.glyphLayout===glyphLayout&&prior.fontVersion===fontVersion)return prior.trace;
  if(arc.mode==='glyphs')validateArcGlyphs(glyphLayout);
  const b=source.bounds,cx=b.minX+b.width/2,cy=b.minY+b.height/2;
  const normalize=([x,y])=>[(x-cx)/b.width,(y-cy)/b.height*arc.designRatio];
  let rings;
  if(Math.abs(arc.angle)<1e-8)rings=source.rings.map(r=>r.map(normalize));
  else if(arc.mode==='glyphs'){
    const glyphs=glyphLayout.glyphs.map(glyph=>{
      const u=(glyph.anchorX-cx)/b.width,base=arcPoint(u,0,arc.angle),theta=arc.angle*RAD*u,c=Math.cos(theta),s=Math.sin(theta);
      return glyph.rings.map(ring=>ring.map(p=>{const [x,y]=normalize(p),dx=x-u;return [base[0]+dx*c+y*s,base[1]-dx*s+y*c];}));
    });
    // Normal filled glyphs may overlap at tight spacing or large curvature.
    // XOR only the counters inside each glyph; union neighbouring glyph ink.
    try{
      const polygons=glyphs.map(glyph=>polygonClipping.xor(...glyph.map(ring=>[ring])));
      rings=polygonClipping.union(...polygons).flat();
    }catch(cause){const error=new TraceError('逐字弧形轮廓合并失败，请减小弧度或增加字距。','ARC_GLYPH_COMPOSITION');error.cause=cause;throw error;}
  }else{
    const map=p=>arcPoint(...normalize(p),arc.angle);
    rings=source.rings.map(ring=>{const out=[map(ring[0])];for(let i=1;i<ring.length;i++)flattenSegment(ring[i-1],ring[i],map,out);out[out.length-1]=out[0].slice();return out;});
  }
  const trace=makeTrace(rings,source);cache.set(source,{key,glyphLayout,fontVersion,trace});return trace;
}
export function arcFrame(placement,bounds){
  const scaleX=placement.widthMm/bounds.width,scaleY=placement.heightMm/bounds.height,angle=placement.rotation*RAD,c=Math.cos(angle),s=Math.sin(angle),dx=(bounds.minX+bounds.width/2)*scaleX,dy=(bounds.minY+bounds.height/2)*scaleY;
  return {x:placement.x-dx*c+dy*s,y:placement.y-dx*s-dy*c,scaleX,scaleY,rotation:placement.rotation};
}
export function placeArcFrame(placement,frame,bounds){
  const a=frame.rotation*RAD,c=Math.cos(a),s=Math.sin(a),dx=(bounds.minX+bounds.width/2)*frame.scaleX,dy=(bounds.minY+bounds.height/2)*frame.scaleY;
  return {...placement,widthMm:bounds.width*frame.scaleX,heightMm:bounds.height*frame.scaleY,x:frame.x+dx*c-dy*s,y:frame.y+dx*s+dy*c,rotation:frame.rotation};
}
