import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs an isolated, temporary single-architecture test binary. It never builds,
// replaces, signs or launches the distributable helper app, nor uses clipboard.
// Optional arguments are two real image fixtures. Defaults use bundled photos.
if (process.platform !== 'darwin') throw new Error('原生 Vision 回归需要 macOS');
const run = promisify(execFile);
const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(folder, '../..');
const fixtures = process.argv.slice(2);
if (fixtures.length === 0) fixtures.push(
  path.join(root, 'web/assets/products/catalog-kdlww80-white-blue-flower-view1.webp'),
  path.join(root, 'web/assets/products/catalog-wjmsjpp3021-12hb-red-white-drainer-view1.webp'),
);
if (fixtures.length !== 2) throw new Error('请提供两张本机图片路径，或不传参数使用商品图库');
const source = await readFile(path.join(folder, 'main.swift'), 'utf8');
const marker = '\nif CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--staged-paste-check" {';
const end = source.indexOf(marker);
if (end < 0) throw new Error('未找到助手 CLI 入口，停止生成隔离测试');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'logo-product-search-test-'));
try {
  const main = path.join(temporary, 'main.swift'), binary = path.join(temporary, 'ProductSearchTests');
  await writeFile(main, source.slice(0, end) + '\n' + await readFile(path.join(folder, 'product-search-tests.swift'), 'utf8'));
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  await run('xcrun', ['swiftc', '-swift-version', '5', '-O', '-target', `${arch}-apple-macosx13.0`,
    '-framework', 'AppKit', '-framework', 'Vision', '-framework', 'Network', main, path.join(folder, 'staged-paste.swift'), '-o', binary], { maxBuffer: 1024 * 1024 });
  const { stdout } = await run(binary, [...fixtures.map(value => path.resolve(value)), path.join(root, 'tests/fixtures/sku-cup-3008.jpg')], { maxBuffer: 1024 * 1024 });
  const result = JSON.parse(stdout);
  if (!result.ok || result.selfDistance >= .00001 || result.pasteboardTouched !== false) throw new Error('原生商品检索回归未通过');
  console.log(JSON.stringify(result));
} finally { await rm(temporary, { recursive: true, force: true }); }
