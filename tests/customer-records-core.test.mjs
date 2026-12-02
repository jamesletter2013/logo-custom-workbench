import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCustomerRecord,exportCustomerWorkbook,formatCustomerConfirmationTime,CUSTOMER_RECORD_COLUMNS} from '../web/customer-records-core.js';

function project(overrides={}) {
  return {id:'project-001',revision:8,confirmed:{revision:8,at:'2026-12-01T02:03:04.000Z'},customerName:'测试客户',orderNo:'0005127630122073211840',productId:'white-bowl',note:'绿色LOGO\n白盘不发货',orderDetails:'收货人：张**\n电话：1*********6-1234\n地址：测试省测试市 ***\n商品编号：TEST-001\nSKU：白色9英寸\n数量：21件',objects:[{id:'logo-1',logoSource:'image',logoName:'门店LOGO.png',logoData:'data:image/png;base64,secret',placement:{widthMm:30}},{id:'logo-2',logoSource:'text',textLogo:{content:'示例餐厅\n欢迎光临'},logoData:'data:image/png;base64,othersecret'}],...overrides};
}
const product={id:'white-bowl',name:'九英寸白碗',sku:'BOWL-9',viewLabel:'正面',image:'data:image/png;base64,fullproduct'};
function unzipStored(bytes) {
  const files=new Map();let offset=0;
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),decoder=new TextDecoder();
  while(data.getUint32(offset,true)===0x04034b50){
    assert.equal(data.getUint16(offset+8,true),0);
    const size=data.getUint32(offset+18,true),nameLength=data.getUint16(offset+26,true),extraLength=data.getUint16(offset+28,true),start=offset+30+nameLength+extraLength;
    const name=decoder.decode(bytes.subarray(offset+30,offset+30+nameLength));files.set(name,decoder.decode(bytes.subarray(start,start+size)));offset=start+size;
  }
  assert.equal(data.getUint32(offset,true),0x02014b50);assert.equal(data.getUint32(bytes.length-22,true),0x06054b50);assert.equal(data.getUint16(bytes.length-12,true),files.size);
  return files;
}

test('only an actually confirmed current project version can enter customer records',()=>{
  for(const value of [null,project({confirmed:null}),project({confirmed:{revision:7,at:'2026-12-01'}}),project({revision:0}),project({revision:NaN}),project({id:''})])assert.throws(()=>buildCustomerRecord(value,product),/确认/);
  for(const at of ['',null,'invalid'])assert.throws(()=>buildCustomerRecord(project({confirmed:{revision:8,at}}),product),/确认时间/);
});

test('confirmation metadata is an independent small snapshot and the same project version has one deterministic key',()=>{
  const value=project(),record=buildCustomerRecord(value,product);
  assert.equal(record.id,'project-001:8');assert.equal(buildCustomerRecord(value,product).id,record.id);
  assert.equal(record.orderNo,'0005127630122073211840');assert.equal(typeof record.orderNo,'string');assert.equal(record.customerName,'测试客户');
  assert.equal(record.receiver,'张**');assert.equal(record.phone,'1*********6-1234');assert.equal(record.address,'测试省测试市 ***');assert.equal(record.quantity,'21');
  assert.equal(record.productName,'九英寸白碗');assert.equal(record.sku,'BOWL-9');assert.equal(record.viewLabel,'正面');assert.equal(record.logoNames,'门店LOGO.png；示例餐厅\n欢迎光临');
  assert.equal(record.note,'绿色LOGO\n白盘不发货');assert.equal(record.confirmedAt,'2026-12-01T02:03:04.000Z');assert.doesNotMatch(JSON.stringify(record),/secret|fullproduct|placement|logoData/);
  value.customerName='后来修改';value.objects[0].logoName='后来图案.png';assert.equal(record.customerName,'测试客户');assert.match(record.logoNames,/门店LOGO/);
  const newer=project({revision:9,confirmed:{revision:9,at:'2026-12-02T00:00:00Z'}});assert.equal(buildCustomerRecord(newer,product).id,'project-001:9');
});

test('a confirmed explicit LOGO name replaces anonymous pasted names in customer records and Excel',()=>{
  const value=project({logoExportName:'杜阿姨美食铺',objects:[{id:'paste',logoSource:'image',logoName:'粘贴LOGO-1796177828886.png',logoData:'data:image/png;base64,paste'}]});
  const before=structuredClone(value),record=buildCustomerRecord(value,product);
  assert.equal(record.logoNames,'杜阿姨美食铺');assert.deepEqual(value,before);
  const sheet=unzipStored(exportCustomerWorkbook([record])).get('xl/worksheets/sheet1.xml');
  assert.match(sheet,/<c r="G2"[^>]*><is><t xml:space="preserve">杜阿姨美食铺<\/t>/);assert.doesNotMatch(sheet,/粘贴LOGO|1796177828886/);
  value.logoExportName='后来修改';value.objects[0].logoName='后来的图案.png';assert.equal(record.logoNames,'杜阿姨美食铺','确认记录保存当时名称');
  assert.equal(buildCustomerRecord(project({logoExportName:'杜阿姨美食铺.v2.PLT'}),product).logoNames,'杜阿姨美食铺.v2','与最终PLT基础名一致');
  assert.equal(buildCustomerRecord(project({logoExportName:'  '}),product).logoNames,'门店LOGO.png；示例餐厅\n欢迎光临','没有明确名称时保留原来的组合名称');
});

test('explicit quantities and separate labelled shipping fields are used without inferring values from SKU, notes or dimensions',()=>{
  for(const details of ['SKU：25*12CM 白碗\n共21件','备注：客户要21件','数量：2件和3件','数量：2件\n数量：3件','数量：1.5件','数量：-2件','数量：1234567890件'])assert.equal(buildCustomerRecord(project({orderDetails:details}),product).quantity,'',details);
  assert.equal(buildCustomerRecord(project({orderDetails:'数量：00021 件\n数量：00021 件'}),product).quantity,'00021');
  const blank=buildCustomerRecord(project({orderDetails:'13900000000 上海市某路99号 21件'}),product);assert.equal(blank.receiver,'');assert.equal(blank.phone,'');assert.equal(blank.address,'');assert.equal(blank.quantity,'');
  const conflicting=buildCustomerRecord(project({orderDetails:'收货人：张*\n收货人：李*\n电话：1***\n地址：测试***'}),product);assert.equal(conflicting.receiver,'');assert.equal(conflicting.phone,'1***');
});

test('historical confirmed project snapshots can supply product metadata without copying image payloads',()=>{
  const record=buildCustomerRecord(project({templateSnapshot:product}));assert.equal(record.productName,product.name);assert.equal(record.productId,product.id);
  const missing=buildCustomerRecord(project());assert.equal(missing.productName,'');assert.equal(missing.quantity,'21');assert.equal(missing.orderNo,'0005127630122073211840');
  assert.equal(formatCustomerConfirmationTime('2026-12-01T16:01:02Z'),'2026-12-02 00:01:02');
});

test('the real XLSX archive preserves long identifiers, Chinese multiline data and formula-like text as literal cells',()=>{
  const record=buildCustomerRecord(project({customerName:'=HYPERLINK("https://invalid.example")',note:'@客户\n+保留原文 <&>\u0000'}),product),before=structuredClone(record),bytes=exportCustomerWorkbook([record]);
  assert.ok(bytes instanceof Uint8Array);const files=unzipStored(bytes);assert.equal(files.size,8);assert.ok(files.has('[Content_Types].xml'));assert.match(files.get('xl/workbook.xml'),/name="客户数据"/);
  const sheet=files.get('xl/worksheets/sheet1.xml');assert.match(sheet,/topLeftCell="A2"/);assert.match(sheet,/<autoFilter ref="A1:Q2"/);assert.match(sheet,/<c r="C2" s="2" t="inlineStr">.*0005127630122073211840/);assert.match(sheet,/=HYPERLINK\(&quot;https:\/\/invalid.example&quot;\)/);assert.match(sheet,/@客户\n\+保留原文 &lt;&amp;&gt;�/);assert.match(sheet,/<c r="H2" s="3" t="n"><v>21<\/v>/);assert.doesNotMatch(sheet,/<f(?:\s|>)/);assert.match(sheet,/2026-12-01 10:03:04/);assert.deepEqual(record,before);
  assert.equal(CUSTOMER_RECORD_COLUMNS.length,17);assert.ok(Object.isFrozen(CUSTOMER_RECORD_COLUMNS));
});

test('empty exports have headers and malformed or oversized cells are rejected rather than silently truncated',()=>{
  const sheet=unzipStored(exportCustomerWorkbook([])).get('xl/worksheets/sheet1.xml');assert.match(sheet,/<dimension ref="A1:Q1"/);assert.match(sheet,/客户名称/);assert.doesNotMatch(sheet,/<row r="2"/);
  assert.throws(()=>exportCustomerWorkbook(null),/行数/);assert.throws(()=>exportCustomerWorkbook([null]),/格式/);assert.throws(()=>exportCustomerWorkbook([{note:'x'.repeat(32768)}]),/32767/);
});


test('PLT exports list only the exact text filename and never embed the saved production payload',()=>{
  const value=project({pltText:'IN;PA PRIVATE-PRODUCTION-PAYLOAD;',pltArtifact:{text:'FULL-ARTIFACT-PRIVATE'}}),record=buildCustomerRecord(value,product);
  assert.equal(Object.hasOwn(record,'pltText'),false);assert.equal(Object.hasOwn(record,'pltArtifact'),false);
  const missing=unzipStored(exportCustomerWorkbook([record])).get('xl/worksheets/sheet1.xml');
  assert.match(missing,/<c r="Q2" s="2" t="inlineStr"><is><t xml:space="preserve"><\/t><\/is><\/c>/);
  const filename='=门店<&>定制LOGO.plt',saved={...record,hasPlt:true,pltFilename:filename,pltText:'PRIVATE-PRODUCTION-PAYLOAD'};
  const sheet=unzipStored(exportCustomerWorkbook([saved])).get('xl/worksheets/sheet1.xml');
  assert.match(sheet,/<c r="Q1"[^>]*>.*PLT文件/);assert.match(sheet,/<c r="Q2" s="2" t="inlineStr"><is><t xml:space="preserve">=门店&lt;&amp;&gt;定制LOGO.plt/);
  assert.doesNotMatch(sheet,/<f(?:\s|>)|PRIVATE-PRODUCTION-PAYLOAD|FULL-ARTIFACT-PRIVATE/);
});
