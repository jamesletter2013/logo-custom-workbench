import {parseOrderText, buildOrderText} from './order-core.js?v=1d732d9fbd20';
import {connectOrderHelper, recognizeOrderScreenshot, copyOrderFiles} from './order-helper-client.js?v=5efb4cf41f12';

const $ = id => document.getElementById(id);
const orderSignature = p => JSON.stringify([p.id, p.orderNo, p.customerName, p.note, p.orderDetails || '']);
const versionSignature = p => JSON.stringify([p.id, p.revision, p.confirmed?.revision, p.confirmed?.at]);
const handoffSignature = p => JSON.stringify([versionSignature(p), orderSignature(p)]);
const supportedImage = file => file && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);

export function createOrderTools({getState, readImage, applyOrder, makePacket, onStateChange, onError, onNotice = () => {}}) {
  let recognizing = false, copying = false, copyingText = false;
  let seenProject = getState().project.id, seenVersion = versionSignature(getState().project), seenOrder = orderSignature(getState().project);
  let copiedTextStamp = null, copiedOrderText = '', sourceEpoch = 0;
  const panel = $('customerName').closest('.order-panel');
  const zone = $('orderPasteZone');
  function status(message, error = false) {
    $('orderCaptureStatus').textContent = message;
    $('orderCaptureStatus').classList.toggle('error', error);
    if (error) onError(new Error(message));
  }
  function connected() { const links = $('orderHelperLinks'); if (links) links.hidden = true; }
  function failed(error) { const links = $('orderHelperLinks'); if (links) links.hidden = false; status(error.message || String(error), true); }
  function sync() {
    const {project, issue, busy} = getState();
    if (seenProject !== project.id) { seenProject = project.id; status('点上方后粘贴订单截图，或粘贴平台复制的订单信息。'); }
    const currentVersion = versionSignature(project), currentOrder = orderSignature(project);
    if (seenVersion !== currentVersion || seenOrder !== currentOrder) {
      seenVersion = currentVersion; seenOrder = currentOrder; sourceEpoch++;
      copiedTextStamp = null; copiedOrderText = '';
      if (!copying && !copyingText) $('handoffState').textContent = '订单或确认版本已变化，请先复制当前订单文字。';
    }
    const text = buildOrderText(project), blocked = copying || copyingText || recognizing || busy;
    const copiedCurrentText = copiedTextStamp === handoffSignature(project) && copiedOrderText === text;
    $('copyHandoff').disabled = blocked || !text;
    $('copyHandoff').textContent = copyingText ? '正在复制文字…' : '1 复制订单文字';
    $('copyOrderText').disabled = blocked || !text;
    $('copyOrderText').textContent = copyingText ? '正在复制…' : '复制订单文字';
    $('copyHandoffFiles').disabled = blocked || !!issue || project.confirmed?.revision !== project.revision || (!!text && !copiedCurrentText);
    $('copyHandoffFiles').textContent = copying ? '正在复制附件…' : '2 复制效果图＋PLT';
    $('copyHandoffFiles').title = text && !copiedCurrentText ? '请先复制并粘贴当前版本的订单文字' : '';
    zone.disabled = blocked;
    zone.setAttribute('aria-busy', String(recognizing));
    $('chooseOrderScreenshot').disabled = blocked;
    $('orderScreenshotInput').disabled = blocked;
    $('connectOrderHelper').disabled = blocked;
  }
  async function recognizeFile(file) {
    if (recognizing || copying || copyingText || getState().busy) return;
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
      onNotice($('orderCaptureStatus').textContent);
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
      try { applyOrder(parseOrderText(text)); status('已填写复制的订单信息，请核对。'); onNotice('已填写复制的订单信息，请核对。'); }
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
    if (recognizing || copying || copyingText || getState().busy) return;
    try { await connectOrderHelper(); connected(); status('本机助手已连接，可粘贴订单截图'); onNotice('本机助手已连接'); }
    catch (error) { failed(error); }
  };
  async function copyText() {
    sync();
    const {project, busy} = getState();
    if (copying || copyingText || recognizing || busy) return;
    const text = buildOrderText(project), signature = handoffSignature(project), epoch = sourceEpoch;
    if (!text) return onError(new Error('请先识别或填写订单信息'));
    copiedTextStamp = null; copiedOrderText = ''; copyingText = true; onStateChange();
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error('浏览器暂时无法复制文字，请允许剪贴板访问后重试');
      await navigator.clipboard.writeText(text);
      if (signature === handoffSignature(getState().project) && epoch === sourceEpoch) {
        copiedTextStamp = signature; copiedOrderText = text;
        $('handoffState').textContent = '订单文字已复制，请先粘贴到聊天，再复制效果图和PLT';
      } else {
        $('handoffState').textContent = '订单信息或确认版本已变化，请重新复制当前订单文字。';
      }
      onNotice($('handoffState').textContent);
    } catch (error) { $('handoffState').textContent = error.message || String(error); onError(error); }
    finally { copyingText = false; onStateChange(); }
  }
  $('copyOrderText').onclick = copyText;
  $('copyHandoff').onclick = copyText;
  $('copyHandoffFiles').onclick = async () => {
    sync();
    if (copying || copyingText || recognizing) return;
    const initial = getState();
    if (initial.busy) return onError(new Error('正在处理当前项目，请稍后再复制'));
    if (initial.project.confirmed?.revision !== initial.project.revision || initial.issue) return onError(new Error(initial.issue || '请先记录当前版本的客户确认'));
    const signature = handoffSignature(initial.project), epoch = sourceEpoch, initialText = buildOrderText(initial.project);
    if (initialText && (copiedTextStamp !== signature || copiedOrderText !== initialText)) return onError(new Error('请先复制并粘贴当前版本的订单文字'));
    function assertCurrent(message) {
      const current = getState();
      if (signature !== handoffSignature(current.project) || epoch !== sourceEpoch || current.project.confirmed?.revision !== current.project.revision || current.issue || current.busy) throw new Error(message);
      const text = buildOrderText(current.project);
      if (text !== initialText || (text && (copiedTextStamp !== signature || copiedOrderText !== text))) throw new Error(message);
      return text;
    }
    copying = true; onStateChange(); $('handoffState').textContent = '正在准备效果图和 PLT…';
    try {
      await connectOrderHelper({forCopy: true}); connected();
      assertCurrent('订单或确认版本已变化，请核对后重新复制');
      const packet = await makePacket();
      const currentText = assertCurrent('制作内容已变化，未复制旧版本，请重新确认');
      if (packet.orderText !== currentText || (currentText && packet.orderText !== copiedOrderText)) throw new Error('订单文字与当前订单不一致，请重新复制订单文字');
      const result = await copyOrderFiles({...packet, orderText: ''});
      if (result.fileCount !== 2 || result.textCopied !== false) throw new Error('附件复制不完整，请重新复制');
      assertCurrent('订单或确认版本已变化，请核对后重新复制');
      $('handoffState').textContent = '效果图和PLT已复制，请再次粘贴到聊天';
      onNotice($('handoffState').textContent);
    } catch (error) { $('handoffState').textContent = error.message || String(error); failed(error); }
    finally { copying = false; onStateChange(); }
  };
  sync();
  return {sync, get recognizing() {return recognizing;}, get copying() {return copying;}};
}
