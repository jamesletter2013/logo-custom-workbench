import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createAssetGateway } from '../worker/asset-gateway.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const font = Buffer.from('complete-font-bytes');
const sha = hash(font), key = `blobs/${sha}`;
const html = Buffer.from('<h1>定制工作台</h1>'), gzip = gzipSync(html);
const config = {
  uploadEnabled: true,
  assets: {
    '/index.html': { kind: 'inline', contentType: 'text/html; charset=utf-8', sha256: hash(html), bytes: html.length, compressedBytes: gzip.length, base64: gzip.toString('base64'), etag: '"inline"' },
    '/assets/font.woff2': { kind: 'r2', contentType: 'font/woff2', sha256: sha, bytes: font.length, bucketKey: key },
  },
  blobs: { [sha]: { bucketKey: key, bytes: font.length, contentType: 'font/woff2' } },
};

class MockR2 {
  constructor() { this.items = new Map(); this.calls = []; }
  async head(key) { this.calls.push(['head', key]); const item = this.items.get(key); return item ? { size: item.data.length, httpEtag: '"stored"', ...item.metadata } : null; }
  async get(key, options) {
    this.calls.push(['get', key, options]); const item = this.items.get(key); if (!item) return null;
    const range = options?.range;
    const data = range ? item.data.slice(range.offset, range.offset + range.length) : item.data;
    return { size: item.data.length, range: range ? { offset: range.offset, length: data.length } : undefined, httpEtag: '"stored"', arrayBuffer() { throw new Error('GET must not buffer R2'); }, body: new ReadableStream({ start(c) { c.enqueue(data); c.close(); } }) };
  }
  async put(key, value, metadata) { this.calls.push(['put', key]); this.items.set(key, { data: new Uint8Array(value), metadata }); return { size: value.byteLength }; }
}

const request = (path, options = {}) => new Request(`https://studio.example${path}`, options);
function setup(seed = false) {
  const bucket = new MockR2(); if (seed) bucket.items.set(key, { data: font, metadata: {} });
  return { gateway: createAssetGateway(config), bucket, env: { BUCKET: bucket, ASSET_UPLOAD_TOKEN: 'runtime-only-test-token' } };
}
function uploadRequest(body = font, overrides = {}) {
  return request(`/__asset-upload/${sha}`, { method: 'PUT', body, headers: { authorization: 'Bearer runtime-only-test-token', 'content-length': String(font.length), ...overrides } });
}

test('embedded gzip serves exact source, HEAD and conditional requests without a bucket', async () => {
  const { gateway } = setup(); const response = await gateway.fetch(request('/?v=current'), {});
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.deepEqual(gunzipSync(Buffer.from(await response.arrayBuffer())), html);
  const head = await gateway.fetch(request('/index.html', { method: 'HEAD' }), {});
  assert.equal(head.headers.get('content-length'), String(gzip.length)); assert.equal(await head.text(), '');
  assert.equal((await gateway.fetch(request('/', { headers: { 'if-none-match': 'W/"inline"' } }), {})).status, 304);
});

test('precompressed responses explicitly disable Workers automatic re-encoding', async () => {
  const OriginalResponse = globalThis.Response; const settings = [];
  globalThis.Response = class extends OriginalResponse { constructor(body, init) { settings.push(init); super(body, init); } };
  try {
    const { gateway } = setup();
    await gateway.fetch(request('/'), {});
    await gateway.fetch(request('/', { method: 'HEAD' }), {});
    await gateway.fetch(request('/', { headers: { 'if-none-match': '"inline"' } }), {});
    assert.equal(settings.length, 3);
    assert.ok(settings.every(init => init.encodeBody === 'manual'));
  } finally { globalThis.Response = OriginalResponse; }
});

test('unknown asset and page paths return 404 rather than index HTML; public writes are rejected', async () => {
  const { gateway, env } = setup();
  for (const path of ['/orders', '/assets/missing.woff2', '/.openai/hosting.json']) assert.equal((await gateway.fetch(request(path), env)).status, 404);
  assert.equal((await gateway.fetch(request('/', { method: 'POST' }), env)).status, 405);
});

test('R2 GET returns the original stream, MIME/cache/ETag and HEAD uses only metadata', async () => {
  const { gateway, env, bucket } = setup(true);
  const response = await gateway.fetch(request('/assets/font.woff2?v=unchanged'), env);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'font/woff2');
  assert.equal(response.headers.get('etag'), '"stored"'); assert.match(response.headers.get('cache-control'), /revalidate/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), font);
  bucket.calls = []; const head = await gateway.fetch(request('/assets/font.woff2', { method: 'HEAD' }), env);
  assert.equal(head.status, 200); assert.equal(await head.text(), ''); assert.deepEqual(bucket.calls, [['head', key]]);
  assert.equal((await gateway.fetch(request('/assets/font.woff2', { headers: { 'if-none-match': '"stored"' } }), env)).status, 304);
});

test('R2 single byte ranges stream correctly and malformed ranges return 416', async () => {
  const { gateway, env } = setup(true);
  const response = await gateway.fetch(request('/assets/font.woff2', { headers: { range: 'bytes=2-5' } }), env);
  assert.equal(response.status, 206); assert.equal(response.headers.get('content-range'), `bytes 2-5/${font.length}`);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), font.subarray(2, 6));
  const suffix = await gateway.fetch(request('/assets/font.woff2', { headers: { range: 'bytes=-3' } }), env);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), font.subarray(-3));
  for (const range of ['bytes=900-', 'bytes=3-2', 'bytes=0-1,5-6', 'bytes=-0']) assert.equal((await gateway.fetch(request('/assets/font.woff2', { headers: { range } }), env)).status, 416);
  const changed = await gateway.fetch(request('/assets/font.woff2', { headers: { range: 'bytes=2-5', 'if-range': '"old-version"' } }), env);
  assert.equal(changed.status, 200); assert.deepEqual(Buffer.from(await changed.arrayBuffer()), font);
});

test('missing R2 resources, unavailable storage and storage failures return bounded errors', async () => {
  const { gateway, env } = setup();
  assert.equal((await gateway.fetch(request('/assets/font.woff2'), env)).status, 404);
  assert.equal((await gateway.fetch(request('/assets/font.woff2'), {})).status, 503);
  const broken = { BUCKET: { get() { throw new Error('private backend configuration'); } } };
  const response = await gateway.fetch(request('/assets/font.woff2'), broken);
  assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /private backend/);
});

test('upload requires a runtime token and Bearer authorization before exposing its allowlist', async () => {
  const { gateway, env } = setup();
  assert.equal((await gateway.fetch(uploadRequest(), { BUCKET: env.BUCKET })).status, 404);
  assert.equal((await gateway.fetch(uploadRequest(font, { authorization: 'Bearer wrong' }), env)).status, 401);
  const unknown = request(`/__asset-upload/${'a'.repeat(64)}`, { method: 'PUT', body: font, headers: { authorization: 'Bearer runtime-only-test-token', 'content-length': String(font.length) } });
  assert.equal((await gateway.fetch(unknown, env)).status, 404);
});

test('bootstrap defaults closed even when a valid old runtime token and blob remain', async () => {
  const { env, bucket } = setup(true);
  for (const uploadEnabled of [undefined, false, 'true', 1]) {
    const gateway = createAssetGateway({ ...config, uploadEnabled });
    for (const method of ['HEAD', 'PUT']) {
      const req = method === 'PUT' ? uploadRequest() : request(`/__asset-upload/${sha}`, { method, headers: { authorization: 'Bearer runtime-only-test-token' } });
      assert.equal((await gateway.fetch(req, env)).status, 404);
    }
  }
  assert.deepEqual(bucket.calls, []);
});

test('authorized content-addressed PUT verifies bytes/hash then stores exactly once', async () => {
  const { gateway, env, bucket } = setup();
  assert.equal((await gateway.fetch(uploadRequest(), env)).status, 201);
  assert.deepEqual(Buffer.from(bucket.items.get(key).data), font);
  assert.equal(bucket.items.get(key).metadata.customMetadata.sha256, sha);
  const repeated = await gateway.fetch(uploadRequest(), env); assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).alreadyPresent, true); assert.equal(bucket.calls.filter(x => x[0] === 'put').length, 1);
  const head = await gateway.fetch(request(`/__asset-upload/${sha}`, { method: 'HEAD', headers: { authorization: 'Bearer runtime-only-test-token' } }), env);
  assert.equal(head.status, 200); assert.equal(head.headers.get('x-asset-bytes'), String(font.length));
});

test('upload rejects declared/actual length mismatch, wrong hashes and oversized payload claims', async () => {
  const { gateway, env, bucket } = setup();
  assert.equal((await gateway.fetch(uploadRequest(font, { 'content-length': '1' }), env)).status, 400);
  assert.equal((await gateway.fetch(uploadRequest(Buffer.from('short')), env)).status, 400);
  assert.equal((await gateway.fetch(uploadRequest(Buffer.alloc(font.length, 88)), env)).status, 400);
  assert.equal((await gateway.fetch(uploadRequest(font, { 'content-length': String(26 * 1024 * 1024) }), env)).status, 413);
  assert.equal(bucket.calls.filter(x => x[0] === 'put').length, 0);
});

test('a large R2 object remains streamed instead of being materialized by the gateway', async () => {
  const size = 14 * 1024 * 1024; let produced = 0, cancelled = false;
  const large = createAssetGateway({ assets: { '/large.woff': { kind: 'r2', contentType: 'font/woff', sha256: 'b'.repeat(64), bytes: size, bucketKey: 'blobs/large' } } });
  const response = await large.fetch(request('/large.woff'), { BUCKET: { async get() { return {
    size, arrayBuffer() { throw new Error('buffered'); },
    body: new ReadableStream({ pull(controller) { const count = Math.min(65536, size - produced); produced += count; controller.enqueue(new Uint8Array(count)); if (produced === size) controller.close(); }, cancel() { cancelled = true; } }),
  }; } } });
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-length'), String(size));
  const reader = response.body.getReader(); assert.equal((await reader.read()).value.length, 65536);
  await reader.cancel(); assert.ok(cancelled); assert.ok(produced < size);
});

function packedSetup(){
  const first=Buffer.from('first-photo-bytes'),second=Buffer.from('second-distinct-photo'),pack=Buffer.concat([first,second]),digest=hash(pack),bucketKey=`blobs/${digest}`;
  const asset=(bytes,offset)=>({kind:'r2-slice',contentType:'image/webp',sha256:hash(bytes),bytes:bytes.length,bucketKey,offset,packBytes:pack.length});
  const cfg={uploadEnabled:true,assets:{'/one.webp':asset(first,0),'/two.webp':asset(second,first.length)},blobs:{[digest]:{bucketKey,bytes:pack.length,contentType:'application/octet-stream'}}};
  const bucket=new MockR2();bucket.items.set(bucketKey,{data:pack,metadata:{}});
  return{first,second,pack,digest,bucketKey,cfg,bucket,gateway:createAssetGateway(cfg),env:{BUCKET:bucket,ASSET_UPLOAD_TOKEN:'runtime-only-test-token'}};
}

test('packed photos stream their exact slice and retain individual MIME, length and ETags',async()=>{
  const f=packedSetup(),a=await f.gateway.fetch(request('/one.webp'),f.env),b=await f.gateway.fetch(request('/two.webp'),f.env);
  assert.deepEqual(Buffer.from(await a.arrayBuffer()),f.first);assert.deepEqual(Buffer.from(await b.arrayBuffer()),f.second);
  assert.equal(a.headers.get('content-type'),'image/webp');assert.equal(a.headers.get('content-length'),String(f.first.length));
  assert.notEqual(a.headers.get('etag'),b.headers.get('etag'));assert.notEqual(a.headers.get('etag'),'"stored"');
  assert.deepEqual(f.bucket.calls,[['get',f.bucketKey,{range:{offset:0,length:f.first.length}}],['get',f.bucketKey,{range:{offset:f.first.length,length:f.second.length}}]]);
});

test('packed HEAD and conditional requests validate the enclosing pack without returning a sibling photo',async()=>{
  const f=packedSetup(),head=await f.gateway.fetch(request('/one.webp',{method:'HEAD'}),f.env),etag=head.headers.get('etag');
  assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal(head.headers.get('content-length'),String(f.first.length));
  f.bucket.calls=[];assert.equal((await f.gateway.fetch(request('/one.webp',{headers:{'if-none-match':etag}}),f.env)).status,304);
  assert.deepEqual(f.bucket.calls,[['head',f.bucketKey]]);
  const sibling=await f.gateway.fetch(request('/two.webp',{headers:{'if-none-match':etag}}),f.env);
  assert.equal(sibling.status,200);assert.deepEqual(Buffer.from(await sibling.arrayBuffer()),f.second);
});

test('packed range offsets stay inside the requested photo and if-range fallback is the complete photo',async()=>{
  const f=packedSetup(),partial=await f.gateway.fetch(request('/two.webp',{headers:{range:'bytes=2-6'}}),f.env);
  assert.equal(partial.status,206);assert.equal(partial.headers.get('content-range'),`bytes 2-6/${f.second.length}`);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),f.second.subarray(2,7));
  const suffix=await f.gateway.fetch(request('/two.webp',{headers:{range:'bytes=-4'}}),f.env);assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),f.second.subarray(-4));
  const full=await f.gateway.fetch(request('/two.webp',{headers:{range:'bytes=1-2','if-range':'"older"'}}),f.env);assert.equal(full.status,200);assert.deepEqual(Buffer.from(await full.arrayBuffer()),f.second);
  assert.equal((await f.gateway.fetch(request('/two.webp',{headers:{range:'bytes=999-'}}),f.env)).status,416);
});

test('packed resources reject missing, corrupt, oversized or ignored-range pack responses',async()=>{
  const f=packedSetup();assert.equal((await f.gateway.fetch(request('/one.webp'),{})).status,503);
  f.bucket.items.clear();assert.equal((await f.gateway.fetch(request('/one.webp'),f.env)).status,404);
  f.bucket.items.set(f.bucketKey,{data:Buffer.from('short'),metadata:{}});assert.equal((await f.gateway.fetch(request('/one.webp'),f.env)).status,503);
  const broken={BUCKET:{get:async()=>({size:f.pack.length,body:new ReadableStream({start(c){c.close();}})})}};
  assert.equal((await f.gateway.fetch(request('/one.webp'),broken)).status,503);
  const cfg=structuredClone(f.cfg);cfg.assets['/one.webp'].offset=f.pack.length;
  assert.equal((await createAssetGateway(cfg).fetch(request('/one.webp'),f.env)).status,503);
});
