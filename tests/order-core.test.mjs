import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOrderText, orderFieldsFromRecognition, buildHandoffSummary, buildOrderText, logoPltFilename, suggestedLogoName, recognizedLogoName, isGeneratedLogoName} from '../web/order-core.js';

test('千牛：长订单号不丢精度，保留分机、跨行地址、加标备注及数量', () => {
  const r = parseOrderText(`国家补贴 待发货 5123456789012345678 详情 开票 工单 备注
订单总价：￥483.40（共36件，含邮费0.00元）
收货信息：测试客户，13800000000-1234，测试省测试市
测试区测试街道1号
订单备注：加logo：示例店 12.7【经办人 | 11-30 17:12】
商用托盘产品
SKU：颜色分类：长25*宽20*高4.5厘米
编号：TEST25*20*4.5cm
发货时间：12月07日前发货`);
  assert.equal(r.orderNo, '5123456789012345678');
  assert.equal(r.customerName, '测试客户');
  assert.equal(r.phone, '13800000000-1234');
  assert.equal(r.address, '测试省测试市测试区测试街道1号');
  assert.equal(r.note, '加logo:示例店 12.7【经办人 | 11-30 17:12】');
  assert.equal(r.productCode, 'TEST25*20*4.5cm');
  assert.equal(r.quantity, '36');
  assert.equal(r.ambiguous, false);
});

test('抖店：忽略复制图标识别出的孤立0，保留紫色多行备注及打码信息', () => {
  const note = '■彩印logo 示例面馆祝您生日快乐【小明 11-17 19:23】；\n白色盘子不发货 补工费【小明 11-17 19:26】';
  const r = parseOrderText(`已完成
6931234567890123456 0
${note}
商品标题 [已发10/10]
规格 9英寸[红白]
编码 TEST9020-9HB
物流信息 极兔速递JT123456789012345678
收货信息 郭*，1***，测试省测试市***`, {remarkText: note});
  assert.equal(r.orderNo, '6931234567890123456');
  assert.equal(r.note, note.slice(1).normalize('NFKC'));
  assert.equal(r.customerName, '郭*');
  assert.equal(r.phone, '1***');
  assert.equal(r.address, '测试省测试市***');
  assert.equal(r.quantity, '10');
  assert.equal(r.productCode, 'TEST9020-9HB');
});

test('拼多多：带连字符订单号、旗标备注以及截断提示', () => {
  const r = parseOrderText(`订单编号：261130-123456789012345 复制
下单时间：2026/11/30 21:49
商品说明
X6
实收：￥160.80
● 紫色 加logo：示例鸡饭店（客服邀请下单时. 复制
地址 修改备注 指定快递 优先发货 小额打款`);
  assert.equal(r.orderNo, '261130-123456789012345');
  assert.equal(r.customerName, '');
  assert.equal(r.note, '加logo:示例鸡饭店(客服邀请下单时.');
  assert.equal(r.noteTruncated, true);
  assert.equal(r.quantity, '6');
});

test('拼多多：地址弹窗可补充同一订单，不把按钮文字当成客户信息', () => {
  const r = parseOrderText(`订单编号：261130-123456789012345 复制
收货信息
通过平台提示
收货人 张**
手机号 1*********6 查看手机号
联系地址 测试省测试市测试区 **** 查看姓名和地址
复制 修改地址 核对地址`);
  assert.equal(r.customerName, '张**');
  assert.equal(r.phone, '1*********6');
  assert.equal(r.address, '测试省测试市测试区 ****');
  const merged = orderFieldsFromRecognition({orderNo:r.orderNo,note:'完整备注',orderDetails:'数量：6件'}, r);
  assert.equal(merged.note, undefined);
  assert.match(merged.orderDetails, /数量：6件/);
  assert.match(merged.orderDetails, /收货人：张\*\*/);
});

test('新订单清除旧客户信息，同一订单不以截断备注覆盖完整备注', () => {
  const previous = {orderNo:'261130-123456789012345',customerName:'旧客户',note:'旧备注',orderDetails:'旧地址'};
  const next = orderFieldsFromRecognition(previous, parseOrderText('订单编号：261201-987654321098765'));
  assert.deepEqual(next, {orderNo:'261201-987654321098765',customerName:'',note:'',orderDetails:''});
  const old = {...previous, note:'完整备注，不发白盘'};
  const patch = orderFieldsFromRecognition(old, parseOrderText(`${old.orderNo}\n订单备注：完整备注...`));
  assert.equal(patch.note, undefined);
});

test('多订单或空截图不自动覆盖订单', () => {
  assert.throws(() => orderFieldsFromRecognition({}, parseOrderText('订单编号：261130-123456789012345\n订单编号：261130-987654321098765')), /多个订单/);
  assert.throws(() => orderFieldsFromRecognition({}, parseOrderText('待发货 发货 复制')), /未识别/);
});

test('平台复制的收货文本可填写，不需要再次截图', () => {
  const r = parseOrderText('测试客户，13800000000，测试省测试市测试区');
  assert.equal(r.customerName, '测试客户');
  assert.equal(r.address, '测试省测试市测试区');
});

test('交接信息包含完整备注、收货信息、版本和毫米尺寸，拒绝未确认版本', () => {
  const project = {orderNo:'261201-123456789012345',customerName:'测试客户',note:'加logo；白盘不发货\n补工费',orderDetails:'地址：测试地址',revision:4,confirmed:{revision:4,person:'经办人',at:'2026-12-01T01:00:00Z',note:'客户聊天确认'}};
  const options = {project,product:{name:'示例碗',viewLabel:'内面'},objects:[{logoSource:'image',logoName:'标志',placement:{widthMm:50,heightMm:13.1,rotation:10}}],bounds:{width:52,height:24}};
  const text = buildHandoffSummary(options);
  for (const expected of ['261201-123456789012345','测试客户','V4','50 × 13.1 mm','加logo；白盘不发货\n补工费','地址：测试地址','效果确认.png','生产轮廓.plt']) assert.ok(text.includes(expected), expected);
  assert.throws(() => buildHandoffSummary({...options, project:{...project,revision:5}}), /当前版本/);
});

test('复制订单文字只取当前可编辑字段，保留长订单号、原文和多行备注', () => {
  const project = {orderNo:'6931234567890123456',customerName:'张**（客户Ａ）',note:'彩印绿色贝壳＋酒店名称\n白色盘子不发货 １２.７',orderDetails:'收货人：张**\n电话：1***\n地址：测试省测试市***\nSKU：红白盘\n数量：10件',
    revision:9,confirmed:{revision:9,person:'不应复制的经办人'},confirmationDraft:{note:'旧草稿'},productId:'不应复制的产品',placement:{widthMm:50,heightMm:20}};
  const before=structuredClone(project);
  assert.equal(buildOrderText(project),'订单号：6931234567890123456\n客户：张**（客户Ａ）\n订单备注：彩印绿色贝壳＋酒店名称\n白色盘子不发货 １２.７\n收货人：张**\n电话：1***\n地址：测试省测试市***\nSKU：红白盘\n数量：10件');
  assert.deepEqual(project,before);
});

test('空订单字段省略，不生成无、确认版本、尺寸或附件说明', () => {
  assert.equal(buildOrderText({orderNo:'  ',customerName:null,note:'\r\n',orderDetails:'',revision:4,confirmed:{revision:4}}),'');
  assert.equal(buildOrderText(null),'');assert.equal(buildOrderText(),'');
  assert.equal(buildOrderText({orderDetails:'  数量：6件\r\n地址：测试地址  '}),'数量：6件\n地址：测试地址');
});

test('识别结果及随后人工修改的订单字段即时反映到复制文字', () => {
  const project={orderNo:'旧订单',customerName:'旧客户',note:'旧备注',orderDetails:'旧地址',confirmed:null};
  Object.assign(project,orderFieldsFromRecognition(project,parseOrderText('订单编号：261201-123456789012345\n收货人：测试客户\n手机号：13800000000\n联系地址：测试地址\n订单备注：彩印贝壳\nSKU：9英寸红白\nX6')));
  project.note='人工核对后：仅做logo，不发白盘';
  const text=buildOrderText(project);assert.match(text,/261201-123456789012345/);assert.match(text,/人工核对后：仅做logo，不发白盘/);assert.match(text,/数量：6件/);assert.doesNotMatch(text,/旧订单|旧客户|旧备注|旧地址|彩印贝壳/);
});

const image=(id,name,data='data:image/png;base64,aQ==')=>({id,logoSource:'image',logoName:name,logoData:data});
const text=(id,content)=>({id,logoSource:'text',logoData:'data:image/png;base64,dA==',textLogo:{content}});

test('组合PLT稳定使用首个有效图片名称，编辑选择不会改名', () => {
  const project={activeObjectId:'second',objects:[image('first','仙味谷.png'),text('word','祝您生日快乐'),image('second','绿色贝壳.JPG')]},before=structuredClone(project);
  assert.equal(logoPltFilename(project),'仙味谷.plt');assert.deepEqual(project,before);
  project.activeObjectId='word';assert.equal(logoPltFilename(project),'仙味谷.plt');
  project.objects.unshift(image('empty','空上传.png',''));project.activeObjectId='empty';assert.equal(logoPltFilename(project),'仙味谷.plt');
  project.objects[1].logoName='  ';assert.equal(logoPltFilename(project),'绿色贝壳.plt');
  assert.equal(Array.isArray(logoPltFilename(project)),false,'multiple objects remain a single combined PLT');
});

test('只有文字时稳定使用首个文字内容，兼容旧单图项目与无名LOGO回退', () => {
  assert.equal(logoPltFilename({activeObjectId:'b',objects:[text('a','仙味谷'),text('b','祝您生日快乐')]}),'仙味谷.plt');
  assert.equal(logoPltFilename({activeObjectId:'missing',objects:[text('a','仙味谷'),text('b','祝您生日快乐')]}),'仙味谷.plt');
  assert.equal(logoPltFilename({logoData:'old-mask',logoName:'旧项目贝壳.webp'}),'旧项目贝壳.plt');
  assert.equal(logoPltFilename({objects:[],logoData:'stale-facade',logoName:'不应回退旧对象.png'}),'LOGO.plt');
  for(const project of [undefined,null,{}, {objects:[image('a','')]}, {objects:[text('a','  ')]}])assert.equal(logoPltFilename(project),'LOGO.plt');
});

test('PLT严格使用LOGO原名，不附加订单、版本、客户名称或尺寸信息', () => {
  const project={orderNo:'3317219292025014998',revision:522,customerName:'订单收件人',activeObjectId:'logo',objects:[image('logo','杜阿姨美食铺.png')]};
  assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  Object.assign(project,{orderNo:'另一个订单号',revision:523,customerName:'另一位客户',note:'文字或尺寸都不能成为文件后缀'});
  Object.assign(project.objects[0],{placement:{widthMm:30,heightMm:4.59,rotation:27},logoEdit:{threshold:88}});
  assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  project.objects[0].logoName='杜阿姨美食铺.v2.png';assert.equal(logoPltFilename(project),'杜阿姨美食铺.v2.plt','用户原名里的版本属于LOGO名称');
  const words=text('word','杜阿姨美食铺');words.logoName='文字：杜阿姨美食铺';
  assert.equal(logoPltFilename({...project,activeObjectId:'word',objects:[words]}),'杜阿姨美食铺.plt','使用完整文字内容，不能带编辑器的文字标签');
});

test('餐饮素材与店名组合时，PLT优先使用客户LOGO或店名而非素材名称', () => {
  const motif=(id,name)=>({...image(id,name),foodMotif:{id,version:1}});
  const noodles=motif('noodle-lift','筷挑长面'),dumplings=motif('dumpling-crescent','半月水饺');
  const words=text('shop','杜阿姨美食铺'),uploaded=image('customer','客户原标.v2.PNG');
  const project={activeObjectId:noodles.id,objects:[noodles,words,dumplings]};
  assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  project.activeObjectId=dumplings.id;assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  project.objects.push(uploaded);assert.equal(logoPltFilename(project),'客户原标.v2.plt');
  project.activeObjectId='shop';assert.equal(logoPltFilename(project),'客户原标.v2.plt','客户上传原标仍优先于文字');
  project.objects.push(image('second-upload','另一张原标.webp'));project.activeObjectId='second-upload';
  assert.equal(logoPltFilename(project),'客户原标.v2.plt','仅选中另一原标不能改变组合文件名');
  project.objects=project.objects.filter(object=>object.foodMotif);project.activeObjectId=dumplings.id;
  assert.equal(logoPltFilename(project),'筷挑长面.plt','仅有素材时稳定使用首个素材本名');
  project.activeObjectId='missing';assert.equal(logoPltFilename(project),'筷挑长面.plt');
  project.objects.unshift(text('literal','门店.png'));assert.equal(logoPltFilename(project),'门店.png.plt','文字内容不因同时有素材而被去掉扩展名');
});

test('图片识别文字优先于该图文件名，且手动名称始终优先',()=>{
  const object={...image('logo','4ddf1d5ae340163afe94e8e5f1b98d5e.png'),logoOriginalData:'data:image/png;base64,b3JpZ2luYWw=',logoRecognizedName:'  520 Bar  '};
  const project={objects:[object],activeObjectId:'logo',revision:5,confirmed:{revision:5},logoExportName:''},before=structuredClone(project);
  assert.equal(recognizedLogoName(project),'520 Bar');assert.equal(suggestedLogoName(project),'520 Bar');assert.equal(logoPltFilename(project),'520 Bar.plt');
  assert.deepEqual(project,before,'name lookup never rewrites source artwork, filename, recognition, or confirmation');
  project.logoExportName='客户手动名称';
  assert.equal(logoPltFilename(project),'客户手动名称.plt');assert.equal(recognizedLogoName(project),'520 Bar','recognition is separate from the manual override');
  assert.equal(suggestedLogoName(project),'520 Bar');
  assert.equal(logoPltFilename({logoData:'legacy-mask',logoName:'旧原稿.png',logoRecognizedName:'旧单图字样'}),'旧单图字样.plt');
});

test('选中其他对象不会改变已确认项目的识别名称或PLT文件名',()=>{
  const project={objects:[
    {...image('first','第一张原稿.png'),logoRecognizedName:'首店'},
    {...image('second','第二张原稿.png'),logoRecognizedName:'次店'},
    text('words','文字店名'),
    {...image('motif','餐饮素材'),foodMotif:{id:'icon',version:1}},
  ],activeObjectId:'first',revision:11,confirmed:{revision:11}};
  const confirmed=structuredClone(project.confirmed);
  for(const activeObjectId of ['second','words','motif','missing','first']){
    project.activeObjectId=activeObjectId;
    assert.equal(recognizedLogoName(project),'首店');assert.equal(suggestedLogoName(project),'首店');assert.equal(logoPltFilename(project),'首店.plt');
    assert.deepEqual(project.confirmed,confirmed);assert.equal(project.revision,11);
  }
  project.objects[0].logoRecognizedName='';
  assert.equal(recognizedLogoName(project),'','recognition on a later image does not displace the first suitable image');
  assert.equal(logoPltFilename(project),'第一张原稿.plt');
  project.objects[0].logoName='粘贴LOGO.png';
  assert.equal(recognizedLogoName(project),'次店','an anonymous image without recognized text is not a naming candidate');
  assert.equal(logoPltFilename(project),'次店.plt');
});

test('识别的是图片字样而非文件扩展名，并沿用安全PLT命名',()=>{
  const project={objects:[{...image('logo','上传.png'),logoRecognizedName:'门店.png'}]};
  assert.equal(recognizedLogoName(project),'门店.png');assert.equal(logoPltFilename(project),'门店.png.plt');
  project.objects[0].logoRecognizedName='../520 Bar:<红>?';
  assert.equal(recognizedLogoName(project),'../520 Bar:<红>?','the name input can display the recognized text without rewriting it');
  assert.doesNotMatch(logoPltFilename(project),/[\\/:*?"<>|\u0000-\u001f]/);
  project.objects[0].logoRecognizedName='名🌈'.repeat(60);
  assert.ok(Buffer.byteLength(logoPltFilename(project).slice(0,-4),'utf8')<=160);
  for(const logoRecognizedName of [undefined,null,{},123,'字'.repeat(201),'   ']){
    project.objects[0].logoRecognizedName=logoRecognizedName;
    assert.equal(recognizedLogoName(project),'');assert.equal(logoPltFilename(project),'上传.plt');
  }
  const words={...text('words','真实文字'),logoRecognizedName:'陈旧识别'};
  const motif={...image('motif','餐饮图案'),foodMotif:{id:'icon',version:1},logoRecognizedName:'陈旧识别'};
  for(const object of [words,motif])assert.equal(recognizedLogoName({objects:[object]}),'','text objects and built-in motifs do not supply image OCR names');
});

test('历史粘贴时间戳和新匿名粘贴名不能当作LOGO名称导出', () => {
  for(const name of ['粘贴LOGO-1796177828886.png','粘贴LOGO-1796177828886','粘贴LOGO-1796177828886.JPG','粘贴LOGO.png','粘贴LOGO']){
    const project={activeObjectId:'paste',objects:[image('paste',name)],orderNo:'不能用订单号代替店名',customerName:'收货人不是店名'};
    assert.equal(isGeneratedLogoName(name),true,name);assert.equal(suggestedLogoName(project),'LOGO',name);assert.equal(logoPltFilename(project),'LOGO.plt',name);
    assert.equal(logoPltFilename({logoData:'old-mask',logoName:name}),'LOGO.plt','旧单图草稿也能去掉匿名粘贴名');
  }
});

test('聊天图片的摘要和UUID文件名不再当作店名，旧草稿同样使用真实文字或明确名称', () => {
  const opaqueNames = [
    '4ddf1d5ae340163afe94e8e5f1b98d5e.png',
    '4DDF1D5AE340163AFE94E8E5F1B98D5E.JPG',
    'a'.repeat(40)+'.webp', 'b'.repeat(56)+'.png', 'c'.repeat(64)+'.png',
    'd'.repeat(96)+'.png', 'e'.repeat(128)+'.png',
    '23b93be3-74a8-4359-b296-484755f7edca.png',
  ];
  for (const name of opaqueNames) {
    const project={activeObjectId:'upload',objects:[image('upload',name)],customerName:'收件人并非店名'};
    const before=structuredClone(project);
    assert.equal(isGeneratedLogoName(name),true,name);
    assert.equal(suggestedLogoName(project),'LOGO',name);
    assert.equal(logoPltFilename(project),'LOGO.plt',name);
    assert.deepEqual(project,before,'checking an old project must preserve its original file metadata');
    assert.equal(logoPltFilename({logoData:'legacy-image',logoName:name}),'LOGO.plt','legacy single-artwork projects use the same rule');
    project.objects.push(text('shop','520 Bar'));
    assert.equal(logoPltFilename(project),'520 Bar.plt','an actual text artwork can supply the shop name');
    project.logoExportName='520 Bar';
    assert.equal(logoPltFilename(project),'520 Bar.plt','the operator-confirmed name takes priority');
    project.logoExportName=name;
    assert.equal(logoPltFilename(project),name.replace(/\.[^.]+$/, '')+'.plt','an explicitly entered filename remains the operator choice');
  }
});

test('匿名粘贴对象优先使用真实上传名或店名文字，再回退餐饮素材', () => {
  const pasted=image('paste','粘贴LOGO-1796177828886.png'),words=text('shop','杜阿姨美食铺'),uploaded=image('real','门店原标.v2.png');
  const motif={...image('noodle','筷挑长面'),foodMotif:{id:'noodle-lift',version:1}};
  const project={activeObjectId:'paste',objects:[pasted,words,motif,uploaded]};
  assert.equal(logoPltFilename(project),'门店原标.v2.plt');
  project.objects.pop();assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  project.objects=project.objects.filter(object=>object.id!=='shop');assert.equal(logoPltFilename(project),'筷挑长面.plt');
  project.objects=[pasted];assert.equal(logoPltFilename(project),'LOGO.plt');
});

test('匿名图片检测不猜测或破坏有实际文字的客户原文件名', () => {
  for(const name of ['杜阿姨美食铺.png','520 Bar.png','粘贴LOGO-小面馆.png','粘贴LOGO-123.png','粘贴LOGO-1796177828886.v2.png','微信图片_20261202090000.png','image.png','520 Bar-4ddf1d5ae340163afe94e8e5f1b98d5e.png','4ddf1d5ae340163afe94e8e5f1b98d5e-门店.png','deadbeef.png']){
    assert.equal(isGeneratedLogoName(name),false,name);assert.notEqual(logoPltFilename({objects:[image('real',name)]}),'LOGO.plt',name);
  }
  for(const value of [undefined,null,0,{}])assert.equal(isGeneratedLogoName(value),false);
});

test('明确填写的LOGO名称最高优先且导出仅追加一次plt扩展名', () => {
  const project={logoExportName:'  杜阿姨美食铺  ',orderNo:'3317219292025014998',revision:522,customerName:'收件人',activeObjectId:'paste',objects:[image('paste','粘贴LOGO-1796177828886.png'),text('shop','其他文字')]};
  const before=structuredClone(project);assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');assert.deepEqual(project,before);
  project.activeObjectId='shop';project.revision=523;project.orderNo='新订单';assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');
  for(const name of ['杜阿姨美食铺.plt','杜阿姨美食铺.PLT','杜阿姨美食铺.png']){project.logoExportName=name;assert.equal(logoPltFilename(project),'杜阿姨美食铺.plt');}
  project.logoExportName='杜阿姨美食铺.v2';assert.equal(logoPltFilename(project),'杜阿姨美食铺.v2.plt');
  assert.equal(suggestedLogoName(project),'其他文字','自动建议不受手动名称覆盖');
  for(const empty of ['', '  ',null,undefined]){project.logoExportName=empty;assert.equal(logoPltFilename(project),'其他文字.plt');}
});

test('手动名称沿用安全文件名规则，自动建议是独立安全基础名', () => {
  const project={logoExportName:'../门店\\标志:<红>?\u0000.PNG',objects:[image('image','仙味谷.png')]};
  const result=logoPltFilename(project);assert.ok(result.endsWith('.plt'));assert.doesNotMatch(result,/[\\/:*?"<>|\u0000-\u001f]/);assert.ok(!result.startsWith('.'));
  assert.equal(suggestedLogoName(project),'仙味谷');
  project.logoExportName='中文🌈'.repeat(90);const bounded=logoPltFilename(project);assert.ok(Buffer.byteLength(bounded.slice(0,-4),'utf8')<=160);assert.ok(bounded.isWellFormed());
  assert.equal(suggestedLogoName({objects:[text('literal','门店.png')]}),'门店.png','直接文字内容不被当成图片扩展名');
});

test('去除常见图片和设计文件扩展名，保留中文、emoji与普通版本后缀', () => {
  for(const extension of ['png','PNG','jpg','JPEG','webp','gif','bmp','tif','TIFF','svg','ico','avif','heic','psd','pdf','eps','ai','plt']){
    assert.equal(logoPltFilename({objects:[image('a',`仙味谷贝壳🌈.${extension}`)]}),'仙味谷贝壳🌈.plt',extension);
  }
  assert.equal(logoPltFilename({objects:[image('a','仙味谷.v2.png')]}),'仙味谷.v2.plt');
  assert.equal(logoPltFilename({objects:[image('a','仙味谷.v2')]}),'仙味谷.v2.plt');
  assert.equal(logoPltFilename({objects:[text('a','literal.png')]}),'literal.png.plt','text content is not mistaken for an uploaded image filename');
});

test('原名中的路径符号、控制字符、危险点名和跨平台保留名不能成为不安全文件名', () => {
  const unsafe=logoPltFilename({objects:[image('a','../厨房\\贝壳:<红>|绿?*\u0000\n.PNG')]});
  assert.match(unsafe,/厨房_贝壳/);assert.ok(!unsafe.startsWith('.'));assert.doesNotMatch(unsafe,/[\\/:*?"<>|\u0000-\u001f]/);assert.ok(unsafe.endsWith('.plt'));
  for(const name of ['.','..','...','.png','  '])assert.equal(logoPltFilename({objects:[image('a',name)]}),'LOGO.plt',name);
  for(const name of ['CON','con.txt','PRN','AUX','NUL','COM1','LPT9','COM¹']){
    const filename=logoPltFilename({objects:[image('a',name+'.png')]});assert.ok(filename.startsWith('_'),name);assert.ok(filename.endsWith('.plt'));
  }
  for(const name of ['尾部空格和点.  ','\u202e隐藏\u2066.png','\ud800坏编码.png']){
    const filename=logoPltFilename({objects:[image('a',name)]});assert.doesNotMatch(filename,/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);assert.ok(!filename.slice(0,-4).endsWith('.'));assert.ok(filename.isWellFormed());
  }
});

test('PLT基础名最多160个UTF-8字节，不截断中文或emoji码点并保留plt扩展名', () => {
  for(const name of ['贝壳酒店'.repeat(60),'🌈🦪'.repeat(60),'中文🌈'.repeat(60),'A'.repeat(159)+'🌈']){
    const filename=logoPltFilename({objects:[image('a',name+'.PNG')]}),base=filename.slice(0,-4);
    assert.ok(filename.endsWith('.plt'));assert.ok(Buffer.byteLength(base,'utf8')<=160);assert.ok(Buffer.byteLength(filename,'utf8')<=164);assert.ok(base.isWellFormed());assert.ok(name.startsWith(base));assert.ok(base.length>0);
  }
});


test('a screenshot with only shipping or product information can supply editable order text',()=>{
  const current={orderNo:'',customerName:'',note:'',orderDetails:''};
  const parsed=parseOrderText('商品编号：样单A5\nSKU：红白\n共 2 件');
  assert.deepEqual(orderFieldsFromRecognition(current,parsed),{orderDetails:'商品编号：样单A5\nSKU：红白\n数量：2件'});
  assert.throws(()=>orderFieldsFromRecognition(current,parseOrderText('订单管理 进行中')),/未识别到可填写的订单信息/);
});
