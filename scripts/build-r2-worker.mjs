import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { lstat, readFile, readdir, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(project, 'web');
const output = path.join(project, 'dist');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const MAX_REMOTE = 25 * 1024 * 1024;
const SMALL_BINARY = 256 * 1024;
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.gif': 'image/gif', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.wasm': 'application/wasm',
};
const textExtensions = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.md', '.map']);
const imageExtensions = new Set(['.webp', '.jpg', '.jpeg', '.png', '.gif']);

async function walk(directory, prefix = '') {
  const result = [];
  for (const name of (await readdir(directory)).sort()) {
    // Hosting/build metadata and local dotfiles are never public assets.
    if (name.startsWith('.')) continue;
    const filename = path.join(directory, name), relative = prefix ? `${prefix}/${name}` : name;
    const stat = await lstat(filename);
    if (stat.isSymbolicLink()) throw new Error(`Static source contains a symlink: ${relative}`);
    if (stat.isDirectory()) result.push(...await walk(filename, relative));
    else if (stat.isFile()) result.push(relative);
    else throw new Error(`Static source contains a special file: ${relative}`);
  }
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--enable-upload') || args.length > 1) throw new Error('Usage: node scripts/build-r2-worker.mjs [--enable-upload]');
  const uploadEnabled = args.includes('--enable-upload');
  // Check inputs before touching dist, which may still be the original static source.
  if (!(await lstat(source).catch(() => null))?.isDirectory()) throw new Error('Missing web/. Preserve the complete static source there before building the R2 Worker.');
  const hosting = JSON.parse(await readFile(path.join(project, '.openai/hosting.json'), 'utf8'));
  if (!hosting.project_id || hosting.static != null || hosting.r2 !== 'BUCKET') throw new Error('Worker hosting.json must preserve project_id, omit static, and declare r2: "BUCKET".');
  const files = await walk(source);
  if (!files.includes('index.html') || !files.includes('products.json')) throw new Error('web/ must contain index.html and products.json.');
  const products = JSON.parse(await readFile(path.join(source, 'products.json'), 'utf8'));
  const starter = products.find(item => String(item.sku).toLowerCase() === '0015b');
  const starterView = starter?.views?.find(view => view.id === starter.defaultViewId) || starter?.views?.[0];
  const starterImage = starterView?.image || starter?.image;
  if (!starterImage || !files.includes(starterImage)) throw new Error('The 0015b default product image must be present for the bootstrap view.');
  const thumbnails = new Set(products.flatMap(item => [item.thumbnail, ...(item.views || []).map(view => view.thumbnail)]).filter(Boolean));
  for (const thumbnail of thumbnails) if (!files.includes(thumbnail)) throw new Error(`Missing product thumbnail: ${thumbnail}`);
  const assets = Object.create(null), blobs = Object.create(null), embedded = [], remote = [];
  await rm(path.join(source, '.asset-packs'), { recursive: true, force: true });
  const treeHash = createHash('sha256');
  const packLimit = 12 * 1024 * 1024;
  let pack = [], packBytes = 0, packedResources = 0;
  async function flushPack() {
    if (!pack.length) return;
    const data = Buffer.concat(pack.map(entry => entry.data), packBytes), digest = sha256(data), bucketKey = `blobs/${digest}`;
    const relative = `.asset-packs/${digest}.bin`;
    await mkdir(path.join(source, '.asset-packs'), { recursive: true });
    await writeFile(path.join(source, relative), data);
    blobs[digest] = { bucketKey, bytes: data.length, contentType: 'application/octet-stream' };
    remote.push({ logicalPath: `assets/products/intake-packs/${digest}.bin`, source: relative, sha256: digest, bytes: data.length, contentType: 'application/octet-stream', bucketKey });
    let offset = 0;
    for (const { descriptor } of pack) {
      assets[`/${descriptor.logicalPath}`] = { kind: 'r2-slice', contentType: descriptor.contentType, sha256: descriptor.sha256, bytes: descriptor.bytes, bucketKey, offset, packBytes: data.length, cacheControl: 'public, max-age=0, must-revalidate' };
      offset += descriptor.bytes; packedResources++;
    }
    pack = []; packBytes = 0;
  }
  for (const logicalPath of files) {
    const data = await readFile(path.join(source, logicalPath));
    const digest = sha256(data), extension = path.extname(logicalPath).toLowerCase();
    const contentType = contentTypes[extension] || 'application/octet-stream';
    const font = ['.woff', '.woff2'].includes(extension);
    const productFullImage = logicalPath.startsWith('assets/products/') && imageExtensions.has(extension) && !thumbnails.has(logicalPath) && !/-thumb\./i.test(logicalPath) && logicalPath !== starterImage;
    const helperDownload = ['downloads/order-helper-macos.zip', 'downloads/order-helper-windows.zip'].includes(logicalPath) && data.length <= 15 * 1024 * 1024;
    const inline = !font && !productFullImage && (textExtensions.has(extension) || data.length <= SMALL_BINARY || thumbnails.has(logicalPath) || logicalPath === starterImage || helperDownload || logicalPath.startsWith('vendor/logo-ocr/'));
    treeHash.update(logicalPath); treeHash.update('\0'); treeHash.update(digest); treeHash.update('\n');
    const descriptor = { logicalPath, source: logicalPath, sha256: digest, bytes: data.length, contentType };
    // Thousands of intake photos share bounded immutable packs. Each URL still
    // streams only its own byte range; fonts and existing photos stay unchanged.
    if (logicalPath.startsWith('assets/products/intake-') && imageExtensions.has(extension) && data.length <= packLimit) {
      if (packBytes + data.length > packLimit) await flushPack();
      pack.push({ data, descriptor }); packBytes += data.length;
      continue;
    }
    if (inline) {
      const compressed = gzipSync(data, { level: 9 });
      assets[`/${logicalPath}`] = { kind: 'inline', contentType, sha256: digest, bytes: data.length, compressedBytes: compressed.length, base64: compressed.toString('base64'), etag: `"${sha256(compressed)}"`, cacheControl: 'no-cache' };
      embedded.push({ ...descriptor, compressedBytes: compressed.length });
    } else {
      if (data.length > MAX_REMOTE) throw new Error(`R2 upload resource exceeds 25MiB: ${logicalPath}`);
      const bucketKey = `blobs/${digest}`;
      assets[`/${logicalPath}`] = { kind: 'r2', contentType, sha256: digest, bytes: data.length, bucketKey, cacheControl: 'public, max-age=0, must-revalidate' };
      if (blobs[digest] && blobs[digest].bytes !== data.length) throw new Error('Conflicting digest metadata.');
      blobs[digest] ||= { bucketKey, bytes: data.length, contentType };
      remote.push({ ...descriptor, bucketKey });
    }
  }
  await flushPack();
  const manifest = { version: 1, uploadEnabled, sourceDirectory: 'web', sourceSha256: treeHash.digest('hex'), defaultEmbeddedImage: starterImage, embedded, remote };
  const gatewaySource = await readFile(path.join(project, 'worker/asset-gateway.js'), 'utf8');
  if (/^\s*import\s/m.test(gatewaySource)) throw new Error('The asset gateway must remain dependency-free.');
  const worker = `${gatewaySource.replace(/^export function createAssetGateway/m, 'function createAssetGateway')}\n// Generated from the unchanged web resources; no credentials are embedded.\nexport default createAssetGateway(${JSON.stringify({ version: 1, uploadEnabled, assets, blobs })});\n`;
  const workerBytes = Buffer.byteLength(worker);
  if (workerBytes > 64 * 1024 * 1024) throw new Error('Generated Worker exceeds the 64MiB Worker bundle limit.');
  // The output intentionally contains no original images, font files, or web tree.
  await rm(output, { recursive: true, force: true });
  await mkdir(path.join(output, 'server'), { recursive: true });
  await mkdir(path.join(output, '.openai'), { recursive: true });
  await writeFile(path.join(output, 'server/index.js'), worker);
  await writeFile(path.join(output, '.openai/hosting.json'), `${JSON.stringify(hosting, null, 2)}\n`);
  await writeFile(path.join(project, 'scripts/generated-assets.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ workerBytes, uploadEnabled, embedded: embedded.length, remote: remote.length, remoteBlobs: Object.keys(blobs).length, packedResources, embeddedGzipBytes: embedded.reduce((sum, row) => sum + row.compressedBytes, 0), remoteBytes: remote.reduce((sum, row) => sum + row.bytes, 0), defaultEmbeddedImage: starterImage, uploadManifest: 'scripts/generated-assets.json', sourceSha256: manifest.sourceSha256 }));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
