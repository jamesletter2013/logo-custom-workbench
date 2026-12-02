import {logoPltFilename,recognizedLogoName} from './order-core.js?v=698795734bff';

const text = value => String(value ?? '').replace(/\r/g, '').trim();

function field(details, labels) {
  const pattern = new RegExp(`^(?:${labels})\\s*[:：]\\s*(.*?)\\s*$`);
  const values = [...new Set(details.split('\n').map(line => line.match(pattern)?.[1]).filter(Boolean))];
  return values.length === 1 ? values[0] : '';
}

/** A small, independent snapshot of an actually confirmed project version. */
export function buildCustomerRecord(project, product = project?.templateSnapshot) {
  if (!project || typeof project.id !== 'string' || !text(project.id) || !Number.isSafeInteger(project.revision) || project.revision < 1 || project.confirmed?.revision !== project.revision) {
    throw new Error('请先记录当前版本的客户确认');
  }
  const at = project.confirmed?.at;
  if (typeof at !== 'string' || !at.trim() || !Number.isFinite(Date.parse(at))) throw new Error('客户确认时间无效，无法汇总');
  const orderDetails = text(project.orderDetails);
  const rawQuantity = field(orderDetails, '数量|商品数量');
  const quantity = rawQuantity.match(/^(\d{1,9})(?:\s*件)?$/)?.[1] || '';
  const objects = Array.isArray(project.objects) ? project.objects : [project];
  const logoNames = text(project.logoExportName) || recognizedLogoName(project)
    ? logoPltFilename(project).slice(0,-4)
    : objects.filter(object => object && (object.logoData || object.logoName || object.textLogo?.content)).map(object => text(object.logoSource === 'text' ? object.textLogo?.content : object.logoName)).filter(Boolean).join('；');
  return {
    id: `${project.id}:${project.revision}`,
    projectId: project.id,
    revision: project.revision,
    confirmedAt: at,
    customerName: text(project.customerName),
    orderNo: text(project.orderNo),
    productId: text(project.productId || product?.id),
    productName: text(product?.name || product?.displayName),
    sku: text(product?.sku),
    viewLabel: text(product?.viewLabel),
    logoNames,
    note: text(project.note),
    orderDetails,
    receiver: field(orderDetails, '收货人|收件人'),
    phone: field(orderDetails, '电话|联系电话|手机号|手机号码'),
    address: field(orderDetails, '地址|收货地址|收件地址|联系地址'),
    quantity,
  };
}

export const CUSTOMER_RECORD_COLUMNS = Object.freeze([
  {key:'confirmedAt',label:'确认时间',width:23},
  {key:'customerName',label:'客户名称',width:20},
  {key:'orderNo',label:'订单编号',width:28},
  {key:'productName',label:'产品名称',width:25},
  {key:'sku',label:'商品货号',width:22},
  {key:'viewLabel',label:'产品视角',width:20},
  {key:'logoNames',label:'LOGO',width:28},
  {key:'quantity',label:'数量',width:10},
  {key:'receiver',label:'收货人',width:15},
  {key:'phone',label:'电话',width:23},
  {key:'address',label:'地址',width:40},
  {key:'note',label:'订单备注',width:40},
  {key:'orderDetails',label:'收货 / 商品信息',width:45},
  {key:'revision',label:'确认版本',width:12},
  {key:'projectId',label:'项目编号',width:40},
  {key:'id',label:'确认记录ID',width:44},
  {key:'pltFilename',label:'PLT文件',width:30},
].map(column => Object.freeze(column)));

export function formatCustomerConfirmationTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return text(value);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(part => [part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function xml(value) {
  let result = '';
  for (let char of String(value ?? '')) {
    const point = char.codePointAt(0);
    if (point < 32 && point !== 9 && point !== 10 && point !== 13 || point >= 0xd800 && point <= 0xdfff || point === 0xfffe || point === 0xffff) char = '\ufffd';
    result += char;
  }
  if (result.length > 32767) throw new Error('客户数据单元格超过 Excel 的 32767 字符限制');
  return result.replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
}

const crcTable = Uint32Array.from({length:256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ value >>> 8;
  return (value ^ 0xffffffff) >>> 0;
}
function concat(chunks) {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (size > 0xffffffff) throw new Error('导出文件过大，请按日期分批导出');
  const result = new Uint8Array(size);let offset = 0;
  for (const chunk of chunks) {result.set(chunk, offset);offset += chunk.length;}
  return result;
}
function zip(files) {
  const encoder = new TextEncoder(),chunks = [],central = [];let offset = 0;
  for (const [filename, source] of files) {
    const name = encoder.encode(filename),data = encoder.encode(source),checksum = crc32(data);
    const local = new Uint8Array(30),header = new DataView(local.buffer);
    header.setUint32(0,0x04034b50,true);header.setUint16(4,20,true);header.setUint16(6,0x0800,true);header.setUint16(12,33,true);
    header.setUint32(14,checksum,true);header.setUint32(18,data.length,true);header.setUint32(22,data.length,true);header.setUint16(26,name.length,true);
    chunks.push(local,name,data);
    const directory = new Uint8Array(46),entry = new DataView(directory.buffer);
    entry.setUint32(0,0x02014b50,true);entry.setUint16(4,20,true);entry.setUint16(6,20,true);entry.setUint16(8,0x0800,true);entry.setUint16(14,33,true);
    entry.setUint32(16,checksum,true);entry.setUint32(20,data.length,true);entry.setUint32(24,data.length,true);entry.setUint16(28,name.length,true);entry.setUint32(42,offset,true);
    central.push(directory,name);offset += local.length + name.length + data.length;
  }
  const directory = concat(central),end = new Uint8Array(22),header = new DataView(end.buffer);
  header.setUint32(0,0x06054b50,true);header.setUint16(8,files.length,true);header.setUint16(10,files.length,true);header.setUint32(12,directory.length,true);header.setUint32(16,offset,true);
  return concat([...chunks,directory,end]);
}

/** A real .xlsx workbook. Customer-provided strings are never Excel formulas. */
export function exportCustomerWorkbook(records) {
  if (!Array.isArray(records) || records.length > 1048575) throw new Error('客户数据行数超出 Excel 工作表限制');
  const columns = CUSTOMER_RECORD_COLUMNS,lastRow = records.length + 1,lastColumn = String.fromCharCode(64 + columns.length);
  const inlineCell = (reference,value,style) => `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  const rows = [`<row r="1" ht="28" customHeight="1">${columns.map((column,index) => inlineCell(String.fromCharCode(65+index)+'1',column.label,1)).join('')}</row>`];
  records.forEach((record,index) => {
    if (!record || typeof record !== 'object') throw new Error('客户数据记录格式无效');
    const row = index + 2;
    rows.push(`<row r="${row}">${columns.map((column,columnIndex) => {
      const reference = String.fromCharCode(65+columnIndex)+row,value = record[column.key] ?? '';
      if (column.key === 'quantity' && /^\d{1,9}$/.test(String(value))) return `<c r="${reference}" s="3" t="n"><v>${Number(value)}</v></c>`;
      return inlineCell(reference,column.key === 'confirmedAt' ? formatCustomerConfirmationTime(value) : column.key === 'revision' && value !== '' ? 'V'+value : value,2);
    }).join('')}</row>`);
  });
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zip([
    ['[Content_Types].xml',declaration+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>'],
    ['_rels/.rels',declaration+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>'],
    ['docProps/core.xml',declaration+'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>定制出图工作台</dc:creator><dc:title>客户数据</dc:title></cp:coreProperties>'],
    ['docProps/app.xml',declaration+'<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>定制出图工作台</Application></Properties>'],
    ['xl/workbook.xml',declaration+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="客户数据" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels',declaration+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml',declaration+'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="微软雅黑"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFB94B15"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ['xl/worksheets/sheet1.xml',declaration+`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastColumn}${lastRow}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${columns.map((column,index) => `<col min="${index+1}" max="${index+1}" width="${column.width}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:${lastColumn}${lastRow}"/></worksheet>`],
  ]);
}
