const ORIGIN = 'http://127.0.0.1:47831';
let session = null;
let copySupported = false;
const COPY_CAPABILITIES = ['order-text-and-files', 'logo-plt-filename'];

async function request(path, {body, timeout = 30000, signal} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', abort, {once: true});
  try {
    const response = await fetch(ORIGIN + path, {method: body ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      headers: body ? {'Content-Type': 'application/json', 'X-Logo-Studio-Session': session || ''} : {}, body: body ? JSON.stringify(body) : undefined});
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || '本机助手操作未完成');
    return data;
  } catch (error) {
    if (error.name === 'TypeError' || error.name === 'AbortError') throw new Error('请先打开“定制交接助手”，并允许本站连接本机助手后重试');
    throw error;
  } finally {clearTimeout(timer);signal?.removeEventListener('abort', abort);}
}

export async function connectOrderHelper({forCopy = false} = {}) {
  const health = await request('/v1/health', {timeout: 3500});
  if (health.name !== 'logo-studio-order-helper' || health.protocol !== 1 || !health.session) throw new Error('本机助手版本不匹配，请下载最新版本');
  copySupported = Array.isArray(health.capabilities) && COPY_CAPABILITIES.every(capability => health.capabilities.includes(capability));
  if (forCopy && !copySupported) {session = null;throw new Error('请更新定制交接助手至 1.1.0 或更新版本：退出旧助手，下载并打开新版后再复制订单文字和附件。');}
  session = health.session;
  return health;
}

export async function recognizeOrderScreenshot(dataUrl, {signal} = {}) {
  await connectOrderHelper();
  return request('/v1/recognize', {body: {image: dataUrl}, timeout: 60000, signal});
}

export async function copyOrderFiles(packet) {
  if (!session || !copySupported) await connectOrderHelper({forCopy: true});
  const result = await request('/v1/copy', {body: packet});
  if (result.fileCount !== 2 || result.textCopied !== !!packet.orderText.trim() || !Array.isArray(result.files) || result.files.length !== 2 || !result.files.includes(packet.pltFilename) || !result.files.some(name => /\.png$/i.test(name))) throw new Error('订单文字或附件复制不完整，请更新本机助手后重试');
  return result;
}
