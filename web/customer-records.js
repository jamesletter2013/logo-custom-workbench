const PAGE_SIZE = 100;
const plain = value => value == null ? '' : String(value);
const dateValue = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const COLUMNS = [
  ['confirmedAt', '确认时间', 'date'],
  ['customerName', '客户名称', 'name'],
  ['orderNo', '订单编号', 'order'],
  ['productName', '产品', 'product'],
  ['sku', '货号', 'sku'],
  ['logoNames', 'LOGO', 'long'],
  ['quantity', '数量', 'quantity'],
  ['note', '备注', 'long'],
  ['receiver', '收货人', 'name'],
  ['phone', '电话', 'phone'],
  ['address', '地址', 'address'],
  ['revision', '确认版本', 'version'],
];
const SEARCH_FIELDS = ['customerName', 'orderNo', 'productName', 'sku', 'viewLabel', 'logoNames', 'note', 'orderDetails', 'receiver', 'phone', 'address', 'quantity', 'pltFilename'];

function readableDate(value) {
  if (!dateValue(value)) return plain(value) || '—';
  return new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

export function createCustomerRecordsView({root, loadRecords, onExport, onDownloadPlt, onDeleteRecord, confirmDelete = () => globalThis.confirm('删除这条客户记录和归档的 PLT 文件？'), onError = () => {}}) {
  if (!root || typeof root.replaceChildren !== 'function' || typeof loadRecords !== 'function') throw new TypeError('客户数据视图缺少容器或读取方法');
  const document = root.ownerDocument || globalThis.document;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  let records = [], query = '', limit = PAGE_SIZE, generation = 0, loading = false, exporting = false, failure = null;
  const pendingDownloads = new Set(), pendingDeletes = new Set(), downloadButtons = new Map(), deleteButtons = new Map();

  const page = make('div', 'customer-records-page');
  const heading = make('div', 'customer-records-heading');
  const title = make('h2', '', '客户数据'); title.id = 'customerRecordsHeading';
  const exportButton = make('button', 'btn btn-primary', '导出 Excel'); exportButton.type = 'button'; exportButton.id = 'exportCustomerRecords';
  heading.append(title, exportButton);

  const summary = make('dl', 'customer-records-summary');
  const metrics = [['确认记录', 'customerRecordCount'], ['订单', 'customerOrderCount'], ['客户', 'customerCount']].map(([label, id]) => {
    const item = make('div'), name = make('dt', '', label), value = make('dd', '', '—'); value.id = id;
    item.append(name, value); summary.append(item); return value;
  });

  const panel = make('div', 'customer-records-panel');
  const toolbar = make('div', 'customer-records-toolbar');
  const searchLabel = make('label', 'customer-records-search');
  searchLabel.htmlFor = 'customerRecordSearch';
  const searchName = make('span', 'sr-only', '搜索客户、订单或产品');
  const search = make('input'); search.id = 'customerRecordSearch'; search.type = 'search'; search.placeholder = '搜索客户 / 订单 / 产品'; search.autocomplete = 'off';
  searchLabel.append(searchName, search);
  const count = make('p', 'customer-records-count'); count.id = 'customerRecordsResultCount'; count.setAttribute('aria-live', 'polite');
  toolbar.append(searchLabel, count);

  const message = make('p', 'customer-records-message'); message.id = 'customerRecordsStatus'; message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
  const retry = make('button', 'btn btn-secondary customer-records-retry', '重试'); retry.type = 'button'; retry.hidden = true;
  const tableWrap = make('div', 'customer-records-table-wrap'); tableWrap.tabIndex = 0; tableWrap.setAttribute('role', 'region'); tableWrap.setAttribute('aria-label', '客户确认记录表');
  const table = make('table', 'customer-records-table'); table.id = 'customerRecordsTable';
  const caption = make('caption', 'sr-only', '客户确认记录');
  const tableHead = make('thead'), headerRow = make('tr');
  const indexHead = make('th', 'customer-records-index', '序号'); indexHead.scope = 'col'; headerRow.append(indexHead);
  for (const [, label, kind] of COLUMNS) { const th = make('th', 'customer-records-' + kind, label); th.scope = 'col'; headerRow.append(th); }
  const pltHead = make('th', 'customer-records-actions', '操作'); pltHead.scope = 'col'; headerRow.append(pltHead);
  tableHead.append(headerRow);
  const tableBody = make('tbody'); tableBody.id = 'customerRecordsRows';
  table.append(caption, tableHead, tableBody); tableWrap.append(table);
  const footer = make('div', 'customer-records-footer');
  const shown = make('p', 'customer-records-count');
  const more = make('button', 'btn btn-secondary', '加载更多'); more.type = 'button'; more.id = 'moreCustomerRecords';
  footer.append(shown, more); panel.append(toolbar, message, retry, tableWrap, footer); page.append(heading, summary, panel); root.replaceChildren(page);

  function filteredRecords() {
    const text = query.trim().toLocaleLowerCase('zh-CN');
    return text ? records.filter(record => SEARCH_FIELDS.some(key => plain(record[key]).toLocaleLowerCase('zh-CN').includes(text))) : records;
  }
  function syncExport(filtered = filteredRecords()) {
    exportButton.disabled = loading || !!failure || exporting || pendingDeletes.size > 0 || !filtered.length || typeof onExport !== 'function';
    exportButton.textContent = exporting ? '正在导出…' : '导出 Excel';
  }
  function syncRowActions(id) {
    const downloading = pendingDownloads.has(id), deleting = pendingDeletes.has(id);
    const download = downloadButtons.get(id), remove = deleteButtons.get(id);
    if (download) {
      download.disabled = downloading || deleting || typeof onDownloadPlt !== 'function';
      download.textContent = downloading ? '正在下载…' : '下载 PLT';
      download.setAttribute('aria-busy', String(downloading));
    }
    if (remove) {
      remove.disabled = downloading || deleting || typeof onDeleteRecord !== 'function';
      remove.textContent = deleting ? '删除中' : '删除';
      remove.setAttribute('aria-busy', String(deleting));
    }
  }
  function render() {
    const filtered = filteredRecords();
    root.setAttribute('aria-busy', String(loading));
    metrics[0].textContent = loading ? '—' : String(records.length);
    metrics[1].textContent = loading ? '—' : String(new Set(records.map(record => plain(record.orderNo).trim() ? 'order:' + plain(record.orderNo).trim() : plain(record.projectId) ? 'project:' + plain(record.projectId) : '').filter(Boolean)).size);
    metrics[2].textContent = loading ? '—' : String(new Set(records.map(record => plain(record.customerName).trim()).filter(Boolean)).size);
    count.textContent = loading ? '' : query.trim() ? `找到 ${filtered.length} 条 · 共 ${records.length} 条` : `共 ${records.length} 条`;
    message.classList.toggle('error', !!failure);
    message.textContent = loading ? '正在读取客户数据…' : failure ? '客户数据加载失败' : !records.length ? '还没有客户数据' : !filtered.length ? '未找到匹配记录' : '';
    message.hidden = !message.textContent;
    retry.hidden = !failure || loading;
    tableWrap.hidden = loading || !!failure || !filtered.length;
    footer.hidden = loading || !!failure || !filtered.length;
    shown.textContent = `已显示 ${Math.min(limit, filtered.length)} / ${filtered.length} 条`;
    more.hidden = limit >= filtered.length;
    tableBody.replaceChildren(); downloadButtons.clear(); deleteButtons.clear();
    if (!loading && !failure) {
      for (const [index, record] of filtered.slice(0, limit).entries()) {
        const row = make('tr'); row.dataset.recordId = plain(record.id);
        row.append(make('td', 'customer-records-index', String(index + 1)));
        for (const [key, , kind] of COLUMNS) {
          const raw = plain(record[key]);
          const text = key === 'confirmedAt' ? readableDate(raw) : key === 'revision' ? raw ? 'V' + raw : '—' : raw || '—';
          const cell = make('td', 'customer-records-' + kind, text); cell.title = raw; row.append(cell);
        }
        const id = plain(record.id), files = make('td', 'customer-records-actions'), actions = make('div', 'customer-records-actions-inner');
        files.append(actions);
        if (record.hasPlt === true) {
          const button = make('button', 'customer-records-plt-button', '下载 PLT'); button.type = 'button'; button.title = plain(record.pltFilename); button.dataset.recordId = id;
          downloadButtons.set(id, button);
          button.onclick = async () => {
            if (pendingDownloads.has(id) || pendingDeletes.has(id) || typeof onDownloadPlt !== 'function') return;
            pendingDownloads.add(id); syncRowActions(id);
            try { await onDownloadPlt(record); }
            catch (error) { onError(error); }
            finally { pendingDownloads.delete(id); syncRowActions(id); }
          };
          actions.append(button);
        } else actions.append(make('span', 'customer-records-no-plt', '未存 PLT'));
        const remove = make('button', 'customer-records-delete-button', '删除'); remove.type = 'button'; remove.dataset.recordId = id;
        remove.setAttribute('aria-label', '删除客户记录 ' + (plain(record.orderNo) || plain(record.customerName) || id) + ' V' + plain(record.revision));
        deleteButtons.set(id, remove);
        remove.onclick = async () => {
          if (pendingDownloads.has(id) || pendingDeletes.has(id) || typeof onDeleteRecord !== 'function') return;
          pendingDeletes.add(id); syncRowActions(id); syncExport();
          try {
            if (!await confirmDelete(record)) return;
            await onDeleteRecord(record);
            await refresh();
          } catch (error) { onError(error); }
          finally { pendingDeletes.delete(id); syncRowActions(id); syncExport(); }
        };
        actions.append(remove); syncRowActions(id);
        row.append(files); tableBody.append(row);
      }
    }
    syncExport(filtered);
  }
  async function refresh() {
    const request = ++generation; loading = true; failure = null; render();
    try {
      const result = await loadRecords();
      if (request !== generation) return;
      if (!Array.isArray(result)) throw new Error('客户数据格式无效，请刷新重试');
      records = [...new Map(result.filter(record => record && typeof record === 'object' && plain(record.id)).map(record => [plain(record.id), record])).values()]
        .sort((a, b) => dateValue(b.confirmedAt) - dateValue(a.confirmedAt) || plain(b.id).localeCompare(plain(a.id)));
      limit = PAGE_SIZE;
    } catch (error) {
      if (request !== generation) return;
      failure = error; records = []; onError(error);
    } finally {
      if (request === generation) { loading = false; render(); }
    }
  }
  search.addEventListener('input', () => { query = search.value; limit = PAGE_SIZE; render(); });
  more.onclick = () => { limit += PAGE_SIZE; render(); };
  retry.onclick = refresh;
  exportButton.onclick = async () => {
    const filtered = filteredRecords();
    if (loading || failure || exporting || pendingDeletes.size > 0 || !filtered.length || typeof onExport !== 'function') return;
    exporting = true; syncExport(filtered);
    try { await onExport(filtered.slice()); }
    catch (error) { onError(error); }
    finally { exporting = false; syncExport(); }
  };
  render();
  return {refresh};
}
