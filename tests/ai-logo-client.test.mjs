import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AILogoError, AI_LOGO_TRACE_OPTIONS, fetchAILogoStatus, requestAILogoCleanup, prepareAILogoResult,
} from '../web/ai-logo-client.js';
import {traceRaster} from '../web/trace-core.js';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9s8AAAAASUVORK5CYII=';
const input = {imageDataUrl: png, widthMm: 40, heightMm: 12};
const reply = (value, status = 200) => new Response(JSON.stringify(value), {status, headers: {'content-type': 'application/json'}});
const image = (width, height, draw) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(draw(x, y), (y * width + x) * 4);
  return {width, height, data};
};

test('status treats owner sign-in and missing configuration as capability states and never posts an image', async () => {
  for (const [status, payload, message] of [
    [200, {configured: true, authorized: true, requiresSignIn: false, available: true, model: 'gpt-image-2.6-sunburst'}],
    [401, {configured: true, authorized: false, requiresSignIn: true, available: false, code: 'AI_SIGN_IN_REQUIRED'}, /登录/],
    [403, {configured: true, authorized: false, requiresSignIn: false, available: false, code: 'AI_OWNER_REQUIRED'}, /权限/],
    [503, {configured: false, authorized: true, requiresSignIn: false, available: false, code: 'AI_NOT_CONFIGURED'}, /尚未启用/],
  ]) {
    const calls = [];
    const actual = await fetchAILogoStatus({fetchImpl: async (url, init) => {calls.push({url, init}); return reply({...payload, apiKey: 'never-forward-extra-fields'}, status);}});
    const {message: actualMessage, ...state} = actual;
    assert.deepEqual(state, payload);
    if (message) assert.match(actualMessage, message); else assert.equal(actualMessage, undefined);
    assert.equal(calls.length, 1); assert.equal(calls[0].url, '/api/ai-logo/status?probe=1'); assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.body, undefined); assert.equal(actual.apiKey, undefined);
  }
});

test('free health failures return safe causes and diagnostics and configuration-only reads remain available', async () => {
  for (const [code, message] of [
    ['AI_NETWORK_ERROR', /服务器连接GPT失败/], ['AI_MODEL_ACCESS', /模型不可用/],
    ['AI_QUOTA_EXCEEDED', /额度不足/], ['AI_RATE_LIMITED', /频率受限/],
    ['AI_REDIRECT_REJECTED', /GPT接口返回了意外跳转/],
  ]) {
    const calls = [];
    const status = await fetchAILogoStatus({fetchImpl: async (url, init) => {
      calls.push({url, init});
      return reply({configured: true, authorized: true, requiresSignIn: false, available: false, code, diagnosticId: 'ai_probe-123', error: 'sk-proj-sensitive-value', details: 'private upstream body'}, 503);
    }});
    assert.equal(status.available, false); assert.equal(status.code, code); assert.equal(status.diagnosticId, 'ai_probe-123');
    assert.match(status.message, message); assert.match(status.message, /诊断编号：ai_probe-123/);
    assert.doesNotMatch(status.message, /sensitive|private|sk-proj/);
    assert.equal(calls.length, 1); assert.equal(calls[0].url, '/api/ai-logo/status?probe=1');
    assert.equal(calls[0].init.method, 'GET'); assert.equal(calls[0].init.body, undefined);
  }
  const calls = [];
  await fetchAILogoStatus({probe: false, fetchImpl: async (url, init) => {
    calls.push({url, init}); return reply({configured: true, authorized: true, requiresSignIn: false, available: true});
  }});
  assert.equal(calls.length, 1); assert.equal(calls[0].url, '/api/ai-logo/status'); assert.equal(calls[0].init.method, 'GET');
});

test('one cleanup sends only the selected image and dimensions and returns bounded model metadata', async () => {
  const calls = [];
  const actual = await requestAILogoCleanup({...input, customerName: 'private customer', orderNo: 'private order'}, {fetchImpl: async (url, init) => {
    calls.push({url, init}); return reply({imageDataUrl: png, model: 'gpt-image-2.6-sunburst', requestId: 'request-1', usage: {unknown: true}});
  }});
  assert.equal(calls.length, 1); assert.equal(calls[0].url, '/api/ai-logo/clean'); assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin'); assert.deepEqual(JSON.parse(calls[0].init.body), {...input, appearanceMode:'mono'});
  assert.deepEqual(actual, {imageDataUrl: png, model: 'gpt-image-2.6-sunburst', appearanceMode:'mono', requestId: 'request-1'});
});

test('color mode is explicit, cannot accept a mono response, and unknown modes never reach GPT', async () => {
  const calls=[];
  const fetchImpl=async(url,init)=>{calls.push(JSON.parse(init.body));return reply({imageDataUrl:png,model:'image-model',appearanceMode:'color'});};
  assert.equal((await requestAILogoCleanup({...input,appearanceMode:'color'},{fetchImpl})).appearanceMode,'color');
  assert.deepEqual(calls,[{...input,appearanceMode:'color'}]);
  await assert.rejects(requestAILogoCleanup({...input,appearanceMode:'invented'},{fetchImpl}),e=>e.code==='INVALID_AI_MODE');
  assert.equal(calls.length,1);
  for(const mode of [undefined,'mono','invalid'])await assert.rejects(requestAILogoCleanup({...input,appearanceMode:'color'},{fetchImpl:async()=>reply({imageDataUrl:png,model:'image-model',appearanceMode:mode})}),e=>e.code==='INVALID_AI_MODE_RESPONSE');
});

test('color preparation keeps original returned RGB and white strokes while tracing alpha only', () => {
  const original=image(12,12,(x,y)=>x>=1&&x<11&&y>=1&&y<11&&!(x>=4&&x<8&&y>=4&&y<8)?(x<5?[255,255,255,255]:[12,162,59,255]):[211,93,14,0]);
  const before=original.data.slice(),result=prepareAILogoResult(original,{widthMm:40,heightMm:12,appearanceMode:'color'});
  assert.deepEqual(original.data,before);assert.deepEqual(result.colorImageData.data,before);
  assert.equal(result.imageData.data[(2*12+2)*4+3],255,'a real white stroke is foreground');
  assert.equal(result.imageData.data[(5*12+5)*4+3],0,'true transparent counters stay open');
  assert.equal(result.trace.stats.holes,1);
  for(let i=0;i<result.imageData.data.length;i+=4)assert.deepEqual([...result.imageData.data.slice(i,i+3)],[0,0,0]);
});

test('bad dimensions, unsupported data and a disguised image cannot invoke the paid endpoint', async () => {
  let calls = 0;
  const fetchImpl = async () => {calls++; return reply({});};
  for (const dimensions of [{widthMm: 0}, {widthMm: '40'}, {widthMm: Infinity}, {heightMm: 1001}, {heightMm: NaN}]) {
    await assert.rejects(requestAILogoCleanup({...input, ...dimensions}, {fetchImpl}), error => error.code === 'INVALID_AI_SIZE');
  }
  for (const imageDataUrl of ['https://example.com/image.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,' + Buffer.from('this is not a PNG image').toString('base64'), png + '\n']) {
    await assert.rejects(requestAILogoCleanup({...input, imageDataUrl}, {fetchImpl}), error => error.code === 'INVALID_AI_IMAGE');
  }
  await assert.rejects(requestAILogoCleanup(undefined, {fetchImpl}), error => error.code === 'INVALID_AI_IMAGE');
  assert.equal(calls, 0);
});

test('oversized PNG dimensions are rejected before fetch or browser image decoding', async () => {
  const raw = Buffer.from(png.split(',')[1], 'base64'); raw.writeUInt32BE(16384,16); raw.writeUInt32BE(16384,20);
  const imageDataUrl = 'data:image/png;base64,' + raw.toString('base64'); let calls = 0;
  await assert.rejects(requestAILogoCleanup({...input,imageDataUrl},{fetchImpl:async()=>{calls++;return reply({});}}),error=>error.code==='INVALID_AI_IMAGE');
  assert.equal(calls,0);
});

test('HTTP and network errors are useful, do not expose response details, and never retry', async () => {
  for (const [status, code, message] of [
    [401, 'AI_SIGN_IN_REQUIRED', /登录/], [403, 'AI_OWNER_REQUIRED', /权限/],
    [429, 'AI_BUSY', /另一张/], [429, 'AI_QUOTA_OR_RATE_LIMIT', /额度或请求频率/],
    [503, 'AI_KEY_NOT_CONFIGURED', /尚未启用/], [504, 'AI_TIMEOUT', /超时/], [422, 'AI_IMAGE_REJECTED', /原图已保留/],
  ]) {
    let calls = 0;
    await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => {calls++; return reply({code, error: 'sensitive upstream detail'}, status);}}), error => {
      assert.ok(error instanceof AILogoError); assert.equal(error.code, code); assert.equal(error.status, status);
      assert.match(error.message, message); assert.doesNotMatch(error.message, /sensitive/); return true;
    });
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => {calls++; throw new Error('private network details');}}), error => error.code === 'AI_NETWORK_ERROR' && !error.message.includes('private'));
  assert.equal(calls, 1);
});

test('gateway failures identify their stage and retain only a safe diagnostic label', async () => {
  const diagnosticId = 'ai_evt_ABC-123';
  for (const [status, code, message] of [
    [502, 'AI_NETWORK_ERROR', /服务器连接GPT失败/],
    [502, 'AI_UPSTREAM_UNAVAILABLE', /GPT图片服务返回异常/],
    [502, 'AI_REDIRECT_REJECTED', /GPT接口返回了意外跳转/],
    [502, 'AI_INVALID_OUTPUT', /图片数据无效或超出处理限制/],
    [500, 'AI_RUNTIME_ERROR', /AI整理服务运行异常/],
    [500, 'AI_MULTIPART_ERROR', /服务器准备图片请求/],
    [502, 'AI_OUTPUT_TOO_LARGE', /图片数据超过处理大小限制/],
    [502, 'AI_OUTPUT_FORMAT', /图片数据格式无效/],
    [503, 'AI_AUTH_UNAVAILABLE', /GPT服务凭据验证失败/],
    [503, 'AI_MODEL_ACCESS', /图片模型不可用/],
  ]) {
    let calls = 0;
    await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => {
      calls++;
      return reply({code, diagnosticId, error: 'sk-proj-sensitive-upstream-key', details: {message: 'private response body'}, apiKey: 'private extra field'}, status);
    }}), error => {
      assert.ok(error instanceof AILogoError); assert.equal(error.code, code); assert.equal(error.status, status);
      assert.match(error.message, message); assert.match(error.message, /诊断编号：ai_evt_ABC-123/);
      assert.equal(error.diagnosticId, diagnosticId);
      assert.doesNotMatch(error.message, /sensitive|private|sk-proj|AI整理未完成/);
      assert.equal(error.details, undefined); assert.equal(error.apiKey, undefined);
      return true;
    });
    assert.equal(calls, 1, 'diagnostic handling must not repeat a paid request');
  }
});

test('malicious and credential-shaped diagnostic values are never displayed', async () => {
  for (const diagnosticId of [null, 42, {}, 'bad\nprivate-value', '<script>private-value</script>', '/private/value', 'a'.repeat(65), 'sk-proj-sensitive-upstream-key', 'SK-private-key']) {
    await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => reply({
      code: 'AI_NETWORK_ERROR', diagnosticId, error: 'sk-proj-sensitive-upstream-key', details: 'private response body',
    }, 502)}), error => {
      assert.match(error.message, /服务器连接GPT失败/);
      assert.doesNotMatch(error.message, /诊断编号|sensitive|private|script|sk-proj/i);
      assert.equal(error.diagnosticId, undefined);
      return true;
    });
  }
  const boundary = 'a'.repeat(64);
  await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => reply({code: 'AI_NETWORK_ERROR', diagnosticId: boundary}, 502)}), error => error.diagnosticId === boundary && error.message.endsWith(`（诊断编号：${boundary}）`));
});

test('malformed service results and invalid status responses are rejected without retry', async () => {
  for (const payload of [{}, {imageDataUrl: png}, {imageDataUrl: png, model: ''}, {imageDataUrl: 'data:image/jpeg;base64,/9j/AAAAAAAAAAAA', model: 'image-model'}]) {
    let calls = 0;
    await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => {calls++; return reply(payload);}}), error => error.code === 'INVALID_AI_RESPONSE');
    assert.equal(calls, 1);
  }
  await assert.rejects(fetchAILogoStatus({fetchImpl: async () => reply({configured: 'yes', authorized: true, requiresSignIn: false})}), error => error.code === 'INVALID_AI_RESPONSE');
  await assert.rejects(fetchAILogoStatus({fetchImpl: async () => reply({}, 500)}), error => error.status === 500);
  await assert.rejects(requestAILogoCleanup(input, {fetchImpl: async () => new Response('not json')}), error => error.code === 'INVALID_AI_RESPONSE');
});

test('cancellation and timeout abort their single request and a pre-cancelled job never starts', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  await assert.rejects(requestAILogoCleanup({...input, signal: controller.signal}, {fetchImpl: async () => {calls++; return reply({});}}), error => error.code === 'AI_CANCELLED');
  assert.equal(calls, 0);
  for (const cancel of [false, true]) {
    const signalOwner = new AbortController(); let sentSignal; calls = 0;
    const pending = requestAILogoCleanup({...input, signal: signalOwner.signal}, {timeoutMs: cancel ? 1000 : 5, fetchImpl: async (_, init) => {
      calls++; sentSignal = init.signal; return new Promise(() => {});
    }});
    if (cancel) signalOwner.abort();
    await assert.rejects(pending, error => error.code === (cancel ? 'AI_CANCELLED' : 'AI_TIMEOUT'));
    assert.equal(calls, 1); assert.equal(sentSignal.aborted, true);
  }
});

test('opaque white and transparent black use identical coverage, keep a real counter, and leave source data untouched', () => {
  const draw = (x,y) => x >= 1 && x < 11 && y >= 1 && y < 11 && !(x >= 4 && x < 8 && y >= 4 && y < 8);
  const white = image(12,12,(x,y) => draw(x,y) ? [0,0,0,255] : [255,255,255,255]);
  const transparent = image(12,12,(x,y) => draw(x,y) ? [0,0,0,255] : [210,90,5,0]);
  const original = structuredClone(white);
  const a = prepareAILogoResult(white, {widthMm: 40, heightMm: 40}), b = prepareAILogoResult(transparent, {widthMm: 40, heightMm: 40});
  assert.deepEqual(a.imageData, b.imageData); assert.deepEqual(a.trace, b.trace); assert.equal(a.production.text, b.production.text);
  assert.equal(a.trace.stats.holes, 1); assert.equal(a.production.paths, 2); assert.deepEqual(white, original);
  assert.deepEqual(traceRaster(a.imageData, AI_LOGO_TRACE_OPTIONS), a.trace, 'the returned preview mask must reproduce the same trace');
  assert.equal(a.imageData.data[(5 * 12 + 5) * 4 + 3], 0); assert.equal(a.imageData.data[(2 * 12 + 2) * 4 + 3], 255);
});

test('gray antialiasing on white and equivalent black alpha retain the same production boundary', () => {
  const a = image(8,8,(x,y) => x >= 2 && x < 6 && y >= 2 && y < 6 ? [0,0,0,255] : x === 1 && y >= 2 && y < 6 ? [127,127,127,255] : [255,255,255,255]);
  const b = image(8,8,(x,y) => x >= 2 && x < 6 && y >= 2 && y < 6 ? [0,0,0,255] : x === 1 && y >= 2 && y < 6 ? [0,0,0,128] : [0,0,0,0]);
  const actualA = prepareAILogoResult(a, {widthMm: 40, heightMm: 40}), actualB = prepareAILogoResult(b, {widthMm: 40, heightMm: 40});
  assert.deepEqual(actualA.imageData.data, actualB.imageData.data); assert.equal(actualA.production.text, actualB.production.text);
});

test('empty or malformed model bitmaps cannot become artwork', () => {
  for (const blank of [image(8,8,()=>[255,255,255,255]), image(8,8,()=>[0,0,0,0])]) {
    assert.throws(() => prepareAILogoResult(blank, {widthMm: 40,heightMm: 20}), error => error.code === 'EMPTY_AI_LOGO');
  }
  for (const bitmap of [null, {width: 0, height: 1, data: []}, {width: 2,height: 2,data: [0]}, {width: 1,height: 1,data: [0,0,NaN,255]}]) {
    assert.throws(() => prepareAILogoResult(bitmap, {widthMm: 40,heightMm: 20}), error => error.code === 'INVALID_AI_IMAGE');
  }
});

test('a long narrow surviving stroke cannot be silently deleted to make an AI result exportable', () => {
  // One 1px stroke is 20px long but only 0.004mm wide at this requested size.
  // It is real ink and extends beyond the one-cell safe speck cleanup policy.
  const source = image(100,100,(x,y) => (x >= 1 && x < 60 && y >= 1 && y < 60) || (x === 80 && y >= 10 && y < 30) ? [0,0,0,255] : [0,0,0,0]);
  const original = structuredClone(source);
  assert.throws(() => prepareAILogoResult(source, {widthMm: .32, heightMm: .236}), error => error.code === 'DETAIL_TOO_SMALL' && /原图已保留/.test(error.message));
  const editing=prepareAILogoResult(source,{widthMm:.32,heightMm:.236,checkProduction:false});
  assert.equal(editing.trace.stats.foregroundComponents,2);assert.equal(editing.production,undefined,'CDR editing retains fine ink independently of the PLT grid');
  assert.deepEqual(source, original);
});
