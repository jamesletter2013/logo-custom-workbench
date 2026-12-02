import {foodMotifTrace} from './food-motifs.js?v=b8cd51560230';

const MAX_RINGS=512,MAX_POINTS=30000,MAX_COORDINATE=4096;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const invalid=message=>{throw new Error(`餐饮图案数据无效：${message}`);};

/** Store authored production contours with the project, independently of later catalog edits. */
export function createFoodMotifAsset(id){
  return validateFoodMotifAsset({id,version:1,trace:structuredClone(foodMotifTrace(id))});
}

/** Check imported snapshots before they can reach rendering, composition or PLT export. */
export function validateFoodMotifAsset(asset){
  if(!record(asset)||typeof asset.id!=='string'||!/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(asset.id)||asset.version!==1)invalid('图案编号或版本不支持');
  const trace=asset.trace,rings=trace?.rings,b=trace?.bounds;
  if(!record(trace)||!Array.isArray(rings)||!rings.length||rings.length>MAX_RINGS)invalid('闭合轮廓数量超出范围');
  if(!record(b)||!['minX','minY','maxX','maxY','width','height'].every(key=>finite(b[key]))||b.width<=0||b.height<=0)invalid('轮廓尺寸不正确');
  let points=0,minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(const ring of rings){
    if(!Array.isArray(ring)||ring.length<4||(points+=ring.length)>MAX_POINTS)invalid('轮廓点数量超出范围');
    let area=0;
    for(let i=0;i<ring.length;i++){
      const p=ring[i];
      if(!Array.isArray(p)||p.length!==2||!p.every(finite)||p.some(n=>Math.abs(n)>MAX_COORDINATE))invalid('轮廓坐标超出范围');
      const [x,y]=p;minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
      if(i)area+=ring[i-1][0]*y-x*ring[i-1][1];
    }
    if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])invalid('存在未闭合轮廓');
    if(Math.abs(area)<1e-8)invalid('存在没有面积的轮廓');
  }
  const actual={minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY};
  if(!Object.keys(actual).every(key=>Math.abs(actual[key]-b[key])<=Math.max(1,Math.abs(actual[key]))*1e-7))invalid('轮廓边界与实际图案不一致');
  if(trace.ringInfo!==undefined&&(!Array.isArray(trace.ringInfo)||trace.ringInfo.length!==rings.length||trace.ringInfo.some(info=>!record(info)||typeof info.isHole!=='boolean')))invalid('轮廓内孔信息不正确');
  return asset;
}

/** The checked snapshot is read-only to callers; avoid copying thousands of points each frame. */
export function getFoodMotifAssetTrace(artwork){
  if(artwork?.foodMotif==null)return null;
  if(artwork.logoSource!=='image'||artwork.appearanceMode!=='mono'||artwork.logoEdit!=null||artwork.logoNeedsCleanup||typeof artwork.logoData!=='string'||!/^data:image\/(png|jpeg|webp);base64,/.test(artwork.logoData))invalid('图案来源或效果设置不一致');
  return validateFoodMotifAsset(artwork.foodMotif).trace;
}
