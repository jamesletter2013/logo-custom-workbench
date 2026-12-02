import test from 'node:test';
import assert from 'node:assert/strict';

let sequence = 0;
async function fixture() {
  const {startWorkbench} = await import(`../web/app-loader.js?test=${++sequence}`);
  const make = tag => ({tag, textContent: '', hidden: false, children: [], attrs: {}, replaceChildren(...children) { this.children = children; }, setAttribute(name, value) { this.attrs[name] = value; }});
  const elements = new Map(['productEmpty', 'aiLogoState', 'traceStatus'].map(id => [id, make('div')]));
  elements.get('productEmpty').hidden = true;
  elements.get('aiLogoState').textContent = '正在检查AI图片服务…';
  const root = {getElementById: id => elements.get(id), createElement: make};
  return {startWorkbench, elements, root};
}

test('successful and overlapping startup calls initialize the workbench only once', async () => {
  const {startWorkbench, elements, root} = await fixture();
  let finish, calls = 0;
  const load = () => {calls++; return new Promise(resolve => {finish = resolve;});};
  const first = startWorkbench({root, load});
  const second = startWorkbench({root, load});
  assert.equal(first, second);
  await Promise.resolve();
  finish();
  assert.equal(await first, true);
  assert.equal(await startWorkbench({root, load}), true);
  assert.equal(calls, 1);
  assert.equal(elements.get('productEmpty').hidden, true);
  assert.equal(elements.get('aiLogoState').textContent, '正在检查AI图片服务…');
});

test('a failed module graph exposes a refresh action and stops misleading initial states', async () => {
  const {startWorkbench, elements, root} = await fixture();
  let loads = 0, reloads = 0;
  const load = async () => {loads++; throw new TypeError('Failed to fetch dynamically imported module: /private-internal-path.js');};
  const options = {root, load, reload: () => {reloads++;}};
  assert.equal(await startWorkbench(options), false);
  const empty = elements.get('productEmpty');
  assert.equal(empty.hidden, false);
  assert.equal(empty.attrs.role, 'alert');
  const visible = empty.children.map(node => node.textContent).join(' ');
  assert.match(visible, /加载.*刷新.*粘贴搜同款/);
  assert.doesNotMatch(visible, /private-internal-path|TypeError|Failed to fetch/);
  assert.doesNotMatch(elements.get('aiLogoState').textContent, /正在检查/);
  assert.match(elements.get('traceStatus').textContent, /加载失败/);
  assert.equal(await startWorkbench(options), false);
  assert.equal(loads, 1, 'the failed browser module map must not be imported repeatedly');
  assert.equal(reloads, 0, 'loading failures never automatically reload the page');
  const retry = empty.children.find(node => node.tag === 'button');
  retry.onclick();
  retry.onclick();
  assert.equal(reloads, 1);
  assert.equal(retry.disabled, true);
});

test('synchronous module startup errors receive the same bounded manual recovery', async () => {
  const {startWorkbench, elements, root} = await fixture();
  const result = await startWorkbench({root, load: () => {throw new Error('private startup stack');}});
  assert.equal(result, false);
  assert.equal(elements.get('productEmpty').hidden, false);
});
