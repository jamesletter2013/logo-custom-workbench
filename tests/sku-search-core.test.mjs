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
