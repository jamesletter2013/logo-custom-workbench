import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOrderText, orderFieldsFromRecognition, buildHandoffSummary} from '../web/order-core.js';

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
