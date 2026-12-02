const APP_ENTRY = new URL('./app.js?v=fabdc89e7635', import.meta.url);
let startup;

/** Keep module download failures visible even before app.js can install handlers. */
export function startWorkbench({root = globalThis.document, load = () => import(APP_ENTRY.href), reload = () => globalThis.location.reload()} = {}) {
  if (startup) return startup;
  startup = Promise.resolve().then(load).then(() => true, () => {
    const empty = root.getElementById('productEmpty');
    if (empty) {
      const message = root.createElement('p');
      message.textContent = '工作台没有加载完成';
      const hint = root.createElement('small');
      hint.textContent = '请刷新重试，恢复产品列表和粘贴搜同款。';
      const retry = root.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-secondary';
      retry.textContent = '刷新重试';
      retry.onclick = () => {
        if (retry.disabled) return;
        retry.disabled = true;
        retry.textContent = '正在刷新…';
        reload();
      };
      empty.replaceChildren(message, hint, retry);
      empty.setAttribute('role', 'alert');
      empty.hidden = false;
    }
    const aiState = root.getElementById('aiLogoState');
    if (aiState) aiState.textContent = '工作台未加载，请刷新后使用AI整理。';
    const traceState = root.getElementById('traceStatus');
    if (traceState) traceState.textContent = '页面资源加载失败，请刷新重试。';
    // Failed dependencies remain cached in this page's module map. A user-led
    // reload starts a fresh map; importing the same graph again would not.
    return false;
  });
  return startup;
}

if (globalThis.document) void startWorkbench();
