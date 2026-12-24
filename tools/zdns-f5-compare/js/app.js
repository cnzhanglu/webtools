/**
 * ZDNS / F5 GTM 对比 — 页面交互
 *
 * 职责：
 *   - 选择两份配置文件或导出表、编辑默认规则 JSON
 *   - 调用 ZdnsF5Process.run 执行对比，渲染汇总卡与分类 Tab 预览
 *   - 按 CSV 分类导出当前表或打包导出全部 20 张表（UTF-8 BOM CSV）
 *
 * 数据流：
 *   FileReader → 文本 → ZdnsF5Process.run → tables → DOM 预览 / BocCsv.encode → BocXlsx.buildZip → 下载
 */
var ZdnsF5App = (function () {
  'use strict';

  var MAX_PREVIEW = 500;

  // 实质差异类 Tab（用于默认定位与空态提示）
  var REAL_DIFF_TABS = ['配置不相同', '仅ZDNS存在', '仅F5存在', '池成员集合差异'];
  // 该表仍保留在导出中，但不在页面重复展示（三层卡片已覆盖结论）。
  var UI_HIDDEN_TABS = { '三层下钻结论树': true };
  var HIDDEN_COLS = { '组内序号': true, 'ZDNS行号': true, 'F5行号': true, '行号': true, '序号': true };
  var TAB_LABELS = {
    '三层下钻结论树': '三层对比结论',
    'L1_域名调用pool一致性': 'L1 域名引用地址池对比',
    'L2_地址池IP集合一致性': 'L2 地址池成员IP对比',
    'L3_IP参数一致性': 'L3 成员IP参数对比',
    'L3_权重差异提示': 'L3 成员权重不同',
    '配置不相同': '配置不同的成员',
    '仅ZDNS存在': '仅ZDNS有的成员',
    '仅F5存在': '仅F5有的成员',
    '相同池对照': '相同地址池对照',
    '池成员集合差异': '地址池成员IP不同',
    '池名映射明细': '地址池名称对应关系',
    'server_vs联合校验': 'F5服务与VS状态核对',
    '无池域名': '未引用地址池的域名',
    'F5_ratio0占位统计': 'F5不参与负载的成员',
    'F5空成员池提示': 'F5空成员池提示',
    '池成员数量对照': '地址池成员数量对照',
    'F5占位IP无ZDNS归属': 'F5有但ZDNS无的占位IP',
    'F5_TTL空值提示': 'F5未配置TTL的成员',
    '映射规则': '字段对应与归一化规则',
    '相同明细': '配置相同的成员'
  };
  function visibleCols(headers) {
    var out = [];
    for (var i = 0; i < headers.length; i++) if (!HIDDEN_COLS[headers[i]]) out.push(i);
    return out;
  }
  function projectMatrix(matrix) {
    var cols = visibleCols(matrix[0] || []);
    return [cols.map(function (c) { return matrix[0][c]; })].concat(matrix.slice(1).map(function (row) {
      return cols.map(function (c) { return row[c] === null || row[c] === undefined ? '' : row[c]; });
    }));
  }

  // 长文本列最小宽度，避免多列表格把单元格挤成竖排
  var COL_MIN_WIDTH = {
    '域名': 175, '成员名称': 175, '成员IP': 175, 'ZDNS池名': 340, 'F5池名': 340,
    '命名关系': 245, '差异字段': 160, '成员明细（记录名称/IP/端口）': 280,
    'F5 destination': 175, 'F5 vs-ip：port': 175,
    '被屏蔽IP明细（数据中心:IP）': 420, '有效数与ZDNS是否相同': 180, '说明': 320,
    'L1_池名映射类型': 245, '差异说明': 140, '覆盖数据中心': 260,
    'ZDNS池成员(成员名称/IP/端口)': 420, 'F5池成员(成员名称/IP/端口)': 420,
    '仅ZDNS存在(成员名称/IP/端口)': 260, '仅F5存在(成员名称/IP/端口)': 260,
    '池级参数差异': 300, '权重提示': 260
  };
  var NOWRAP_COLS = {
    '组内序号': true, 'ZDNS行号': true, 'F5行号': true, '类型': true,
    'ZDNS引用池数': true, 'F5引用池数': true, 'L1_引用池数(Z/F)': true,
    'ZDNS有效成员数': true, 'F5有效成员数': true,
    '池名字面是否相同': true, '池调用是否一致': true, '域名属性是否一致': true,
    'IP集合是否一致': true, '池级参数是否一致': true, 'IP参数是否一致': true,
    '首次不一致层级': true, '最终结论': true,
    'L1_调用pool是否一致': true, 'L1_域名属性是否一致': true,
    'L2_池IP集合是否一致': true, 'L2_池级参数是否一致': true, 'L3_IP参数是否一致': true
  };

  // 三层主视图表（Tab 栏最前，带分组标记）
  var LAYER_TABS = ['三层下钻结论树', 'L1_域名调用pool一致性', 'L2_地址池IP集合一致性',
    'L3_IP参数一致性', 'L3_权重差异提示'];

  function styleCell(node, header) {
    var key = String(header || '');
    if (NOWRAP_COLS[key]) node.className = (node.className ? node.className + ' ' : '') + 'col-nowrap';
    var w = COL_MIN_WIDTH[key];
    if (!w) {
      for (var k in COL_MIN_WIDTH) {
        if (Object.prototype.hasOwnProperty.call(COL_MIN_WIDTH, k) &&
            (key.indexOf(k + ' (') === 0 || key.indexOf(k + '(') === 0)) {
          w = COL_MIN_WIDTH[k];
          break;
        }
      }
    }
    if (w && node.style) { node.style.minWidth = w + 'px'; node.style.width = w + 'px'; }
  }

  // 表名、打包文件名、是否属于「差异表」（三层主视图在前，原 15 张明细在后）
  var TABLE_META = [
    ['三层下钻结论树', '00_three_layer_tree.csv', true],
    ['L1_域名调用pool一致性', '01_l1_domain_pool.csv', true],
    ['L2_地址池IP集合一致性', '02_l2_pool_ip.csv', true],
    ['L3_IP参数一致性', '03_l3_ip_params.csv', true],
    ['L3_权重差异提示', '04_l3_weight_diff.csv', true],
    ['汇总', '05_summary.csv', false],
    ['配置不相同', '06_attribute_diff.csv', true],
    ['仅ZDNS存在', '07_only_zdns.csv', true],
    ['仅F5存在', '08_only_f5.csv', true],
    ['相同池对照', '09_pool_equivalent.csv', false],
    ['池成员集合差异', '10_pool_member_diff.csv', true],
    ['池名映射明细', '11_pool_name_mapping.csv', false],
    ['server_vs联合校验', '12_server_vs_state.csv', false],
    ['无池域名', '13_no_pool_domain.csv', false],
    ['F5_ratio0占位统计', '14_f5_ratio0_stats.csv', false],
    ['F5空成员池提示', '14b_f5_empty_pools.csv', false],
    ['池成员数量对照', '15_pool_member_counts.csv', false],
    ['F5占位IP无ZDNS归属', '16_f5_orphan_placeholder.csv', false],
    ['F5_TTL空值提示', '17_f5_blank_ttl.csv', false],
    ['映射规则', '18_mapping_rules.csv', false],
    ['相同明细', '19_consistent_detail.csv', false]
  ];

  var state = {
    zdnsText: '', f5Text: '',
    zdnsName: '', f5Name: '',
    mode: 'csv',
    formats: { zdns: 'csv', f5: 'csv' },
    currentRules: null,
    result: null,
    activeTab: 'L1_域名调用pool一致性',
    query: '',
    diffOnly: false
  };

  function $(id) { return document.getElementById(id); }
  function activeFields() { return ZdnsF5Rules.getCompareFields(state.currentRules || ZdnsF5Rules.createGenericRules()); }

  function setStatus(text) { $('status-text').textContent = text; }
  function setRulesError(text) { $('rules-error').textContent = text || ''; }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function actionBtn(text, onClick) {
    var b = el('button', 'dash-link', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  /** 跳到指定明细 Tab，并可预设过滤模式 */
  function gotoTable(tabName, diffOnly) {
    state.activeTab = tabName;
    if (diffOnly !== undefined) {
      state.diffOnly = !!diffOnly;
      $('filter-mode').value = diffOnly ? 'diff' : 'all';
    }
    renderTabs();
    applyFilterAndRender();
  }

  /** 统计 server+vs 联合校验中「不一致」的行数 */
  function countSvBad(rows) {
    var n = 0;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][14] || '') === '不一致' || String(rows[i][17] || '') === '不一致') n++;
    }
    return n;
  }

  /** 统计无池域名中状态不一致的行数 */
  function countNoPoolBad(rows) {
    var n = 0;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][7] || '') !== '一致') n++;
    }
    return n;
  }

  /** 提取当前数据的各类差异数量 */
  function collectCounts(s, tables) {
    var named = Math.max(0, (tables['池名映射明细'] ? tables['池名映射明细'].length : 1) - 1);
    var svBad = countSvBad(tables['server_vs联合校验'] || [[]]);
    var noPoolBad = countNoPoolBad(tables['无池域名'] || [[]]);
    var real = s.diff + s.onlyZ + s.onlyF + s.poolUnmatched + svBad + noPoolBad;
    return {
      real: real, svBad: svBad, noPoolBad: noPoolBad, named: named,
      ratioZero: s.ratioZero, ttlBlank: s.ttlBlank
    };
  }

  function init() {
    $('btn-pick-zdns').addEventListener('click', function () { $('file-zdns').click(); });
    $('btn-pick-f5').addEventListener('click', function () { $('file-f5').click(); });
    $('file-zdns').addEventListener('change', function (e) { onFilePicked(e, 'zdns'); });
    $('file-f5').addEventListener('change', function (e) { onFilePicked(e, 'f5'); });
    $('mode-csv').addEventListener('click', function () { setMode('csv'); });
    $('mode-config').addEventListener('click', function () { setMode('config'); });
    $('btn-run').addEventListener('click', runCompare);
    $('btn-export-all').addEventListener('click', exportAllCsv);
    $('btn-export-current').addEventListener('click', exportCurrentCsv);
    $('filter-query').addEventListener('input', onFilterChange);
    $('filter-mode').addEventListener('change', onFilterChange);
    $('btn-clear-filter').addEventListener('click', clearFilter);
    $('btn-test6-import').addEventListener('click', function () { $('file-test6-map').click(); });
    $('file-test6-map').addEventListener('change', onPoolNameMapImport);
    renderRuleGuide();
    renderRulesText(ZdnsF5Rules.createGenericRules());
  }

  function renderRuleGuide() {
    var root = $('rule-guide-body');
    root.innerHTML = '';
    (ZdnsF5Rules.RULE_GUIDE_SECTIONS || []).forEach(function (sec) {
      var box = el('div', 'rg-group');
      box.appendChild(el('div', 'rg-title', sec.title));
      if (sec.intro) box.appendChild(el('p', 'rg-intro', sec.intro));
      if (sec.rows && sec.rows.length) {
        var table = document.createElement('table');
        table.className = 'rule-guide-table';
        for (var i = 0; i < sec.rows.length; i++) {
          var tr = document.createElement('tr');
          tr.appendChild(el('td', 'rg-key', sec.rows[i][0]));
          tr.appendChild(el('td', '', sec.rows[i][1]));
          table.appendChild(tr);
        }
        box.appendChild(table);
      }
      if (sec.json) {
        var pre = document.createElement('pre');
        pre.className = 'rg-json';
        pre.textContent = sec.json;
        box.appendChild(pre);
      }
      root.appendChild(box);
    });
    root.appendChild(el('p', 'rules-tip', '推荐流程：① 先用默认规则跑一次；② 按差异判断要不要补数据中心映射或池名映射；③ 只改需要改的键；④ 点「开始对比」生效。完整说明见 rules/RULES-GUIDE.md。'));
  }

  function setMode(mode) {
    state.mode = mode;
    state.formats = mode === 'config' ? { zdns: 'json', f5: 'conf' } : { zdns: 'csv', f5: 'csv' };
    state.zdnsText = ''; state.f5Text = ''; state.zdnsName = ''; state.f5Name = '';
    $('file-zdns').value = ''; $('file-f5').value = '';
    $('meta-zdns').textContent = '未选择'; $('meta-f5').textContent = '未选择';
    $('mode-csv').className = 'mode-btn' + (mode === 'csv' ? ' active' : '');
    $('mode-config').className = 'mode-btn' + (mode === 'config' ? ' active' : '');
    $('mode-tip').textContent = mode === 'config' ? 'ZDNS JSON + F5 BIG-IP conf，直接读取配置文件。' : 'ZDNS CSV + F5 CSV，兼容原有导出表。';
    $('zdns-slot-title').textContent = mode === 'config' ? 'ZDNS GSLB JSON 配置' : 'ZDNS GSLB 导出 CSV';
    $('f5-slot-title').textContent = mode === 'config' ? 'F5 BIG-IP GTM conf 配置' : 'F5 BIG-IP GTM 导出 CSV';
    $('btn-pick-zdns').textContent = mode === 'config' ? '选择 ZDNS JSON' : '选择 ZDNS CSV';
    $('btn-pick-f5').textContent = mode === 'config' ? '选择 F5 conf' : '选择 F5 CSV';
    $('file-zdns').accept = mode === 'config' ? '.json,application/json' : '.csv,text/csv';
    $('file-f5').accept = mode === 'config' ? '.conf,.cfg,.txt,text/plain' : '.csv,text/csv';
    setStatus('状态：已切换到' + (mode === 'config' ? '配置文件对比，请导入 ZDNS JSON 与 F5 conf' : '导出表对比，请导入两份 CSV'));
  }

  function renderRulesText(rules) {
    state.currentRules = JSON.parse(JSON.stringify(rules));
    $('opt-ratio0').checked = rules.options.excludeRatioZero;
    $('opt-blank-ttl').checked = rules.options.ignoreF5BlankTtl;
    $('opt-aaaa-suffix').checked = rules.poolNameRules.enableAaaaSuffix;
    $('aaaa-suffix-text').value = rules.poolNameRules.aaaaSuffix;
    $('opt-test6-map').checked = rules.poolNameRules.enableTest6Map;
    var poolMapCount = Object.keys(rules.poolNameRules.test6Map || {}).length;
    $('test6-map-status').textContent = poolMapCount ? '已加载 ' + poolMapCount + ' 条映射' : '未加载映射';
    var pack = JSON.parse(JSON.stringify(rules));
    pack.schemaVersion = 2;
    if (!pack.compareFields || !pack.compareFields.length) pack.compareFields = ZdnsF5Rules.COMPARE_FIELDS.map(function (f) { return f[0]; });
    $('rules-json-text').value = JSON.stringify(pack, null, 2);
    setRulesError('');
  }

  function buildRulesFromForm() {
    var base;
    try {
      base = JSON.parse($('rules-json-text').value || '{}');
    } catch (err) {
      throw new Error('规则 JSON 格式错误：' + err.message);
    }
    if (!base || typeof base !== 'object' || Array.isArray(base)) {
      throw new Error('规则 JSON 必须是对象');
    }
    base.options = base.options || {};
    base.options.excludeRatioZero = $('opt-ratio0').checked;
    base.options.ignoreF5BlankTtl = $('opt-blank-ttl').checked;
    base.poolNameRules = base.poolNameRules || {};
    base.poolNameRules.enableAaaaSuffix = $('opt-aaaa-suffix').checked;
    base.poolNameRules.aaaaSuffix = $('aaaa-suffix-text').value || '_AAAA';
    base.poolNameRules.enableTest6Map = $('opt-test6-map').checked;
    base.schemaVersion = 2;
    return ZdnsF5Rules.normalizeRules(base);
  }

  function onFilePicked(e, side) {
    var picked = (e.target.files || [])[0];
    if (!picked) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      var text = String(ev.target.result || '');
      try {
        if (side === 'zdns') {
          var zp = state.formats.zdns === 'json' ? ZdnsF5Adapters.zdnsJson(text) : BocCsv.parse(text);
          state.zdnsText = text; state.zdnsName = picked.name;
          $('meta-zdns').textContent = picked.name + '（' + zp.rows.length + ' 行）';
        } else {
          var fp = state.formats.f5 === 'conf' ? ZdnsF5Adapters.f5Conf(text) : BocCsv.parse(text);
          state.f5Text = text; state.f5Name = picked.name;
          $('meta-f5').textContent = picked.name + '（' + fp.rows.length + ' 行）';
        }
        setStatus('状态：已加载 ' + (state.zdnsName ? 'ZDNS ✓ ' : 'ZDNS - ') + (state.f5Name ? 'F5 ✓' : 'F5 -'));
      } catch (err) {
        setStatus('状态：文件解析失败：' + err.message);
      }
    };
    reader.onerror = function () { setStatus('状态：读取文件失败，请重试'); };
    reader.readAsText(picked, 'UTF-8');
    e.target.value = '';
  }

  function onRulesImport(e) {
    var picked = (e.target.files || [])[0];
    if (!picked) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        var data = JSON.parse(String(ev.target.result || ''));
        var rules = ZdnsF5Rules.normalizeRules(data);
        renderRulesText(rules);
        setStatus('状态：已导入规则包「' + (rules.profileName || rules.profileId || '未命名') + '」；数据中心映射 ' + Object.keys(rules.dcMap).length + ' 条');
      } catch (err) {
        setRulesError('规则导入失败：' + err.message);
      }
    };
    reader.readAsText(picked, 'UTF-8');
    e.target.value = '';
  }

  function onPoolNameMapImport(e) {
    var picked = (e.target.files || [])[0];
    if (!picked) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        var text = String(ev.target.result || '');
        var map = /\.json$/i.test(picked.name) ? JSON.parse(text) : ZdnsF5Rules.parsePoolNameMapText(text);
        if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.keys(map).length) {
          throw new Error('未解析到有效映射，请使用「旧名→新名」TXT 或 JSON 对象');
        }
        var rules = buildRulesFromForm();
        rules.poolNameRules.test6Map = map;
        rules.poolNameRules.enableTest6Map = true;
        renderRulesText(rules);
        setStatus('状态：已导入地址池名称映射 ' + Object.keys(map).length + ' 条，执行对比后生效');
      } catch (err) {
        setRulesError('地址池名称映射导入失败：' + err.message);
      }
    };
    reader.readAsText(picked, 'UTF-8');
    e.target.value = '';
  }

  function onProfileSelect() {
    var value = $('rule-profile-select').value;
    if (value === 'generic') renderRulesText(ZdnsF5Rules.createGenericRules());
    else if (value === 'project') renderRulesText(ZdnsF5Rules.createProjectRules());
    else {
      try {
        var saved = localStorage.getItem('zdns-f5-rule-pack-v2');
        if (!saved) { setRulesError('本机尚未保存项目规则包，请先编辑规则并点击“保存到本机”。'); return; }
        renderRulesText(ZdnsF5Rules.normalizeRules(JSON.parse(saved)));
      } catch (err) { setRulesError('读取本机规则包失败：' + err.message); return; }
    }
    setRulesError('');
    setStatus('状态：已切换规则包模板，执行对比后生效');
  }

  function applyAdvancedRules() {
    try {
      var data = JSON.parse($('rules-json-text').value || '{}');
      var rules = ZdnsF5Rules.normalizeRules(data);
      if (!rules.profileName) rules.profileName = '未命名项目规则包';
      renderRulesText(rules);
      setStatus('状态：已应用高级规则包「' + rules.profileName + '」');
    } catch (err) { setRulesError('高级 JSON 应用失败：' + err.message); }
  }

  function saveRulesLocal() {
    try {
      var rules = buildRulesFromForm();
      localStorage.setItem('zdns-f5-rule-pack-v2', JSON.stringify(rules));
      setRulesError('');
      setStatus('状态：规则包「' + rules.profileName + '」已保存到本机浏览器');
    } catch (err) { setRulesError('保存到本机失败：' + err.message); }
  }

  function exportRules() {
    var rules;
    try { rules = buildRulesFromForm(); }
    catch (err) { setRulesError('规则解析失败：' + err.message); return; }
    var bytes = new TextEncoder().encode(JSON.stringify(rules, null, 2) + '\n');
    var safeName = String(rules.profileName || 'zdns_f5_rules').replace(/[\\/:*?"<>|]/g, '_');
    BocUtils.downloadBlob(bytes, safeName + '.json', 'application/json');
  }

  function runCompare() {
    if (!state.zdnsText || !state.f5Text) {
      alert('请先选择 ZDNS 与 F5 两个文件。');
      return;
    }
    var rules;
    try { rules = buildRulesFromForm(); }
    catch (err) { setRulesError('规则解析失败：' + err.message); return; }
    try {
      state.result = ZdnsF5Process.run(state.zdnsText, state.f5Text, rules, null, {
        zdns: state.zdnsName, f5: state.f5Name
      }, state.formats);
    } catch (err) {
      setStatus('对比失败：' + err.message);
      return;
    }
    var s = state.result.stats;
    var ls = s.layers;
    var cnt = collectCounts(s, state.result.tables);
    // 明细默认定位到首次不一致所在层，并自动过滤异常行。
    if (state.activeTab === '汇总' || state.activeTab === '三层下钻结论树' ||
        !state.result.tables[state.activeTab]) {
      state.activeTab = 'L1_域名调用pool一致性';
      if (ls.firstL1 > 0) {
        state.activeTab = 'L1_域名调用pool一致性';
        state.diffOnly = true;
        $('filter-mode').value = 'diff';
      } else if (ls.firstL2 > 0) {
        state.activeTab = 'L2_地址池IP集合一致性';
        state.diffOnly = true;
        $('filter-mode').value = 'diff';
      } else if (ls.firstL3 > 0) {
        state.activeTab = 'L3_IP参数一致性';
        state.diffOnly = true;
        $('filter-mode').value = 'diff';
      } else {
        state.diffOnly = false;
        $('filter-mode').value = 'all';
      }
    }
    renderLayers(ls);
    renderTabs();
    applyFilterAndRender();
    setStatus('状态：对比完成，L1 ' + ls.l1Ok + '/' + ls.l1Total + ' · L2 ' + ls.l2Ok + '/' + ls.l2Total +
      ' · L3 ' + ls.l3Ok + '/' + ls.l3Total + ' 一致 | 实质差异 ' + cnt.real +
      ' | 成员权重不相同 ' + ls.weightDiff + ' | F5 ratio=0 占位 ' + s.ratioZero);
  }

  /** 三层下钻主看板 */
  function renderLayers(ls) {
    $('layer-badge').textContent = '最终一致 ' + ls.treeOk + ' / ' + ls.treeTotal;

    var root = $('layer-grid');
    root.innerHTML = '';
    var cards = [
      ['L1', '域名层 · 调用 pool 是否一致', ls.l1Ok, ls.l1Total,
        '按「域名+类型」整域核对引用的 pool 全集（不拆数据中心），并列显示 ZDNS/F5 池名与引用池数；池名按配置规则归一化后必须相同，仅放行 AAAA 后缀与地址池名称映射。',
        'L1_域名调用pool一致性'],
      ['L2', '地址池层 · 引用 IP 是否一致', ls.l2Ok, ls.l2Total,
        '并列显示 ZDNS/F5 各池引用的成员明细，核对有效 IP 集合（成员名称+IP+端口），并逐项对照池级算法、健康探测有效性、启用状态。',
        'L2_地址池IP集合一致性'],
      ['L3', 'IP 层 · 参数是否一致', ls.l3Ok, ls.l3Total,
        '逐 IP 比对算法、健康探测模板、状态（server+vs 联合）及成员权重；ZDNS member.ratio 对应 F5 pool-member-ratio。',
        'L3_IP参数一致性']
    ];
    for (var i = 0; i < cards.length; i++) {
      (function (c) {
        var bad = c[3] - c[2];
        var card = el('button', 'layer-card' + (bad > 0 ? ' has-bad' : ''));
        card.type = 'button';
        var head = el('div', 'layer-card-head');
        head.appendChild(el('span', 'layer-tag', c[0]));
        head.appendChild(el('span', 'layer-verdict', bad > 0 ? '不一致 ' + bad : '一致'));
        card.appendChild(head);
        card.appendChild(el('div', 'layer-name', c[1]));
        var cnt = el('div', 'layer-count', c[2] + ' / ' + c[3]);
        cnt.appendChild(el('small', '', bad > 0 ? ' 不一致' : ' 一致'));
        card.appendChild(cnt);
        card.appendChild(el('div', 'layer-desc', c[4]));
        card.appendChild(el('div', 'layer-foot', '查看 ' + c[0] + ' 明细 →'));
        card.addEventListener('click', function () { gotoTable(c[5], bad > 0); });
        root.appendChild(card);
      })(cards[i]);
    }

  }

  function renderStats(s) {
    var ls = s.layers;
    var cards = [
      ['L1 域名引用地址池一致', ls.l1Ok + ' / ' + ls.l1Total, ls.l1Bad ? 'bad' : 'ok'],
      ['L2 地址池成员IP一致', ls.l2Ok + ' / ' + ls.l2Total, ls.l2Bad ? 'bad' : 'ok'],
      ['L3 成员IP参数一致', ls.l3Ok + ' / ' + ls.l3Total, ls.l3Bad ? 'bad' : 'ok'],
      ['三层最终一致', ls.treeOk + ' / ' + ls.treeTotal, ls.treeBad ? 'bad' : 'ok'],
      ['配置相同的成员', s.same, s.diff === 0 && s.onlyZ === 0 && s.onlyF === 0 ? 'ok' : ''],
      ['配置不同的成员', s.diff, s.diff ? 'bad' : 'ok'],
      ['仅ZDNS有的成员', s.onlyZ, s.onlyZ ? 'bad' : 'ok'],
      ['仅F5有的成员', s.onlyF, s.onlyF ? 'bad' : 'ok'],
      ['相同地址池', s.poolPairs, s.poolUnmatched ? 'bad' : 'ok'],
      ['成员IP不同的地址池', s.poolUnmatched, s.poolUnmatched ? 'bad' : 'ok'],
      ['F5服务与VS联合状态一致', s.svOk + ' / ' + s.svTotal, s.svOk === s.svTotal ? 'ok' : 'bad'],
      ['成员地址与端口一致', s.addrOk + ' / ' + s.svTotal, s.addrOk === s.svTotal ? 'ok' : 'bad'],
      ['F5不参与负载的成员', s.ratioZero, 'warn'],
      ['F5未配置TTL的成员', s.ttlBlank, 'warn'],
      ['未引用地址池的域名', s.noPoolZ + ' / ' + s.noPoolF, 'warn']
    ];
    var root = $('stat-grid');
    root.innerHTML = '';
    for (var i = 0; i < cards.length; i++) {
      var div = document.createElement('div');
      div.className = 'stat-card ' + cards[i][2];
      var lab = document.createElement('div');
      lab.className = 'stat-label';
      lab.textContent = cards[i][0];
      var val = document.createElement('div');
      val.className = 'stat-value';
      val.textContent = cards[i][1];
      div.appendChild(lab);
      div.appendChild(val);
      root.appendChild(div);
    }
    $('summary-badge').textContent = '对齐 ' + s.totalKeys + ' 条 · 三层最终一致 ' + ls.treeOk + '/' + ls.treeTotal;
  }

  /** 顶部结论横幅：用一句话说清「有没有真差异、差异在哪」 */
  function renderVerdict(s, cnt) {
    var banner = $('verdict-banner');
    var title = $('verdict-title');
    var sub = $('verdict-sub');
    var mark = $('verdict-mark');
    if (cnt.real === 0) {
      banner.className = 'verdict-banner verdict-ok';
      mark.textContent = '✓';
      title.textContent = '配置实质一致：' + s.totalKeys + ' 条有效成员、' +
        activeFields().length + ' 个字段逐项比对，0 处差异';
      sub.textContent = '另有 ' + cnt.named + ' 条池名不同但成员相同的记录、' + s.ratioZero +
        ' 条 F5 ratio=0 占位成员（涉及 ' + s.shieldedPools + ' 个池，其中 ' + s.ratioOrphan +
        ' 条占位 IP 在 ZDNS 无归属）、' + s.ttlBlank + ' 条 F5 TTL 空值，均不计配置差异。';
    } else {
      banner.className = 'verdict-banner verdict-bad';
      mark.textContent = '!';
      title.textContent = '发现 ' + cnt.real + ' 处实质差异，需逐项核对';
      sub.textContent = '配置不相同 ' + s.diff + ' · 仅ZDNS ' + s.onlyZ + ' · 仅F5 ' + s.onlyF +
        ' · 池成员集合不相同 ' + s.poolUnmatched + ' · server+vs 状态不相同 ' + cnt.svBad +
        ' · 无池域名状态不相同 ' + cnt.noPoolBad;
    }
  }

  /** 差异分类卡片：点击直接定位到对应明细表并自动过滤异常行 */
  function renderIssueStrip(s, cnt) {
    var root = $('issue-strip');
    root.innerHTML = '';
    var cards = [
      ['配置不同的成员', s.diff, 'level-bad', '需核对', '配置不相同', false],
      ['仅ZDNS有的成员', s.onlyZ, 'level-bad', '需核对', '仅ZDNS存在', false],
      ['仅F5有的成员', s.onlyF, 'level-bad', '需核对', '仅F5存在', false],
      ['地址池成员IP不同', s.poolUnmatched, 'level-bad', '需核对', '池成员集合差异', false],
      ['F5服务与VS状态不同', cnt.svBad, 'level-bad', '需核对', 'server_vs联合校验', true],
      ['未引用地址池的域名状态不同', cnt.noPoolBad, 'level-bad', '需核对', '无池域名', true],
      ['地址池名称不同但成员相同', cnt.named, 'level-info', '非差异', '池名映射明细', false],
      ['F5不参与负载的成员', s.ratioZero, 'level-warn', '不计差异', 'F5_ratio0占位统计', false],
      ['F5挂接数与有效数不同的池', s.shieldedPools, 'level-warn', '不计差异', '池成员数量对照', false],
      ['F5有但ZDNS无的占位IP', s.ratioOrphan, 'level-warn', '仅提示', 'F5占位IP无ZDNS归属', false],
      ['F5未配置TTL的成员', s.ttlBlank, 'level-warn', '按默认处理', 'F5_TTL空值提示', false],
      ['配置相同的成员', s.same, 'level-ok', '通过', '相同明细', false],
      ['相同地址池', s.poolPairs, 'level-ok', '通过', '相同池对照', false]
    ];
    for (var i = 0; i < cards.length; i++) {
      (function (c) {
        var card = el('button', 'issue-card ' + c[2] + (c[1] === 0 ? ' is-zero' : ''));
        card.type = 'button';
        card.appendChild(el('div', 'issue-label', c[0]));
        card.appendChild(el('div', 'issue-count', c[1]));
        var hint = c[1] === 0 && c[2] !== 'level-ok' ? '不存在' : c[3];
        card.appendChild(el('div', 'issue-hint', hint + ' · 点击查看'));
        card.addEventListener('click', function () { gotoTable(c[4], c[5]); });
        root.appendChild(card);
      })(cards[i]);
    }
  }

  /** 生成带单元格高亮的轻量表格 */
  function buildDashTable(headers, rows, cellClassFn, maxRows) {
    var wrap = el('div', 'dash-scroll');
    var table = el('table', 'dash-table');
    var thead = el('thead');
    var htr = el('tr');
    var cols = visibleCols(headers);
    for (var vi = 0; vi < cols.length; vi++) {
      var c = cols[vi];
      var th = el('th', '', headers[c]);
      styleCell(th, headers[c]);
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = el('tbody');
    var limit = maxRows || rows.length;
    for (var r = 0; r < Math.min(rows.length, limit); r++) {
      var tr = el('tr');
      for (vi = 0; vi < cols.length; vi++) {
        c = cols[vi];
        var val = rows[r][c] === null || rows[r][c] === undefined ? '' : String(rows[r][c]);
        var cls = cellClassFn ? cellClassFn(headers[c], val, rows[r], c) : '';
        var td = el('td', cls, val);
        styleCell(td, headers[c]);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return { node: wrap, shown: Math.min(rows.length, limit) };
  }

  function sectionTitle(text, tagText, tagClass) {
    var h = el('div', 'dash-section-title');
    h.appendChild(el('span', '', text));
    if (tagText !== undefined) h.appendChild(el('span', 'tag ' + tagClass, tagText));
    return h;
  }

  /** 看板主体：实质差异按字段左右并排对照；无实质差异时给出字段覆盖与易误判样例 */
  function renderDashBlock(s, tables, cnt) {
    var root = $('dash-block');
    root.innerHTML = '';

    // ---- 1. 实质差异 ----
    root.appendChild(sectionTitle('实质差异', cnt.real === 0 ? '0 处' : cnt.real + ' 处',
      cnt.real === 0 ? 'ok' : 'bad'));
    root.appendChild(el('div', 'dash-note',
      '「配置不相同」指同一条成员记录（按域名+类型+数据中心+成员名称+成员IP 对齐）的 ' +
      activeFields().length + ' 项配置属性经口径归一后取值不同，即配置不一致。'));

    if (cnt.real === 0) {
      var chips = el('div', 'field-chips');
      for (var i = 0; i < activeFields().length; i++) {
        chips.appendChild(el('span', 'field-chip', '✓ ' + activeFields()[i][0] + ' · 0'));
      }
      root.appendChild(chips);
      root.appendChild(el('div', 'dash-note',
        '已校验 ' + activeFields().length + ' 个字段 × ' + s.totalKeys +
        ' 条 = ' + (activeFields().length * s.totalKeys) +
        ' 个字段点位；server+vs 联合状态 ' + s.svOk + '/' + s.svTotal +
        ' 一致，destination 与 vs-ip：port ' + s.addrOk + '/' + s.svTotal + ' 一致。'));
    } else {
      var diffMatrix = tables['配置不相同'] || [[]];
      var diffRows = diffMatrix.slice(1);
      if (diffRows.length > 0) {
        var fields = activeFields();
        var used = [];
        var seen = {};
        for (i = 0; i < diffRows.length; i++) {
          var names = String(diffRows[i][10] || '').split('、');
          for (var j = 0; j < names.length; j++) {
            if (names[j] && !seen[names[j]]) { seen[names[j]] = true; used.push(names[j]); }
          }
        }
        var fieldIndex = {};
        for (i = 0; i < fields.length; i++) fieldIndex[fields[i][0]] = i;
        var head = ['域名', '类型', '数据中心', '成员名称', '成员IP', 'ZDNS行号', 'F5行号', '差异字段'];
        var pairPos = [];
        for (i = 0; i < used.length; i++) {
          var fi = fieldIndex[used[i]];
          if (fi === undefined) continue;
          pairPos.push([used[i], fi]);
          head.push(used[i] + ' (ZDNS)');
          head.push(used[i] + ' (F5)');
        }
        var compact = [];
        for (i = 0; i < diffRows.length; i++) {
          var row = diffRows[i];
          var out = [row[0], row[1], row[2], row[3], row[4], row[8], row[9], row[10]];
          for (var p = 0; p < pairPos.length; p++) {
            out.push(row[12 + 2 * pairPos[p][1]]);
            out.push(row[13 + 2 * pairPos[p][1]]);
          }
          compact.push(out);
        }
        var dt = buildDashTable(head, compact, function (h, val, r, c) {
          if (c >= 8 && c % 2 === 0 && val !== r[c + 1]) return 'cell-diff';
          if (c >= 8 && c % 2 === 1 && val !== r[c - 1]) return 'cell-diff';
          return '';
        }, 200);
        root.appendChild(dt.node);
        if (diffRows.length > dt.shown) {
          var more = el('div', 'dash-note');
          more.appendChild(el('span', '', '仅预览前 ' + dt.shown + ' 条，'));
          more.appendChild(actionBtn('查看全部 ' + diffRows.length + ' 条配置不相同 →',
            function () { gotoTable('配置不相同', false); }));
          root.appendChild(more);
        }
      }
      var locRows = [];
      for (i = 0; i < REAL_DIFF_TABS.length; i++) {
        var tname = REAL_DIFF_TABS[i];
        var mx = tables[tname] || [[]];
        if (tname === '配置不相同') continue;
        for (j = 1; j < mx.length; j++) {
          var rr = mx[j];
          var isOnly = tname === '仅ZDNS存在' || tname === '仅F5存在';
          locRows.push([tname, rr[0], rr[1], rr[2], rr[3], rr[4],
            isOnly ? (rr[8] || '') : (rr[6] || ''),
            isOnly ? (rr[9] || '') : (rr[7] || ''),
            isOnly ? (rr[6] || rr[7] || '') : '']);
        }
      }
      if (locRows.length > 0) {
        root.appendChild(sectionTitle('单侧缺失与池成员集合不相同', locRows.length + ' 条', 'bad'));
        var lt = buildDashTable(['类别', '域名', '类型', '数据中心', '成员名称', '成员IP',
          'ZDNS池名', 'F5池名', '行号'], locRows, function () { return ''; }, 100);
        root.appendChild(lt.node);
      }
    }

    // ---- 2. 非差异项（易误判） ----
    root.appendChild(sectionTitle('非差异项（容易误判）', '4 类', 'info'));

    var eqMatrix = tables['相同池对照'] || [[]];
    var relCount = {};
    for (i = 1; i < eqMatrix.length; i++) {
      var rel = String(eqMatrix[i][5] || '');
      relCount[rel] = (relCount[rel] || 0) + 1;
    }
    var relChips = el('div', 'field-chips');
    var relKeys = Object.keys(relCount).sort(function (a, b) { return relCount[b] - relCount[a]; });
    for (i = 0; i < relKeys.length; i++) {
      relChips.appendChild(el('span', 'field-chip', relKeys[i] + ' · ' + relCount[relKeys[i]]));
    }
    root.appendChild(relChips);

    var poolMatrix = tables['池名映射明细'] || [[]];
    var sampleRows = [];
    var sampleSeen = {};
    for (i = 1; i < poolMatrix.length; i++) {
      var pr = poolMatrix[i];
      var relation = String(pr[10] || '');
      if (relation === '池名相同') continue;
      if (!sampleSeen[relation]) sampleSeen[relation] = 0;
      if (sampleSeen[relation] >= 2) continue;
      sampleSeen[relation]++;
      sampleRows.push([pr[0], pr[1], pr[6], pr[7], relation]);
    }
    if (sampleRows.length > 0) {
      root.appendChild(el('div', 'dash-note',
        '池名不同但池内「记录名称+IP+端口」完全一致，按迁移规则判定为同一地址池，不计差异。示例：'));
      var st = buildDashTable(['域名', '类型', 'ZDNS池名', 'F5池名', '命名关系'],
        sampleRows, function (h, val) { return h === '命名关系' ? 'cell-info' : ''; }, 20);
      root.appendChild(st.node);
    }
    var mcMatrix = tables['池成员数量对照'] || [[]];
    var shieldByCount = {}, shieldedSamples = [];
    for (i = 1; i < mcMatrix.length; i++) {
      var mr = mcMatrix[i];
      var shield = Number(mr[7] || 0);
      if (shield <= 0 || String(mr[9]) !== '相同') continue;
      if (!shieldByCount[shield]) shieldByCount[shield] = [];
      if (shieldByCount[shield].length >= 2) continue;
      shieldByCount[shield].push([mr[0], mr[1], mr[2], mr[3], mr[4], mr[5], mr[6], mr[7], mr[9]]);
    }
    var shieldCounts = Object.keys(shieldByCount).map(Number).sort(function (a, b) { return b - a; });
    for (i = 0; i < shieldCounts.length && shieldedSamples.length < 4; i++) {
      for (j = 0; j < shieldByCount[shieldCounts[i]].length && shieldedSamples.length < 4; j++) {
        shieldedSamples.push(shieldByCount[shieldCounts[i]][j]);
      }
    }
    if (shieldedSamples.length > 0) {
      root.appendChild(el('div', 'dash-note',
        'F5 建池时会把全部数据中心的 Server 挂进每个 Pool，再用 pool-member-ratio=0 屏蔽不参与负载的成员；' +
        '因此「F5 挂接数 ≠ ZDNS 成员数」不等于配置缺失，关键看 F5 有效数（ratio≠0）是否与 ZDNS 成员数相同。示例：'));
      var mt = buildDashTable(['域名', '类型', 'F5池名', 'ZDNS池名', 'F5挂接数', 'F5有效数',
        'ZDNS成员数', '被屏蔽数', '有效数与ZDNS是否相同'], shieldedSamples,
        function (h, val) {
          if (h === '被屏蔽数') return 'cell-info';
          if (h === '有效数与ZDNS是否相同') return 'result-ok';
          return '';
        }, 10);
      root.appendChild(mt.node);
    }
    var nav = el('div', 'dash-note');
    nav.appendChild(actionBtn('查看全部 ' + cnt.named + ' 条池名映射明细 →',
      function () { gotoTable('池名映射明细', false); }));
    nav.appendChild(el('span', '', '　｜　'));
    nav.appendChild(actionBtn('F5 ratio=0 占位 ' + s.ratioZero + ' 条（不计差异） →',
      function () { gotoTable('F5_ratio0占位统计', false); }));
    nav.appendChild(el('span', '', '　｜　'));
    nav.appendChild(actionBtn('逐池数量对照（' + (mcMatrix.length - 1) + ' 池） →',
      function () { gotoTable('池成员数量对照', false); }));
    nav.appendChild(el('span', '', '　｜　'));
    nav.appendChild(actionBtn('F5 占位IP无ZDNS归属 ' + s.ratioOrphan + ' 条（仅提示） →',
      function () { gotoTable('F5占位IP无ZDNS归属', false); }));
    nav.appendChild(el('span', '', '　｜　'));
    nav.appendChild(actionBtn('F5 TTL 空值 ' + s.ttlBlank + ' 条（按默认） →',
      function () { gotoTable('F5_TTL空值提示', false); }));
    root.appendChild(nav);
  }

  function renderTabs() {
    var root = $('tab-bar');
    root.innerHTML = '';
    var tables = state.result.tables;
    for (var i = 0; i < TABLE_META.length; i++) {
      var name = TABLE_META[i][0];
      if (UI_HIDDEN_TABS[name]) continue;
      var count = tables[name].length - 1;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab-btn' +
        (TABLE_META[i][2] && count > 0 ? ' tab-diff' : '') +
        (LAYER_TABS.indexOf(name) !== -1 ? ' tab-layer-first' : '') +
        (state.activeTab === name ? ' active' : '');
      btn.textContent = TAB_LABELS[name] || name;
      var badge = document.createElement('span');
      badge.className = 'tab-badge' + (TABLE_META[i][2] && count > 0 ? ' has-diff' : '');
      badge.textContent = count;
      btn.appendChild(badge);
      (function (tabName) {
        btn.addEventListener('click', function () {
          state.activeTab = tabName;
          renderTabs();
          applyFilterAndRender();
        });
      })(name);
      root.appendChild(btn);
    }
  }

  function colIndex(headers, name) {
    for (var i = 0; i < headers.length; i++) {
      if (headers[i] === name) return i;
    }
    return -1;
  }

  /** 判断某行是否属于「差异 / 异常」行 */
  function isDiffRow(table, row, headers) {
    var idx;
    if (table === '三层下钻结论树') {
      idx = colIndex(headers, '最终结论');
      return idx >= 0 && row[idx] === '不一致';
    }
    if (table === 'L1_域名调用pool一致性') {
      return (function () {
        var a = colIndex(headers, '池调用是否一致'), b = colIndex(headers, '域名属性是否一致');
        return (a >= 0 && row[a] === '不一致') || (b >= 0 && row[b] === '不一致');
      })();
    }
    if (table === 'L2_地址池IP集合一致性') {
      return (function () {
        var a = colIndex(headers, 'IP集合是否一致'), b = colIndex(headers, '池级参数是否一致');
        return (a >= 0 && row[a] === '不一致') || (b >= 0 && row[b] === '不一致');
      })();
    }
    if (table === 'L3_IP参数一致性') {
      idx = colIndex(headers, 'IP参数是否一致');
      return idx >= 0 && row[idx] === '不一致';
    }
    if (TABLE_META.length) {
      for (var i = 0; i < TABLE_META.length; i++) {
        if (TABLE_META[i][0] === table && TABLE_META[i][2] && LAYER_TABS.indexOf(table) === -1) return true;
      }
    }
    if (table === 'server_vs联合校验') {
      idx = colIndex(headers, '联合状态一致');
      if (idx >= 0 && row[idx] === '不一致') return true;
      idx = colIndex(headers, 'destination与vs-ip一致');
      return idx >= 0 && row[idx] === '不一致';
    }
    if (table === '无池域名') {
      idx = colIndex(headers, '状态是否一致');
      return idx >= 0 && row[idx] !== '一致';
    }
    if (table === '相同池对照') {
      idx = colIndex(headers, '命名关系');
      return idx >= 0 && row[idx] !== '池名相同';
    }
    if (table === '池成员数量对照') {
      idx = colIndex(headers, '有效数与ZDNS是否相同');
      return idx >= 0 && row[idx] !== '相同';
    }
    if (table === '汇总') {
      return /不一致|仅 .*存在|不相同|差异字段分布/.test(String(row[0] || ''));
    }
    return true;
  }

  function onFilterChange() {
    state.query = $('filter-query').value || '';
    state.diffOnly = $('filter-mode').value === 'diff';
    applyFilterAndRender();
  }

  function clearFilter() {
    state.query = '';
    state.diffOnly = false;
    $('filter-query').value = '';
    $('filter-mode').value = 'all';
    applyFilterAndRender();
  }

  function applyFilterAndRender() {
    if (!state.result) return;
    var matrix = state.result.tables[state.activeTab] || [[]];
    var headers = matrix[0];
    var rows = matrix.slice(1);
    var q = state.query.trim().toLowerCase();
    var filtered = [];
    for (var i = 0; i < rows.length; i++) {
      if (state.diffOnly && !isDiffRow(state.activeTab, rows[i], headers)) continue;
      if (q) {
        var hit = false;
        for (var c = 0; c < rows[i].length; c++) {
          if (String(rows[i][c] || '').toLowerCase().indexOf(q) !== -1) { hit = true; break; }
        }
        if (!hit) continue;
      }
      filtered.push(rows[i]);
    }
    renderTable(headers, filtered, rows.length);
  }

  /** 计算明细表单元格语义高亮类 */
  function diffCellClass(table, headers, row, val, c) {
    if (val === '未下钻') return 'cell-info';
    if (val === '不一致' || val === '缺失' || val === '不一致/单侧缺失' ||
        val === '池名不同（未命中归一化规则）') return 'cell-diff';
    if (val === '一致' || val === '无') return 'result-ok';
    if (table === '配置不相同' || table === 'L3_IP参数一致性') {
      if (headers[c] === '差异字段') return 'cell-info';
      if (headers[c] === '成员权重(F5)') return 'cell-warn';
      var dfIdx = colIndex(headers, '差异字段');
      if (dfIdx >= 0) {
        var names = String(row[dfIdx] || '').split('、');
        var fields = activeFields();
        var firstPair = colIndex(headers, fields[0][0] + '(ZDNS)');
        for (var i = 0; i < names.length; i++) {
          for (var j = 0; j < fields.length; j++) {
            if (fields[j][0] !== names[i]) continue;
            var zc = firstPair + 2 * j;
            var fc = zc + 1;
            if (c === zc && val !== row[fc]) return 'cell-diff';
            if (c === fc && val !== row[zc]) return 'cell-diff';
          }
        }
      }
    }
    if (table === 'L1_域名调用pool一致性' && headers[c] === '池名字面是否相同' && val === '不相同') return 'cell-info';
    if (table === 'L3_权重差异提示' && headers[c] === '说明') return 'cell-warn';
    if ((table === '池名映射明细' || table === '相同池对照') &&
        headers[c] === '命名关系' && val && val !== '池名相同') return 'cell-info';
    if (table === '池成员集合差异' && headers[c] === '侧别') return 'cell-diff';
    if (table === 'F5_ratio0占位统计' && headers[c] === '说明') return 'cell-warn';
    if (table === '池成员数量对照') {
      if (headers[c] === '被屏蔽数') return 'cell-info';
      if (headers[c] === '有效数与ZDNS是否相同') return val === '相同' ? 'result-ok' : 'cell-diff';
    }
    if (table === 'F5占位IP无ZDNS归属' && headers[c] === '说明') return 'cell-warn';
    if (table === 'F5_TTL空值提示' && headers[c] === 'ZDNS TTL') return 'cell-warn';
    return '';
  }

  function renderTable(headers, rows, totalRows) {
    var thead = $('preview-head'), tbody = $('preview-body');
    thead.innerHTML = '';
    tbody.innerHTML = '';
    var cols = visibleCols(headers);
    var htr = document.createElement('tr');
    for (var vi = 0; vi < cols.length; vi++) {
      var c = cols[vi];
      var th = document.createElement('th');
      th.textContent = headers[c];
      styleCell(th, headers[c]);
      htr.appendChild(th);
    }
    thead.appendChild(htr);

    var show = rows.slice(0, MAX_PREVIEW);
    if (!show.length) {
      var tr0 = document.createElement('tr');
      var td0 = document.createElement('td');
      td0.colSpan = cols.length || 1;
      var isRealDiff = REAL_DIFF_TABS.indexOf(state.activeTab) !== -1 ||
        (LAYER_TABS.indexOf(state.activeTab) !== -1 && state.activeTab !== 'L3_权重差异提示');
      var noFilter = !state.query && !state.diffOnly;
      if (isRealDiff && noFilter && totalRows === 0) {
        td0.className = 'empty-ok';
        td0.textContent = '✓ 该类无差异';
      } else {
        td0.innerHTML = '<span class="empty-hint">无匹配结果，请调整过滤条件</span>';
      }
      tr0.appendChild(td0);
      tbody.appendChild(tr0);
    } else {
      for (var r = 0; r < show.length; r++) {
        var tr = document.createElement('tr');
        for (vi = 0; vi < cols.length; vi++) {
          c = cols[vi];
          var td = document.createElement('td');
          var val = show[r][c] === null || show[r][c] === undefined ? '' : String(show[r][c]);
          td.textContent = val;
          var cls = diffCellClass(state.activeTab, headers, show[r], val, c);
          if (cls) td.className = cls;
          styleCell(td, headers[c]);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
    }
    $('preview-badge').textContent = '显示 ' + show.length + ' / 筛选 ' + rows.length + ' / 共 ' + totalRows + ' 行';
    $('preview-note').textContent = rows.length > MAX_PREVIEW
      ? '预览仅渲染前 ' + MAX_PREVIEW + ' 行以保证流畅；导出 CSV 不受行数限制。红底=实质差异，蓝底=池名不同·成员相同，黄底=口径提示。'
      : '红底=实质差异，蓝底=池名不同·成员相同，黄底=口径提示；预览与导出均使用 UTF-8 BOM CSV，可直接用 Excel 打开。';
  }

  function exportCurrentCsv() {
    if (!state.result) { alert('请先执行对比。'); return; }
    var matrix = projectMatrix(state.result.tables[state.activeTab]);
    var bytes = BocCsv.encode(matrix[0], matrix.slice(1));
    BocUtils.downloadBlob(bytes, 'zdns_f5_' + (TAB_LABELS[state.activeTab] || state.activeTab) + '.csv', 'text/csv;charset=utf-8');
  }

  function exportAllCsv() {
    if (!state.result) { alert('请先执行对比。'); return; }
    var files = [];
    for (var i = 0; i < TABLE_META.length; i++) {
      var matrix = projectMatrix(state.result.tables[TABLE_META[i][0]]);
      files.push({ name: TABLE_META[i][1], data: BocCsv.encode(matrix[0], matrix.slice(1)) });
    }
    var zip = BocXlsx.buildZip(files);
    BocUtils.downloadBlob(zip, 'zdns_f5_compare_report_' + new Date().toISOString().slice(0, 10) + '.zip', 'application/zip');
  }

  return { init: init };
})();

document.addEventListener('DOMContentLoaded', function () {
  ZdnsF5App.init();
});
