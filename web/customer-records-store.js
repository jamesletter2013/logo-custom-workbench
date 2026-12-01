import {buildCustomerRecord} from './customer-records-core.js?v=7277bf77f773';

const prefix = 'customer-confirmation:';
const kind = 'customer-confirmation';
const deletedKind = 'customer-confirmation-deleted';
const pltPrefix = 'customer-plt:';
const pltKind = 'customer-plt';
const clone = value => structuredClone(value);
const key = record => prefix + record.id;
const entry = record => ({id: key(record), kind, value: clone(record)});
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const failure = (transaction, event) => transaction.error || event?.target?.error || new Error('客户数据保存未完成，请重试。');

function validatePair(project, record) {
  if (!project || typeof project.id !== 'string' || !project.id || !Number.isSafeInteger(project.revision) || project.revision < 1 ||
      project.confirmed?.revision !== project.revision || !validTime(project.confirmed.at)) {
    throw new Error('当前版本尚未记录客户确认，不能汇总。');
  }
  if (!record || record.id !== `${project.id}:${project.revision}` || record.projectId !== project.id ||
      record.revision !== project.revision || !validTime(record.confirmedAt) ||
      Date.parse(record.confirmedAt) !== Date.parse(project.confirmed.at)) {
    throw new Error('客户数据与确认版本不一致，未保存。');
  }
}

function validatePlt(plt) {
  if (!plt || typeof plt.filename !== 'string' || plt.filename.length > 255 ||
      !/^.+\.plt$/i.test(plt.filename) || !plt.filename.slice(0, -4).trim() ||
      /[\\/:*?"<>|\x00-\x1f\x7f]/.test(plt.filename) ||
      typeof plt.text !== 'string' || !plt.text.startsWith('IN;') || plt.text.trim().length <= 3) {
    throw new Error('确认版 PLT 文件无效，请重新生成后确认。');
  }
  return {filename: plt.filename, text: plt.text};
}

function transactionResult(transaction, result) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => { try { resolve(result()); } catch (error) { reject(error); } };
    transaction.onerror = event => reject(failure(transaction, event));
    transaction.onabort = event => reject(failure(transaction, event));
  });
}

/** Reuse the existing settings store so old open workbench tabs do not block a schema upgrade. */
export function createCustomerRecordStore(databasePromise) {
  async function list() {
    const database = await databasePromise;
    const transaction = database.transaction('settings', 'readonly');
    let records = [];
    const result = transactionResult(transaction, () => records);
    const range = globalThis.IDBKeyRange?.bound(prefix, prefix + '\uffff');
    const request = transaction.objectStore('settings').getAll(range);
    request.onsuccess = () => {
      records = request.result.filter(item => item?.kind === kind && item.value && typeof item.value.id === 'string' &&
        item.id === key(item.value)).map(item => clone(item.value)).sort((a, b) =>
          (Date.parse(b.confirmedAt) || 0) - (Date.parse(a.confirmedAt) || 0) || String(a.id).localeCompare(String(b.id)));
    };
    return result;
  }

  async function commit(projectSnapshot, record, {isCurrent = () => true, plt} = {}) {
    const snapshot = clone(projectSnapshot), file = validatePlt(plt);
    const metadata = clone(record);
    if (metadata && typeof metadata === 'object') { delete metadata.text; delete metadata.pltText; delete metadata.plt; }
    const row = {...metadata, hasPlt: true, pltFilename: file.filename};
    validatePair(snapshot, row);
    const database = await databasePromise;
    if (!isCurrent()) throw new Error('订单已切换或内容已变化，请重新记录客户确认。');
    const transaction = database.transaction(['projects', 'settings'], 'readwrite');
    const result = transactionResult(transaction, () => clone(row));
    try {
      transaction.objectStore('projects').put(snapshot);
      const settings = transaction.objectStore('settings');
      settings.put(entry(row));
      settings.put({id: pltPrefix + row.id, kind: pltKind, recordId: row.id, filename: file.filename, text: file.text});
      settings.put({id: 'lastProject', value: snapshot.id});
    } catch (error) {
      transaction.abort();
      // Let the transaction handlers reject the returned promise as well, but
      // retain a synchronous DataCloneError/InvalidStateError for the caller.
      await result.catch(() => {});
      throw error;
    }
    return result;
  }

  async function getPlt(recordId) {
    if (typeof recordId !== 'string' || !recordId) throw new Error('客户确认记录无效。');
    const database = await databasePromise;
    const transaction = database.transaction('settings', 'readonly');
    let saved;
    const result = transactionResult(transaction, () => saved);
    const request = transaction.objectStore('settings').get(pltPrefix + recordId);
    request.onsuccess = () => { saved = request.result; };
    const file = await result;
    if (file === undefined) return null;
    if (file?.id !== pltPrefix + recordId || file.kind !== pltKind || file.recordId !== recordId) {
      throw new Error('确认版 PLT 文件与记录不一致，请检查本机数据。');
    }
    return clone(validatePlt(file));
  }

  async function remove(recordId) {
    if (typeof recordId !== 'string' || !recordId.trim()) throw new Error('客户确认记录无效。');
    const database = await databasePromise;
    const transaction = database.transaction('settings', 'readwrite');
    const result = transactionResult(transaction, () => undefined);
    try {
      const settings = transaction.objectStore('settings');
      // Keep only a non-customer marker so the unchanged draft cannot be
      // imported as a historical confirmation again on the next refresh.
      settings.put({id: prefix + recordId, kind: deletedKind, recordId, deletedAt: new Date().toISOString()});
      settings.delete(pltPrefix + recordId);
    } catch (error) {
      transaction.abort();
      await result.catch(() => {});
      throw error;
    }
    return result;
  }

  async function backfill(projects) {
    const candidates = new Map();
    for (const project of Array.isArray(projects) ? projects : []) {
      if (project?.confirmed?.revision !== project?.revision || !validTime(project?.confirmed?.at)) continue;
      try {
        const record = {...buildCustomerRecord(project, project.templateSnapshot || {}), hasPlt: false, pltFilename: ''};
        validatePair(project, record);
        candidates.set(record.id, record);
      } catch {
        // A legacy/incomplete draft must not prevent other valid confirmations
        // from being listed or be promoted into a fabricated customer record.
      }
    }
    if (!candidates.size) return 0;
    const database = await databasePromise;
    const transaction = database.transaction('settings', 'readwrite');
    let inserted = 0;
    const result = transactionResult(transaction, () => inserted);
    const settings = transaction.objectStore('settings');
    try {
      for (const record of candidates.values()) {
        const request = settings.get(key(record));
        request.onsuccess = () => {
          if (request.result !== undefined) return;
          settings.add(entry(record)).onsuccess = () => { inserted++; };
        };
      }
    } catch (error) {
      transaction.abort();
      await result.catch(() => {});
      throw error;
    }
    return result;
  }

  return {list, commit, getPlt, remove, backfill};
}
