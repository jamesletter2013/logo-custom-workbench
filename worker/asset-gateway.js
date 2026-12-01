// This module is also embedded verbatim in the dependency-free Worker build.
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const UPLOAD_PREFIX = '/__asset-upload/';

function jsonReply(status, value, method = 'GET', extra = {}) {
  return new Response(method === 'HEAD' ? null : JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
  });
}

function sameToken(a, b) {
  if (a.length !== b.length) return false;
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

function matchesEtag(value, etag) {
  if (!value) return false;
  const plain = s => s.replace(/^W\//, '');
  return value.split(',').some(s => s.trim() === '*' || plain(s.trim()) === plain(etag));
}

function byteRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || !size || (!match[1] && !match[2])) return false;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false;
    end = Math.min(end, size - 1);
  }
  return { offset: start, length: end - start + 1, end };
}

function resourceHeaders(asset, object, compressed = false) {
  const headers = new Headers({
    'content-type': asset.contentType,
    'cache-control': asset.cacheControl || 'public, max-age=0, must-revalidate',
    'etag': object?.httpEtag || asset.etag || `"sha256-${asset.sha256}"`,
    'x-content-type-options': 'nosniff',
    'content-length': String(compressed ? asset.compressedBytes : asset.bytes),
    'x-content-sha256': asset.sha256,
  });
  if (compressed) headers.set('content-encoding', 'gzip');
  return headers;
}

/** config contains public resources and a compile-time upload allowlist only. */
export function createAssetGateway(config) {
  const assets = config.assets || {};
  const blobs = config.blobs || {};
  const decoded = new Map();

  async function serveSlice(request, env, asset) {
    if (!env?.BUCKET) return jsonReply(503, { error: '资源存储暂未就绪' }, request.method);
    if (![asset.offset, asset.bytes, asset.packBytes].every(Number.isSafeInteger) || asset.offset < 0 || asset.bytes < 1 || asset.offset + asset.bytes > asset.packBytes) return jsonReply(503, { error: '资源完整性检查未通过' }, request.method);
    let range = request.method === 'GET' ? byteRange(request.headers.get('range'), asset.bytes) : null;
    if (range === false) return jsonReply(416, { error: '请求的字节范围无效' }, request.method, { 'content-range': `bytes */${asset.bytes}` });
    // A packed resource has its own ETag and length. The enclosing R2 object's
    // ETag must never be used to validate a different photo in the same pack.
    const headers = resourceHeaders(asset, null); headers.set('accept-ranges', 'bytes');
    if (request.method === 'HEAD' || request.headers.has('if-none-match') || (range && request.headers.has('if-range'))) {
      const object = await env.BUCKET.head(asset.bucketKey);
      if (!object) return jsonReply(404, { error: '资源尚未就绪，请稍后重试' }, request.method);
      if (object.size !== asset.packBytes) return jsonReply(503, { error: '资源完整性检查未通过' }, request.method);
      if (matchesEtag(request.headers.get('if-none-match'), headers.get('etag'))) return new Response(null, { status: 304, headers });
      if (request.method === 'HEAD') return new Response(null, { headers });
      if (range && request.headers.has('if-range') && request.headers.get('if-range') !== headers.get('etag')) range = null;
    }
    const wanted = { offset: asset.offset + (range?.offset || 0), length: range?.length || asset.bytes };
    const object = await env.BUCKET.get(asset.bucketKey, { range: wanted });
    if (!object) return jsonReply(404, { error: '资源尚未就绪，请稍后重试' });
    if (object.size !== asset.packBytes || !object.body || object.range?.offset !== wanted.offset || object.range?.length !== wanted.length) {
      if (object.body) await object.body.cancel();
      return jsonReply(503, { error: '资源完整性检查未通过' });
    }
    if (range) { headers.set('content-range', `bytes ${range.offset}-${range.end}/${asset.bytes}`); headers.set('content-length', String(range.length)); }
    return new Response(object.body, { status: range ? 206 : 200, headers });
  }

  async function upload(request, env, pathname) {
    const method = request.method;
    // Production builds are closed even if the platform retains an old binding.
    if (config.uploadEnabled !== true) return jsonReply(404, { error: '未找到资源' }, method);
    const token = env?.ASSET_UPLOAD_TOKEN;
    // No runtime token means the entire upload surface is switched off.
    if (typeof token !== 'string' || !token.length) return jsonReply(404, { error: '未找到资源' }, method);
    const auth = /^Bearer[ \t]+(.+)$/i.exec(request.headers.get('authorization') || '');
    if (!auth || !sameToken(auth[1], token)) return jsonReply(401, { error: '上传授权无效' }, method);
    if (!['PUT', 'HEAD'].includes(method)) return jsonReply(405, { error: '此入口仅支持PUT或HEAD' }, method, { allow: 'PUT, HEAD' });
    const sha = pathname.slice(UPLOAD_PREFIX.length);
    if (!/^[a-f0-9]{64}$/.test(sha)) return jsonReply(400, { error: '资源摘要格式无效' }, method);
    const blob = blobs[sha];
    if (!blob) return jsonReply(404, { error: '此资源不在发布清单中' }, method);
    if (!env?.BUCKET) return jsonReply(503, { error: '资源存储暂未就绪' }, method);
    if (method === 'PUT') {
      const rawLength = request.headers.get('content-length');
      if (!rawLength || !/^(0|[1-9]\d*)$/.test(rawLength)) return jsonReply(400, { error: '请提供准确的Content-Length' });
      const length = Number(rawLength);
      if (!Number.isSafeInteger(length) || length > MAX_ASSET_BYTES) return jsonReply(413, { error: '单个资源不能超过25MiB' });
      if (length !== blob.bytes) return jsonReply(400, { error: '资源长度与发布清单不一致' });
    }
    const existing = await env.BUCKET.head(blob.bucketKey);
    if (existing && existing.size === blob.bytes) {
      return jsonReply(200, { stored: true, alreadyPresent: true, sha256: sha, bytes: blob.bytes }, method, {
        'x-asset-sha256': sha, 'x-asset-bytes': String(blob.bytes),
      });
    }
    if (method === 'HEAD') return jsonReply(404, { error: '资源尚未上传' }, method);
    const data = await request.arrayBuffer();
    if (data.byteLength > MAX_ASSET_BYTES) return jsonReply(413, { error: '单个资源不能超过25MiB' });
    if (data.byteLength !== blob.bytes) return jsonReply(400, { error: '实际上传长度不一致' });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    const actual = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
    if (actual !== sha) return jsonReply(400, { error: '资源SHA256校验失败' });
    const stored = await env.BUCKET.put(blob.bucketKey, data, {
      httpMetadata: { contentType: blob.contentType, cacheControl: 'public, max-age=31536000, immutable' },
      customMetadata: { sha256: sha },
    });
    if (!stored) return jsonReply(503, { error: '资源保存失败，请重试' });
    return jsonReply(201, { stored: true, alreadyPresent: false, sha256: sha, bytes: blob.bytes });
  }

  async function serve(request, env) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url).pathname); }
    catch { return jsonReply(400, { error: '资源路径无效' }, request.method); }
    if (pathname.startsWith(UPLOAD_PREFIX)) return upload(request, env, pathname);
    if (!['GET', 'HEAD'].includes(request.method)) return jsonReply(405, { error: '此资源仅支持GET或HEAD' }, request.method, { allow: 'GET, HEAD' });
    const asset = assets[pathname === '/' ? '/index.html' : pathname];
    if (!asset) return jsonReply(404, { error: '未找到资源' }, request.method);
    if (asset.kind === 'r2-slice') return serveSlice(request, env, asset);
    if (asset.kind === 'inline') {
      const headers = resourceHeaders(asset, null, true);
      if (matchesEtag(request.headers.get('if-none-match'), headers.get('etag'))) return new Response(null, { status: 304, headers, encodeBody: 'manual' });
      if (request.method === 'HEAD') return new Response(null, { headers, encodeBody: 'manual' });
      let data = decoded.get(asset.sha256);
      if (!data) {
        const binary = atob(asset.base64);
        data = Uint8Array.from(binary, character => character.charCodeAt(0));
        decoded.set(asset.sha256, data);
      }
      // Workers otherwise automatically compress again based on Content-Encoding.
      return new Response(data, { headers, encodeBody: 'manual' });
    }
    if (asset.kind !== 'r2' || !env?.BUCKET) return jsonReply(503, { error: '资源存储暂未就绪' }, request.method);
    let range = request.method === 'GET' ? byteRange(request.headers.get('range'), asset.bytes) : null;
    if (range === false) return jsonReply(416, { error: '请求的字节范围无效' }, request.method, { 'content-range': `bytes */${asset.bytes}` });
    if (request.method === 'HEAD' || request.headers.has('if-none-match') || (range && request.headers.has('if-range'))) {
      const metadata = await env.BUCKET.head(asset.bucketKey);
      if (!metadata) return jsonReply(404, { error: '资源尚未就绪，请稍后重试' }, request.method);
      if (metadata.size !== asset.bytes) return jsonReply(503, { error: '资源完整性检查未通过' }, request.method);
      const headers = resourceHeaders(asset, metadata);
      headers.set('accept-ranges', 'bytes');
      if (matchesEtag(request.headers.get('if-none-match'), headers.get('etag'))) return new Response(null, { status: 304, headers });
      if (request.method === 'HEAD') return new Response(null, { headers });
      if (range && request.headers.has('if-range') && request.headers.get('if-range') !== headers.get('etag')) range = null;
    }
    const object = await env.BUCKET.get(asset.bucketKey, range ? { range: { offset: range.offset, length: range.length } } : undefined);
    if (!object) return jsonReply(404, { error: '资源尚未就绪，请稍后重试' });
    if (object.size !== asset.bytes || !object.body) {
      if (object.body) await object.body.cancel();
      return jsonReply(503, { error: '资源完整性检查未通过' });
    }
    const headers = resourceHeaders(asset, object);
    headers.set('accept-ranges', 'bytes');
    if (range) {
      headers.set('content-range', `bytes ${range.offset}-${range.end}/${asset.bytes}`);
      headers.set('content-length', String(range.length));
    }
    // Preserve the R2 stream; fonts and images never buffer on their GET path.
    return new Response(object.body, { status: range ? 206 : 200, headers });
  }

  return {
    async fetch(request, env) {
      try { return await serve(request, env); }
      catch { return jsonReply(503, { error: '资源服务暂不可用，请稍后重试' }, request.method); }
    },
  };
}
