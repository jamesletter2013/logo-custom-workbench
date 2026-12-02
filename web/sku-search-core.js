import {rankProductMatches} from './product-match-core.js?v=8c024d287246';

const normal = value => typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/\s+/g, '') : '';
const unique = values => [...new Set(values)];
const canonicalColor=value=>['纯白','素白','乳白'].includes(value)?'白色':value;
const colors = ['素白','乳白','墨绿白','红白','红黑','红金','红绿','黑金','白金','黑白','橘白','黄白','粉白','绿白','青玉','果绿','墨绿','浅绿','深绿','天蓝','浅蓝','深蓝','青花','蓝白','纯白','黑咖','黑色','白色','红色','绿色','蓝色','黄色'];
const dimension = (text, label) => {
  const out = [];
  for (const match of text.matchAll(new RegExp(`(?:${label})[：:约≈]?([0-9]+(?:\\.[0-9]+)?)(CM|MM|厘米|毫米)?`, 'g'))) {
    const value = Number(match[1]) / (/^(MM|毫米)$/.test(match[2] || '') ? 10 : 1);
    // An unlabeled number is not assumed to be centimetres.
    if (match[2] && value > 0 && value < 200) out.push(value);
  }
  return unique(out);
};

/** Only explicit specifications count. A camera filename is never a SKU, and
 * missing or ambiguous attributes do not become invented filter values.
 */
export function skuEvidence(value,overrides='') {
  const text = normal(value);
  const inches = unique([...text.matchAll(/(\d+(?:\.\d+)?)(?:英寸|寸)/g)].map(m => Number(m[1])).filter(n => n > 0 && n < 60));
  const explicitModels = [...text.matchAll(/(?:型号|货号|款号)[:：]?([A-Z0-9][A-Z0-9.-]{2,})/g)].map(m=>m[1].replace(/[.-]+$/,''));
  const models = unique([...explicitModels,...[...text.matchAll(/(?:^|[^A-Z0-9])([A-Z]{1,8}\d[A-Z0-9]*(?:[.-]\d+[A-Z0-9]*)*)/g)]
    .map(m => m[1]).filter(m => m.length >= 4 && !/^(?:IMG|DSC|DSCF|DSCN|DSC_|PXL|DCIM|IMAGE|PHOTO)/.test(m))]);
  const digits={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十二':12};
  const compartments=unique([...text.matchAll(/(十二|[一二两三四五六七八九十]|\d{1,2})(?:宫格|格(?!子)|分区)/g)].map(m=>digits[m[1]]||Number(m[1])).filter(n=>n>=1&&n<=12));
  const materials=[];
  if(/不锈钢|钢餐盒|SUS(?:304|316L?)|(?:304|316L?)(?:钢|不锈钢)/.test(text))materials.push('不锈钢');
  if(/密胺|美耐皿/.test(text))materials.push('密胺');
  if(/陶瓷|骨瓷|瓷器/.test(text))materials.push('陶瓷');
  if(/塑料|聚丙烯|PP(?=(?:\d{1,2}|[一二两三四五六七八九十])格|餐|饭|盒|盘|托|$)/.test(text))materials.push('塑料');
  const steelGrades=unique([...text.matchAll(/(?:^|[^A-Z0-9])(?:SUS)?(304|316)L?(?=钢|不锈钢|餐盒|餐盘)|SUS(304|316)L?/g)].map(m=>m[1]||m[2]));
  const kinds=[];
  if(/碗/.test(text))kinds.push('碗');if(/杯/.test(text))kinds.push('杯');
  if(/勺|调羹/.test(text))kinds.push('勺');if(/筷/.test(text))kinds.push('筷');
  if(/盘|碟|餐盒|饭盒|宫格/.test(text)||compartments.length)kinds.push('盘盒');
  if(/汤桶|饭桶|汤盆/.test(text))kinds.push('深容器');
  const result={colors:unique([...text.matchAll(new RegExp(colors.join('|'),'g'))].map(match=>canonicalColor(match[0]))), inches,
    diameter:dimension(text, '直径|口径'),height:dimension(text, '高度|高'),models,compartments,materials,steelGrades,kinds};
  if(overrides){const explicit=skuEvidence(overrides);for(const key of Object.keys(result))if(explicit[key].length)result[key]=explicit[key];}
  return result;
}

/** A model suffix is a catalogue clue, never a verified inch measurement.
 * Reject camera names and free numbers so photos remain usable without SKUs. */
export function catalogueSizeClue(value){
  const name=normal(value).replace(/\.(?:JPE?G|PNG|WEBP)$/,'');
  if(/^(?:_?MG[_-]|IMG|DSC|PXL|DCIM|IMAGE|PHOTO)/.test(name))return null;
  const match=/^(?:[A-Z]{0,8}\d{2,8}[A-Z]{0,3})[-_](\d{1,2}(?:\.\d{1,2})?)(?=(?:[-_]?[\u3400-\u9fff]|[（(]|$))/.exec(name);
  // Low integer suffixes commonly identify a model variant (e.g. -2), not inches.
  // Explicit inch/diameter text is still checked separately by skuEvidence.
  const size=match?Number(match[1]):NaN;return size>=2&&size<=30&&!(Number.isInteger(size)&&size<=3)?size:null;
}
function catalogueEvidence(reference,text=''){
  const name=reference.productName||reference.sourceFile?.split('/').at(-1)||'';
  const evidence=skuEvidence([text,reference.sku,name,reference.variant].filter(Boolean).join('\n'));
  if(!evidence.colors.length&&/(?:素白|乳白|纯白|[-_]?白)(?:[（(]\d+[）)])?(?:\.(?:JPE?G|PNG|WEBP))?$/.test(normal(name)))evidence.colors=['白色'];
  evidence.nameSize=catalogueSizeClue(name);return evidence;
}
function catalogueChecks(query,evidence,reference,queryText){
  let adjustment=0;const reasons=[],conflicts=[];
  const querySize=query.inches.length===1?query.inches[0]:query.diameter.length===1?query.diameter[0]/2.54:null;
  if(querySize!==null&&!evidence.inches.length&&evidence.nameSize!==null&&evidence.nameSize!==undefined){
    if(Math.abs(querySize-evidence.nameSize)>.3){adjustment+=.45;conflicts.push(`名称尺寸不同（${evidence.nameSize}）`);}
    else{adjustment-=.075;reasons.push(`名称尺寸接近${evidence.nameSize}，待核对`);}
  }
  if((querySize>=7||query.diameter.some(size=>size>=17))&&/蘸料|调味碟|酱(?:油)?碟|味碟/.test([reference.productName,reference.variant,reference.category].join(' '))){
    adjustment+=.35;conflicts.push('用途不同（蘸料小碟）');
  }
  const largeBowl=querySize!==null&&querySize>=12;
  const deepVessel=query.diameter.length===1&&query.height.length===1&&query.height[0]/query.diameter[0]>=.22;
  const wantsBowl=/碗|汤盆|汤桶|饭桶/.test(queryText)||(!/杯/.test(queryText)&&(largeBowl||(deepVessel&&query.diameter[0]>=17)));
  const referenceType=[reference.productName,reference.variant,reference.category].join(' ');
  if(wantsBowl&&/卤菜盘|份数盘|平盘|浅盘|餐盘|托盘|鱼盘/.test(referenceType)&&!/深盘|汤盘|汤盆/.test(referenceType)){
    adjustment+=.35;conflicts.push('器型不同（浅盘或托盘）');
  }
  if(wantsBowl&&/勺|筷|刀叉|叉子|水杯|茶杯|咖啡杯|马克杯|杯子|杯碟/.test(referenceType)&&!/碗|汤盆|汤桶|饭桶/.test(reference.productName||'')){
    adjustment+=.45;conflicts.push('器型不同（餐具或杯子）');
  }
  if(largeBowl&&/小号|小碗|小生日|迷你/.test(referenceType)){
    adjustment+=.35;conflicts.push('大小款式不同（小号器皿）');
  }
  return{adjustment,reasons,conflicts};
}

function comparison(query, reference) {
  let adjustment = 0, required = 0; const reasons = [], conflicts = [];
  const compare = (key, label, matchBonus, mismatchPenalty, tolerance = 0) => {
    const a = query[key]||[], b = reference[key]||[];
    // Multi-variant posters are ambiguous: retain rather than force a color or size.
    if (a.length !== 1) return;
    required++;
    if (!b.length) return;
    const same = b.some(value=>tolerance ? Math.abs(a[0] - value) <= tolerance : a[0] === value);
    // A poster can show both the top and base diameter. A value matching one
    // is ambiguous; a value matching neither is an explicit disagreement.
    if (b.length > 1 && same) return;
    adjustment += same ? -matchBonus : mismatchPenalty;
    (same ? reasons : conflicts).push(`${label}${same ? '一致' : '不同'}`);
  };
  compare('colors', '配色', .045, .30);
  compare('inches', '英寸', .06, .25, .05);
  compare('diameter', '直径', .09, .30, .15);
  compare('height', '高度', .07, .20, .12);
  compare('compartments','格数',.15,.65);
  compare('materials','材质',.08,.5);
  compare('steelGrades','钢材牌号',.06,.5);
  compare('kinds','器型',.07,.5);
  if (query.models.some(model => reference.models.includes(model))) {
    adjustment -= .22; reasons.push('型号一致');
  } else if(query.models.some(model=>(reference.fileModels||[]).includes(model))){
    adjustment -= .18; reasons.push('文件编号一致');
  }
  if (query.models.length === 1) required++;
  return {adjustment, reasons, conflicts, coverage:{required,matched:reasons.length}};
}

/** The grid contains the entire SKU poster, including text, layout and colors.
 * White flattening and a fixed 16x16 grid make it independent of JPEG bytes.
 */
export function skuPixels(imageData) {
  if (imageData?.width !== 16 || imageData?.height !== 16 || imageData.data?.length !== 1024) throw new Error('SKU 图片采样尺寸无效');
  return Array.from({length:768}, (_, index) => {
    const pixel = Math.floor(index / 3) * 4, alpha = imageData.data[pixel + 3] / 255;
    return Math.round(imageData.data[pixel + index % 3] * alpha + 255 * (1 - alpha));
  });
}

/** Optional uniform-border crop; the caller must always keep the original
 * image too. This trims screenshot framing, not an assumed product category. */
export function skuContentCrop(sample,crop) {
  if(sample?.rgb?.length!==768)return null;
  const rgb=sample.rgb,background=rgb.slice(0,3);let left=16,top=16,right=0,bottom=0;
  for(let y=0;y<16;y++)for(let x=0;x<16;x++)if([0,1,2].some(c=>Math.abs(rgb[(y*16+x)*3+c]-background[c])>32)){
    left=Math.min(left,x);right=Math.max(right,x+1);top=Math.min(top,y);bottom=Math.max(bottom,y+1);
  }
  left=Math.max(0,left-1);top=Math.max(0,top-1);right=Math.min(16,right+1);bottom=Math.min(16,bottom+1);
  if(right-left<6||bottom-top<6||(right-left)*(bottom-top)>=220)return null;
  return{x:crop.x+left/16*crop.width,y:crop.y+top/16*crop.height,width:(right-left)/16*crop.width,height:(bottom-top)/16*crop.height};
}

export function skuVisualDistance(query, reference) {
  if (!query || !reference || query.rgb?.length !== 768 || reference.rgb?.length !== 768) return null;
  let color = 0, edge = 0;
  for (let i = 0; i < 768; i++) color += Math.abs(query.rgb[i] - reference.rgb[i]);
  const grey = (rgb, i) => .299 * rgb[i] + .587 * rgb[i + 1] + .114 * rgb[i + 2];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 15; x++) {
    const i = (y * 16 + x) * 3;
    edge += Math.abs((grey(query.rgb, i + 3) - grey(query.rgb, i)) - (grey(reference.rgb, i + 3) - grey(reference.rgb, i)));
  }
  const ratio = Math.min(1, Math.abs(Math.log((query.width / query.height) / (reference.width / reference.height))));
  return .72 * color / (768 * 255) + .20 * edge / (240 * 510) + .08 * ratio;
}

// The white interior of tableware dominates an average RGB grid. Give the
// smaller colored rim or pattern its own hue evidence after subject isolation.
// This remains a ranking term; it cannot establish a SKU or physical size.
function accentDistance(query,reference){
  const histogram=rgb=>{
    const bins=new Array(12).fill(0);let total=0;
    for(let i=0;i<768;i+=3){
      const r=rgb[i],g=rgb[i+1],b=rgb[i+2],hi=Math.max(r,g,b),lo=Math.min(r,g,b),chroma=hi-lo;
      if(chroma<18||hi<35)continue;
      const hue=hi===r?((g-b)/chroma+6)%6:hi===g?(b-r)/chroma+2:(r-g)/chroma+4;
      const position=hue*2,lower=Math.floor(position),fraction=position-lower;
      bins[lower%12]+=chroma*(1-fraction);bins[(lower+1)%12]+=chroma*fraction;total+=chroma;
    }
    return{bins,total};
  };
  const a=histogram(query.rgb),b=histogram(reference.rgb);
  if(a.total<384)return b.total>=2048?.7:b.total>=384?.3:null;
  if(b.total<384)return .5;
  // Hue is circular: reds on either side of zero are neighbours, not unrelated
  // colors. Compare transport around the circle so lighting and JPEG changes
  // across a bin boundary cannot overwhelm corroborating rim/body geometry.
  let cumulative=0;const flow=a.bins.map((value,i)=>cumulative+=value/a.total-b.bins[i]/b.total);
  const sorted=[...flow].sort((a,b)=>a-b),median=(sorted[5]+sorted[6])/2;
  return Math.min(1,flow.reduce((sum,value)=>sum+Math.abs(value-median),0)/6);
}
/** Relative rim/body/foot edge profiles retain shape evidence on white dishes.
 * Normalize edge energy to avoid mistaking brighter lighting for a new shape. */
export function subjectShapeDistance(query,reference){
  if(query?.rgb?.length!==768||reference?.rgb?.length!==768||![query.width,query.height,reference.width,reference.height].every(n=>Number.isFinite(n)&&n>0))return null;
  const profile=rgb=>{
    const gray=Array.from({length:256},(_,i)=>.299*rgb[i*3]+.587*rgb[i*3+1]+.114*rgb[i*3+2]),values=new Array(48).fill(0);
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){
      if(x<15){const edge=Math.abs(gray[y*16+x+1]-gray[y*16+x]);values[y]+=edge;values[32+x]+=edge;}
      if(y<15)values[16+y]+=Math.abs(gray[(y+1)*16+x]-gray[y*16+x]);
    }
    for(let group=0;group<3;group++){const start=group*16,total=values.slice(start,start+16).reduce((sum,n)=>sum+n,0);for(let i=start;i<start+16;i++)values[i]=total>32?values[i]/total:0;}
    return values;
  };
  const a=profile(query.rgb),b=profile(reference.rgb),edges=a.reduce((sum,n,i)=>sum+Math.abs(n-b[i]),0)/6;
  const aspect=Math.min(1,Math.abs(Math.log((query.height/query.width)/(reference.height/reference.width))));
  return .55*aspect+.45*edges;
}
function foregroundDistance(query,reference){
  const base=skuVisualDistance(query,reference);if(base===null)return null;
  const color=accentDistance(query,reference),shape=subjectShapeDistance(query,reference);
  if(shape===null)return color===null?base:.9*base+.1*color;
  return color===null?.8*base+.2*shape:.7*base+.2*shape+.1*color;
}

const referenceKey = reference => JSON.stringify([reference.productId, reference.viewId]);
const conflictPriority = candidate => Number(!!candidate.specConflicts.length &&
  (candidate.specConflicts.some(c=>/^(?:配色|格数|材质|钢材牌号|器型)不同/.test(c)) || !candidate.matchReasons.includes('型号一致')));
const detailPriority=candidate=>candidate.detailMatched?0:1;

export function decodeSkuIndex(value, references) {
  if (value?.schema !== 'logo-studio-sku-search/1' || !Array.isArray(value.entries) || value.entries.length > 10000) throw new Error('SKU 图片索引格式无效');
  const known = new Map(references.map(ref => [referenceKey(ref), ref])), out = new Map();
  for (const entry of value.entries) {
    if (!entry || typeof entry !== 'object') continue;
    const key = referenceKey(entry), ref = known.get(key);
    if (!ref || entry.image !== ref.image || entry.thumbnail !== ref.thumbnail || (entry.searchId || '') !== (ref.searchId || '') ||
        typeof entry.rgb !== 'string' || entry.rgb.length !== 1024 || !/^[A-Za-z0-9+/]+$/.test(entry.rgb) ||
        !Number.isFinite(entry.width) || !Number.isFinite(entry.height) || entry.width <= 0 || entry.height <= 0 ||
        typeof entry.text !== 'string' || entry.text.length > 12000) continue;
    const bytes = atob(entry.rgb);
    if (bytes.length !== 768) continue;
    const text = [entry.text, ref.sku, ref.productName, ref.variant, ref.sourceFile.split('/').at(-1)].filter(Boolean).join('\n');
    const evidence=catalogueEvidence(ref,text),name=normal(ref.productName||ref.sourceFile.split('/').at(-1));
    // A descriptive filename such as 3008极光 is a useful reference clue.
    // Pure camera numbers and IMG/DSC names never become invented SKUs.
    const prefix=/^(\d{3,6}(?:[.-]\d+)*)(?=[-_]?[\u3400-\u9fff])/.exec(name);
    evidence.fileModels=prefix?[prefix[1]]:[];
    const decodeSubject=value=>{
      if(!value||typeof value.rgb!=='string'||value.rgb.length!==1024||!/^[A-Za-z0-9+/]+$/.test(value.rgb)||!Number.isFinite(value.width)||value.width<=0||!Number.isFinite(value.height)||value.height<=0)return null;
      const raw=atob(value.rgb);return raw.length===768?{width:value.width,height:value.height,rgb:Array.from(raw,c=>c.charCodeAt(0))}:null;
    };
    const subject=decodeSubject(entry.subject);
    const foreground=value.foregroundMethod==='vision-foreground-v1'?decodeSubject(entry.foreground):null;
    out.set(key, {...entry, subject, foreground, rgb:Array.from(bytes, byte => byte.charCodeAt(0)), evidence});
  }
  return out;
}

/** Fuse the complete visual ranking with independent poster/layout and explicit
 * OCR evidence. The index is joined by product AND view, never by basename.
 * Every candidate remains reviewable, with conflicting specifications labeled.
 */
export function rankSkuMatches(references, matches, {index, queries = [], subjects = [], posterMatches, subjectMatches, detailMatches, foreground = false, queryText = '', queryFeatures='', limit = 5} = {}) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('候选数量必须是非负整数');
  const queryEvidence = skuEvidence(queryText,queryFeatures);
  if (!(index instanceof Map) || !index.size || !queries.length){
    if(!Object.values(queryEvidence).some(values=>values.length))return rankProductMatches(references, matches, {limit});
    if(!(index instanceof Map))index=new Map();
  }
  const native = new Map();
  for (const match of matches || []) if (match && typeof match.distance === 'number' && Number.isFinite(match.distance) && match.distance >= 0 &&
      (!native.has(match.id) || native.get(match.id) > match.distance)) native.set(match.id, match.distance);
  if (!native.size) return [];
  const normalized=rows=>{
    const values=new Map();for(const row of rows||[])if(row&&native.has(row.id)&&Number.isFinite(row.distance)&&row.distance>=0&&(!values.has(row.id)||values.get(row.id)>row.distance))values.set(row.id,row.distance);
    const distances=[...values.values()].sort((a,b)=>a-b),minimum=distances[0]??0;
    const scale=Math.max(.001,(distances[Math.ceil((distances.length-1)*.9)]??minimum)-minimum);
    return id=>values.has(id)?Math.min(2,(values.get(id)-minimum)/scale):2;
  };
  // A crop and a complete poster have different distance distributions. Keep
  // their rankings independent instead of treating the lowest raw number
  // from unrelated image regions as stronger evidence.
  const posterShape=normalized(posterMatches||matches),subjectShape=normalized(subjectMatches||matches);
  const best = new Map();
  for (const [order, ref] of references.entries()) {
    if (!native.has(ref.id)) continue;
    const entry = index.get(referenceKey(ref)), distance = native.get(ref.id);
    const poster = entry&&queries.length ? Math.min(...queries.map(query => skuVisualDistance(query,entry) ?? 1)) : null;
    const subject = entry&&subjects.length?Math.min(...subjects.map(query=>(foreground?foregroundDistance:skuVisualDistance)(query,(foreground?entry.foreground:null)||entry.subject||entry)??1)):null;
    const evidence = entry?.evidence || catalogueEvidence(ref);
    const compared = comparison(queryEvidence,evidence),clues=catalogueChecks(queryEvidence,evidence,ref,queryText);
    const adjustment=compared.adjustment+clues.adjustment,reasons=[...compared.reasons,...clues.reasons],conflicts=[...compared.conflicts,...clues.conflicts],coverage=compared.coverage;
    const visual = poster ?? .30;
    // Layout is useful for a reused SKU poster, but different photographs of
    // white dishes often share almost identical coarse backgrounds. Limit its
    // effect outside close poster matches so it cannot replace object evidence.
    const posterScore=.55*posterShape(ref.id)+Math.min(.12,visual*.6)+adjustment;
    let score=subject===null?posterScore:.35*subjectShape(ref.id)+.65*Math.min(1,subject*3)+adjustment;
    // Retain corroborated, close poster matches after JPEG/reframing. This is
    // a routing rule, not a claim that feature distances are probabilities.
    if(poster!==null&&poster<.065&&posterShape(ref.id)<.30)score=Math.min(score,posterScore);
    const detail=detailMatches?.get(referenceKey(ref)),detailMatched=!!detail?.strong;
    if(detailMatched){
      score=Math.min(score,.12+.5/(1+detail.strength/8)+.2*Math.min(1,(subject??visual)*3)+adjustment);
      reasons.push(`局部结构吻合（${detail.inliers}个位置）`);
    }
    const dimensionMatched=compared.reasons.includes('型号一致')||compared.reasons.filter(reason=>['英寸一致','直径一致','高度一致'].includes(reason)).length>=2;
    const matchStatus=conflicts.length?'conflict':dimensionMatched&&coverage.required===coverage.matched?'spec-match':'similar';
    const record = {...ref,distance,skuScore:score,matchReasons:reasons,specConflicts:conflicts,specCoverage:coverage,matchStatus,subjectCompared:subject!==null,detailMatched,order};
    const previous = best.get(ref.productId);
    if (!previous || conflictPriority(record)<conflictPriority(previous) ||
        (conflictPriority(record)===conflictPriority(previous)&&(detailPriority(record)<detailPriority(previous)||detailPriority(record)===detailPriority(previous)&&score<previous.skuScore))) best.set(ref.productId,record);
  }
  return [...best.values()].sort((a,b)=>conflictPriority(a)-conflictPriority(b) || detailPriority(a)-detailPriority(b) || a.skuScore-b.skuScore || a.distance-b.distance || a.order-b.order)
    .slice(0,limit).map(({order,...candidate})=>candidate);
}

export function skuQuerySummary(text,overrides='') {
  const evidence = skuEvidence(text,overrides), parts = [];
  if (evidence.colors.length === 1) parts.push(evidence.colors[0]);
  if (evidence.inches.length === 1) parts.push(`${evidence.inches[0]}英寸`);
  if (evidence.diameter.length === 1) parts.push(`直径${evidence.diameter[0]}cm`);
  if (evidence.height.length === 1) parts.push(`高${evidence.height[0]}cm`);
  if (evidence.models.length === 1) parts.push(evidence.models[0]);
  if(evidence.compartments.length===1)parts.push(`${evidence.compartments[0]}格`);
  if(evidence.materials.length===1)parts.push(evidence.materials[0]);
  if(evidence.steelGrades.length===1)parts.push(evidence.steelGrades[0]);
  return parts.join(' · ');
}

/** No visual score alone establishes that a customer's product is the same SKU. */
export function skuMatchLabel(candidate){
  if(candidate?.matchStatus==='conflict'||candidate?.specConflicts?.length)return '规格或用途不符';
  if(candidate?.matchStatus==='spec-match')return '规格匹配，款式待核对';
  return '相似款，未确认同款';
}
export function skuSearchStatus(results){
  if(results.some(result=>result.detailMatched&&!result.specConflicts.length))return '已找到局部结构匹配候选，请核对格数、材质和规格后选用。';
  return results.some(result=>result.matchStatus==='spec-match')?'请核对规格匹配候选的碗型、圈足和花纹后选用。':'未确认同款；以下为相似候选，尺寸和用途仍需核对。';
}
