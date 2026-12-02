const clean = value => String(value ?? '').normalize('NFKC').replace(/\r/g, '').trim();
const plain = value => String(value ?? '').replace(/\r/g, '').trim();
const compact = value => clean(value).replace(/[ \t]+/g, ' ');
const ORDER_LABEL = /(?:订单(?:编?号|号码)|交易(?:编?号|号码)|主订单号)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9 -]{7,38})/i;
const FIELD_START = /^(?:订单总价|实收|优惠|SKU|规格|商品编号|编号|编码|发货时间|下单时间|定制天数|物流信息|付款时间|支付时间|物流助手|核对订单|改址|发货|预约发货|小额退款|小额打款|快捷复制|退款组成|申请退换|帮助退款|说明书|国补诊断|复制|查看手机号|联系地址)\s*[:：]?/i;
const NOTE_LABEL = /(?:(?:订单备注|卖家备注|商家备注|买家留言|客户备注)\s*[:：]?\s*|^备注\s*[:：]\s*)/;
const RECEIVER_LABEL = /(?:收货信息|收件信息|收货人|收件人)\s*[:：]?\s*/;
const normalizeOrder = value => value.trim().match(/^(?:\d{6}-\d{10,25}|\d{14,25}|[A-Za-z0-9-]{8,38})/)?.[0] || '';

/** Order IDs stay strings. No guessed names or numeric coercion of long IDs. */
export function parseOrderText(input, {remarkText = ''} = {}) {
  const text = clean(input);
  if (!text || text.length > 20000) throw new Error('订单截图文字为空或过长，请截取单个订单');
  const lines = text.split('\n').map(compact).filter(Boolean);
  const labelled = lines.map(line => line.match(ORDER_LABEL)?.[1]).filter(Boolean).map(normalizeOrder);
  const bare = [...text.split(/物流信息|物流单号|快递单号/)[0].matchAll(/(?<![A-Za-z0-9-])(\d{6}-\d{10,25}|\d{14,25})(?![A-Za-z0-9-])/g)].map(m => m[1]);
  const orderNumbers = [...new Set(labelled.length ? labelled : bare)];
  const orderNo = orderNumbers.length === 1 ? orderNumbers[0] : '';
  const blocks = (pattern, stop) => {
    const found = [];
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(pattern);
      if (!match) continue;
      const parts = [lines[i].slice(match.index + match[0].length)];
      for (let j = i + 1; j < lines.length && j <= i + 5; j++) {
        if (stop(lines[j])) break;
        parts.push(lines[j]);
      }
      found.push(parts.filter(Boolean).join('\n'));
    }
    return found;
  };
  const phonePattern = /(?<![\d*])(?:1[3-9]\d{9}|1(?=[\d*]{3,14}(?![\d*]))(?=[\d*]*\*)[\d*]{3,14})(?:\s*[-转]\s*\d{1,6})?(?![\d*])/;
  const recipientBlock = blocks(RECEIVER_LABEL, line => NOTE_LABEL.test(line) || FIELD_START.test(line) || ORDER_LABEL.test(line))[0] || lines.find(line => phonePattern.test(line) && /[,，]/.test(line)) || '';
  const phoneMatch = recipientBlock.match(phonePattern);
  let phone = phoneMatch?.[0].replace(/\s/g, '') || '';
  let receiver = '', address = '';
  if (phoneMatch) {
    receiver = recipientBlock.slice(0, phoneMatch.index).replace(/[\s,，:：]+$/g, '').split(/[,，\n]/)[0].trim();
    address = recipientBlock.slice(phoneMatch.index + phoneMatch[0].length).replace(/^[\s,，:：]+/g, '').replace(/\s*\n\s*/g, '');
  } else if (recipientBlock) {
    const [first, ...rest] = recipientBlock.split(/[,，\n]/).map(clean).filter(Boolean);
    if (first && first.length <= 30) receiver = first;
    address = rest.join('');
  }
  const valueAfter = label => {
    for (const line of lines) {
      const match = line.match(label);
      if (match) return line.slice(match.index + match[0].length).replace(/(?:查看手机号|查看姓名和地址|复制).*$/, '').trim();
    }
    return '';
  };
  const separateReceiver = valueAfter(/(?:^|\s)(?:收货人|收件人)(?:\s*[:：]\s*|\s+)/);
  const separatePhone = valueAfter(/(?:^|\s)(?:手机号|手机号码|联系电话|电话)(?:\s*[:：]\s*|\s+)/);
  const separateAddress = valueAfter(/(?:^|\s)(?:联系地址|收货地址|收件地址)(?:\s*[:：]\s*|\s+)/);
  if (separateReceiver) receiver = separateReceiver;
  if (separatePhone) phone = separatePhone.match(phonePattern)?.[0] || separatePhone;
  if (separateAddress) address = separateAddress;
  const customerLine = lines.find(line => /^(?:客户名称|客户姓名|买家昵称|买家旺旺|旺旺|买家)\s*[:：]/.test(line));
  const customerName = customerLine?.replace(/^[^:：]+[:：]\s*/, '').trim() || receiver;
  const noteBlocks = blocks(NOTE_LABEL, line => NOTE_LABEL.test(line) || RECEIVER_LABEL.test(line) || FIELD_START.test(line) || ORDER_LABEL.test(line) || /^(?:商用|商品名称|商品信息|商品详情|实付|付款|下单)/.test(line));
  const colouredNote = clean(remarkText).replace(NOTE_LABEL, '');
  const flagNotes = lines.filter(line => /^[●•]?\s*(?:紫色|红色|蓝色|绿色|黄色)\s+/.test(line)).map(line => line.replace(/^[●•]?\s*(?:紫色|红色|蓝色|绿色|黄色)\s+/, ''));
  const fallbackNotes = lines.filter(line => /(?:加|彩印|雕刻|定制|激光|丝印|烫金)\s*(?:logo|标|字)|补工费|不发货/i.test(line));
  const note = (colouredNote || flagNotes.join('\n') || noteBlocks.filter(Boolean).join('\n') || fallbackNotes.join('\n')).replace(/^[⚑⚐🚩■「●•]+\s*/, '').replace(/\s*复制\s*$/, '').slice(0, 2000);
  const sku = lines.find(line => /^(?:SKU|规格)(?:\s*[:：]\s*|\s+)/i.test(line))?.replace(/^(?:SKU|规格)(?:\s*[:：]\s*|\s+)/i, '') || '';
  const productCode = lines.find(line => /^(?:商品编号|编号|编码)(?:\s*[:：]\s*|\s+)/.test(line))?.replace(/^(?:商品编号|编号|编码)(?:\s*[:：]\s*|\s+)/, '') || '';
  const quantity = text.match(/共\s*(\d{1,6})\s*件/)?.[1] || text.match(/实收\s*[:：]?[^\n]*?[*×x]\s*(\d{1,6})/i)?.[1] || text.match(/已发\s*\d+\s*[/／]\s*(\d{1,6})/)?.[1] || lines.find(line => /^[x×]\s*\d{1,6}$/i.test(line))?.replace(/^[x×]\s*/i, '') || '';
  const details = [receiver && `收货人：${receiver}`, phone && `电话：${phone}`, address && `地址：${address}`, productCode && `商品编号：${productCode}`, sku && `SKU：${sku}`, quantity && `数量：${quantity}件`].filter(Boolean).join('\n');
  return {orderNo, customerName, note, details, receiver, phone, address, productCode, sku, quantity, noteTruncated: /…|\.{2,}|\.\s*$/.test(note), ambiguous: orderNumbers.length > 1};
}

export function buildHandoffSummary({project, product, objects, bounds}) {
  if (project.confirmed?.revision !== project.revision) throw new Error('请先记录当前版本的客户确认');
  const number = value => Math.round(value * 100) / 100;
  const lines = [
    `定制订单：${clean(project.orderNo) || '未填写'}`,
    `客户：${clean(project.customerName) || '未填写'}`,
    `产品：${clean(product.name)}${product.viewLabel ? ' · ' + clean(product.viewLabel) : ''}`,
    `版本：V${project.revision}（已记录客户确认）`,
    `组合尺寸：${number(bounds.width)} × ${number(bounds.height)} mm`,
    ...objects.map((o, i) => `${i + 1}. ${compact(o.logoSource === 'text' ? o.textLogo?.content : o.logoName) || '图案'}：${number(o.placement.widthMm)} × ${number(o.placement.heightMm)} mm，旋转 ${number(o.placement.rotation)}°`),
    '', `订单备注：${plain(project.note) || '无'}`,
    plain(project.orderDetails), '',
    `确认经办人：${clean(project.confirmed.person)}`,
    `确认时间：${new Date(project.confirmed.at).toLocaleString('zh-CN', {hour12: false, timeZone: 'Asia/Shanghai'})}`,
    project.confirmed.source === 'operator-click' ? '确认方式：操作人点击“记录客户确认”登记' : project.confirmed.note && `确认说明：${plain(project.confirmed.note)}`,
    '', '附件：效果确认.png、生产轮廓.plt。生产按本次确认版本的毫米尺寸和相对位置输出。',
  ];
  return lines.filter(line => line !== false && line !== undefined && line !== null).join('\n');
}

/** Copy the current editable order fields, independent of artwork or confirmation. */
export function buildOrderText(project) {
  const fields = [['订单号', project?.orderNo], ['客户', project?.customerName], ['订单备注', project?.note]];
  return [...fields.map(([label, value]) => plain(value) ? `${label}：${plain(value)}` : ''), plain(project?.orderDetails)].filter(Boolean).join('\n');
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|jpe|jfif|webp|gif|bmp|tiff?|svgz?|ico|avif|heic|heif|psd|pdf|eps|ai|plt)$/i;
const RESERVED_FILENAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const GENERATED_PASTE_NAME = /^粘贴LOGO(?:-\d{10,17})?(?:\.(?:png|jpe?g|webp))?$/i;
const GENERATED_IMAGE_ID = /^(?:[a-f0-9]{32}|[a-f0-9]{40}|[a-f0-9]{56}|[a-f0-9]{64}|[a-f0-9]{96}|[a-f0-9]{128}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

/** Clipboard labels and opaque image IDs cannot supply the customer's LOGO name.
 * Match the whole source basename so meaningful names containing an ID survive.
 * A separately entered logoExportName remains an explicit operator choice.
 */
export function isGeneratedLogoName(value) {
  if (typeof value !== 'string') return false;
  const name = plain(value);
  return GENERATED_PASTE_NAME.test(name) || GENERATED_IMAGE_ID.test(name.replace(IMAGE_EXTENSION, ''));
}

function pltBasename(value, stripExtension) {
  let name = String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '_').trim().replace(/[. ]+$/g, '');
  if (stripExtension) name = name.replace(IMAGE_EXTENSION, '');
  name = name.trim().replace(/[. ]+$/g, '');
  if (!name || /^\.+$/.test(name)) name = 'LOGO';
  name = name.replace(/^\.+/, '_');
  if (RESERVED_FILENAME.test(name)) name = '_' + name;
  const encoder = new TextEncoder();let result = '', bytes = 0;
  for (let char of name) {
    if (char.length === 1 && char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdfff) char = '_';
    const size = encoder.encode(char).length;if (bytes + size > 160) break;
    result += char;bytes += size;
  }
  return result.replace(/[. ]+$/g, '') || 'LOGO';
}

function imageRecognizedName(object) {
  return typeof object?.logoRecognizedName === 'string' && object.logoRecognizedName.length <= 200 ? plain(object.logoRecognizedName) : '';
}

// Editing selection is deliberately excluded. Selecting another object does
// not edit a project or invalidate its confirmation, so it cannot rename PLT.
function namingArtwork(project) {
  const objects = Array.isArray(project?.objects) ? project.objects : project ? [project] : [];
  const available = objects.filter(object => object && typeof object.logoData === 'string' && object.logoData.trim());
  const namedImage = object => (object.logoSource || 'image') === 'image' && !object.foodMotif &&
    (imageRecognizedName(object) || plain(object.logoName) && !isGeneratedLogoName(object.logoName));
  const image = available.find(namedImage);
  const namedText = object => object?.logoSource === 'text' && plain(object.textLogo?.content);
  const text = available.find(namedText);
  const namedMotif = object => (object?.logoSource || 'image') === 'image' && !!object?.foodMotif && plain(object?.logoName);
  return image || text || available.find(namedMotif);
}

/** Recognized text from the stable naming image, independent of manual input. */
export function recognizedLogoName(project) {
  const source = namingArtwork(project);
  return source && (source.logoSource || 'image') === 'image' && !source.foodMotif ? imageRecognizedName(source) : '';
}

/** Safe automatic candidate without an extension, independent of a manual override. */
export function suggestedLogoName(project) {
  const source = namingArtwork(project), isText = source?.logoSource === 'text';
  const recognized = source && !isText && !source.foodMotif ? imageRecognizedName(source) : '';
  return pltBasename(recognized || (isText ? source.textLogo.content : source?.logoName ?? 'LOGO'), !recognized && !isText);
}

/** Use the explicit LOGO name or a meaningful source, without order or layout suffixes. */
export function logoPltFilename(project) {
  const explicit = typeof project?.logoExportName === 'string' ? plain(project.logoExportName) : '';
  return (explicit ? pltBasename(explicit, true) : suggestedLogoName(project)) + '.plt';
}

export function prepareConfirmationDraft(project) {
  return {
    revision: project.revision,
    person: plain(project.customerName) || '订单客户',
    orderNo: plain(project.orderNo),
    note: [`订单：${plain(project.orderNo) || '未填写'}`, `客户：${plain(project.customerName) || '订单客户'}`, `订单备注：${plain(project.note) || '无'}`, plain(project.orderDetails)].filter(Boolean).join('\n'),
  };
}

export function recordPreparedConfirmation(project, at = new Date().toISOString()) {
  const draft = prepareConfirmationDraft(project);
  return {...draft, at, source: 'operator-click', sizeReviewed: false};
}

export function orderFieldsFromRecognition(current, parsed) {
  if (parsed.ambiguous) throw new Error('截图里有多个订单号，请截取单个订单后重试');
  if (!parsed.orderNo && !parsed.customerName && !parsed.note && !parsed.details) throw new Error('未识别到可填写的订单信息，请重新截取清晰的订单截图');
  const changedOrder = !!parsed.orderNo && parsed.orderNo !== current.orderNo;
  const patch = {};
  if (parsed.orderNo) patch.orderNo = parsed.orderNo;
  for (const [key, source] of [['customerName', 'customerName'], ['note', 'note'], ['orderDetails', 'details']]) {
    if (key === 'note' && !changedOrder && parsed.noteTruncated && current.note && !/…|\.{2,}|\.\s*$/.test(current.note)) continue;
    if (key === 'orderDetails' && !changedOrder && parsed.details && current.orderDetails) {
      const newLines = parsed.details.split('\n'), labels = new Set(newLines.map(line => line.split('：')[0]));
      patch.orderDetails = [...current.orderDetails.split('\n').filter(line => !labels.has(line.split('：')[0])), ...newLines].join('\n');
      continue;
    }
    if (changedOrder || parsed[source]) patch[key] = parsed[source] || '';
  }
  return patch;
}
