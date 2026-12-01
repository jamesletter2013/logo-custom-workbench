import assert from 'node:assert/strict';
import test from 'node:test';
import {createCustomerRecordStore} from '../web/customer-records-store.js';

const clone = value => structuredClone(value);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; };
const prefix = 'customer-confirmation:';

// A transactional memory adapter: writes become visible only on complete,
// operations created from request callbacks stay in the same transaction, and
// overlapping transactions are serialized like IndexedDB readwrite scopes.
class MemoryDatabase {
  constructor() {
    this.stores = new Map(['projects', 'settings'].map(name => [name, new Map()]));
    this.queue = []; this.transactions = []; this.fail = null; this.failSynchronously = null;
  }
  transaction(names, mode) {
    const transaction = new MemoryTransaction(this, Array.isArray(names) ? names : [names], mode);
    this.transactions.push(transaction); this.queue.push(transaction);
    if (this.queue.length === 1) queueMicrotask(() => transaction.start());
    return transaction;
  }
  done(transaction) {
    const index = this.queue.indexOf(transaction);
    if (index < 0) return;
    this.queue.splice(index, 1);
    if (index === 0 && this.queue[0]) queueMicrotask(() => this.queue[0].start());
  }
  get(store, key) { return clone(this.stores.get(store).get(key)); }
}

class MemoryTransaction {
  constructor(database, names, mode) {
    this.database = database; this.names = names; this.mode = mode;
    this.pending = []; this.requests = []; this.finished = false; this.started = false; this.error = null;
  }
  objectStore(name) {
    assert.ok(this.names.includes(name), `store ${name} must belong to the transaction`);
    const request = (operation, value) => {
      if (this.finished) throw new Error('TransactionInactiveError');
      const copied = clone(value), error = this.database.failSynchronously?.({store: name, operation, value: copied});
      if (error) throw error;
      const result = {result: undefined, error: null, onsuccess: null, onerror: null};
      this.pending.push({store: name, operation, value: copied, request: result});
      this.requests.push({store: name, operation, value: copied});
      return result;
    };
    return {get: key => request('get', key), getAll: range => request('getAll', range), put: value => request('put', value), add: value => request('add', value), delete: key => request('delete', key)};
  }
  start() {
    if (this.finished || this.started) return;
    this.started = true;
    this.working = new Map(this.names.map(name => [name, new Map([...this.database.stores.get(name)].map(([key, value]) => [key, clone(value)]))]));
    this.pump();
  }
  pump() {
    if (this.finished) return;
    const operation = this.pending.shift();
    if (!operation) {
      this.finished = true;
      if (this.mode === 'readwrite') for (const [name, entries] of this.working) this.database.stores.set(name, entries);
      this.oncomplete?.(); this.database.done(this); return;
    }
    const {store, operation: name, value, request} = operation, entries = this.working.get(store);
    const failure = this.database.fail?.({store, operation: name, value});
    if (failure) { request.error = failure; request.onerror?.({target: request}); this.abort(failure); return; }
    if (name === 'get') request.result = clone(entries.get(value));
    else if (name === 'getAll') request.result = [...entries].filter(([key]) => !value || key >= value.lower && key <= value.upper).map(([, entry]) => clone(entry));
    else if (name === 'delete') { entries.delete(value); request.result = undefined; }
    else {
      if (name === 'add' && entries.has(value.id)) { this.abort(new Error('ConstraintError')); return; }
      entries.set(value.id, clone(value)); request.result = value.id;
    }
    request.onsuccess?.({target: request}); queueMicrotask(() => this.pump());
  }
  abort(error = new Error('AbortError')) {
    if (this.finished) return;
    this.finished = true; this.error = error;
    queueMicrotask(() => { this.onerror?.({target: this}); this.onabort?.({target: this}); this.database.done(this); });
  }
}

function project(revision = 4, extra = {}) {
  return {id: 'project-1', revision, customerName: '测试客户', orderNo: '00123456789012345678', note: '绿色图案',
    orderDetails: '数量：6件\n收货人：测试收货人\n电话：13800000000-1234\n地址：测试地址', productId: 'bowl',
    templateSnapshot: {id: 'bowl', name: '白碗', sku: 'BOWL-01', viewLabel: '正面'},
    objects: [{id: 'logo', logoData: 'data:image/png;base64,YQ==', logoName: '图案.png'}],
    confirmed: {revision, at: '2026-12-01T03:00:00.000Z', source: 'operator-click'}, ...extra};
}
const plt = (overrides = {}) => ({filename: '绿色贝壳.plt', text: 'IN;SP1;PA;\r\nPU0,0;PD800,0,800,400,0,400,0,0;PU;SP0;\r\n', ...overrides});
const archivedRow = (record, file = plt()) => ({...record, hasPlt: true, pltFilename: file.filename});

function row(snapshot) {
  return {id: `${snapshot.id}:${snapshot.revision}`, projectId: snapshot.id, revision: snapshot.revision,
    confirmedAt: snapshot.confirmed.at, customerName: snapshot.customerName, orderNo: snapshot.orderNo, productName: '白碗'};
}

test('one confirmation atomically writes the project, customer metadata, original PLT and last project without changing the database schema', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
  await store.commit(snapshot, record, {plt: plt()});
  assert.deepEqual(database.transactions[0].names, ['projects', 'settings']);
  assert.deepEqual(database.get('projects', snapshot.id), snapshot);
  assert.deepEqual(database.get('settings', prefix + record.id), {id: prefix + record.id, kind: 'customer-confirmation', value: archivedRow(record)});
  assert.deepEqual(database.get('settings', 'lastProject'), {id: 'lastProject', value: snapshot.id});
  assert.deepEqual(await store.getPlt(record.id), plt());
  assert.deepEqual(database.get('settings', 'customer-plt:' + record.id), {id: 'customer-plt:' + record.id, kind: 'customer-plt', recordId: record.id, ...plt()});
  assert.equal(Object.hasOwn(database.get('settings', prefix + record.id).value, 'text'), false);
  assert.deepEqual([...database.stores.keys()], ['projects', 'settings']);
});

test('a write failure rolls back all four writes and rejects instead of reporting a saved confirmation', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), original = project(3), snapshot = project();
  database.stores.get('projects').set(original.id, clone(original));
  database.stores.get('settings').set('lastProject', {id: 'lastProject', value: 'other-project'});
  database.fail = ({store, operation, value}) => store === 'settings' && operation === 'put' && value?.kind === 'customer-confirmation' ? new Error('QuotaExceededError') : null;
  await assert.rejects(store.commit(snapshot, row(snapshot), {plt: plt()}), /QuotaExceededError/);
  assert.deepEqual(database.get('projects', original.id), original);
  assert.equal(database.get('settings', prefix + row(snapshot).id), undefined);
  assert.equal(database.get('settings', 'customer-plt:' + row(snapshot).id), undefined);
  assert.equal(database.get('settings', 'lastProject').value, 'other-project');
  database.fail = null; assert.deepEqual(await store.list(), []);
});

test('synchronous request failure aborts partial writes and preserves its original error', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project();
  database.failSynchronously = ({store}) => store === 'settings' ? new Error('DataCloneError') : null;
  await assert.rejects(store.commit(snapshot, row(snapshot), {plt: plt()}), /DataCloneError/);
  assert.equal(database.get('projects', snapshot.id), undefined);
  assert.equal(database.stores.get('settings').size, 0);
});

test('a stale operation waiting for the database never opens a transaction, and inputs are copied before waiting', async () => {
  const gate = deferred(), database = new MemoryDatabase(), store = createCustomerRecordStore(gate.promise), snapshot = project(), record = row(snapshot);
  let current = true;
  const stale = store.commit(snapshot, record, {isCurrent: () => current, plt: plt()}); current = false; gate.resolve(database);
  await assert.rejects(stale, /订单已切换|内容已变化/); assert.equal(database.transactions.length, 0);
  const otherGate = deferred(), copyStore = createCustomerRecordStore(otherGate.promise), copied = copyStore.commit(snapshot, record, {plt: plt()});
  snapshot.customerName = '后改客户'; record.customerName = '后改客户'; otherGate.resolve(database); await copied;
  assert.equal(database.get('projects', snapshot.id).customerName, '测试客户');
  assert.equal((await copyStore.list())[0].customerName, '测试客户');
});

test('unconfirmed or mismatched metadata is rejected before persistence; database availability errors remain visible', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
  for (const [p, r] of [[{...snapshot, confirmed: null}, record], [{...snapshot, confirmed: {...snapshot.confirmed, revision: 3}}, record],
    [snapshot, {...record, projectId: 'other'}], [snapshot, {...record, revision: 3}], [snapshot, {...record, confirmedAt: 'bad'}]]) {
    await assert.rejects(store.commit(p, r, {plt: plt()}), /未记录|不一致/);
  }
  assert.equal(database.transactions.length, 0);
  const unavailable = createCustomerRecordStore(Promise.reject(new Error('storage unavailable')));
  await assert.rejects(unavailable.list(), /storage unavailable/);
});

test('repeated versions are upserted once while later confirmed revisions retain separate history, and list ignores unrelated settings', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), first = project(), later = project(5, {confirmed: {revision: 5, at: '2026-12-02T03:00:00.000Z'}});
  database.stores.get('settings').set('catalogVersion', {id: 'catalogVersion', value: 'catalog-v1'});
  database.stores.get('settings').set('wrong-key', {id: 'wrong-key', kind: 'customer-confirmation', value: row(first)});
  await store.commit(first, row(first), {plt: plt()}); await store.commit(first, row(first), {plt: plt()}); await store.commit(later, row(later), {plt: plt()});
  const records = await store.list(); assert.deepEqual(records.map(item => item.revision), [5, 4]);
  assert.equal(records[1].orderNo, '00123456789012345678'); records[0].customerName = '外部修改';
  assert.equal((await store.list())[0].customerName, '测试客户');
});

test('legacy backfill is add-only, idempotent and ignores outdated or undated confirmations', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), existing = {...row(snapshot), customerName: '已归档客户'};
  await store.commit(snapshot, existing, {plt: plt()});
  const later = project(5, {confirmed: {revision: 5, at: '2026-12-02T03:00:00.000Z'}}), invalid = project(6, {confirmed: {revision: 5, at: '2026-12-03T03:00:00.000Z'}}), undated = project(7, {confirmed: {revision: 7}});
  assert.equal(await store.backfill([snapshot, later, invalid, undated, null]), 1);
  assert.equal(await store.backfill([snapshot, later]), 0);
  const records = await store.list(); assert.equal(records.length, 2);
  assert.equal(records.find(item => item.revision === 4).customerName, '已归档客户');
  assert.equal(records.find(item => item.revision === 4).hasPlt, true);
  assert.equal(records.find(item => item.revision === 5).hasPlt, false);
  assert.equal(await store.getPlt(later.id + ':5'), null);
  assert.deepEqual(await store.getPlt(snapshot.id + ':4'), plt());
  assert.equal(database.get('projects', snapshot.id).revision, 4, 'backfill must not overwrite a saved draft');
});

test('overlapping backfill and live commit preserve the live record in either transaction order', async () => {
  for (const backfillFirst of [true, false]) {
    const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), live = {...row(snapshot), customerName: '本次确认客户'};
    const operations = backfillFirst ? [store.backfill([snapshot]), store.commit(snapshot, live, {plt: plt()})] : [store.commit(snapshot, live, {plt: plt()}), store.backfill([snapshot])];
    await Promise.all(operations);
    assert.equal((await store.list())[0].customerName, '本次确认客户');
    assert.equal((await store.list())[0].hasPlt, true);
    assert.deepEqual(await store.getPlt(live.id), plt());
    assert.equal(database.stores.get('settings').size, 3);
  }
});

test('new confirmations require an actual PLT with a safe filename and HPGL content before opening a transaction', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
  await assert.rejects(store.commit(snapshot, record), /PLT 文件无效/);
  for (const filename of ['', '.plt', 'logo.txt', '../logo.plt', '/logo.plt', 'C:\\logo.plt', 'logo\n.plt']) {
    await assert.rejects(store.commit(snapshot, record, {plt: plt({filename})}), /PLT 文件无效/);
  }
  for (const text of ['', '   ', 'IN;', 'IN;\r\n', 'PU0,0;', ' IN;SP1;', 'in;SP1;']) {
    await assert.rejects(store.commit(snapshot, record, {plt: plt({text})}), /PLT 文件无效/);
  }
  assert.equal(database.transactions.length, 0);
});

test('saved PLT downloads retain their exact original text and filename independently for every historical revision', async () => {
  const gate = deferred(), database = new MemoryDatabase(), store = createCustomerRecordStore(gate.promise), first = project(), later = project(5, {confirmed: {revision: 5, at: '2026-12-02T03:00:00.000Z'}});
  const firstFile = plt({filename: '客户原名.plt'}), expected = clone(firstFile), secondFile = plt({filename: '新版本.plt', text: 'IN;SP1;PA;PU-4,0;PD12,8,-4,0;PU;SP0;\n'});
  const pending = store.commit(first, row(first), {plt: firstFile});
  firstFile.filename = '外部改名.plt'; firstFile.text = 'IN;SP0;'; gate.resolve(database); await pending;
  await store.commit(later, row(later), {plt: secondFile});
  assert.deepEqual(await store.getPlt(row(first).id), expected);
  assert.deepEqual(await store.getPlt(row(later).id), secondFile);
  const returned = await store.getPlt(row(first).id); returned.text = '外部改动';
  assert.deepEqual(await store.getPlt(row(first).id), expected);
  assert.equal(await store.getPlt('missing:1'), null);
});

test('an artifact write quota error rolls back existing project, metadata, PLT and last-project values together', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot), oldFile = plt({filename: '原文件.plt', text: 'IN;SP1;PA;PU0,0;PD4,4,0,0;PU;SP0;'});
  await store.commit(snapshot, record, {plt: oldFile});
  database.stores.get('settings').set('lastProject', {id: 'lastProject', value: 'other-project'});
  const before = clone([...database.stores].map(([name, values]) => [name, [...values]]));
  database.fail = ({operation, value}) => operation === 'put' && value?.kind === 'customer-plt' ? new Error('PLT QuotaExceededError') : null;
  await assert.rejects(store.commit({...snapshot, customerName: '新客户'}, {...record, customerName: '新客户'}, {plt: plt()}), /QuotaExceededError/);
  assert.deepEqual([...database.stores].map(([name, values]) => [name, [...values]]), before);
  database.fail = null; assert.deepEqual(await store.getPlt(record.id), oldFile);
});

test('metadata listing uses an IndexedDB key range and never returns or embeds large PLT text', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
  Object.defineProperty(globalThis, 'IDBKeyRange', {configurable: true, value: {bound: (lower, upper) => ({lower, upper})}});
  try {
    const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot), file = plt({text: 'IN;' + 'PU0,0;PD1,1;'.repeat(100000)});
    await store.commit(snapshot, {...record, text: file.text, pltText: file.text, plt: file}, {plt: file});
    const listed = await store.list(), request = database.transactions.at(-1).requests.find(item => item.operation === 'getAll');
    assert.deepEqual(request.value, {lower: prefix, upper: prefix + '\uffff'});
    assert.deepEqual(listed, [archivedRow(record, file)]);
    assert.equal(JSON.stringify(listed).includes('PD1,1'), false);
    assert.equal((await store.getPlt(record.id)).text, file.text);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'IDBKeyRange', descriptor); else delete globalThis.IDBKeyRange;
  }
});

test('reading an archived PLT rejects damaged metadata, unsafe paths and non-HPGL content', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot), id = 'customer-plt:' + record.id;
  const valid = {id, kind: 'customer-plt', recordId: record.id, ...plt()};
  for (const override of [{kind: 'other'}, {recordId: 'wrong:1'}, {id: 'wrong'}, {filename: '../logo.plt'}, {filename: 'logo.png'}, {text: ''}, {text: 'not HPGL'}]) {
    database.stores.get('settings').set(id, {...valid, ...override});
    await assert.rejects(store.getPlt(record.id), /不一致|PLT 文件无效/);
  }
  await assert.rejects(store.getPlt(''), /记录无效/);
});

test('removing one confirmation erases its metadata and PLT together while retaining drafts, last project and other revisions', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), first = project(), later = project(5, {confirmed: {revision: 5, at: '2026-12-02T03:00:00.000Z'}});
  await store.commit(first, row(first), {plt: plt()});
  const laterFile = plt({filename: '新版本.plt'});
  await store.commit(later, row(later), {plt: laterFile});
  const draftBefore = database.get('projects', first.id), lastBefore = database.get('settings', 'lastProject');
  await store.remove(row(first).id);
  const tombstone = database.get('settings', prefix + row(first).id);
  assert.deepEqual(Object.keys(tombstone).sort(), ['deletedAt', 'id', 'kind', 'recordId']);
  assert.equal(tombstone.kind, 'customer-confirmation-deleted'); assert.equal(tombstone.recordId, row(first).id);
  assert.equal(Number.isFinite(Date.parse(tombstone.deletedAt)), true);
  assert.equal(database.get('settings', 'customer-plt:' + row(first).id), undefined);
  assert.equal(await store.getPlt(row(first).id), null);
  assert.deepEqual((await store.list()).map(record => record.id), [row(later).id]);
  assert.deepEqual(await store.getPlt(row(later).id), laterFile);
  assert.deepEqual(database.get('projects', first.id), draftBefore);
  assert.deepEqual(database.get('settings', 'lastProject'), lastBefore);
  const deletion = database.transactions.find(transaction => transaction.requests.some(request => request.operation === 'delete'));
  assert.deepEqual(deletion.names, ['settings']);
});

test('deleted records stay deleted after legacy backfill and refresh, while an explicit new commit may restore the same ID', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
  await store.commit(snapshot, record, {plt: plt()}); await store.remove(record.id);
  assert.equal(await store.backfill([snapshot]), 0); assert.deepEqual(await store.list(), []);
  const refreshed = createCustomerRecordStore(Promise.resolve(database));
  assert.equal(await refreshed.backfill([snapshot]), 0); assert.deepEqual(await refreshed.list(), []);
  const newFile = plt({filename: '重新确认.plt'});
  await refreshed.commit(snapshot, record, {plt: newFile});
  assert.deepEqual(await refreshed.list(), [archivedRow(record, newFile)]);
  assert.deepEqual(await refreshed.getPlt(record.id), newFile);
});

test('a tombstone or PLT deletion failure rolls back both removal operations without touching the project', async () => {
  for (const phase of ['marker', 'file']) {
    const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
    await store.commit(snapshot, record, {plt: plt()});
    const before = clone([...database.stores].map(([name, values]) => [name, [...values]]));
    database.fail = ({operation, value}) => (phase === 'marker' && operation === 'put' && value?.kind === 'customer-confirmation-deleted' || phase === 'file' && operation === 'delete') ? new Error('remove failed') : null;
    await assert.rejects(store.remove(record.id), /remove failed/);
    assert.deepEqual([...database.stores].map(([name, values]) => [name, [...values]]), before);
    database.fail = null; await store.remove(record.id); assert.deepEqual(await store.list(), []);
  }
});

test('removing a record with no PLT or a missing record is idempotent and leaves no customer data in its marker', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
  await store.backfill([snapshot]);
  for (const id of [record.id, record.id, 'missing:1', 'missing:1']) await store.remove(id);
  assert.deepEqual(await store.list(), []); assert.equal(await store.getPlt(record.id), null);
  assert.equal(database.stores.get('projects').size, 0);
  assert.equal(database.stores.get('settings').size, 2);
  for (const marker of database.stores.get('settings').values()) {
    assert.equal(marker.kind, 'customer-confirmation-deleted');
    assert.equal(JSON.stringify(marker).includes('测试客户'), false);
    assert.equal(Object.hasOwn(marker, 'value'), false);
  }
});

test('empty or non-string record IDs never create a removal transaction', async () => {
  const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database));
  for (const id of ['', '  ', '\n', null, undefined, 4, {}, []]) await assert.rejects(store.remove(id), /记录无效/);
  assert.equal(database.transactions.length, 0);
});

test('an overlapping backfill never revives a deleted confirmation regardless of transaction order', async () => {
  for (const backfillFirst of [true, false]) {
    const database = new MemoryDatabase(), store = createCustomerRecordStore(Promise.resolve(database)), snapshot = project(), record = row(snapshot);
    const operations = backfillFirst ? [store.backfill([snapshot]), store.remove(record.id)] : [store.remove(record.id), store.backfill([snapshot])];
    await Promise.all(operations);
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.getPlt(record.id), null);
    assert.equal(database.get('settings', prefix + record.id).kind, 'customer-confirmation-deleted');
  }
});
