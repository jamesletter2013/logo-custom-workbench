import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createArtwork,hydrateProject} from '../web/project-artwork.js';
import {composeArtwork} from '../web/artwork-core.js';
import {toHPGL,toSVG} from '../web/trace-core.js';
import {buildOrderText,logoPltFilename,isGeneratedLogoName,suggestedLogoName,recognizedLogoName,prepareConfirmationDraft,recordPreparedConfirmation} from '../web/order-core.js';
import {buildCustomerRecord} from '../web/customer-records-core.js';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const orderToolsSource=(await readFile(new URL('../web/order-tools.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function createOrderTools','function createOrderTools');
function appFunction(name){
  const start=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);assert.ok(start,`missing actual app function ${name}`);
  const tail=source.slice(start.index),next=/\n(?:(?:async )?function |canvas\.addEventListener\()/g;next.lastIndex=1;
  const end=next.exec(tail);return tail.slice(0,end?end.index:tail.length);
}
const functions=['availableProducts','useTemporaryProduct','catalogSearchText','renderProductGrid','productView','setProductLabels','selectProduct','logoNameRecognitionPending','productionIssue',
  'selectedArtworks','syncStatus','wrapProofText','proofBlob','confirmationValid','recordCustomerConfirmation','makeHandoffPacket','exportPlt','exportProject','validateTemplate','saveTemplate'];
const svgHandler=source.split('\n').find(line=>line.trim().startsWith("$('downloadSvg').onclick="));assert.ok(svgHandler);
const orderToolsInit=source.split('\n').find(line=>line.trim().startsWith('orderTools=createOrderTools('));assert.ok(orderToolsInit);
const script=functions.map(appFunction).join('\n')+'\n'+svgHandler;
const uri=(name,mime='image/png')=>'data:'+mime+';base64,'+Buffer.from(name).toString('base64');
const trace={rings:[[[0,0],[4,0],[4,2],[0,2],[0,0]]],bounds:{minX:0,minY:0,maxX:4,maxY:2,width:4,height:2}};

function fixture(){
  const elements=new Map(),units=Array.from({length:4},()=>({textContent:'mm'})),calls=[],writes=[],downloads=[],mimeCalls=[],texts=[],images=new Map(),imageGates=new Map();let sequence=0,dbFailure=null;const hooks={commit:async()=>{}};
  const element=(id='')=>({id,value:'',checked:false,disabled:false,hidden:false,textContent:'',innerHTML:'',dataset:{},style:{},children:[],open:false,
    classList:{toggle(){},add(){},remove(){}},addEventListener(){},closest:()=> $('orderPanel'),setAttribute(name,value){this[name]=value;},getAttribute(name){return this[name]??null;},removeAttribute(name){delete this[name];},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},showModal(){this.open=true;},close(){this.open=false;}});
  const $=id=>{if(!elements.has(id))elements.set(id,element(id));return elements.get(id);};
  const image=(data,name='product')=>({name,src:data,naturalWidth:600,naturalHeight:400,alpha:[0,128,255]});
  const formal={id:'catalog-formal',name:'正式产品',sku:'FORMAL-001',category:'碗',image:uri('formal','image/jpeg'),catalogVersion:'current',calibrated:true,area:{x:.15,y:.15,width:.7,height:.7,rotationDeg:0},maxWidthMm:120,maxHeightMm:80,defaultWidthMm:30};
  const logo=createArtwork({id:'logo',logoData:uri('mask'),logoName:'绿色贝壳.png',placement:{...createArtwork().placement,widthMm:20,heightMm:10}});
  const project=hydrateProject({schema:'logo-workbench/2',id:'order-1',orderNo:'ORDER-1',customerName:'客户',productId:formal.id,templateSnapshot:structuredClone(formal),objects:[logo],activeObjectId:logo.id,revision:4,confirmed:{revision:4,person:'原经办人'}});
  images.set(formal.image,image(formal.image,'formal'));
  const makeCanvas=()=>{
    const ctx={drawImage(source){this.image=source;},fillRect(){},fillText(text){texts.push(text);},measureText:text=>({width:String(text).length*18}),save(){},restore(){},translate(){},scale(){}};
    return {width:0,height:0,getContext:()=>ctx,
      toDataURL(mime){mimeCalls.push({mime,image:ctx.image});return uri(JSON.stringify({alpha:ctx.image?.alpha||[],name:ctx.image?.name}),mime);},
      toBlob(callback,mime){callback(new Blob(['proof'],{type:mime}));},
    };
  };
  const context=vm.createContext({project,products:[structuredClone(formal)],customProducts:[],catalogVersion:'current',selectedProduct:structuredClone(formal),productImage:images.get(formal.image),
    loading:false,logoPending:false,tracePending:false,productViewPending:false,confirmationPending:false,saveTimer:null,clearTimeout,productGeneration:0,productListKey:'',productListLimit:60,templateListLimit:60,zoom:2,viewCenter:{x:10,y:20},viewPan:null,drag:null,trace,objectSelected:true,selectedArtworkIds:new Set(),objectTransformMode:'scale',
    clone:structuredClone,structuredClone,uid:()=> 'fixture-'+(++sequence),now:()=> '2026-12-01T03:00:00Z',number:(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback,round:(n,d=2)=>Math.round(n*10**d)/10**d,
    readableDate:()=> '时间',escape:value=>String(value??''),$,
    document:{getElementById:$,createElement:tag=>tag==='canvas'?makeCanvas():element(),querySelectorAll:selector=>selector==='[data-placement-unit]'?units:[]},
    artworkColorImages:new Map(),arcTool:{sync(){}},surfaceTool:{active:false,dragging:false,sync(){},deactivate(){}},orderTools:null,
    buildOrderText,logoPltFilename,isGeneratedLogoName,suggestedLogoName,recognizedLogoName,prepareConfirmationDraft,recordPreparedConfirmation,buildCustomerRecord,
    customerRecordStore:{commit:async(snapshot,record,options)=>{if(!options.isCurrent())throw new Error('订单已变化');if(dbFailure)throw dbFailure;calls.push(['confirmation-start',structuredClone(record)]);await hooks.commit(snapshot,record,options);writes.push({action:'confirmation',snapshot:structuredClone(snapshot),record:structuredClone(record),plt:structuredClone(options.plt)});}},
    createOrderTools:config=>config,imageDataUrl:async()=>'',applyRecognizedOrder(){},setOrderScreenshot(){},clearOrderData(){},blobDataURL:async()=>uri('proof'),
    artworkEntries:()=>context.project.objects.filter(object=>object.logoData).map(object=>({object,trace})),
    productionArtwork:()=>composeArtwork(context.project.objects.filter(object=>object.logoData).map(object=>({trace,placement:object.placement}))),
    logoNameJobs:new WeakMap(),placementIssue:()=>'',canRemoveArtwork:()=>true,
    renderCategories:()=>calls.push('categories'),renderTemplates:()=>calls.push('templates'),renderProductViews:()=>calls.push('views'),renderArtworkList:()=>calls.push('artwork-list'),renderStage:()=>calls.push('stage'),syncInputs:()=>calls.push('inputs'),
    switchView:view=>calls.push(['view',view]),scheduleSave:()=>calls.push('schedule-save'),fitLogo:()=>calls.push('fit'),
    edited:reason=>{context.project.revision++;context.project.confirmed=null;calls.push(['edited',reason]);},
    saveProject:async()=>calls.push(['save-project',structuredClone(context.project)]),
    toast:(message,type)=>calls.push(['toast',message,type]),errorToast:error=>calls.push(['error',error.message]),
    setText:(id,value)=>{$(id).textContent=value;},loadArtworkColor:async()=>{},
    loadImage:async data=>{if(imageGates.has(data))return imageGates.get(data);if(images.has(data))return images.get(data);if(/^data:image\/(png|jpeg);base64,/.test(data))return image(data);throw new Error('load failed');},
    db:async(action,store,value)=>{if(dbFailure)throw dbFailure;writes.push({action,store,value:structuredClone(value)});},
    drawArtwork:()=>calls.push('draw-artwork'),toHPGL,toSVG,
    filename:suffix=>'ORDER-1_'+suffix,download:(data,name,mime)=>downloads.push({data,name,mime}),
    templateState:null,templateImage:null,
  });
  vm.runInContext(script,context,{filename:'actual-temporary-product-app-functions.js'});
  return {context,$,units,calls,writes,downloads,mimeCalls,texts,images,imageGates,formal,image,hooks,
    failDb(error){dbFailure=error;},
    temporary(overrides={}){return {...structuredClone(formal),id:'custom-temp-existing',name:'临时托盘',sku:undefined,image:uri('temporary'),temporary:true,calibrated:false,catalogVersion:'old',...overrides};},
  };
}

test('an empty order rejects the handoff before export work while confirmed standalone downloads remain available',async()=>{
  const f=fixture(),c=f.context;
  Object.assign(c.project,{orderNo:'  ',customerName:'',note:'\r\n',orderDetails:''});
  c.syncStatus();
  for(const id of ['downloadPlt','downloadSvg','downloadProof'])assert.equal(f.$(id).disabled,false,id);
  const production=c.productionArtwork,proof=c.proofBlob,exportHPGL=c.toHPGL,steps=[];
  c.productionArtwork=()=>{steps.push('production');return production();};
  c.toHPGL=(...args)=>{steps.push('plt');return exportHPGL(...args);};
  c.proofBlob=(...args)=>{steps.push('proof');return proof(...args);};
  await assert.rejects(c.makeHandoffPacket(),/订单信息为空.*粘贴订单截图或填写订单文字/);
  assert.deepEqual(steps,[],'empty orders must not generate artwork, PLT, or PNG for a combined handoff');
  assert.equal(c.project.confirmed.revision,c.project.revision);
  c.exportPlt();f.$('downloadSvg').onclick();await c.proofBlob();
  assert.ok(f.downloads.some(item=>item.name?.endsWith('.plt')));assert.ok(steps.includes('proof'));
});

test('using a temporary PNG saves a reusable uncalibrated product, selects it, and keeps transparent PNG snapshots',async()=>{
  const f=fixture(),c=f.context,png=uri('transparent-tray');f.images.set(png,f.image(png,'transparent-tray'));
  await c.useTemporaryProduct({imageDataUrl:png,name:'  临时蒸盘  '});
  const stored=f.writes.find(write=>write.store==='templates').value;
  assert.equal(stored.name,'临时蒸盘');assert.match(stored.id,/^custom-temp-/);assert.equal(stored.temporary,true);assert.equal(stored.calibrated,false);assert.equal(stored.image,png);
  assert.equal(stored.imageWidth,600);assert.equal(stored.imageHeight,400);assert.equal(stored.maxWidthMm,100);assert.equal(stored.maxHeightMm,100);
  assert.deepEqual(stored.area,{x:.15,y:.15,width:.7,height:.7,rotationDeg:0});
  assert.equal(c.project.productId,stored.id);assert.equal(c.customProducts[0].id,stored.id);assert.equal(c.selectedProduct.temporary,true);
  assert.match(c.project.templateSnapshot.image,/^data:image\/png;base64,/);assert.ok(f.mimeCalls.length>0);assert.ok(f.mimeCalls.every(call=>call.mime==='image/png'));
  assert.equal(f.$('productSearch').value,'');assert.equal(f.$('productCategory').value,'');
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='view'&&call[1]==='workspace'));
  assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='save-project'));
});

test('temporary products stay first across catalog updates and have a usable name without a SKU',()=>{
  const f=fixture(),c=f.context,temp=f.temporary(),oldFormal={...f.formal,id:'custom-old',catalogVersion:'old'},currentFormal={...f.formal,id:'custom-current',catalogVersion:'current'};
  c.customProducts=[oldFormal,temp,currentFormal];
  assert.deepEqual([...c.availableProducts()].map(p=>p.id),[temp.id,f.formal.id,currentFormal.id]);
  c.catalogVersion='new';assert.deepEqual([...c.availableProducts()].map(p=>p.id),[temp.id,f.formal.id]);
  assert.match(c.catalogSearchText(temp),/临时托盘/);f.$('productSearch').value='临时托盘';f.$('productCategory').value='';c.renderProductGrid();
  assert.equal(f.$('productGrid').children.length,1);assert.match(f.$('productGrid').children[0].innerHTML,/临时托盘/);assert.doesNotMatch(f.$('productGrid').children[0].innerHTML,/undefined/);
});

test('invalid data, busy work, decoding failures, and storage failures leave the current project untouched',async()=>{
  for(const setup of [
    f=>({imageDataUrl:'https://example.com/product.png'}),
    f=>{f.context.loading=true;return {imageDataUrl:uri('temp')};},
    f=>{const png=uri('bad-load');f.imageGates.set(png,Promise.reject(new Error('load failed')));return {imageDataUrl:png};},
    f=>{f.failDb(new Error('storage failed'));return {imageDataUrl:uri('temp')};},
  ]){
    const f=fixture(),before=structuredClone(f.context.project),selected=structuredClone(f.context.selectedProduct),payload=setup(f);
    await assert.rejects(f.context.useTemporaryProduct(payload));
    assert.deepEqual(structuredClone(f.context.project),before);assert.deepEqual(structuredClone(f.context.selectedProduct),selected);assert.equal(f.context.customProducts.length,0);
  }
});

test('temporary creation finishing after an order switch saves the template without replacing the new order',async()=>{
  const f=fixture(),c=f.context,png=uri('delayed');let resolve;f.imageGates.set(png,new Promise(done=>resolve=done));
  const pending=c.useTemporaryProduct({imageDataUrl:png,name:'待载入产品'});c.project=hydrateProject({...structuredClone(c.project),id:'another-order'});const before=structuredClone(c.project);
  resolve(f.image(png));await pending;
  assert.equal(f.writes.filter(write=>write.store==='templates').length,1);assert.equal(c.customProducts.length,1);assert.deepEqual(structuredClone(c.project),before);
});

test('uncalibrated temporary products allow PNG proof without fictitious millimetres and block confirmation, PLT, and SVG',async()=>{
  const f=fixture(),c=f.context;c.selectedProduct=f.temporary();c.project.confirmed={revision:c.project.revision,person:'旧确认'};
  assert.match(c.productionIssue(),/未标定/);c.syncStatus();
  assert.equal(f.$('downloadProof').disabled,false);for(const id of ['downloadPlt','downloadSvg','openConfirm'])assert.equal(f.$(id).disabled,true,id);
  const blob=await c.proofBlob();assert.equal(blob.type,'image/png');assert.ok(f.calls.includes('draw-artwork'));
  assert.ok(f.texts.some(text=>text.includes('临时产品未标定')));assert.equal(f.texts.some(text=>/\bmm\b/.test(text)),false,'relative preview parameters must not appear as real millimetres');
  const confirmation=structuredClone(c.project.confirmed);
  await c.recordCustomerConfirmation();assert.deepEqual(structuredClone(c.project.confirmed),confirmation);
  await assert.rejects(c.makeHandoffPacket(),/未标定/,'handoff containing PLT must be blocked even with a legacy matching confirmation');
  vm.runInContext(orderToolsInit,c);assert.match(c.orderTools.getState().issue,/未标定/,'the actual handoff controller must disable its copy action');
  c.exportPlt();f.$('downloadSvg').onclick();assert.equal(f.downloads.length,0);assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='toast'&&call[1].includes('未标定')));
});

test('formal products retain confirmation and production exports, and preview labels use real units',async()=>{
  const f=fixture(),c=f.context;assert.equal(c.productionIssue(),'');c.syncStatus();
  assert.equal(f.$('openConfirm').disabled,true,'a recorded version need not be recorded twice');assert.equal(f.$('downloadPlt').disabled,false);assert.equal(f.$('downloadSvg').disabled,false);
  c.project.confirmed=null;c.project.note='最新备注';c.project.orderDetails='数量：6件';c.syncStatus();assert.equal(f.$('openConfirm').disabled,false);
  await c.recordCustomerConfirmation();assert.equal(c.project.confirmed.revision,c.project.revision);assert.equal(c.project.confirmed.source,'operator-click');assert.equal(c.project.confirmed.sizeReviewed,false);
  assert.match(c.project.confirmed.note,/最新备注/);assert.match(c.project.confirmed.note,/数量：6件/);assert.equal(f.$('openConfirm').disabled,true);
  const packet=await c.makeHandoffPacket();
  assert.deepEqual(Object.keys(packet).sort(),['orderNo','orderText','plt','pltFilename','proof','revision']);
  assert.equal(packet.orderNo,'ORDER-1');assert.equal(packet.revision,c.project.revision);assert.equal(packet.orderText,buildOrderText(c.project));
  assert.match(packet.orderText,/最新备注/);assert.match(packet.orderText,/数量：6件/);assert.equal(packet.pltFilename,'绿色贝壳.plt');assert.match(packet.plt,/IN;/);assert.match(packet.proof,/^data:image\/png/);
  assert.doesNotMatch(packet.orderText,/确认经办人|确认时间|附件：|\bmm\b/,'editable order text is copied separately from production/confirmation metadata');
  c.exportPlt();f.$('downloadSvg').onclick();assert.equal(f.downloads.length,2);assert.match(f.downloads[0].mime,/hpgl/);assert.equal(f.downloads[0].name,'绿色贝壳.plt');assert.equal(f.downloads[1].mime,'image/svg+xml');
  c.selectedProduct.calibrated=false;assert.equal(c.productionIssue(),'','new temporary restriction must not silently change the prior formal-template workflow');
  c.setProductLabels(c.selectedProduct);assert.ok(f.units.every(unit=>unit.textContent==='mm'));assert.equal(f.$('calibrateTemporaryProduct').hidden,true);
});

test('the handoff packet retains exact editable order and recipient text independently of the proof image',async()=>{
  const f=fixture(),c=f.context;
  Object.assign(c.project,{
    orderNo:'0005127630122073211840',customerName:'青青陕南菜',note:'LOGO 使用黑色\n确认后生产，整单配套',
    orderDetails:'收货人：王明裕\n电话：13134204574-5559\n地址：辽宁省 盘锦市 兴隆台区 兴盛街道利港银河\n新城二期商网盘宇街20-103号\n商品编号：ZYJZPP0050-10B\nSKU：10英寸[椭圆子母盘]素白[钢化A8用更]\n数量：2件',
  });
  const packet=await c.makeHandoffPacket();
  assert.equal(packet.orderNo,'0005127630122073211840');assert.equal(typeof packet.orderNo,'string');
  assert.equal(packet.orderText,[
    '订单号：0005127630122073211840','客户：青青陕南菜','订单备注：LOGO 使用黑色','确认后生产，整单配套',
    '收货人：王明裕','电话：13134204574-5559','地址：辽宁省 盘锦市 兴隆台区 兴盛街道利港银河','新城二期商网盘宇街20-103号',
    '商品编号：ZYJZPP0050-10B','SKU：10英寸[椭圆子母盘]素白[钢化A8用更]','数量：2件',
  ].join('\n'),'plain order text must carry the full recipient details, rather than relying on the image footer');
  assert.equal(packet.proof,uri('proof'));assert.equal(packet.pltFilename,'绿色贝壳.plt');assert.match(packet.plt,/^IN;\nSP1;/);
  assert.doesNotMatch(packet.orderText,/确认经办人|确认时间|附件：|data:image|\.plt/);
});

test('one handoff click copies order text and both files for manual pasting without filling an app',async()=>{
  const f=fixture(),c=f.context;c.selectedProduct=f.temporary();const connections=[],packets=[],textCopies=[];
  c.window={addEventListener(){}};c.document.addEventListener=()=>{};
  c.navigator={clipboard:{writeText:async text=>{textCopies.push(text);}}};
  c.connectOrderHelper=async options=>{connections.push(structuredClone(options));};c.copyOrderFiles=async packet=>{packets.push(structuredClone(packet));return {fileCount:2,textCopied:true,files:['效果确认.png',packet.pltFilename]};};
  c.fillWecomDraft=async()=>{throw new Error('Clipboard copying must not fill an app');};
  vm.runInContext(orderToolsSource,c);vm.runInContext(orderToolsInit,c);
  assert.equal(f.$('copyHandoff').disabled,true);await f.$('copyHandoff').onclick();
  assert.equal(connections.length,0);assert.equal(packets.length,0);assert.ok(f.calls.some(call=>Array.isArray(call)&&call[0]==='error'&&call[1].includes('未标定')));
  c.selectedProduct=structuredClone(f.formal);c.orderTools.sync();assert.equal(f.$('copyHandoff').disabled,false);
  await f.$('copyHandoff').onclick();assert.deepEqual(connections,[{forCopy:true}]);assert.equal(packets.length,1);
  assert.equal(packets[0].pltFilename,'绿色贝壳.plt');assert.equal(packets[0].orderText,'订单号：ORDER-1\n客户：客户');
  assert.match(packets[0].proof,/^data:image\/png/);assert.match(packets[0].plt,/^IN;/);assert.deepEqual(textCopies,[],'native handoff owns the combined clipboard without a browser text overwrite');
  assert.equal(f.$('handoffState').textContent,'已复制订单文字、效果图和PLT，可手动粘贴。');assert.doesNotMatch(f.$('handoffState').textContent,/\.txt/i);
});

test('confirmation archive, handoff and direct PLT export use only the customer LOGO name',async()=>{
  const f=fixture(),c=f.context;
  c.project.logoName='杜阿姨美食铺.png';c.project.customerName='与标志名不同的客户';c.project.orderNo='0009876543210123456789';c.project.revision=47;c.project.confirmed=null;
  c.project.objects.push(createArtwork({id:'greeting-text',logoData:uri('greeting'),logoSource:'text',logoName:'文字：欢迎光临',textLogo:{content:'欢迎光临'}}));
  c.project.objects.push(createArtwork({id:'library-pattern',logoData:uri('pattern'),logoName:'筷挑长面',foodMotif:{id:'noodle-lift',version:1,trace:structuredClone(trace)}}));
  c.project.activeObjectId='library-pattern';
  await c.recordCustomerConfirmation();
  const archived=f.writes.find(write=>write.action==='confirmation');assert.ok(archived,'the confirmed production file must be archived');
  assert.equal(archived.plt.filename,'杜阿姨美食铺.plt');assert.equal(c.project.confirmed.revision,47);
  const packet=await c.makeHandoffPacket();assert.equal(packet.pltFilename,'杜阿姨美食铺.plt');
  c.exportPlt();assert.equal(f.downloads.length,1);assert.equal(f.downloads[0].name,'杜阿姨美食铺.plt');
  assert.equal(packet.plt,archived.plt.text);assert.equal(f.downloads[0].data,archived.plt.text);
  assert.doesNotMatch(packet.pltFilename,/订单|000987|V47|欢迎光临|筷挑长面|与标志名/);
});

test('an anonymous pasted LOGO is blocked until named, then every production path uses the saved name',async()=>{
  const f=fixture(),c=f.context;c.project.logoName='粘贴LOGO-1796177828886.png';c.project.confirmed=null;
  c.syncStatus();assert.equal(f.$('openConfirm').disabled,true);assert.equal(f.$('downloadPlt').disabled,true);
  await c.recordCustomerConfirmation();assert.equal(f.writes.length,0);assert.equal(c.project.confirmed,null);
  await assert.rejects(c.makeHandoffPacket(),/请填写LOGO名称/);
  c.project.logoExportName='杜阿姨美食铺';await c.recordCustomerConfirmation();
  const archived=f.writes.find(write=>write.action==='confirmation');assert.equal(archived.plt.filename,'杜阿姨美食铺.plt');
  const packet=await c.makeHandoffPacket();assert.equal(packet.pltFilename,'杜阿姨美食铺.plt');
  c.exportPlt();assert.equal(f.downloads.at(-1).name,'杜阿姨美食铺.plt');assert.equal(packet.plt,archived.plt.text);
});

test('missing a LOGO name blocks production without mislabelling a calibrated PNG proof as uncalibrated',async()=>{
  for(const temporary of [false,true]){
    const f=fixture(),c=f.context;c.selectedProduct={...structuredClone(f.formal),temporary,calibrated:true};
    c.project.logoName='粘贴LOGO.png';c.project.confirmed=null;c.syncStatus();
    assert.match(c.productionIssue(),/请填写LOGO名称/);assert.equal(f.$('downloadProof').disabled,false);assert.equal(f.$('openConfirm').disabled,true);
    assert.equal(f.$('logoSizeSummary').textContent,'20 × 10 mm');
    const blob=await c.proofBlob();assert.equal(blob.type,'image/png');
    assert.ok(f.texts.some(text=>text.includes('组合尺寸 20 × 10 mm')));
    assert.equal(f.texts.some(text=>text.includes('未标定')),false,'a naming requirement must not change the product calibration status');
  }
});

test('handoff packets still reject missing or outdated customer confirmation before generating production files',async()=>{
  for(const confirmed of [null,{revision:3}]){
    const f=fixture(),c=f.context;c.project.confirmed=confirmed;const before=structuredClone(c.project);
    await assert.rejects(c.makeHandoffPacket(),/当前版本的客户确认/);
    assert.deepEqual(structuredClone(c.project),before);assert.equal(f.calls.includes('draw-artwork'),false);assert.equal(f.downloads.length,0);
  }
});

test('recording confirmation during order recognition, placement errors, or invalid production leaves the design unconfirmed',async()=>{
  for(const setup of [c=>{c.orderTools={recognizing:true};},c=>{c.drag={};},c=>{c.viewPan={};},c=>{c.arcTool.dragging=true;},c=>{c.surfaceTool.dragging=true;},c=>{c.placementIssue=()=> '产品图片尚未就绪';},c=>{c.productionArtwork=()=>{throw new Error('无效轮廓');};},c=>{c.toHPGL=()=>{throw new Error('无效生产文件');};}]){
    const f=fixture(),c=f.context;c.project.confirmed=null;const before=structuredClone(c.project);setup(c);await c.recordCustomerConfirmation();
    assert.deepEqual(structuredClone(c.project),before);assert.equal(f.calls.some(call=>Array.isArray(call)&&call[0]==='save-project'),false);
  }
});

test('temporary labels disclose relative units and expose calibration; product export preserves PNG transparency metadata',async()=>{
  const f=fixture(),c=f.context;c.selectedProduct=f.temporary();c.productImage=f.image(c.selectedProduct.image,'alpha-product');
  c.setProductLabels(c.selectedProduct);assert.ok(f.units.every(unit=>unit.textContent==='预览'));assert.equal(f.$('printAreaInfo').hidden,false);assert.equal(f.$('calibrateTemporaryProduct').hidden,false);assert.match(f.$('stageCaption').textContent,/未标定/);
  await c.exportProject();assert.equal(f.downloads.length,1);const packet=JSON.parse(f.downloads[0].data);
  assert.match(packet.portableTemplate.image,/^data:image\/png;base64,/);assert.equal(packet.portableTemplate.temporary,true);assert.equal(packet.portableTemplate.exportScope,'current-view');
  const encoded=JSON.parse(Buffer.from(packet.portableTemplate.image.split(',')[1],'base64').toString());assert.deepEqual(encoded.alpha,[0,128,255]);
  assert.ok(f.mimeCalls.every(call=>call.mime==='image/png'));
});

test('saving a temporary template keeps it temporary until explicit calibration and keeps PNG when converted to formal',async()=>{
  for(const calibrated of [false,true]){
    const f=fixture(),c=f.context,temp=f.temporary();c.templateState=temp;c.templateImage=f.image(temp.image,'temporary');
    f.$('templateName').value='标定后的托盘';f.$('templateCategory').value='托盘';f.$('templateWidth').value='250';f.$('templateHeight').value='200';f.$('templatePlacement').value='托盘中心';f.$('templateCalibrated').checked=calibrated;
    await c.saveTemplate();const value=f.writes.find(write=>write.store==='templates').value;
    assert.equal(value.calibrated,calibrated);assert.equal(value.temporary,!calibrated);assert.equal(value.maxWidthMm,250);assert.equal(value.maxHeightMm,200);assert.equal(value.catalogVersion,'current');
    assert.match(value.image,/^data:image\/png;base64,/);assert.ok(f.mimeCalls.every(call=>call.mime==='image/png'));
    assert.equal(c.productionIssue()==='',calibrated);
  }
});

test('large reference catalogues page sixty cards, keep aliases searchable and report photos separately from products',()=>{
  const f=fixture(),c=f.context;
  c.products.push(...Array.from({length:100},(_,i)=>({...f.formal,id:'photo-'+i,sku:'',name:'DSC_'+i,sourceFile:'碗/DSC_'+i+'.jpg',sourceAliases:i===99?['旧目录/顾客同款.jpg']:[],catalogEntryKind:'photo'})));
  c.renderProductGrid();assert.equal(f.$('productGrid').children.length,61);
  assert.match(f.$('catalogSummary').textContent,/1 款已整理产品 · 100 张新增底图/);
  const more=f.$('productGrid').children.at(-1);assert.match(more.textContent,/60 \/ 101/);more.onclick();assert.equal(f.$('productGrid').children.length,101);
  f.$('productSearch').value='顾客同款';c.renderProductGrid();assert.equal(f.$('productGrid').children.length,1);assert.equal(f.$('productGrid').children[0].dataset.productId,'photo-99');
  f.$('productSearch').value='';c.renderProductGrid();assert.equal(f.$('productGrid').children.length,61,'changing a filter resets the initial page');
});


test('customer confirmation is saved with its customer row before enabling handoff and duplicate clicks share one write',async()=>{
  const f=fixture(),c=f.context;c.project.confirmed=null;c.project.orderNo='001234567890123456789';c.project.orderDetails='数量：6件';
  let release;const gate=new Promise(resolve=>{release=resolve;});f.hooks.commit=()=>gate;
  const pending=c.recordCustomerConfirmation();
  assert.equal(c.confirmationPending,true);assert.equal(c.project.confirmed,null);assert.equal(f.$('openConfirm').disabled,true);assert.equal(f.$('openConfirm').textContent,'正在记录…');assert.equal(f.$('downloadPlt').disabled,true);
  await c.recordCustomerConfirmation();assert.equal(f.calls.filter(call=>call[0]==='confirmation-start').length,1);assert.equal(f.writes.filter(write=>write.action==='confirmation').length,0);
  release();await pending;
  assert.equal(c.confirmationPending,false);assert.equal(c.project.confirmed.revision,c.project.revision);const row=f.writes.find(write=>write.action==='confirmation');
  assert.equal(row.record.orderNo,'001234567890123456789');assert.equal(row.record.quantity,'6');assert.equal(row.record.projectId,c.project.id);assert.equal(row.snapshot.confirmed.revision,row.record.revision);assert.equal(row.plt.filename,'绿色贝壳.plt');assert.match(row.plt.text,/^IN;/);
  assert.equal(f.$('downloadPlt').disabled,false);assert.ok(f.calls.some(call=>call[0]==='toast'&&call[1].includes('汇入客户数据')));
  await c.recordCustomerConfirmation();assert.equal(f.writes.filter(write=>write.action==='confirmation').length,1);
});

test('a failed customer-record transaction leaves the version unconfirmed and permits a retry',async()=>{
  const f=fixture(),c=f.context;c.project.confirmed=null;f.failDb(new Error('存储空间不足'));
  await c.recordCustomerConfirmation();assert.equal(c.project.confirmed,null);assert.equal(c.confirmationPending,false);assert.equal(f.$('openConfirm').disabled,false);assert.equal(f.$('downloadPlt').disabled,true);
  assert.equal(f.writes.filter(write=>write.action==='confirmation').length,0);assert.ok(f.calls.includes('schedule-save'),'a failed confirmation must restore ordinary unconfirmed draft saving');assert.ok(f.calls.some(call=>call[0]==='error'&&/客户确认未保存.*存储空间不足/.test(call[1])));assert.equal(f.calls.some(call=>call[0]==='toast'&&call[1].includes('汇入客户数据')),false);
  f.failDb(null);await c.recordCustomerConfirmation();assert.equal(c.project.confirmed.revision,c.project.revision);
});

test('a completion for an old project or edited revision never confirms the current design',async()=>{
  for(const change of [c=>{c.project=hydrateProject({...structuredClone(c.project),id:'other-order'});},c=>{c.project.revision++;c.project.note='更新备注';}]){
    const f=fixture(),c=f.context;c.project.confirmed=null;let release;f.hooks.commit=()=>new Promise(resolve=>{release=resolve;});const pending=c.recordCustomerConfirmation();
    change(c);release();await pending;assert.equal(c.project.confirmed,null);assert.equal(c.confirmationPending,false);assert.equal(f.calls.some(call=>call[0]==='toast'&&call[1].includes('汇入客户数据')),false);
  }
});


test('each confirmation archives its exact production PLT and later layout changes preserve the prior file',async()=>{
  const f=fixture(),c=f.context;c.project.confirmed=null;await c.recordCustomerConfirmation();
  const first=f.writes.find(write=>write.action==='confirmation');const oldPlt=first.plt.text;
  c.project.placement.widthMm=30;c.project.revision++;c.project.confirmed=null;await c.recordCustomerConfirmation();
  const files=f.writes.filter(write=>write.action==='confirmation');assert.equal(files.length,2);assert.equal(files[0].plt.text,oldPlt);assert.notEqual(files[1].plt.text,oldPlt);assert.notEqual(files[0].record.id,files[1].record.id);
  assert.equal(files[0].plt.filename,'绿色贝壳.plt');assert.equal(files[1].plt.filename,'绿色贝壳.plt');
});

test('652 sub-grid holes are optimized automatically for confirmation, archived PLT, download, SVG and handoff',async()=>{
  const f=fixture(),c=f.context,rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
  const rings=[rect(0,0,50,20)];
  for(let i=0;i<652;i++)rings.push(rect((40+(i%41)*40+.1)/40,(40+Math.floor(i/41)*40+.1)/40,.005,.005));
  const combined=composeArtwork([{trace:{rings,bounds:{minX:0,minY:0,maxX:50,maxY:20,width:50,height:20}},placement:{widthMm:50,heightMm:20,x:25,y:10}}]);
  const original=structuredClone(combined);
  assert.throws(()=>toHPGL(combined,{widthMm:50,heightMm:20}),error=>error.code==='DETAIL_TOO_SMALL');
  c.productionArtwork=()=>combined;c.project.confirmed=null;
  await c.recordCustomerConfirmation();
  const saved=f.writes.find(write=>write.action==='confirmation');assert.ok(saved,'customer confirmation should finish without manual artwork changes');
  assert.equal(c.project.confirmed.productionCleanup.total,652);assert.equal(c.project.confirmed.productionCleanup.filledHoles,652);
  assert.equal(saved.snapshot.confirmed.productionCleanup.total,652);assert.match(f.$('confirmedDetails').textContent,/已自动优化 652/);
  c.exportPlt();f.$('downloadSvg').onclick();
  assert.equal(f.downloads.length,2);assert.equal(f.downloads[0].data,saved.plt.text);
  assert.equal((f.downloads[1].data.match(/ Z/g)||[]).length,1,'SVG must use the same cleaned contour');
  const packet=await c.makeHandoffPacket();assert.equal(packet.plt,saved.plt.text);
  assert.ok(f.texts.some(text=>text.includes('自动优化 652')),'proof must record the automatic production cleanup');
  assert.deepEqual(combined,original,'preserve original geometry so enlarging can recover the details');
  assert.equal(f.calls.some(call=>call[0]==='error'),false);
});

test('cleanup details are not carried onto a later edited version',async()=>{
  const f=fixture(),c=f.context;c.project.confirmed.productionCleanup={total:652,filledHoles:652,removedSpecks:0,gridMm:.025};
  c.project.revision++;c.project.confirmed=null;
  await c.recordCustomerConfirmation();assert.equal(c.project.confirmed.productionCleanup,undefined);
  await c.proofBlob();assert.equal(f.texts.some(text=>text.includes('自动优化')),false);
});
