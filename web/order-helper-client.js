const ORIGIN = 'http://127.0.0.1:47831';
let session = null;
let copySupported = false;
let stagedCopySupported = false;
let richCopyRequired = true;
let macScreenshotOcrSupported = false;
let productSearchSupported = false;
let productCacheSupported = false;
let productSubjectSupported = false;
const COPY_CAPABILITIES = ['order-text-and-files', 'logo-plt-filename', 'rich-order-text-and-files'];

function cancelled() {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

function checkCancellation(signal) { if (signal?.aborted) throw cancelled(); }

async function request(path, {body, timeout = 30000, signal, preserveAbort = false} = {}) {
  if (preserveAbort) checkCancellation(signal);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {timedOut = true;controller.abort();}, timeout);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, {once: true});
  try {
    const response = await fetch(ORIGIN + path, {method: body ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      headers: body ? {'Content-Type': 'application/json', 'X-Logo-Studio-Session': session || ''} : {}, body: body ? JSON.stringify(body) : undefined});
    if (preserveAbort) checkCancellation(signal);
    const data = await response.json();
    if (preserveAbort) checkCancellation(signal);
    if (preserveAbort && timedOut) throw new Error('本机产品识别处理超时，请重试');
    if (!response.ok || data?.error) throw new Error(data?.error || '本机助手操作未完成');
    return data;
  } catch (error) {
    if (preserveAbort && signal?.aborted) throw cancelled();
    if (preserveAbort && timedOut) throw new Error('本机产品识别处理超时，请重试');
    if (preserveAbort && error.name === 'AbortError') throw error;
    if (error.name === 'TypeError' || error.name === 'AbortError') throw new Error('请先打开“定制交接助手”，并允许本站连接本机助手后重试');
    throw error;
  } finally {clearTimeout(timer);signal?.removeEventListener('abort', abort);}
}

export async function connectOrderHelper({forCopy = false, forProductSearch = false, forProductCache = false, signal} = {}) {
  const health = await request('/v1/health', {timeout: 3500, signal, preserveAbort: forProductSearch || forProductCache});
  if (health?.name !== 'logo-studio-order-helper' || health.protocol !== 1 || typeof health.session !== 'string' || !health.session) throw new Error('本机助手版本不匹配，请下载最新版本');
  const capabilities = Array.isArray(health.capabilities) ? health.capabilities : [];
  richCopyRequired = health.platform !== 'Windows';
  macScreenshotOcrSupported = health.platform === 'macOS';
  stagedCopySupported = ['macOS', 'Windows'].includes(health.platform) &&
    ['order-text-and-files', 'logo-plt-filename', 'user-staged-paste'].every(capability => capabilities.includes(capability));
  copySupported = richCopyRequired
    ? COPY_CAPABILITIES.every(capability => capabilities.includes(capability))
    : stagedCopySupported;
  productSearchSupported = Array.isArray(health.capabilities) && health.capabilities.includes('product-image-search');
  productCacheSupported = Array.isArray(health.capabilities) && health.capabilities.includes('product-image-cache');
  productSubjectSupported = Array.isArray(health.capabilities) && health.capabilities.includes('product-image-subject');
  if (forCopy && !copySupported) {session = null;throw new Error('请更新定制交接助手至 1.5.3 或更新版本：退出旧助手，下载并打开新版后再复制订单文字和附件。');}
  if ((forProductCache || forProductSearch) && health.platform === 'Windows') throw new Error('Windows 助手当前提供订单复制，请按产品名称或货号搜索。');
  if (forProductCache && !productCacheSupported) throw new Error('大图库与产品图片缓存需要定制交接助手 1.3.0 或更新版本：请退出旧助手，下载并打开新版后重试。');
  if (forProductSearch && !productSearchSupported) throw new Error('产品图片识别需要定制交接助手 1.2.0 或更新版本：请退出旧助手，下载并打开新版后重试。');
  session = health.session;
  return health;
}

export async function recognizeOrderScreenshot(dataUrl, {signal} = {}) {
  const helper = await connectOrderHelper();
  if (helper.platform === 'Windows') throw new Error('Windows 测试版暂不识别订单截图，请粘贴订单原文或直接填写订单信息。');
  return request('/v1/recognize', {body: {image: dataUrl}, timeout: 60000, signal});
}

/** Enhance logo recognition with Vision when this page already connected to macOS. */
export async function recognizeConnectedMacLogo(dataUrl) {
  if (!session || !macScreenshotOcrSupported) return '';
  try {
    const result = await request('/v1/recognize', {body: {image: dataUrl}, timeout: 3500});
    return typeof result?.text === 'string' ? result.text : '';
  } catch {
    return '';
  }
}

/** SKU OCR shares the existing helper endpoint, with product-search cancellation
 * semantics so a closed finder cannot install late text into a new search. */
export async function recognizeProductScreenshot(dataUrl, {signal} = {}) {
  checkCancellation(signal);
  if (!validImage(dataUrl)) throw new Error('SKU 文字识别需要有效的商品图片');
  if (!session || !productSearchSupported) await connectOrderHelper({forProductSearch: true, signal});
  const result = await request('/v1/recognize', {body: {image: dataUrl}, timeout: 60000, signal, preserveAbort: true});
  if (typeof result?.text !== 'string') throw new Error('SKU 文字识别返回格式无效');
  return {text: result.text};
}

export async function copyOrderFiles(packet) {
  if (!session || !copySupported) await connectOrderHelper({forCopy: true});
  const staged = stagedCopySupported;
  const result = await request('/v1/copy', {body: staged ? {...packet, stagePaste: true} : packet});
  const hasText = !!packet.orderText.trim();
  const stagedStatusValid = !staged || (hasText
    ? ['ready', 'unavailable', 'permission-required'].includes(result?.stagedPasteStatus)
    : result?.stagedPasteStatus === 'not-needed');
  const representationValid = stagedStatusValid && (!richCopyRequired || result?.richTextCopied === hasText);
  if (result?.fileCount !== 2 || result.textCopied !== hasText || !representationValid || !Array.isArray(result.files) || result.files.length !== 2 || !result.files.includes(packet.pltFilename) || !result.files.includes('效果确认.png')) throw new Error('订单文字或附件复制不完整，请更新本机助手后重试');
  return result;
}

function validImage(image) {
  return typeof image === 'string' && /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(image);
}

function validId(id) { return typeof id === 'string' && id.trim().length > 0; }

function checkedIds(ids, maximum, label) {
  if (!Array.isArray(ids) || !ids.length || ids.length > maximum || ids.some(id => !validId(id)) || new Set(ids).size !== ids.length)
    throw new Error(`${label}需要 1 到 ${maximum} 个不重复的有效产品图片编号`);
  return new Set(ids);
}

/** Index small batches locally; returned identifiers are safe to cache for the health session. */
export async function indexProductImages(references, {signal} = {}) {
  checkCancellation(signal);
  if (!Array.isArray(references) || references.some(reference => !reference || typeof reference !== 'object' || !validImage(reference.image)))
    throw new Error('产品参考图片需要有效的 PNG、JPEG 或 WebP 图片数据');
  const batch = references.map(({id, image}) => ({id, image}));
  const ids = batch.map(reference => reference.id), requested = checkedIds(ids, 12, '产品参考图');
  if (!session || !productSearchSupported) await connectOrderHelper({forProductSearch: true, signal});
  const result = await request('/v1/products/index', {body: {references: batch}, timeout: 90000, signal, preserveAbort: true});
  if (!result || !Array.isArray(result.indexed) || result.indexed.length !== requested.size ||
      result.indexed.some(id => !requested.has(id)) || new Set(result.indexed).size !== result.indexed.length)
    throw new Error('本机助手返回的产品参考图索引不完整，请重试');
  return {indexed: result.indexed.slice()};
}

/** Query the helper's persistent feature cache before reading photo bytes.
 * The response must partition the complete requested set exactly once.
 */
export async function availableProductImages(referenceIds, {signal} = {}) {
  checkCancellation(signal);
  const requested = checkedIds(referenceIds, 10000, '产品缓存参考图');
  const ids = referenceIds.slice();
  if (!session || !productCacheSupported) await connectOrderHelper({forProductSearch: true, forProductCache: true, signal});
  const result = await request('/v1/products/available', {body: {referenceIds: ids}, timeout: 90000, signal, preserveAbort: true});
  if (!result || !Array.isArray(result.indexed) || !Array.isArray(result.missing)) throw new Error('本机助手返回的产品缓存状态无效，请重试');
  const seen = new Set();
  for (const id of [...result.indexed, ...result.missing]) {
    if (!requested.has(id) || seen.has(id)) throw new Error('本机助手返回的产品缓存状态无效，请重试');
    seen.add(id);
  }
  if (seen.size !== requested.size) throw new Error('本机助手返回的产品缓存状态不完整，请重试');
  return {indexed: result.indexed.slice(), missing: result.missing.slice()};
}

/** Match only against the explicit local catalog identifiers supplied by the caller. */
export async function matchProductImage(image, referenceIds, {signal} = {}) {
  checkCancellation(signal);
  if (!validImage(image)) throw new Error('待识别产品需要有效的 PNG、JPEG 或 WebP 图片数据');
  const requested = checkedIds(referenceIds, 10000, '待匹配参考图');
  const ids = referenceIds.slice();
  const needsCache = ids.length > 2000;
  if (!session || !productSearchSupported || (needsCache && !productCacheSupported)) await connectOrderHelper({forProductSearch: true, forProductCache: needsCache, signal});
  const result = await request('/v1/products/match', {body: {image, referenceIds: ids}, timeout: 90000, signal, preserveAbort: true});
  if (!result || !Array.isArray(result.matches) || !Array.isArray(result.missing)) throw new Error('本机助手返回的产品识别结果无效，请重试');
  const seen = new Set();
  for (const match of result.matches) {
    if (!match || !requested.has(match.id) || seen.has(match.id) || typeof match.distance !== 'number' || !Number.isFinite(match.distance) || match.distance < 0)
      throw new Error('本机助手返回的产品识别结果无效，请重试');
    seen.add(match.id);
  }
  for (const id of result.missing) {
    if (!requested.has(id) || seen.has(id)) throw new Error('本机助手返回的产品识别结果无效，请重试');
    seen.add(id);
  }
  return {matches: result.matches.map(({id, distance}) => ({id, distance})), missing: result.missing.slice()};
}

/** Locate the physical product before matching shape, color and pattern. The
 * normalized region is relative to the supplied image, with top-left origin. */
export async function locateProductSubject(image, {signal} = {}) {
  checkCancellation(signal);
  if (!validImage(image)) throw new Error('商品主体识别需要有效图片');
  if (!session || !productSubjectSupported) await connectOrderHelper({forProductSearch: true, signal});
  if (!productSubjectSupported) throw new Error('商品主体识别需要 1.4.0 助手与 macOS 14 或更新版本');
  const result = await request('/v1/products/subject', {body: {image}, timeout: 60000, signal, preserveAbort: true});
  if (result?.method !== 'vision-foreground-v1' || !Object.hasOwn(result, 'subject')) throw new Error('本机助手返回的商品主体无效');
  const box = result.subject;
  if (box === null) return {subject: null, method: result.method};
  if (!box || ['x','y','width','height'].some(key => typeof box[key] !== 'number' || !Number.isFinite(box[key])) ||
      box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 || box.x + box.width > 1.000001 || box.y + box.height > 1.000001)
    throw new Error('本机助手返回的商品主体范围无效');
  return {subject: {x: box.x, y: box.y, width: box.width, height: box.height}, method: result.method};
}
