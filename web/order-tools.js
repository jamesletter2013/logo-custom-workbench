import {parseOrderText, buildOrderText} from './order-core.js?v=8ba3bd23826b';
import {connectOrderHelper, recognizeOrderScreenshot, copyOrderFiles} from './order-helper-client.js?v=bc7d4f132dfc';

const $ = id => document.getElementById(id);
const orderSignature = p => JSON.stringify([p.id, p.orderNo, p.customerName, p.note, p.orderDetails || '']);
const versionSignature = p => JSON.stringify([p.id, p.revision, p.confirmed?.revision, p.confirmed?.at]);
const handoffSignature = p => JSON.stringify([versionSignature(p), orderSignature(p)]);
const missingOrderText = '当前订单没有正文。请先粘贴订单截图或填写订单信息。';
const supportedImage = file => file && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);

export function createOrderTools({getState, readImage, applyOrder, setScreenshot, clearOrder, makePacket, onStateChange, onError, onNotice = () => {}}) {
  let recognizing = false, copying = false, copyingText = false;
  let seenProject = getState().project.id, seenVersion = versionSignature(getState().project), seenOrder = orderSignature(getState().project);
  let sourceEpoch = 0, captureEpoch = 0;
  const panel = $('customerName').closest('.order-panel');
  const zone = $('orderPasteZone');
  const screenshotDialog = $('orderScreenshotDialog');
  let pointerActive = true, orderPointerBeforeBlur = false;
  window.addEventListener('blur', () => {
    if (pointerActive) orderPointerBeforeBlur = panel.matches(':hover');
    pointerActive = false;
  });
  document.addEventListener('pointermove', () => { pointerActive = true; orderPointerBeforeBlur = false; }, {capture: true, passive: true});
  document.addEventListener('keydown', event => { if (event.key === 'Tab') { pointerActive = false; orderPointerBeforeBlur = false; } }, true);
  function status(message, error = false) {
    $('orderCaptureStatus').textContent = message;
    $('orderCaptureStatus').classList.toggle('error', error);
    if (error) onError(new Error(message));
  }
  function connected() { const links = $('orderHelperLinks'); if (links) links.hidden = true; }
  function failed(error) { const links = $('orderHelperLinks'); if (links) links.hidden = false; status(error.message || String(error), true); }
  function sync() {
    const {project, issue, busy} = getState();
    if (seenProject !== project.id) {
      seenProject = project.id; captureEpoch++; recognizing = false; $('orderScreenshotInput').value = '';
      if (screenshotDialog.open) screenshotDialog.close();
      status('点上方后粘贴订单截图，或粘贴平台复制的订单信息。');
    }
    const currentVersion = versionSignature(project), currentOrder = orderSignature(project);
    if (seenVersion !== currentVersion || seenOrder !== currentOrder) {
      seenVersion = currentVersion; seenOrder = currentOrder; sourceEpoch++;
      if (!copying && !copyingText) $('handoffState').textContent = '订单或确认版本已变化，请核对后重新交接。';
    }
    const text = buildOrderText(project), blocked = copying || copyingText || recognizing || busy;
    $('copyHandoff').disabled = blocked || !text || !!issue || project.confirmed?.revision !== project.revision;
    $('handoffHelp').textContent = text ? '一次复制订单正文、效果图和PLT文件。' : missingOrderText;
    $('copyHandoff').textContent = copying ? '正在复制…' : '一键复制';
    $('copyOrderText').disabled = blocked || !text;
    $('copyOrderText').textContent = copyingText ? '正在复制…' : '复制订单文字';
    zone.disabled = blocked;
    zone.setAttribute('aria-busy', String(recognizing));
    $('chooseOrderScreenshot').disabled = blocked;
    $('orderScreenshotInput').disabled = blocked;
    $('connectOrderHelper').disabled = blocked;
    const screenshot = project.orderScreenshot;
    $('orderScreenshotPreview').hidden = !screenshot?.data;
    for (const id of ['orderScreenshotImage', 'orderScreenshotLarge']) {
      if (screenshot?.data) { if ($(id).getAttribute('src') !== screenshot.data) $(id).src = screenshot.data; }
      else $(id).removeAttribute('src');
    }
    $('orderScreenshotPreview').title = screenshot?.name || '订单截图';
    if (!screenshot?.data && screenshotDialog.open) screenshotDialog.close();
    $('clearOrderData').disabled = copying || copyingText || busy || !(text || screenshot?.data || recognizing);
  }
  async function recognizeFile(file) {
    if (recognizing || copying || copyingText || getState().busy) return;
    if (!supportedImage(file)) return status('请选择 PNG、JPG 或 WebP 订单截图', true);
    const signature = orderSignature(getState().project), epoch = sourceEpoch, request = ++captureEpoch;
    const current = () => request === captureEpoch;
    recognizing = true; onStateChange();
    status('正在本机识别订单、客户信息和备注…');
    try {
      const preview = await readImage(file, 1600);
      if (!current()) return;
      if (signature !== orderSignature(getState().project) || epoch !== sourceEpoch) throw new Error('订单已切换或信息已修改，未应用上次截图，请重新粘贴');
      setScreenshot({data: preview, name: String(file.name || '订单截图').slice(0, 200)});
      onStateChange();
      const data = await readImage(file, 3600);
      if (!current()) return;
      const result = await recognizeOrderScreenshot(data);
      if (!current()) return;
      connected();
      if (signature !== orderSignature(getState().project) || epoch !== sourceEpoch) throw new Error('订单已切换或信息已修改，未应用上次截图，请重新粘贴');
      const fields = parseOrderText(result.text, {remarkText: result.remarkText});
      applyOrder(fields);
      const found = [fields.orderNo && '订单号', fields.customerName && '客户', fields.note && '备注', fields.details && '收货 / 商品信息'].filter(Boolean);
      status(`已填入${found.join('、')}，请核对。${fields.noteTruncated ? '截图备注有省略，请展开后截图或粘贴完整备注。' : ''}${/\*/.test(fields.receiver + fields.phone + fields.address) ? '打码内容按原样保留。' : ''}`);
      onNotice($('orderCaptureStatus').textContent);
    } catch (error) { if (current()) failed(error); }
    finally { if (current()) { recognizing = false; $('orderScreenshotInput').value = ''; onStateChange(); } }
  }
  function pastedImage(event) {
    const clipboard = event.clipboardData;
    return Array.from(clipboard?.items || []).filter(item => item.kind === 'file').map(item => item.getAsFile()).find(supportedImage)
      || Array.from(clipboard?.files || []).find(supportedImage);
  }
  function ownsImagePaste(event) {
    // Keyboard paste follows the old focus even when the pointer has moved.
    // The current order area must claim its screenshot before global artwork paste.
    if (pointerActive && panel.matches(':hover')) return true;
    if (pointerActive && document.querySelector('.logo-panel:hover, .stage-viewport:hover, .product-search-row:hover')) return false;
    return panel.contains(event.target) || panel.contains(document.activeElement) || orderPointerBeforeBlur;
  }
  function pasteOrder(event) {
    if (event.defaultPrevented || $('workspaceView').hidden || document.querySelector('dialog[open]')) return;
    const file = pastedImage(event);
    if (file) {
      if (!ownsImagePaste(event)) return;
      event.preventDefault(); event.stopPropagation(); recognizeFile(file); return;
    }
    if (event.target === zone || zone.contains(event.target)) {
      const text = event.clipboardData?.getData('text/plain');
      if (!text?.trim()) return;
      event.preventDefault(); event.stopPropagation();
      if (recognizing || copying || copyingText || getState().busy) return;
      try { applyOrder(parseOrderText(text)); status('已填写复制的订单信息，请核对。'); onNotice('已填写复制的订单信息，请核对。'); }
      catch (error) { status(error.message, true); }
    }
  }
  panel.addEventListener('paste', pasteOrder, true);
  document.addEventListener('paste', event => {
    if (ownsImagePaste(event) && pastedImage(event)) pasteOrder(event);
  }, true);
  zone.onclick = () => { zone.focus(); status('现在按 Ctrl+V / ⌘V 粘贴订单截图，也可以选择截图文件'); };
  zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); zone.classList.remove('drag-over'); const file = Array.from(event.dataTransfer?.files || []).find(supportedImage); if (file) recognizeFile(file); });
  $('chooseOrderScreenshot').onclick = () => $('orderScreenshotInput').click();
  $('orderScreenshotInput').onchange = event => { const file = event.target.files[0]; if (file) return recognizeFile(file); };
  $('orderScreenshotPreview').onclick = () => {
    if (getState().project.orderScreenshot?.data && !screenshotDialog.open) screenshotDialog.showModal();
  };
  $('closeOrderScreenshot').onclick = () => screenshotDialog.close();
  screenshotDialog.addEventListener('click', event => {
    event.stopPropagation();
    if (screenshotDialog.open) screenshotDialog.close();
  });
  $('clearOrderData').onclick = () => {
    if (copying || copyingText || getState().busy) return;
    captureEpoch++; recognizing = false; $('orderScreenshotInput').value = '';
    clearOrder();
    if (screenshotDialog.open) screenshotDialog.close();
    $('handoffState').textContent = '订单已清空，请填写新订单后重新确认。';
    status('已清空订单截图、客户、订单编号、备注和收货 / 商品信息。');
    onStateChange(); onNotice('订单信息已清空');
  };
  $('connectOrderHelper').onclick = async () => {
    if (recognizing || copying || copyingText || getState().busy) return;
    try {
      const helper = await connectOrderHelper();
      connected();
      const pastePermissions = helper?.platform === 'macOS' ? helper.stagedPaste : null;
      if (pastePermissions && (!pastePermissions.accessibilityTrusted || !pastePermissions.eventPostingTrusted)) {
        status('本机助手已连接，可识别订单截图。当前版本的粘贴权限未生效。');
        onNotice('本机助手已连接，粘贴权限未生效');
      } else {
        status(helper?.platform === 'Windows' ? 'Windows 助手已连接，可一键复制交接内容' : '本机助手已连接，可粘贴订单截图');
        onNotice('本机助手已连接');
      }
    }
    catch (error) { failed(error); }
  };
  async function copyText() {
    sync();
    const {project, busy} = getState();
    if (copying || copyingText || recognizing || busy) return;
    const text = buildOrderText(project), signature = handoffSignature(project), epoch = sourceEpoch;
    if (!text) return onError(new Error('请先识别或填写订单信息'));
    copyingText = true; onStateChange();
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error('浏览器暂时无法复制文字，请允许剪贴板访问后重试');
      await navigator.clipboard.writeText(text);
      if (signature === handoffSignature(getState().project) && epoch === sourceEpoch) {
        $('handoffState').textContent = '订单文字已复制，可直接粘贴。';
      } else {
        $('handoffState').textContent = '订单信息或确认版本已变化，请重新复制当前订单文字。';
      }
      onNotice($('handoffState').textContent);
    } catch (error) { $('handoffState').textContent = error.message || String(error); onError(error); }
    finally { copyingText = false; onStateChange(); }
  }
  $('copyOrderText').onclick = copyText;
  $('copyHandoff').onclick = async () => {
    sync();
    if (copying || copyingText || recognizing) return;
    const initial = getState();
    if (initial.busy) return onError(new Error('正在处理当前项目，请稍后再复制'));
    if (initial.project.confirmed?.revision !== initial.project.revision || initial.issue) return onError(new Error(initial.issue || '请先记录当前版本的客户确认'));
    const initialText = buildOrderText(initial.project);
    if (!initialText) return onError(new Error(missingOrderText));
    const signature = handoffSignature(initial.project), epoch = sourceEpoch;
    function assertCurrent(message) {
      const current = getState();
      if (signature !== handoffSignature(current.project) || epoch !== sourceEpoch || current.project.confirmed?.revision !== current.project.revision || current.issue || current.busy) throw new Error(message);
      const text = buildOrderText(current.project);
      if (text !== initialText) throw new Error(message);
      return text;
    }
    copying = true; onStateChange(); $('handoffState').textContent = '正在复制订单文字、效果图和PLT到剪贴板…';
    try {
      const helper = await connectOrderHelper({forCopy: true}); connected();
      assertCurrent('订单或确认版本已变化，请核对后重新复制');
      const packet = await makePacket();
      const currentText = assertCurrent('制作内容已变化，未复制旧版本，请重新确认');
      if (packet.orderText !== currentText) throw new Error('订单文字与当前订单不一致，请核对后重新复制');
      const result = await copyOrderFiles(packet);
      if (result.fileCount !== 2 || result.textCopied !== true) throw new Error('订单文字或附件复制不完整，请重新复制');
      assertCurrent('订单或确认版本已变化，请核对后重新复制');
      let message = '已复制订单文字、效果图和PLT，可手动粘贴。';
      if (['macOS', 'Windows'].includes(helper?.platform)) {
        const mac = helper.platform === 'macOS';
        if (result.stagedPasteStatus === 'ready') {
          message = `已复制。选中空白输入框后按一次 ${mac ? '⌘V' : 'Ctrl+V'}，依次粘贴订单文字、效果图和PLT。`;
        } else if (mac && !result.stagedPasteStatus) {
          message = '已复制。旧版 macOS 助手在聊天框可能只粘贴附件，请升级 1.5.4。';
        } else if (mac && result.stagedPasteStatus === 'permission-required') {
          message = '剪贴板已准备。请为当前运行的助手开启粘贴权限，再点「一键复制」。';
        } else {
          message = `已复制。分段粘贴暂不可用，请查看${mac ? ' macOS ' : ' Windows '}助手。`;
        }
      }
      $('handoffState').textContent = message;
      onNotice($('handoffState').textContent);
    } catch (error) { $('handoffState').textContent = error.message || String(error); failed(error); }
    finally { copying = false; onStateChange(); }
  };
  sync();
  return {sync, ownsImagePaste, get recognizing() {return recognizing;}, get copying() {return copying;}};
}
