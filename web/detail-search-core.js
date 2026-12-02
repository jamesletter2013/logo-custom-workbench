import jsfeat from './vendor/jsfeat.js?v=472fb62a46a0';

const key=r=>JSON.stringify([r.productId,r.viewId]);
let corners=[];
function angle(image,x,y){
  let mx=0,my=0;const data=image.data,w=image.cols;
  for(let dy=-15;dy<=15;dy++)for(let dx=-15;dx<=15;dx++)if(dx*dx+dy*dy<=225){const value=data[(y+dy)*w+x+dx];mx+=dx*value;my+=dy*value;}
  return Math.atan2(my,mx);
}
/** ORB patches retain dividers, feet and handles even when the background or
 * lid differs. No product category or compartment count is guessed here. */
export function detailFeatures(image,limit=48){
  const {width:w,height:h,data}=image||{};
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>512||h>512||data?.length!==w*h*4||!Number.isInteger(limit)||limit<1||limit>160)throw new Error('局部结构图片尺寸无效');
  if(w<40||h<40)return{points:new Float32Array(),descriptors:new Uint32Array(),width:w,height:h};
  const gray=new jsfeat.matrix_t(w,h,jsfeat.U8C1_t);jsfeat.imgproc.grayscale(data,w,h,gray);
  while(corners.length<w*h)corners.push(new jsfeat.keypoint_t());
  const points=[],bytes=[];jsfeat.yape06.laplacian_threshold=15;jsfeat.yape06.min_eigen_value_threshold=20;
  for(const scale of [1,Math.SQRT1_2,.5]){
    const sw=Math.round(w*scale),sh=Math.round(h*scale);if(sw<40||sh<40)continue;
    const smooth=new jsfeat.matrix_t(sw,sh,jsfeat.U8C1_t);jsfeat.imgproc.resample(gray,smooth,sw,sh);jsfeat.imgproc.gaussian_blur(smooth,smooth,5);
    const count=jsfeat.yape06.detect(smooth,corners,17),selected=corners.slice(0,count).sort((a,b)=>b.score-a.score).slice(0,limit);
    if(!selected.length)continue;
    for(const p of selected)p.angle=angle(smooth,p.x,p.y);
    const descriptors=new jsfeat.matrix_t(32,selected.length,jsfeat.U8C1_t);jsfeat.orb.describe(smooth,selected,selected.length,descriptors);
    for(let i=0;i<selected.length;i++){
      points.push(selected[i].x/scale/Math.max(w,h)*320,selected[i].y/scale/Math.max(w,h)*320);
      for(let b=0;b<32;b++)bytes.push(descriptors.data[i*32+b]);
    }
  }
  const raw=Uint8Array.from(bytes);return{points:Float32Array.from(points),descriptors:new Uint32Array(raw.buffer),width:w,height:h};
}
const pop=n=>{n-=n>>>1&0x55555555;n=(n&0x33333333)+(n>>>2&0x33333333);return((n+(n>>>4)&0x0f0f0f0f)*0x01010101)>>>24;};
function pairs(query,reference){
  const out=[],q=query.points,r=reference.points,a=query.descriptors,b=reference.descriptors;
  for(let i=0;i<q.length/2;i++){
    let best=257,second=257,chosen=-1;
    for(let j=0;j<r.length/2;j++){
      let distance=0;for(let word=0;word<8;word++){distance+=pop(a[i*8+word]^b[j*8+word]);if(distance>second)break;}
      const distinct=chosen<0||Math.hypot(r[chosen*2]-r[j*2],r[chosen*2+1]-r[j*2+1])>8;
      if(distance<best){if(chosen>=0&&distinct)second=best;best=distance;chosen=j;}else if(distinct&&distance<second)second=distance;
    }
    if(best<65&&best<second*.85&&!out.some(p=>Math.hypot(p.qx-q[i*2],p.qy-q[i*2+1])<7||Math.hypot(p.rx-r[chosen*2],p.ry-r[chosen*2+1])<7))out.push({qx:q[i*2],qy:q[i*2+1],rx:r[chosen*2],ry:r[chosen*2+1],distance:best});
  }
  return out.sort((a,b)=>a.distance-b.distance).slice(0,50);
}
/** Deterministic geometric verification rejects isolated matching shadows or
 * a repeated rim. Independent points must agree on one scale and rotation. */
export function compareDetailFeatures(query,reference){
  const matches=pairs(query,reference);let best=[];
  if(matches.length<6)return null;
  for(let i=0;i<matches.length;i++)for(let j=i+1;j<matches.length;j++){
    const a=matches[i],b=matches[j],rx=b.rx-a.rx,ry=b.ry-a.ry,qx=b.qx-a.qx,qy=b.qy-a.qy,den=rx*rx+ry*ry;
    if(den<100)continue;
    const u=(qx*rx+qy*ry)/den,v=(qy*rx-qx*ry)/den;if(Math.hypot(u,v)<.2||Math.hypot(u,v)>4)continue;
    const tx=a.qx-u*a.rx+v*a.ry,ty=a.qy-v*a.rx-u*a.ry;
    const good=matches.filter(p=>Math.hypot(u*p.rx-v*p.ry+tx-p.qx,v*p.rx+u*p.ry+ty-p.qy)<7);
    if(good.length>best.length)best=good;
  }
  if(best.length<6)return null;
  const spread=(x,y)=>(Math.max(...best.map(p=>p[x]))-Math.min(...best.map(p=>p[x])))*(Math.max(...best.map(p=>p[y]))-Math.min(...best.map(p=>p[y])))/320**2;
  const median=best.map(p=>p.distance).sort((a,b)=>a-b)[best.length>>1],strength=best.length*(1-median/100),coverage=spread('qx','qy'),referenceCoverage=spread('rx','ry');
  return{inliers:best.length,ratio:best.length/matches.length,coverage,referenceCoverage,median,strength,
    strong:best.length>=12&&strength>=10&&best.length/matches.length>=.35&&coverage>=.035&&referenceCoverage>=.06&&median<=55};
}

export function decodeDetailIndex(value,references){
  if(value?.schema!=='logo-studio-detail-search/1'||value.method!=='orb-320-3x48-v1'||!Array.isArray(value.entries)||value.entries.length>10000)throw new Error('局部结构索引格式无效');
  const known=new Map(references.map(r=>[key(r),r])),out=new Map();
  for(const row of value.entries){
    const ref=known.get(key(row));if(!ref||row.image!==ref.image||row.thumbnail!==ref.thumbnail||(row.searchId||'')!==(ref.searchId||'')||typeof row.points!=='string'||typeof row.descriptors!=='string'||row.points.length>1024||row.descriptors.length>6144)continue;
    let p,d;try{p=atob(row.points);d=atob(row.descriptors);}catch{continue;}
    const count=p.length/4;if(!Number.isInteger(count)||count>144||d.length!==count*32)continue;
    const coordinates=new Float32Array(count*2);let valid=true;
    for(let i=0;i<count*2;i++){coordinates[i]=(p.charCodeAt(i*2)|(p.charCodeAt(i*2+1)<<8))/64;if(coordinates[i]>320)valid=false;}
    if(!valid)continue;
    const bytes=Uint8Array.from(d,c=>c.charCodeAt(0));out.set(key(row),{points:coordinates,descriptors:new Uint32Array(bytes.buffer)});
  }
  return out;
}

export async function findDetailMatches(queries,index,{signal}={}){
  const out=new Map();let processed=0;
  for(const [key,reference] of index){
    if(signal?.aborted)throw new DOMException('已取消查找','AbortError');
    let best=null;for(const query of queries){const match=compareDetailFeatures(query,reference);if(match&&(!best||match.strength>best.strength))best=match;}
    if(best)out.set(key,best);
    if(++processed%64===0)await new Promise(resolve=>setTimeout(resolve,0));
  }
  return out;
}
