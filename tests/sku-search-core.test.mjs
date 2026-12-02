import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalogueReferences} from '../web/product-match-core.js';
import {skuEvidence,skuPixels,skuContentCrop,skuVisualDistance,decodeSkuIndex,rankSkuMatches,skuQuerySummary} from '../web/sku-search-core.js';

const grid = color => Array.from({length:768}, (_,i)=>color[i%3]);
const ref = (productId,name='白盘') => ({id:productId,productId,viewId:'front',productName:name,image:productId+'.webp',thumbnail:productId+'-thumb.webp',sourceFile:'',sku:'',variant:''});
const entry = (reference,text,color=[230,230,230]) => ({...reference,text,width:750,height:750,rgb:Buffer.from(grid(color)).toString('base64')});
const indexFor = (references,entries) => decodeSkuIndex({schema:'logo-studio-sku-search/1',entries},references);
const query = {rgb:grid([230,230,230]),width:750,height:750};

test('explicit OCR specifications normalize full width, units and table whitespace without inventing unknown sizes',()=>{
  const evidence=skuEvidence('７ 英寸 红 白\n直径：１７７ mm\n高 ２.５ cm\nA8密胺 耐高温120°C');
  assert.deepEqual(evidence.colors,['红白']);assert.deepEqual(evidence.inches,[7]);
  assert.deepEqual(evidence.diameter,[17.7]);assert.deepEqual(evidence.height,[2.5]);assert.deepEqual(evidence.models,[]);
  assert.deepEqual(skuEvidence('IMG20261201 DSC01234 0007 白盘').inches,[]);
  assert.deepEqual(skuEvidence('IMG20261201 DSC01234').models,[]);
  assert.deepEqual(skuEvidence('型号：0516-7 红白').models,['0516-7']);
  assert.equal(skuQuerySummary('9英寸蓝白\n直径23cm\n高3cm'),'蓝白 · 9英寸 · 直径23cm · 高3cm');
});

test('a decimal OCR disagreement stays flagged without burying the matching model and color',()=>{
  const refs=[ref('same','K313青玉'),ref('red','K313红白')];
  const index=indexFor(refs,[entry(refs[0],'型号K313 青玉 高2.8cm'),entry(refs[1],'型号K313 红白 高2.8cm')]);
  const ranked=rankSkuMatches(refs,[{id:'same',distance:1},{id:'red',distance:2}],{index,queries:[query],queryText:'型号K313青玉 高28cm'});
  assert.equal(ranked[0].productId,'same');assert.deepEqual(ranked[0].specConflicts,['高度不同']);
  assert.ok(ranked[1].specConflicts.includes('配色不同'));
});

test('uniform screenshot borders can produce an additional crop while flat images retain the full image',()=>{
  const rgb=grid([255,255,255]);for(let y=4;y<12;y++)for(let x=4;x<12;x++)for(let c=0;c<3;c++)rgb[(y*16+x)*3+c]=0;
  assert.deepEqual(skuContentCrop({...query,rgb},{x:10,y:20,width:160,height:160}),{x:40,y:50,width:100,height:100});
  assert.equal(skuContentCrop({...query,rgb:grid([255,255,255])},{x:0,y:0,width:160,height:160}),null);
});

test('blue/green and wrong diameter plates lose to matching red-white specifications despite a better native rank',()=>{
  const refs=[ref('cyan','7英寸青玉'),ref('wrong-size','9英寸红白'),ref('correct','7英寸红白')];
  const index=indexFor(refs,[entry(refs[0],'7英寸青玉 直径17.7cm 高2.5cm'),entry(refs[1],'9英寸红白 直径23cm 高3cm'),entry(refs[2],'7英寸红白 直径17.7cm 高2.5cm')]);
  const matches=[{id:'cyan',distance:9},{id:'wrong-size',distance:9.2},{id:'correct',distance:10}];
  const before=structuredClone(matches),ranked=rankSkuMatches(refs,matches,{index,queries:[query],queryText:'7英寸红白 直径17.7cm 高2.5cm'});
  assert.equal(ranked[0].productId,'correct');assert.deepEqual(ranked[0].specConflicts,[]);
  assert.ok(ranked.find(x=>x.productId==='cyan').specConflicts.includes('配色不同'));
  assert.ok(ranked.find(x=>x.productId==='wrong-size').specConflicts.includes('直径不同'));
  assert.deepEqual(matches,before);assert.equal('confidence' in ranked[0],false);
});

test('unlabeled photos remain candidates and multi-variant posters do not force a color or dimension',()=>{
  const refs=[ref('raw'),ref('multi')];
  const index=indexFor(refs,[entry(refs[0],''),entry(refs[1],'7英寸红白 9英寸蓝白')]);
  const ranked=rankSkuMatches(refs,refs.map(r=>({id:r.id,distance:1})),{index,queries:[query],queryText:'7英寸红白'});
  assert.equal(ranked.length,2);assert.ok(ranked.every(x=>x.specConflicts.length===0));
});

test('a matching height cannot hide conflicting top and base diameters',()=>{
  const refs=[ref('eight','红白'),ref('raw','红白')];
  const index=indexFor(refs,[entry(refs[0],'直径20.3cm 直径12.5cm 高2.5cm 红白'),entry(refs[1],'红白')]);
  const ranked=rankSkuMatches(refs,[{id:'eight',distance:1},{id:'raw',distance:2}],{index,queries:[query],queryText:'7英寸红白 直径17.7cm 高2.5cm'});
  assert.equal(ranked[0].productId,'raw');assert.ok(ranked[1].specConflicts.includes('直径不同'));
});

test('pixel descriptors ignore JPEG bytes, preserve color, and flatten transparent pixels to white',()=>{
  const white=new Uint8ClampedArray(1024).fill(255),red=new Uint8ClampedArray(1024);
  for(let i=0;i<1024;i+=4){red[i]=255;red[i+3]=255;}
  const a={...query,rgb:skuPixels({width:16,height:16,data:white})},b={...query,rgb:skuPixels({width:16,height:16,data:red})};
  assert.equal(skuVisualDistance(a,a),0);assert.ok(skuVisualDistance(a,b)>.2);
  assert.deepEqual(skuPixels({width:16,height:16,data:new Uint8ClampedArray(1024)}),grid([255,255,255]));
  assert.throws(()=>skuPixels({width:32,height:16,data:white}));
});

test('index joins exact product/view/image identity and rejects stale or malformed descriptors',()=>{
  const a=ref('a'),b=ref('b');const good=entry(a,'7英寸红白');
  const invalid=[{...good,productId:'b'}, {...good,image:'old.webp'}, {...good,thumbnail:'old-thumb.webp'},
    {...good,searchId:'old'}, {...good,rgb:'garbage'}, {...good,height:0}, {...good,text:null}];
  assert.equal(indexFor([a,b],invalid).size,0);assert.equal(indexFor([a,b],[good]).size,1);
  assert.throws(()=>decodeSkuIndex({schema:'wrong',entries:[]},[a]));
});

test('a different view may win after SKU reranking and shared photos keep separate product mappings',()=>{
  const front=ref('a'),back={...front,id:'a-back',viewId:'back',image:'back.webp',thumbnail:'back-thumb.webp'},shared={...ref('b'),id:'a'};
  const refs=[front,back,shared],index=indexFor(refs,[entry(front,'9英寸红白'),entry(back,'7英寸红白'),entry(shared,'9英寸红白')]);
  const ranked=rankSkuMatches(refs,[{id:'a',distance:1},{id:'a-back',distance:1.1}],{index,queries:[query],queryText:'7英寸红白'});
  assert.equal(ranked[0].productId,'a');assert.equal(ranked[0].viewId,'back');assert.equal(ranked.length,2);
});

test('missing index degrades to the established visual ranking without claims of exact matching',()=>{
  const refs=[ref('a'),ref('b')],matches=[{id:'a',distance:5},{id:'b',distance:4}];
  assert.deepEqual(rankSkuMatches(refs,matches).map(r=>r.productId),['b','a']);
  for(const limit of [-1,1.2,NaN])assert.throws(()=>rankSkuMatches(refs,matches,{limit}),RangeError);
});

test('generated offline index covers every current catalogue view with valid image identities',async()=>{
  const products=JSON.parse(await readFile(new URL('../web/products.json',import.meta.url),'utf8'));
  const source=JSON.parse(await readFile(new URL('../web/sku-search-index.json',import.meta.url),'utf8'));
  const references=catalogueReferences(products),index=decodeSkuIndex(source,references);
  assert.equal(index.size,references.length);assert.ok([...index.values()].some(e=>e.text.includes('直径')));
});

test('foreground color evidence distinguishes a blue rim from a red rim on mostly white tableware',()=>{
  const refs=[ref('red','参考甲'),ref('blue','参考乙')];
  const rim=color=>{const rgb=grid([240,240,240]);for(let x=2;x<14;x++)for(const y of [2,13])rgb.splice((y*16+x)*3,3,...color);return{rgb,width:100,height:70};};
  const blue=rim([40,150,200]),red=rim([200,45,35]),encode=d=>({...d,rgb:Buffer.from(d.rgb).toString('base64')});
  const rows=refs.map((r,i)=>({...entry(r,'',[100,100,100]),foreground:encode(i?blue:red),subject:encode(i?red:blue)}));
  const index=decodeSkuIndex({schema:'logo-studio-sku-search/1',foregroundMethod:'vision-foreground-v1',entries:rows},refs);
  const matches=refs.map(r=>({id:r.id,distance:1})),options={index,queries:[blue],subjects:[blue],posterMatches:matches,subjectMatches:matches,limit:2};
  assert.equal(rankSkuMatches(refs,matches,{...options,foreground:true})[0].productId,'blue');
  assert.equal(rankSkuMatches(refs,matches,options)[0].productId,'red','older helpers use their compatible heuristic descriptors');
  assert.equal('confidence' in rankSkuMatches(refs,matches,{...options,foreground:true})[0],false);
});

test('near-identical red rims across the hue wrap preserve the better body shape in either lighting direction',()=>{
  const rim=color=>{const rgb=grid([240,240,240]);for(let x=2;x<14;x++)for(const y of [2,13])rgb.splice((y*16+x)*3,3,...color);return{rgb,width:100,height:55};};
  for(const [queryColor,referenceColor] of [[[200,34,35],[200,35,34]],[[200,35,34],[200,34,35]]]){
    const refs=[ref('wrong-shape','参考甲'),ref('same-shape','参考乙')],query=rim(queryColor);
    const descriptors=[{...query,height:70},rim(referenceColor)];
    const entries=refs.map((r,i)=>({...entry(r,''),foreground:{...descriptors[i],rgb:Buffer.from(descriptors[i].rgb).toString('base64')}}));
    const index=decodeSkuIndex({schema:'logo-studio-sku-search/1',foregroundMethod:'vision-foreground-v1',entries},refs),matches=refs.map(r=>({id:r.id,distance:1}));
    const ranked=rankSkuMatches(refs,matches,{index,queries:[query],subjects:[query],foreground:true,posterMatches:matches,subjectMatches:matches});
    assert.equal(ranked[0].productId,'same-shape');
  }
});

test('catalogue suffixes remain unverified size clues and camera names stay unknown',async()=>{
  const {catalogueSizeClue}=await import('../web/sku-search-core.js');
  for(const [name,size] of [['W100-2.5白',2.5],['MS8102-4.5-白色',4.5],['D4007-8.5白.jpg',8.5],['K127-7-青玉',7],['P166-8.5 (2)',8.5]])assert.equal(catalogueSizeClue(name),size,name);
  for(const name of ['_MG_9700','DSC_0012','IMG20261201','8.5','宽边大碗','1234'])assert.equal(catalogueSizeClue(name),null,name);
  const refs=[ref('small','MS8102-4.5-白色'),ref('unknown','_MG_9700'),ref('hint','D4007-8.5白')],index=indexFor(refs,refs.map(r=>entry(r,'')));
  const ranked=rankSkuMatches(refs,refs.map((r,i)=>({id:r.id,distance:i+1})),{index,queries:[query],queryText:'8.5英寸 白色 直径21.6cm 高7.8cm',limit:3});
  assert.equal(ranked.at(-1).productId,'small');assert.ok(ranked.at(-1).specConflicts.some(s=>s.startsWith('名称尺寸不同')));
  const hint=ranked.find(r=>r.productId==='hint');assert.equal(hint.matchStatus,'similar');assert.ok(hint.matchReasons.includes('名称尺寸接近8.5，待核对'));
  assert.equal(hint.specCoverage.matched,1,'only explicit white color is verified; filename size is not physical evidence');
});

test('large deep bowls demote explicit condiment dishes and shallow trays while unlabelled photos remain',()=>{
  const refs=[{...ref('sauce'),variant:'蘸料碟碗'},{...ref('tray'),variant:'卤菜盘份数盘'},ref('unknown')];
  const index=indexFor(refs,refs.map(r=>entry(r,''))),matches=refs.map((r,i)=>({id:r.id,distance:i+1}));
  const ranked=rankSkuMatches(refs,matches,{index,queries:[query],queryText:'8.5英寸白色 直径21.6cm 高7.8cm'});
  assert.equal(ranked[0].productId,'unknown');assert.equal(ranked[0].matchStatus,'similar');assert.ok(ranked[1].specConflicts.length&&ranked[2].specConflicts.length);
  const ambiguous=rankSkuMatches(refs,matches,{index,queries:[query],queryText:'4英寸 8.5英寸 白色'});
  assert.ok(ambiguous.every(r=>!r.specConflicts.length),'multi-size posters must not force an invented large bowl');
});

test('matching color alone cannot establish a same-SKU or complete-specification claim',async()=>{
  const {skuMatchLabel,skuSearchStatus}=await import('../web/sku-search-core.js');
  const refs=[ref('white','素白碗')],index=indexFor(refs,[entry(refs[0],'纯白')]);
  let [candidate]=rankSkuMatches(refs,[{id:'white',distance:1}],{index,queries:[query],queryText:'白色'});
  assert.equal(candidate.matchStatus,'similar');assert.equal(skuMatchLabel(candidate),'相似款，未确认同款');assert.match(skuSearchStatus([candidate]),/未确认同款/);
  assert.equal(skuMatchLabel({matchStatus:'spec-match'}),'规格匹配，款式待核对');assert.equal(skuMatchLabel({specConflicts:['高度不同']}),'规格或用途不符');
  const verified=indexFor(refs,[entry(refs[0],'8.5英寸纯白 直径21.6cm 高7.8cm')]);
  [candidate]=rankSkuMatches(refs,[{id:'white',distance:1}],{index:verified,queries:[query],queryText:'8.5英寸白色 直径21.6cm 高7.8cm'});
  assert.equal(candidate.matchStatus,'spec-match');assert.equal(candidate.specCoverage.matched,4);
});

test('subject shape preserves rim/body aspect independently of image lighting',async()=>{
  const {subjectShapeDistance}=await import('../web/sku-search-core.js');
  const shape={rgb:grid([230,230,230]),width:100,height:65},flat={...shape,height:24};
  assert.equal(subjectShapeDistance(shape,shape),0);assert.ok(subjectShapeDistance(shape,flat)>.4);
  assert.equal(subjectShapeDistance({...shape,width:0},shape),null);
});

test('model variant suffixes never turn a matching soup pot into a2inch size conflict',async()=>{
  const {catalogueSizeClue}=await import('../web/sku-search-core.js');
  for(const name of ['8869-2青荷','B021-3红双喜','K127-2白','8869-2青荷.jpg'])assert.equal(catalogueSizeClue(name),null,name);
  const refs=[ref('pot','8869-2青荷'),ref('cup','B021水杯')],index=indexFor(refs,refs.map(r=>entry(r,'')));
  const ranked=rankSkuMatches(refs,[{id:'pot',distance:1},{id:'cup',distance:2}],{index,queries:[query],queryText:'直径18cm'});
  assert.equal(ranked[0].productId,'pot');assert.deepEqual(ranked[0].specConflicts,[]);assert.equal(ranked[0].matchStatus,'similar');
  const explicit=indexFor(refs,[entry(refs[0],'2英寸'),entry(refs[1],'')]);
  assert.ok(rankSkuMatches(refs,[{id:'pot',distance:1}],{index:explicit,queries:[query],queryText:'18英寸'})[0].specConflicts.includes('英寸不同'));
});

test('18inch bowl queries demote spoons, cups and explicitly small versions without inventing dimensions',()=>{
  const names=['S002勺子','B021水杯','小号生日碗','小生日面碗','宽边大碗','汤碗带勺'];
  const refs=names.map((name,i)=>ref(String(i),name)),index=indexFor(refs,refs.map(r=>entry(r,'')));
  const rows=rankSkuMatches(refs,refs.map((r,i)=>({id:r.id,distance:i+1})),{index,queries:[query],queryText:'18英寸白色面碗 高18cm',limit:refs.length});
  assert.ok(rows.slice(0,2).every(r=>['宽边大碗','汤碗带勺'].includes(r.productName)));
  for(const row of rows){
    if(names.slice(0,4).includes(row.productName))assert.ok(row.specConflicts.length,row.productName);
    assert.notEqual(row.matchStatus,'spec-match');
  }
  const ambiguous=rankSkuMatches(refs,refs.map((r,i)=>({id:r.id,distance:i+1})),{index,queries:[query],queryText:'8英寸 18英寸'});
  assert.ok(ambiguous.every(r=>!r.specConflicts.length));
});

test('a tall small-diameter cup is not inferred to be a large bowl',()=>{
  const refs=[ref('cup','3008极光水杯'),ref('bowl','普通碗')],index=indexFor(refs,refs.map(r=>entry(r,'')));
  const result=rankSkuMatches(refs,[{id:'cup',distance:1},{id:'bowl',distance:2}],{index,queries:[query],queryText:'直径8.3cm 高8.7cm'});
  assert.equal(result[0].productId,'cup');assert.deepEqual(result[0].specConflicts,[]);
});

test('grid counts, material and utensil kind exclude incompatible candidates even with matching height or model',()=>{
  const refs=[ref('five','316钢餐盒深五格'),ref('four','316钢餐盒深四格'),ref('plastic','PP四格餐盘'),ref('cup','不锈钢杯')];
  const index=indexFor(refs,refs.map(r=>entry(r,'高4cm'))),matches=refs.map((r,i)=>({id:r.id,distance:i}));
  const rows=rankSkuMatches(refs,matches,{index,queries:[query],queryText:'不锈钢四格餐盘 高4cm'});
  assert.equal(rows[0].productId,'four');
  assert.ok(rows.find(r=>r.productId==='five').specConflicts.includes('格数不同'));
  assert.ok(rows.find(r=>r.productId==='plastic').specConflicts.includes('材质不同'));
  assert.ok(rows.find(r=>r.productId==='cup').specConflicts.includes('器型不同'));
  const overridden=rankSkuMatches(refs,matches,{index,queries:[query],queryText:'五格餐盘 高4cm',queryFeatures:'四格不锈钢'});
  assert.equal(overridden[0].productId,'four','an explicit correction replaces the OCR count');
  assert.equal(rankSkuMatches(refs,matches,{queryFeatures:'四格不锈钢'})[0].productId,'four','explicit catalogue conflicts still work when the visual index is unavailable');
  assert.deepEqual(skuEvidence('四格五格餐盘').compartments,[4,5]);
  assert.deepEqual(skuEvidence('805格子白 97105蓝').compartments,[]);
  assert.deepEqual(skuEvidence('十二宫格 ６分区').compartments,[12,6]);
});

test('one matching height never upgrades an unrelated photo to specification-match status',()=>{
  const refs=[ref('plate','白盘')],index=indexFor(refs,[entry(refs[0],'高4cm')]);
  const rows=rankSkuMatches(refs,[{id:'plate',distance:0}],{index,queries:[query],queryText:'高4cm'});
  assert.equal(rows[0].matchStatus,'similar');
});
