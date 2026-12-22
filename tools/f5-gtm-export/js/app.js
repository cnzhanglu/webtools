/**
 * F5 GTM 配置导出 — UI 交互层
 *
 * 数据流：导入 bigip_gtm.conf -> F5Parser 解析 -> 穿梭框选列 -> 虚拟滚动预览
 *        -> 过滤 -> 导出 CSV（UTF-8 BOM）
 */
var F5App = (function () {
  'use strict';

  var rowsData = null;       // 全部行（对象数组）
  var stats = null;
  var sourceName = '';
  var unrefData = null;      // 未引用对象 { pools, servers, vs }
  var pref = null;
  var availableFields = { wideip: [], pool: [], server: [], vs: [] };
  var previewColumns = [];
  var previewRows = [];
  var displayRows = [];
  var filterState = { query: '' };

  var groups = {};

  var ROW_HEIGHT = 34;
  var measuredRowHeight = 0;
  var VIRTUAL_OVERSCAN = 6;
  var scrollRaf = null;

  function init() {
    pref = F5Fields.loadPref();

    var schemeSelect = document.getElementById('scheme-select');
    F5Fields.getSchemeNames().forEach(function (name) {
      var opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      schemeSelect.appendChild(opt);
    });
    schemeSelect.value = pref.last_scheme || '全量导出';

    F5Fields.GROUPS.forEach(function (g) {
      var titles = {
        wideip: 'wideip 字段', pool: 'pool 字段',
        server: 'server 字段', vs: 'virtual-server 字段'
      };
      groups[g] = new F5Transfer.TransferGroup(
        document.getElementById('transfer-' + g),
        titles[g],
        function (vals) { onGroupChange(g, vals); }
      );
    });

    document.getElementById('file-input').addEventListener('change', onFileSelected);
    document.getElementById('btn-load').addEventListener('click', function () {
      document.getElementById('file-input').click();
    });
    document.getElementById('btn-preview').addEventListener('click', preview);
    document.getElementById('btn-export').addEventListener('click', exportCsv);
    document.getElementById('btn-unref-pool').addEventListener('click', function () { exportUnrefCsv('pools'); });
    document.getElementById('btn-unref-server').addEventListener('click', function () { exportUnrefCsv('servers'); });
    document.getElementById('btn-unref-vs').addEventListener('click', function () { exportUnrefCsv('vs'); });
    document.getElementById('btn-help').addEventListener('click', showHelp);
    document.getElementById('btn-reset').addEventListener('click', resetAllGroups);
    document.getElementById('btn-close-help').addEventListener('click', hideHelp);
    document.getElementById('help-overlay').addEventListener('click', function (e) {
      if (e.target === this) hideHelp();
    });
    schemeSelect.addEventListener('change', function () {
      pref.last_scheme = schemeSelect.value;
      F5Fields.savePref(pref);
      refreshFieldLists();
    });
    document.getElementById('btn-filter-query').addEventListener('click', onFilterQuery);
    document.getElementById('filter-query').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); onFilterQuery(); }
    });
    document.getElementById('btn-clear-filter').addEventListener('click', clearFilter);
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        var table = document.getElementById('preview-table');
        if (document.activeElement && table.contains(document.activeElement)) {
          e.preventDefault();
        }
      }
    });

    refreshFieldLists();
    bindVirtualScroll();
    setStatus('状态：尚未加载 bigip_gtm.conf');
  }

  function setStatus(text) {
    document.getElementById('status-text').textContent = text;
  }

  function onFileSelected(e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        var result = F5Parser.parse(ev.target.result);
        rowsData = result.rows;
        stats = result.stats;
        unrefData = result.unreferenced || null;
        sourceName = file.name;
        previewRows = [];
        displayRows = [];
        measuredRowHeight = 0;
        F5Fields.GROUPS.forEach(function (g) {
          availableFields[g] = F5Parser.COLUMNS.filter(function (c) { return c.indexOf(g + '.') === 0; });
        });
        setStatus('状态：已解析 ' + file.name + ' — ' + stats.row + ' 行 / ' +
          stats.wideipsA + ' A + ' + stats.wideipsAAAA + ' AAAA 域名 / ' + stats.pools + ' 个 pool' +
          '（无池 wideip ' + stats.noPool + '，未关联 server ' + stats.noServer + '）');
        refreshFieldLists();
      } catch (err) {
        alert('解析配置失败：' + err.message);
        rowsData = null;
        unrefData = null;
        setStatus('状态：解析失败');
      }
    };
    reader.onerror = function () { alert('读取文件失败'); };
    reader.readAsText(file, 'UTF-8');
    e.target.value = '';
  }

  function currentSchemeOrders() {
    var scheme = document.getElementById('scheme-select').value;
    var saved = (pref.orders && pref.orders[scheme]) || {};
    var hasAny = F5Fields.GROUPS.some(function (g) { return (saved[g] || []).length; });
    if (!hasAny) {
      var base = F5Fields.BASE_SCHEMES[scheme];
      var out = {};
      F5Fields.GROUPS.forEach(function (g) { out[g] = (base[g] || []).slice(); });
      return out;
    }
    var out2 = {};
    F5Fields.GROUPS.forEach(function (g) { out2[g] = (saved[g] || []).slice(); });
    return out2;
  }

  function refreshFieldLists() {
    var orders = currentSchemeOrders();
    F5Fields.GROUPS.forEach(function (g) {
      var all = F5Fields.mergeFieldPool(g, availableFields[g]);
      var left = all.filter(function (k) { return orders[g].indexOf(k) === -1; });
      groups[g].setValues(left, orders[g]);
    });
  }

  function onGroupChange(groupKey, rightKeys) {
    var scheme = document.getElementById('scheme-select').value;
    if (!pref.orders) pref.orders = {};
    if (!pref.orders[scheme]) pref.orders[scheme] = {};
    pref.orders[scheme][groupKey] = rightKeys.slice();
    F5Fields.savePref(pref);
  }

  function resetAllGroups() {
    var name = document.getElementById('scheme-select').value;
    var base = F5Fields.BASE_SCHEMES[name];
    pref.orders[name] = {};
    F5Fields.GROUPS.forEach(function (g) { pref.orders[name][g] = base[g].slice(); });
    F5Fields.savePref(pref);
    refreshFieldLists();
  }

  function getOrdersFromGroups() {
    var out = {};
    F5Fields.GROUPS.forEach(function (g) { out[g] = groups[g].getSelectedKeys(); });
    return out;
  }

  function buildColumns(orders) {
    var cols = [];
    F5Fields.GROUPS.forEach(function (g) { cols = cols.concat(orders[g]); });
    return cols;
  }

  function onFilterQuery() {
    filterState.query = document.getElementById('filter-query').value.trim();
    applyFilterAndRender();
  }

  function clearFilter() {
    filterState.query = '';
    document.getElementById('filter-query').value = '';
    applyFilterAndRender();
  }

  function filterRows(rows, query, columns) {
    if (!query) return rows;
    var q = query.toLowerCase();
    return rows.filter(function (row) {
      for (var c = 0; c < columns.length; c++) {
        var val = row[columns[c]];
        if (val !== null && val !== undefined && String(val).toLowerCase().indexOf(q) !== -1) return true;
      }
      return false;
    });
  }

  function updateBadge(shown, total) {
    var badge = document.getElementById('preview-badge');
    if (!badge) return;
    badge.textContent = (filterState.query && shown !== total)
      ? '显示 ' + shown + ' / 共 ' + total + ' 行'
      : '共 ' + total + ' 行';
  }

  function buildTableRow(row, columns, rowIndex) {
    var tr = document.createElement('tr');
    if (rowIndex !== undefined && rowIndex !== null) tr.setAttribute('data-row-index', String(rowIndex));
    for (var c = 0; c < columns.length; c++) {
      var td = document.createElement('td');
      var val = row[columns[c]];
      td.textContent = val === null || val === undefined ? '' : String(val);
      td.title = td.textContent;
      tr.appendChild(td);
    }
    return tr;
  }

  function appendSpacerRow(height, colSpan) {
    var tr = document.createElement('tr');
    tr.className = 'virtual-spacer';
    tr.setAttribute('aria-hidden', 'true');
    var td = document.createElement('td');
    td.colSpan = colSpan;
    td.style.height = height + 'px';
    tr.appendChild(td);
    return tr;
  }

  function ensureRowHeight(columns, sampleRow) {
    if (measuredRowHeight > 0) return;
    var tbody = document.getElementById('preview-body');
    var tr = buildTableRow(sampleRow, columns);
    tr.style.visibility = 'hidden';
    tbody.appendChild(tr);
    measuredRowHeight = tr.offsetHeight || ROW_HEIGHT;
    tbody.removeChild(tr);
  }

  function renderVirtualSlice() {
    var scrollEl = document.getElementById('preview-scroll');
    var tbody = document.getElementById('preview-body');
    var columns = previewColumns;
    var rows = displayRows;
    var total = rows.length;
    var rowHeight = measuredRowHeight || ROW_HEIGHT;
    var scrollTop = scrollEl ? scrollEl.scrollTop : 0;
    var viewHeight = scrollEl ? scrollEl.clientHeight : 420;
    var start = Math.max(0, Math.floor(scrollTop / rowHeight) - VIRTUAL_OVERSCAN);
    var visibleCount = Math.ceil(viewHeight / rowHeight) + VIRTUAL_OVERSCAN * 2;
    var end = Math.min(start + visibleCount, total);
    var frag = document.createDocumentFragment();
    var topHeight = start * rowHeight;
    if (topHeight > 0) frag.appendChild(appendSpacerRow(topHeight, columns.length));
    for (var i = start; i < end; i++) frag.appendChild(buildTableRow(rows[i], columns, i));
    var bottomHeight = (total - end) * rowHeight;
    if (bottomHeight > 0) frag.appendChild(appendSpacerRow(bottomHeight, columns.length));
    tbody.innerHTML = '';
    tbody.appendChild(frag);
  }

  function renderPreviewTable() {
    var columns = previewColumns;
    var rows = displayRows;
    var thead = document.getElementById('preview-head');
    var tbody = document.getElementById('preview-body');
    thead.innerHTML = '';
    tbody.innerHTML = '';

    if (!columns.length) {
      tbody.innerHTML = '<tr><td><span class="empty-hint">未选择任何字段</span></td></tr>';
      updateBadge(0, previewRows.length);
      return;
    }
    var trHead = document.createElement('tr');
    for (var i = 0; i < columns.length; i++) {
      var th = document.createElement('th');
      th.textContent = F5Fields.keyToCn(columns[i]);
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);

    if (!rows.length) {
      var emptyTr = document.createElement('tr');
      var emptyTd = document.createElement('td');
      emptyTd.colSpan = columns.length;
      emptyTd.innerHTML = '<span class="empty-hint">无匹配数据，请调整过滤条件后点击查询</span>';
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      updateBadge(0, previewRows.length);
      return;
    }
    ensureRowHeight(columns, rows[0]);
    renderVirtualSlice();
    updateBadge(rows.length, previewRows.length);
  }

  function bindVirtualScroll() {
    var scrollEl = document.getElementById('preview-scroll');
    if (!scrollEl || scrollEl._vsBound) return;
    scrollEl._vsBound = true;
    scrollEl.addEventListener('scroll', function () {
      if (!displayRows.length || scrollRaf) return;
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = null;
        renderVirtualSlice();
      });
    });
  }

  function applyFilterAndRender() {
    if (!previewColumns.length || !previewRows.length) {
      displayRows = [];
      renderPreviewTable();
      return;
    }
    displayRows = filterRows(previewRows, filterState.query, previewColumns);
    var scrollEl = document.getElementById('preview-scroll');
    if (scrollEl) scrollEl.scrollTop = 0;
    renderPreviewTable();
  }

  function preview() {
    if (!rowsData) { alert('请先导入 bigip_gtm.conf 并等待解析完成。'); return; }
    var orders = getOrdersFromGroups();
    var cols = buildColumns(orders);
    if (!cols.length) { alert('未选择任何字段，无法预览。'); return; }
    previewColumns = cols;
    previewRows = rowsData;
    measuredRowHeight = 0;
    filterState.query = document.getElementById('filter-query').value.trim();
    applyFilterAndRender();
  }

  function escapeCsvCell(val) {
    var s = val === null || val === undefined ? '' : String(val);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportCsv() {
    if (!rowsData) { alert('请先导入 bigip_gtm.conf 并等待解析完成。'); return; }
    var orders = getOrdersFromGroups();
    var cols = buildColumns(orders);
    if (!cols.length) { alert('未选择任何字段，无法导出。'); return; }

    var header = cols.map(function (c) { return escapeCsvCell(F5Fields.keyToCn(c)); }).join(',');
    var lines = [header];
    rowsData.forEach(function (row) {
      lines.push(cols.map(function (c) { return escapeCsvCell(row[c]); }).join(','));
    });
    var content = '\uFEFF' + lines.join('\r\n');
    var filename = 'f5_gtm_export_' + new Date().toISOString().slice(0, 10) + '.csv';
    BocUtils.downloadBlob(content, filename, 'text/csv;charset=utf-8');
    alert('已导出 CSV：' + filename + '（' + rowsData.length + ' 行 × ' + cols.length + ' 列）');
  }

  // 未引用对象导出：三类各自固定列，取 F5 原值（解析阶段已去 /Common/）
  var UNREF_COLS = {
    pools: ['type', 'pool-name', 'ttl', 'load-balancing-mode', 'alternate-mode',
            'fallback-mode', 'member-count', 'members', 'pool-State'],
    servers: ['server-name', 'datacenter', 'monitor', 'product', 'vs-count', 'server-State'],
    vs: ['server-name', 'datacenter', 'vs-name', 'vs-ip：port', 'vs-monitor', 'vs-status']
  };
  var UNREF_LABEL = { pools: '未引用地址池', servers: '未引用 server', vs: '未引用 VS' };

  function exportUnrefCsv(kind) {
    if (!unrefData) { alert('请先导入 bigip_gtm.conf 并等待解析完成。'); return; }
    var data = unrefData[kind] || [];
    var cols = UNREF_COLS[kind];
    var header = cols.map(function (c) { return escapeCsvCell(c); }).join(',');
    var lines = [header];
    data.forEach(function (row) {
      lines.push(cols.map(function (c) { return escapeCsvCell(row[c]); }).join(','));
    });
    var content = '\uFEFF' + lines.join('\r\n');
    var filename = 'f5_unref_' + kind + '_' + new Date().toISOString().slice(0, 10) + '.csv';
    BocUtils.downloadBlob(content, filename, 'text/csv;charset=utf-8');
    alert('已导出' + UNREF_LABEL[kind] + '：' + filename + '（' + data.length + ' 条）');
  }

  function showHelp() { document.getElementById('help-overlay').classList.add('visible'); }
  function hideHelp() { document.getElementById('help-overlay').classList.remove('visible'); }

  document.addEventListener('DOMContentLoaded', init);

  return {
    init: init, preview: preview, exportCsv: exportCsv, exportUnrefCsv: exportUnrefCsv,
    parse: function (t) { return F5Parser.parse(t); }
  };
})();
