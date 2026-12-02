import {traceRaster, toHPGL} from './trace-core.js';
import {composeArtwork} from './artwork-core.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const VALID_STATUS_CODES = new Set([200, 401, 403, 503]);

export const AI_LOGO_TRACE_OPTIONS = Object.freeze({
  threshold: 128, invert: false, speckle: 0, subpixel: true, maxSize: 2400, simplify: .08,
});

export class AILogoError extends Error {
  constructor(message, code = 'AI_ERROR', status = 0) {
    super(message);
    this.name = 'AILogoError';
    this.code = code;
    this.status = status;
  }
}

function checkedSize(widthMm, heightMm) {
  if (![widthMm, heightMm].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1000)) {
    throw new AILogoError('图案宽高必须是大于0且不超过1000的毫米数。', 'INVALID_AI_SIZE');
  }
  return {widthMm, heightMm};
}

function checkedImageUrl(value, pngOnly = false) {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) {
    throw new AILogoError('AI图案图片无效或超过8MiB，请选择较小的PNG、JPG或WebP图片。', 'INVALID_AI_IMAGE');
  }
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || (pngOnly && match[1] !== 'png') || match[2].length % 4 !== 0) {
    throw new AILogoError('AI图案图片格式无效，请使用PNG、JPG或WebP。', 'INVALID_AI_IMAGE');
  }
  const bytes = match[2].length / 4 * 3 - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
  if (bytes < 12 || bytes > MAX_IMAGE_BYTES) {
    throw new AILogoError('AI图案图片无效或超过8MiB，请选择较小的图片。', 'INVALID_AI_IMAGE');
  }
  let prefix;
  try { prefix = atob(match[2].slice(0, 64)); }
  catch { throw new AILogoError('AI图案图片编码无效，请重新选择图片。', 'INVALID_AI_IMAGE'); }
  const byte = index => prefix.charCodeAt(index);
  let valid = false;
  if (match[1] === 'png') {
    const dimension = index => byte(index) * 16777216 + byte(index + 1) * 65536 + byte(index + 2) * 256 + byte(index + 3);
    const width = dimension(16), height = dimension(20);
    valid = bytes >= 33 && [137,80,78,71,13,10,26,10].every((n, i) => byte(i) === n) &&
      prefix.slice(12, 16) === 'IHDR' && width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= MAX_IMAGE_PIXELS;
  } else if (match[1] === 'jpeg') valid = byte(0) === 255 && byte(1) === 216 && byte(2) === 255;
  else valid = prefix.slice(0,4) === 'RIFF' && prefix.slice(8,12) === 'WEBP';
  if (!valid) throw new AILogoError('AI图案图片内容与文件格式不一致，请重新选择图片。', 'INVALID_AI_IMAGE');
  return value;
}

function serverError(status, payload) {
  const code = typeof payload?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(payload.code) ? payload.code : 'AI_REQUEST_FAILED';
  let message = 'AI整理未完成，请稍后重试。';
  if (status === 401) message = '请先登录工作台，再使用AI整理。';
  else if (status === 403) message = '当前账号没有使用AI整理的权限，请使用工作台所有者账号登录。';
  else if (status === 413) message = '图案超过8MiB，请先缩小图片后再整理。';
  else if (status === 400 || status === 415) message = '图案图片或毫米尺寸无效，请重新选择图片并检查尺寸。';
  else if (code === 'AI_NETWORK_ERROR') message = '工作台服务器连接GPT失败，原图已保留。';
  else if (code === 'AI_UPSTREAM_UNAVAILABLE') message = 'GPT图片服务返回异常，原图已保留，请稍后手动重试。';
  else if (code === 'AI_REDIRECT_REJECTED') message = 'GPT接口返回了意外跳转，已停止此次整理，原图已保留。';
  else if (code === 'AI_INVALID_OUTPUT') message = 'GPT返回的图片数据无效或超出处理限制，原图已保留。';
  else if (code === 'AI_RUNTIME_ERROR') message = 'AI整理服务运行异常，原图已保留。';
  else if (code === 'AI_MULTIPART_ERROR') message = '服务器准备图片请求时发生异常，原图已保留。';
  else if (code === 'AI_OUTPUT_TOO_LARGE') message = 'GPT返回的图片数据超过处理大小限制，原图已保留。';
  else if (code === 'AI_OUTPUT_FORMAT') message = 'GPT返回的图片数据格式无效，原图已保留。';
  else if (code === 'AI_AUTH_UNAVAILABLE') message = 'GPT服务凭据验证失败，请检查服务配置，原图已保留。';
  else if (code === 'AI_MODEL_ACCESS') message = '当前图片模型不可用，请检查模型名称及项目访问权限，原图已保留。';
  else if (/TIMEOUT/.test(code) || status === 504) message = 'AI整理等待超时，请稍后重新点击；本次不会自动重复请求。';
  else if (code === 'AI_CANCELLED' || status === 408) message = '已取消AI整理，原图已保留。';
  else if (code === 'AI_QUOTA_OR_RATE_LIMIT') message = 'AI图片服务额度或请求频率受限，请检查API额度并稍后再试。';
  else if (/QUOTA|CREDIT/.test(code)) message = 'AI图片服务的额度不足，请补充API额度后再试。';
  else if (code === 'AI_RATE_LIMITED') message = 'GPT服务请求频率受限，请稍后再试。';
  else if (status === 429) message = code === 'AI_BUSY' ? 'AI正在整理另一张图，请等待完成后再试。' : 'AI图片服务请求较多，请稍后再试。';
  else if (status === 503 && /CONFIG|DISABLED/.test(code)) message = 'AI图片服务尚未启用，请先完成服务配置。';
  else if (status === 503) message = 'AI图片服务暂时无法连接，请稍后再试。';
  else if (status === 422) message = 'AI未能处理这张图案，原图已保留，请换用清晰的LOGO原图。';
  // Only the bounded diagnostic label is copied from an error response. Never
  // echo upstream messages, details or accidentally supplied credential text.
  const diagnosticId = typeof payload?.diagnosticId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(payload.diagnosticId) && !/^sk-/i.test(payload.diagnosticId) ? payload.diagnosticId : '';
  if (diagnosticId) message += `（诊断编号：${diagnosticId}）`;
  const error = new AILogoError(message, code, status);
  if (diagnosticId) error.diagnosticId = diagnosticId;
  return error;
}

async function jsonRequest(url, init, {fetchImpl = globalThis.fetch, signal, timeoutMs} = {}) {
  if (typeof fetchImpl !== 'function') throw new AILogoError('当前浏览器不支持AI图片请求，请更新浏览器。', 'AI_FETCH_UNAVAILABLE');
  if (signal?.aborted) throw new AILogoError('已取消AI整理。', 'AI_CANCELLED');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new AILogoError('AI请求等待时间无效。', 'INVALID_AI_TIMEOUT');
  const controller = new AbortController();
  let timedOut = false, timer, abortListener;
  const cancelled = new Promise((_, reject) => {
    abortListener = () => {
      controller.abort();
      reject(new AILogoError('已取消AI整理。', 'AI_CANCELLED'));
    };
    signal?.addEventListener('abort', abortListener, {once: true});
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new AILogoError('AI整理等待超时，请稍后重新点击；本次不会自动重复请求。', 'AI_TIMEOUT'));
    }, timeoutMs);
  });
  try {
    const operation = (async () => {
      const response = await fetchImpl(url, {...init, signal: controller.signal});
      let payload;
      try { payload = await response.json(); }
      catch { throw new AILogoError('AI图片服务返回了无效结果，请稍后再试。', 'INVALID_AI_RESPONSE', response.status); }
      return {response, payload};
    })();
    return await Promise.race([operation, cancelled]);
  } catch (error) {
    if (error instanceof AILogoError) throw error;
    if (timedOut) throw new AILogoError('AI整理等待超时，请稍后重新点击。', 'AI_TIMEOUT');
    if (signal?.aborted || error?.name === 'AbortError') throw new AILogoError('已取消AI整理。', 'AI_CANCELLED');
    throw new AILogoError('无法连接AI图片服务，请检查网络后再试。', 'AI_NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortListener);
  }
}

/** Probe the service without generating an image; configuration-only reads are optional. */
export async function fetchAILogoStatus({fetchImpl = globalThis.fetch, signal, timeoutMs = 20000, probe = true} = {}) {
  const url = probe ? '/api/ai-logo/status?probe=1' : '/api/ai-logo/status';
  const {response, payload} = await jsonRequest(url, {method: 'GET', credentials: 'same-origin', cache: 'no-store'}, {fetchImpl, signal, timeoutMs});
  if (!VALID_STATUS_CODES.has(response.status)) throw serverError(response.status, payload);
  if (!payload || !['configured', 'authorized', 'requiresSignIn'].every(key => typeof payload[key] === 'boolean')) {
    throw new AILogoError('AI图片服务状态无效，请稍后再试。', 'INVALID_AI_RESPONSE', response.status);
  }
  const available = typeof payload.available === 'boolean' ? payload.available : payload.configured && payload.authorized && !payload.requiresSignIn;
  const failure = available ? null : serverError(response.status, payload);
  return {
    configured: payload.configured, authorized: payload.authorized, requiresSignIn: payload.requiresSignIn,
    available,
    ...(typeof payload.model === 'string' && payload.model.length <= 128 ? {model: payload.model} : {}),
    ...(typeof payload.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(payload.code) ? {code: payload.code} : {}),
    ...(failure ? {message: failure.message} : {}),
    ...(failure?.diagnosticId ? {diagnosticId: failure.diagnosticId} : {}),
  };
}

/** One explicit click makes one request. No automatic paid retry is performed. */
export async function requestAILogoCleanup({imageDataUrl, widthMm, heightMm, appearanceMode = 'mono', signal} = {}, {fetchImpl = globalThis.fetch, timeoutMs = 180000} = {}) {
  checkedImageUrl(imageDataUrl);
  checkedSize(widthMm, heightMm);
  if (!['mono', 'color'].includes(appearanceMode)) throw new AILogoError('请选择单色标或彩色标。', 'INVALID_AI_MODE');
  const {response, payload} = await jsonRequest('/api/ai-logo/clean', {
    method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'},
    body: JSON.stringify({imageDataUrl, widthMm, heightMm, appearanceMode}),
  }, {fetchImpl, signal, timeoutMs});
  if (!response.ok) throw serverError(response.status, payload);
  if (!payload || typeof payload.model !== 'string' || !payload.model.trim() || payload.model.length > 128) {
    throw new AILogoError('AI图片服务返回了不完整结果，请稍后再试。', 'INVALID_AI_RESPONSE', response.status);
  }
  try { checkedImageUrl(payload.imageDataUrl, true); }
  catch { throw new AILogoError('AI图片服务未返回有效PNG图案，请稍后重试。', 'INVALID_AI_RESPONSE', response.status); }
  if ((payload.appearanceMode ?? 'mono') !== appearanceMode) throw new AILogoError('AI返回的单色或彩色模式不匹配，原图已保留。', 'INVALID_AI_MODE_RESPONSE');
  return {
    imageDataUrl: payload.imageDataUrl, model: payload.model, appearanceMode,
    ...(typeof payload.requestId === 'string' && payload.requestId.length <= 256 ? {requestId: payload.requestId} : {}),
  };
}

/**
 * Mono uses black coverage against white; color retains returned RGB and uses
 * alpha alone for its separate shape mask, including real white strokes.
 * The editable SVG workflow checks closed geometry without the PLT grid.
 * Manufacturing callers can retain the default production precision check.
 */
export function prepareAILogoResult(source, {widthMm, heightMm, appearanceMode = 'mono', checkProduction = true} = {}) {
  checkedSize(widthMm, heightMm);
  if (!['mono', 'color'].includes(appearanceMode)) throw new AILogoError('请选择单色标或彩色标。', 'INVALID_AI_MODE');
  const width = source?.width, height = source?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > MAX_IMAGE_PIXELS || !source?.data || source.data.length !== width * height * 4) {
    throw new AILogoError('AI返回的图片为空或尺寸无效，请重新整理。', 'INVALID_AI_IMAGE');
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const red = source.data[i], green = source.data[i + 1], blue = source.data[i + 2], alpha = source.data[i + 3];
    if (![red, green, blue, alpha].every(value => Number.isFinite(value) && value >= 0 && value <= 255)) {
      throw new AILogoError('AI返回的图片像素无效，请重新整理。', 'INVALID_AI_IMAGE');
    }
    const luminance = red * .299 + green * .587 + blue * .114;
    data[i + 3] = appearanceMode === 'color' ? alpha : Math.round(alpha * (255 - luminance) / 255);
  }
  const imageData = {width, height, data};
  let trace;
  try { trace = traceRaster(imageData, AI_LOGO_TRACE_OPTIONS); }
  catch (error) {
    if (error?.code === 'EMPTY_FOREGROUND') throw new AILogoError('AI整理结果没有可用的黑色笔画，原图已保留，请重新整理。', 'EMPTY_AI_LOGO');
    throw error;
  }
  let production;
  try {
    if(checkProduction){
      const combined = composeArtwork([{trace, placement: {widthMm, heightMm, x: 0, y: 0, rotation: 0}}]);
      production = toHPGL(combined, {widthMm: combined.bounds.width, heightMm: combined.bounds.height, smallDetail: 'auto'});
    }
  }
  catch (error) {
    if (error?.code === 'DETAIL_TOO_SMALL') {
      throw new AILogoError(`AI整理结果仍有过细笔画，原图已保留。${error.message}`, 'DETAIL_TOO_SMALL');
    }
    throw error;
  }
  return {imageData, trace, production, ...(appearanceMode === 'color' ? {colorImageData: {width, height, data: new Uint8ClampedArray(source.data)}} : {})};
}
