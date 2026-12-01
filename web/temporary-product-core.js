/** Non-generative crop and edge-connected background removal for temporary product photos. */
const MAX_PIXELS = 16_000_000;
const MAX_EDITS = 1000;
const MAX_EDIT_VISITS = 64_000_000;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export class TemporaryProductError extends Error {
  constructor(message, code = 'TEMPORARY_PRODUCT_ERROR') { super(message); this.name = 'TemporaryProductError'; this.code = code; }
}
const fail = (message, code) => { throw new TemporaryProductError(message, code); };

function validateImage(image) {
  if (!image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width < 1 || image.height < 1 ||
      !Number.isSafeInteger(image.width * image.height) || image.width * image.height > MAX_PIXELS) {
    fail('产品图片尺寸无效或过大，请先缩小到1600万像素以内。', 'INVALID_IMAGE');
  }
  if ((!ArrayBuffer.isView(image.data) && !Array.isArray(image.data)) || image.data.length !== image.width * image.height * 4) {
    fail('产品图片需要完整的RGBA像素。', 'INVALID_IMAGE');
  }
  if (!(image.data instanceof Uint8Array) && !(image.data instanceof Uint8ClampedArray)) {
    for (const value of image.data) if (!finite(value) || value < 0 || value > 255) fail('产品图片通道值无效。', 'INVALID_IMAGE');
  }
}

function rectangle(value, imageWidth, imageHeight, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !['x','y','width','height'].every(key => finite(value[key])) ||
      value.width < 0 || value.height < 0 || !Number.isFinite(value.x + value.width) || !Number.isFinite(value.y + value.height)) {
    fail(`${label}需要有效的原图像素范围。`, 'INVALID_RECT');
  }
  const left = clamp(Math.floor(value.x), 0, imageWidth), top = clamp(Math.floor(value.y), 0, imageHeight);
  const right = value.width === 0 ? left : clamp(Math.ceil(value.x + value.width), 0, imageWidth);
  const bottom = value.height === 0 ? top : clamp(Math.ceil(value.y + value.height), 0, imageHeight);
  return {left, top, right, bottom, width:Math.max(0,right-left), height:Math.max(0,bottom-top)};
}

const distanceSquared = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
const perimeterIndices = (width, height) => {
  const indices=[];
  if(!width||!height)return indices;
  for(let x=0;x<width;x++){indices.push(x);if(height>1)indices.push((height-1)*width+x);}
  for(let y=1;y<height-1;y++){indices.push(y*width);if(width>1)indices.push(y*width+width-1);}
  return indices;
};

function backgroundSample(data, perimeter, tolerance) {
  const samples=[], bins=new Map();
  for(const index of perimeter){
    const at=index*4;if(data[at+3]<128)continue;
    const color=[data[at],data[at+1],data[at+2]],key=(color[0]>>4)*256+(color[1]>>4)*16+(color[2]>>4);
    samples.push({color,key});
    if(!bins.has(key))bins.set(key,{count:0,sum:[0,0,0]});
    const bin=bins.get(key);bin.count++;for(let c=0;c<3;c++)bin.sum[c]+=color[c];
  }
  if(!samples.length)return {color:null,agreement:0};
  const clusters=[...bins.entries()].map(([key,bin])=>({key,count:bin.count,color:bin.sum.map(value=>value/bin.count)}));
  const radiusSquared=Math.max(24,tolerance)**2;
  let winner=null,score=-1;
  for(const candidate of clusters){
    const support=clusters.reduce((sum,other)=>sum+(distanceSquared(candidate.color,other.color)<=radiusSquared?other.count:0),0);
    if(support>score){score=support;winner=candidate;}
  }
  const family=samples.filter(sample=>distanceSquared(sample.color,winner.color)<=radiusSquared);
  const mean=[0,1,2].map(channel=>family.reduce((sum,sample)=>sum+sample.color[channel],0)/family.length);
  // Keep an actual edge RGB sample instead of inventing a mean that could
  // remove nothing at an exact zero tolerance.
  const color=family.reduce((best,sample)=>distanceSquared(sample.color,mean)<distanceSquared(best,mean)?sample.color:best,family[0].color).slice();
  const agreement=samples.filter(sample=>distanceSquared(sample.color,color)<=tolerance*tolerance).length/samples.length;
  return {color,agreement};
}

function componentCount(data,width,height,queue){
  const seen=new Uint8Array(width*height),minimum=Math.max(16,Math.ceil(width*height*.001));
  let large=0;
  for(let start=0;start<seen.length;start++){
    if(seen[start]||!data[start*4+3])continue;
    let read=0,end=1;queue[0]=start;seen[start]=1;
    while(read<end){
      const at=queue[read++],x=at%width;
      for(const next of [x?at-1:-1,x+1<width?at+1:-1,at>=width?at-width:-1,at+width<seen.length?at+width:-1]){
        if(next>=0&&!seen[next]&&data[next*4+3]){seen[next]=1;queue[end++]=next;}
      }
    }
    if(end>=minimum)large++;
  }
  return large;
}

/**
 * crop and each edit rectangle use original-image coordinates. Only RGB colors
 * near a sampled border background and connected to that border are removed.
 * Separate objects, dimension text and advertisements are not identified as
 * background. Existing alpha and every retained RGB value stay unchanged.
 * Rectangular erase/restore edits run last, in order; restore copies original
 * pixels. Low-confidence color evidence falls back to the cropped original.
 */
export function prepareTemporaryProductPixels(image, options = {}) {
  validateImage(image);
  if(!options||typeof options!=='object'||Array.isArray(options))fail('产品处理参数无效。','INVALID_OPTIONS');
  const {removeBackground=false,tolerance=42,edits=[]}=options;
  if(typeof removeBackground!=='boolean'||!finite(tolerance)||tolerance<0||tolerance>442)fail('去底开关或颜色容差无效。','INVALID_OPTIONS');
  if(!Array.isArray(edits)||edits.length>MAX_EDITS)fail('产品擦除/恢复操作过多或无效。','INVALID_EDITS');
  const crop=rectangle(options.crop??{x:0,y:0,width:image.width,height:image.height},image.width,image.height,'产品裁切');
  const operations=edits.map(edit=>{
    if(!edit||typeof edit!=='object'||Array.isArray(edit)||!['erase','restore'].includes(edit.mode))fail('产品修改仅支持框选擦除或恢复。','INVALID_EDITS');
    return {mode:edit.mode,rect:rectangle(edit.rect,image.width,image.height,'产品修改')};
  });
  const {width,height}=crop,data=new Uint8ClampedArray(width*height*4),warnings=[];
  let sourceVisiblePixels=0;
  for(let y=0;y<height;y++){
    const start=((crop.top+y)*image.width+crop.left)*4;
    data.set(image.data.slice(start,start+width*4),y*width*4);
  }
  for(let at=3;at<data.length;at+=4)if(data[at])sourceVisiblePixels++;
  const original=data.slice(),queue=new Int32Array(removeBackground?width*height:0),perimeter=removeBackground?perimeterIndices(width,height):[];
  let backgroundColor=null,edgeAgreement=0,backgroundRemovalApplied=false,attemptedRemovedPixels=0,lowConfidence=false;
  if(!width||!height||!sourceVisiblePixels){lowConfidence=true;warnings.push('当前保留范围内没有可见产品，请重新框选。');}
  else if(removeBackground){
    const sample=backgroundSample(data,perimeter,tolerance);backgroundColor=sample.color;edgeAgreement=sample.agreement;
    if(!backgroundColor){warnings.push('图片边缘已有透明背景，已保留现有透明度。');}
    else if(edgeAgreement<.45){lowConfidence=true;warnings.push('边缘背景颜色复杂，已保留裁切原图；请缩小范围或手工框选擦除。');}
    else{
      const seen=new Uint8Array(width*height),limit=tolerance*tolerance;
      let read=0,end=0;
      const add=index=>{
        if(seen[index])return;const at=index*4;
        if(data[at+3]&&distanceSquared([data[at],data[at+1],data[at+2]],backgroundColor)>limit)return;
        seen[index]=1;queue[end++]=index;
      };
      for(const index of perimeter)add(index);
      while(read<end){
        const index=queue[read++],at=index*4,x=index%width;
        if(data[at+3]){data[at+3]=0;attemptedRemovedPixels++;}
        if(x>0)add(index-1);if(x+1<width)add(index+1);if(index>=width)add(index-width);if(index+width<seen.length)add(index+width);
      }
      if(attemptedRemovedPixels===sourceVisiblePixels){data.set(original);lowConfidence=true;warnings.push('当前去底会清空全部产品，已回退裁切原图；请降低容差或手工处理。');}
      else{
        backgroundRemovalApplied=true;
        if(edgeAgreement<.7){lowConfidence=true;warnings.push('边缘颜色变化较大，请检查是否误去除了产品边缘。');}
        if(attemptedRemovedPixels/sourceVisiblePixels<.02){lowConfidence=true;warnings.push('仅去除了少量边缘，主体可能仍带背景；可先裁切到照片区域。');}
      }
    }
  }
  let editVisits=0;
  for(const {mode,rect}of operations){
    const left=Math.max(rect.left,crop.left),right=Math.min(rect.right,crop.right),top=Math.max(rect.top,crop.top),bottom=Math.min(rect.bottom,crop.bottom);
    if(right<=left||bottom<=top)continue;
    editVisits+=(right-left)*(bottom-top);if(editVisits>MAX_EDIT_VISITS)fail('产品修改覆盖范围过大，请减少重复操作。','EDITS_TOO_COMPLEX');
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const at=((y-crop.top)*width+x-crop.left)*4;
      if(mode==='erase')data[at+3]=0;else data.set(original.subarray(at,at+4),at);
    }
  }
  let foregroundPixels=0;for(let at=3;at<data.length;at+=4)if(data[at])foregroundPixels++;
  const largeComponentCount=removeBackground&&foregroundPixels?componentCount(data,width,height,queue):0;
  if(removeBackground&&backgroundRemovalApplied&&largeComponentCount>1){lowConfidence=true;warnings.push('保留了多个区域；尺寸文字、宣传条或其他产品需用裁切/擦除排除。');}
  if(removeBackground&&backgroundRemovalApplied&&foregroundPixels/(width*height)>.92){lowConfidence=true;warnings.push('当前保留区域较多，可能仍包含底色；请核对去底结果。');}
  return {width,height,data,stats:{sourceVisiblePixels,foregroundPixels,removedPixels:sourceVisiblePixels-foregroundPixels,
    attemptedRemovedPixels,backgroundColor,edgeAgreement,backgroundRemovalApplied,largeComponentCount,lowConfidence,warning:warnings.join(' ')}};
}
