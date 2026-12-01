import {parseOrderText} from './order-core.js?v=2c1d3815d377';
import {connectOrderHelper, recognizeOrderScreenshot, copyOrderFiles} from './order-helper-client.js?v=e32402a86dbd';

const $ = id => document.getElementById(id);
const orderSignature = p => JSON.stringify([p.id, p.orderNo, p.customerName, p.note, p.orderDetails || '']);
const versionSignature = p => JSON.stringify([p.id, p.revision, p.confirmed?.at]);
const supportedImage = file => file && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);

export function createOrderTools({getState, readImage, applyOrder, makePacket, onStateChange, onError}) {
  let recognizing = false, copying = false;
  let seenProject = getState().project.id, seenVersion = versionSignature(getState().project);
  const panel = $('customerName').closest('.order-panel');
  const zone = $('orderPasteZone');
  function status(message, error = false) {
    $('orderCaptureStatus').textContent = message;
    $('orderCaptureStatus').classList.toggle('error', error);
  }
  function connected() { $('orderHelperLinks').hidden = true; }
  function failed(error) { $('orderHelperLinks').hidden = false; status(error.message || String(error), true); }
  function sync() {
    const {project, issue, busy} = getState();
    if (seenProject !== project.id) { seenProject = project.id; status('点上方后粘贴订单截图，或粘贴平台复制的订单信息。'); }
    const currentVersion = versionSignature(project);
    if (seenVersion !== currentVersion) { seenVersion = currentVersion; if (!copying) $('handoffState').textContent = project.confirmed?.revision === project.revision ? '已记录当前版本确认，可一键复制，备注会一起带上。' : '确认资料已自动准备。客户确认后点“记录客户确认”，即可一键复制。'; }
    $('copyHandoff').disabled = copying || recognizing || busy || !!issue || project.confirmed?.revision !== project.revision;
    $('copyHandoff').textContent = copying ? '正在准备交接内容…' : '一键复制信息＋效果图＋PLT';
    zone.disabled = recognizing;
    zone.setAttribute('aria-busy', String(recognizing));
    $('chooseOrderScreenshot').disabled = recognizing;
    $('orderScreenshotInput').disabled = recognizing;
    $('connectOrderHelper').disabled = recognizing || copying;
  }
  async function recognizeFile(file) {
    if (recognizing) return;
    if (!supportedImage(file)) return status('请选择 PNG、JPG 或 WebP 订单截图', true);
    const signature = orderSignature(getState().project);
    recognizing = true; onStateChange();
    status('正在本机识别订单、客户信息和备注…');
    try {
      const data = await readImage(file, 3600);
      const result = await recognizeOrderScreenshot(data);
      connected();
      if (signature !== orderSignature(getState().project)) throw new Error('订单已切换或信息已修改，未应用上次截图，请重新粘贴');
      const fields = parseOrderText(result.text, {remarkText: result.remarkText});
      applyOrder(fields);
      const found = [fields.orderNo && '订单号', fields.customerName && '客户', fields.note && '备注', fields.details && '收货 / 商品信息'].filter(Boolean);
      status(`已填入${found.join('、')}，请核对。${fields.noteTruncated ? '截图备注有省略，请展开后截图或粘贴完整备注。' : ''}${/\*/.test(fields.receiver + fields.phone + fields.address) ? '打码内容按原样保留。' : ''}`);
    } catch (error) { failed(error); }
    finally { recognizing = false; $('orderScreenshotInput').value = ''; onStateChange(); }
  }
  panel.addEventListener('paste', event => {
    if (event.defaultPrevented || $('workspaceView').hidden || document.querySelector('dialog[open]')) return;
    const items = Array.from(event.clipboardData?.items || []);
    const file = items.filter(i => i.kind === 'file').map(i => i.getAsFile()).find(supportedImage);
    if (file) { event.preventDefault(); event.stopPropagation(); recognizeFile(file); return; }
    if (event.target === zone) {
      const text = event.clipboardData?.getData('text/plain');
      if (!text?.trim()) return;
      event.preventDefault(); event.stopPropagation();
      try { applyOrder(parseOrderText(text)); status('已填写复制的订单信息，请核对。'); }
      catch (error) { status(error.message, true); }
    }
  }, true);
  zone.onclick = () => { zone.focus(); status('现在按 Ctrl+V / ⌘V 粘贴订单截图，也可以选择截图文件'); };
  zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); zone.classList.remove('drag-over'); const file = Array.from(event.dataTransfer?.files || []).find(supportedImage); if (file) recognizeFile(file); });
  $('chooseOrderScreenshot').onclick = () => $('orderScreenshotInput').click();
  $('orderScreenshotInput').onchange = event => { const file = event.target.files[0]; if (file) recognizeFile(file); };
  $('connectOrderHelper').onclick = async () => {
    try { await connectOrderHelper(); connected(); status('本机助手已连接，可粘贴订单截图'); }
    catch (error) { failed(error); }
  };
  $('copyHandoff').onclick = async () => {
    if (copying || recognizing) return;
    const initial = getState();
    if (initial.project.confirmed?.revision !== initial.project.revision || initial.issue) return onError(new Error(initial.issue || '请先记录当前版本的客户确认'));
    const version = versionSignature(initial.project);
    copying = true; onStateChange(); $('handoffState').textContent = '正在生成当前确认版本的交接文件…';
    try {
      await connectOrderHelper(); connected();
      if (version !== versionSignature(getState().project)) throw new Error('订单或确认版本已变化，请核对后重新复制');
      const packet = await makePacket();
      if (version !== versionSignature(getState().project)) throw new Error('制作内容已变化，未复制旧版本，请重新确认');
      const result = await copyOrderFiles(packet);
      if (result.fileCount !== 3) throw new Error('附件复制不完整，请重新复制');
      $('handoffState').textContent = '已复制订单信息.txt、效果确认.png、生产轮廓.plt，可去千牛或抖店粘贴。备注已包含在说明和效果图中。';
    } catch (error) { $('handoffState').textContent = error.message || String(error); failed(error); }
    finally { copying = false; onStateChange(); }
  };
  sync();
  return {sync, get recognizing() {return recognizing;}, get copying() {return copying;}};
}
