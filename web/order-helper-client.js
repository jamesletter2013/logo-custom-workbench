const ORIGIN = 'http://127.0.0.1:47831';
let session = null;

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

export async function connectOrderHelper() {
  const health = await request('/v1/health', {timeout: 3500});
  if (health.name !== 'logo-studio-order-helper' || health.protocol !== 1 || !health.session) throw new Error('本机助手版本不匹配，请下载最新版本');
  session = health.session;
  return health;
}

export async function recognizeOrderScreenshot(dataUrl, {signal} = {}) {
  await connectOrderHelper();
  return request('/v1/recognize', {body: {image: dataUrl}, timeout: 60000, signal});
}

export async function copyOrderFiles(packet) {
  if (!session) await connectOrderHelper();
  return request('/v1/copy', {body: packet});
}
