import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {release} from 'node:os';
import {fileURLToPath} from 'node:url';

const run = promisify(execFile);
const version = '1.5.7';
const capabilities = ['order-text-and-files', 'logo-plt-filename', 'product-image-search', 'product-image-cache', 'product-image-subject', 'rich-order-text-and-files', 'user-staged-paste'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.native-build');
const bundle = path.join(output, '定制交接助手.app');
const binary = path.join(bundle, 'Contents/MacOS/OrderHelper');
await mkdir(path.dirname(binary), {recursive: true});
const sources = ['main.swift', 'staged-paste.swift'].map(file => path.join(root, 'native/order-helper', file));
await Promise.all(['arm64', 'x86_64'].map(arch => run('xcrun', ['swiftc', '-swift-version', '5', '-O', '-target', `${arch}-apple-macosx13.0`, '-framework', 'AppKit', '-framework', 'Vision', '-framework', 'Network', ...sources, '-o', path.join(output, `OrderHelper-${arch}`)])));
await run('xcrun', ['lipo', '-create', path.join(output, 'OrderHelper-arm64'), path.join(output, 'OrderHelper-x86_64'), '-output', binary]);
await writeFile(path.join(bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>OrderHelper</string>
<key>CFBundleIdentifier</key><string>local.logo-studio.order-helper</string>
<key>CFBundleName</key><string>定制交接助手</string>
<key>CFBundleVersion</key><string>13</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>Logo Studio Helper</string><key>CFBundleURLSchemes</key><array><string>logo-studio-helper</string></array></dict></array>
</dict></plist>\n`);
await run('codesign', ['--force', '--sign', '-', bundle]);
await run('codesign', ['--verify', '--deep', '--strict', bundle]);
const {stdout: archOutput} = await run('xcrun', ['lipo', '-archs', binary]);
const architectures = archOutput.trim().split(/\s+/).sort();
if (JSON.stringify(architectures) !== JSON.stringify(['arm64', 'x86_64'])) throw new Error('助手必须包含 arm64 与 x86_64 两种架构');
const {stdout: selfTestOutput} = await run(binary, ['--self-test']);
const selfTest = JSON.parse(selfTestOutput);
const {stdout: stagedOutput} = await run(binary, ['--self-test-staged-paste']);
const stagedSelfTest = JSON.parse(stagedOutput);
if (!stagedSelfTest.ok || !stagedSelfTest.pureStateTests || !stagedSelfTest.systemClipboardUnchanged || stagedSelfTest.eventTapCreated !== false || stagedSelfTest.targetApplicationAccessed !== false || stagedSelfTest.sent !== false) throw new Error('用户触发分段粘贴的隔离自检未通过');
const expectedCapabilities = capabilities.filter(value => value !== 'product-image-subject' || Number(release().split('.')[0]) >= 23);
if (!selfTest.ok || selfTest.version !== version || selfTest.fileItems !== 2 || !selfTest.orderTextItem || !selfTest.noTXT || !selfTest.emojiFilename || !selfTest.systemClipboardUnchanged || !selfTest.nativeRichReaderVerified || !selfTest.richAttachmentsExact || !selfTest.privatePasteboardsOnly || !selfTest.offscreenViewsOnly || !expectedCapabilities.every(value => selfTest.capabilities?.includes(value))) throw new Error('原生助手的私有剪贴板自检未通过');
await mkdir(path.join(root, 'web/downloads'), {recursive: true});
const archive = path.join(root, 'web/downloads/order-helper-macos.zip');
await run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, archive]);
const {stdout} = await run('shasum', ['-a', '256', archive]);
const sha256 = stdout.split(/\s/)[0];
await writeFile(path.join(root, 'native/order-helper/release.json'), JSON.stringify({version, capabilities, platforms: ['macOS 13+ arm64', 'macOS 13+ x86_64'], sha256}, null, 2) + '\n');
console.log(JSON.stringify({version, architectures, bundle, archive, bytes: (await readFile(archive)).length, sha256, selfTest, stagedSelfTest}));
