/**
 * ZDNS / F5 GTM 对比 — 规则字典与版本化配置
 *
 * 职责：
 *   - 定义两侧字段映射、枚举归一、口径开关的默认规则（与 Python CLI 共用同一份 JSON）
 *   - 提供规则导入/导出与合并校验
 *
 * 数据流：
 *   默认规则对象 / 用户导入 JSON → normalizeRules → 供 process.js 使用
 *
 * 说明：
 *   导出 rules.json 后可直接供 Python 版 zdns_f5_compare.py --rules 读取，
 *   保证网页与命令行两套入口口径一致。
 */
var ZdnsF5Rules = (function () {
  'use strict';

  var RULES_VERSION = 2;

  var DEFAULT_RULES = {
    version: RULES_VERSION,
    // 项目专属映射默认留空，按项目需要手动补充。
    dcMap: {},
    // 状态类枚举（ZDNS -> F5）
    boolMap: { 'yes': 'enabled', 'no': 'disabled' },
    // 失败应答策略（ZDNS -> F5）
    frrMap: { 'return_to_dns': 'disabled', 'noerror': 'enabled' },
    // 域名负载均衡算法（ZDNS -> F5）
    wideipAlgoMap: { 'sp': 'topology', 'rr': 'round-robin', 'ga': 'global-availability' },
    // 地址池主算法：旧列表保留用于兼容与说明；分组配置用于避免不同算法被误判为相同。
    poolPrimaryAlgoZ: ['wrr', 'sp', 'ga', 'rr'],
    poolPrimaryAlgoF: ['ratio', 'lowest-round-trip-time', 'topology', 'global-availability', 'round-robin'],
    poolPrimaryAlgoGroups: [
      { z: ['wrr'], f: ['ratio', 'lowest-round-trip-time'] },
      { z: ['sp'], f: ['topology'] },
      { z: ['ga'], f: ['global-availability'] },
      { z: ['rr'], f: ['round-robin'] }
    ],
    // 地址池备算法
    poolBackupAlgoMap: { 'none': 'none', 'rr': 'round-robin', 'ga': 'global-availability', 'sp': 'topology' },
    // 健康检查有效性：ZDNS pool.hm_gool_flag=no 等同于 F5 Verify Member Availability=enable
    hmFlagMap: { 'no': 'enable', 'yes': 'disable' },
    // AAAA 记录类型后缀属于通用口径，默认开启；项目地址池名称映射默认关闭。
    poolNameRules: {
      enableAaaaSuffix: true,
      aaaaSuffix: '_AAAA',
      enableTest6Map: false,
      test6Map: {}
    },
    // F5 独有、ZDNS 无对应字段（仅说明，不参与差异判定）
    f5OnlyFields: ['fallback-mode', 'server-name', 'vs-ip：port', 'pool-ratio'],
    // 默认将全部参与比对的字段标注为待确认，项目确认后可逐项调整。
    pendingFields: ['域名启用', '失败应答策略', '域名负载均衡算法', '地址池类型', 'TTL',
      '地址池主算法', '地址池备算法', '地址池是否启用', '健康检查有效性', '成员端口',
      '健康检查模板', '地址池成员是否启用', '服务成员状态', '成员权重'],
    // 显式口径开关
    options: {
      excludeRatioZero: true,
      ignoreF5BlankTtl: true
    },
    // 通用规则包字段：旧规则缺少这些字段时由 normalizeRules 补齐。
    valueMaps: {},
    equivalenceGroups: {},
    fieldBindings: {},
    compareFields: [],
    poolNameSteps: []
  };

  /** 默认模板：仅包含 F5 / ZDNS 通用参数对应关系，不包含项目专属规则。 */
  function createGenericRules() {
    var r = JSON.parse(JSON.stringify(DEFAULT_RULES));
    r.compareFields = COMPARE_FIELDS.map(function (f) { return f[0]; });
    return r;
  }

  /** 当前项目模板：在通用默认模板上显式加入已验证的项目专属规则。 */
  function createProjectRules() {
    var r = JSON.parse(JSON.stringify(DEFAULT_RULES));
    r.profileId = 'project-cmbc-template';
    r.profileName = '当前项目模板（可按项目复制修改）';
    r.description = '在通用默认模板上加入当前项目已验证的数据中心与 AAAA 池名规则。';
    r.dcMap = {
      'PBA4_TEL': 'aw_tel', 'PBA4_UNICOM': 'aw_cnc', 'PBA4_CMCC': 'aw_mobile',
      'MPA4_TEL': 'szbj_tel', 'MPA4_UNICOM': 'szbj_unicom',
      'MPA4_CMCC': 'mp_mobile', 'MPA4_EDU': 'mp_edu'
    };
    r.poolNameRules.enableAaaaSuffix = true;
    r.pendingFields = ['域名负载均衡算法', '地址池主算法', '地址池备算法'];
    r.compareFields = COMPARE_FIELDS.map(function (f) { return f[0]; });
    return r;
  }

  /** 对比字段配置：(展示名, ZDNS列名, F5列名, 归一化器名) */
  var COMPARE_FIELDS = [
    ['域名启用', '域名是否启用', 'wideip-State', 'bool'],
    ['失败应答策略', '失败应答策略', 'failure-rcode-response', 'frr'],
    ['域名负载均衡算法', '域名负载均衡算法', 'pool-lb-mode', 'wideip_algo'],
    ['地址池类型', '地址池类型', 'type', 'type'],
    ['TTL', 'TTL', 'ttl', 'ttl'],
    ['地址池主算法', '地址池主算法', 'load-balancing-mode', 'pool_primary_algo'],
    ['地址池备算法', '地址池备算法', 'alternate-mode', 'pool_backup_algo'],
    ['地址池是否启用', '地址池是否启用', 'pool-State', 'bool'],
    ['健康检查有效性', 'pool.hm_gool_flag', 'Verify Member Availability', 'hm_flag'],
    ['成员端口', '成员端口', 'destination', 'port'],
    ['健康检查模板', '服务成员健康检查模板', 'monitor', 'plain'],
    ['地址池成员是否启用', '地址池成员是否启用', 'member-status', 'bool'],
    ['服务成员状态', '服务成员是否启用', 'server-State+vs-status', 'server_vs_state'],
    ['成员权重', 'member.ratio', 'pool-member-ratio', 'plain']
  ];

  /** 解析用户规则 JSON，与默认规则按层合并，未知字段忽略 */
  function normalizeRules(input) {
    var isPack = input && typeof input === 'object' && (Number(input.schemaVersion) >= 2 || Number(input.version) >= 2 || input.profileId);
    var base = isPack ? createGenericRules() : JSON.parse(JSON.stringify(DEFAULT_RULES));
    if (!input || typeof input !== 'object') {
      base.compareFields = COMPARE_FIELDS.map(function (f) { return f[0]; });
      return base;
    }
    if (input.profileId) base.profileId = String(input.profileId);
    if (input.profileName) base.profileName = String(input.profileName);
    if (input.description !== undefined) base.description = String(input.description);
    var keys = ['dcMap', 'boolMap', 'frrMap', 'wideipAlgoMap', 'poolBackupAlgoMap', 'hmFlagMap'];
    var i, k;
    for (i = 0; i < keys.length; i++) {
      k = keys[i];
      if (input[k] && typeof input[k] === 'object') {
        var src = input[k];
        var out = {};
        for (var d in base[k]) {
          if (Object.prototype.hasOwnProperty.call(base[k], d)) out[d] = base[k][d];
        }
        for (var p in src) {
          if (Object.prototype.hasOwnProperty.call(src, p)) out[p] = String(src[p]);
        }
        base[k] = out;
      }
    }
    if (Array.isArray(input.poolPrimaryAlgoZ)) base.poolPrimaryAlgoZ = input.poolPrimaryAlgoZ.slice();
    if (Array.isArray(input.poolPrimaryAlgoF)) base.poolPrimaryAlgoF = input.poolPrimaryAlgoF.slice();
    if (Array.isArray(input.poolPrimaryAlgoGroups)) {
      base.poolPrimaryAlgoGroups = input.poolPrimaryAlgoGroups.filter(function (g) {
        return g && Array.isArray(g.z) && Array.isArray(g.f);
      }).map(function (g) {
        return { z: g.z.map(String), f: g.f.map(String) };
      });
    }
    if (Array.isArray(input.f5OnlyFields)) base.f5OnlyFields = input.f5OnlyFields.slice();
    if (Array.isArray(input.pendingFields)) base.pendingFields = input.pendingFields.slice();
    if (input.poolNameRules && typeof input.poolNameRules === 'object') {
      var pr = input.poolNameRules;
      if (typeof pr.enableAaaaSuffix === 'boolean') base.poolNameRules.enableAaaaSuffix = pr.enableAaaaSuffix;
      if (typeof pr.enableTest6Map === 'boolean') base.poolNameRules.enableTest6Map = pr.enableTest6Map;
      if (typeof pr.aaaaSuffix === 'string' && pr.aaaaSuffix) base.poolNameRules.aaaaSuffix = pr.aaaaSuffix;
      if (pr.test6Map && typeof pr.test6Map === 'object' && !Array.isArray(pr.test6Map)) {
        var tm = {};
        for (var oldName in pr.test6Map) {
          if (Object.prototype.hasOwnProperty.call(pr.test6Map, oldName)) {
            tm[String(oldName)] = String(pr.test6Map[oldName]);
          }
        }
        base.poolNameRules.test6Map = tm;
      }
    }
    if (input.options && typeof input.options === 'object') {
      if (typeof input.options.excludeRatioZero === 'boolean') {
        base.options.excludeRatioZero = input.options.excludeRatioZero;
      }
      if (typeof input.options.ignoreF5BlankTtl === 'boolean') {
        base.options.ignoreF5BlankTtl = input.options.ignoreF5BlankTtl;
      }
    }
    base.valueMaps = normalizeNestedMap(input.valueMaps);
    base.equivalenceGroups = {};
    if (input.equivalenceGroups && typeof input.equivalenceGroups === 'object') {
      Object.keys(input.equivalenceGroups).forEach(function (key) {
        if (Array.isArray(input.equivalenceGroups[key])) {
          base.equivalenceGroups[key] = input.equivalenceGroups[key].map(function (group) {
            return Array.isArray(group) ? group.map(function (v) { return String(v).toLowerCase(); }) : [String(group).toLowerCase()];
          });
        }
      });
    }
    function canonicalLabel(label) {
      return label === '服务成员状态(server+vs联合)' ? '服务成员状态' : label;
    }
    base.fieldBindings = {};
    if (input.fieldBindings && typeof input.fieldBindings === 'object') {
      Object.keys(input.fieldBindings).forEach(function (label) {
        var b = input.fieldBindings[label];
        if (!b || typeof b !== 'object') return;
        base.fieldBindings[canonicalLabel(label)] = { z: String(b.z || b.zdns || ''), f: String(b.f || b.f5 || '') };
      });
    }
    var known = {};
    COMPARE_FIELDS.forEach(function (f) { known[f[0]] = true; });
    base.compareFields = Array.isArray(input.compareFields)
      ? input.compareFields.map(canonicalLabel).filter(function (label) { return known[label]; })
      : COMPARE_FIELDS.map(function (f) { return f[0]; });
    base.poolNameSteps = [];
    if (Array.isArray(input.poolNameSteps)) {
      base.poolNameSteps = input.poolNameSteps.filter(function (step) {
        return step && ['mapping', 'stripSuffix', 'replace', 'lowercase'].indexOf(step.type) !== -1;
      }).map(function (step) {
        var out = { type: step.type };
        if (step.type === 'mapping') {
          out.values = {};
          Object.keys(step.values || {}).forEach(function (k) { out.values[String(k)] = String(step.values[k]); });
        }
        if (step.type === 'stripSuffix') { out.suffix = String(step.suffix || ''); out.whenType = String(step.whenType || ''); }
        if (step.type === 'replace') { out.from = String(step.from || ''); out.to = String(step.to || ''); }
        return out;
      });
    }
    return base;
  }

  function normalizeNestedMap(input) {
    var out = {};
    if (!input || typeof input !== 'object') return out;
    Object.keys(input).forEach(function (field) {
      var sides = input[field];
      if (!sides || typeof sides !== 'object') return;
      out[field] = {};
      ['Z', 'F', 'z', 'f', 'zdns', 'f5'].forEach(function (side) {
        var map = sides[side];
        if (!map || typeof map !== 'object') return;
        var target = side === 'Z' || side === 'z' || side === 'zdns' ? 'Z' : 'F';
        if (!out[field][target]) out[field][target] = {};
        Object.keys(map).forEach(function (k) { out[field][target][String(k).toLowerCase()] = String(map[k]).toLowerCase(); });
      });
    });
    return out;
  }

  /** 返回当前规则实际启用的字段；未配置时兼容旧 rules.json 的全字段行为。 */
  function getCompareFields(rules) {
    var enabled = rules && Array.isArray(rules.compareFields) ? rules.compareFields : null;
    return COMPARE_FIELDS.filter(function (f) { return !enabled || enabled.indexOf(f[0]) !== -1; }).map(function (f) {
      var binding = rules && rules.fieldBindings && rules.fieldBindings[f[0]];
      return [f[0], binding && binding.z ? binding.z : f[1], binding && binding.f ? binding.f : f[2], f[3]];
    });
  }

  /**
   * 解析「旧名（带 test6）→ 新名（去 test6）」对应关系文本。
   * 支持制表符 / 多个空格 / 箭头分隔；自动跳过说明行与分隔线。
   */
  function parsePoolNameMapText(text) {
    var map = {}, lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.indexOf('=') >= 0 || /^[-]+$/.test(line)) continue;
      var parts;
      if (line.indexOf('\t') >= 0) parts = line.split('\t');
      else if (line.indexOf('->') >= 0) parts = line.split('->');
      else parts = line.split(/\s{2,}|\s+/);
      if (parts.length < 2) continue;
      var oldName = String(parts[0]).trim(), newName = String(parts[1]).trim();
      if (!oldName || !newName || oldName === newName) continue;
      if (oldName.indexOf('.') < 0 && oldName.indexOf('_') < 0) continue;
      if (newName.indexOf('.') < 0 && newName.indexOf('_') < 0) continue;
      map[oldName] = newName;
    }
    return map;
  }

  function applyPoolNameSteps(name, type, rules) {
    var n = String(name || '').trim().replace(/\.+$/, '');
    var reasons = [], seen = {};
    var steps = rules && Array.isArray(rules.poolNameSteps) ? rules.poolNameSteps : [];
    steps.forEach(function (step) {
      var before = n;
      if (step.type === 'mapping' && step.values) {
        for (var i = 0; i < 16; i++) {
          if (seen[n]) break;
          seen[n] = true;
          var next = step.values[n];
          if (!next || next === n) break;
          n = String(next);
        }
        if (n !== before) reasons.push('名称映射');
      } else if (step.type === 'stripSuffix' && step.suffix &&
          (!step.whenType || String(step.whenType).toUpperCase() === String(type).toUpperCase()) &&
          n.slice(-step.suffix.length).toUpperCase() === step.suffix.toUpperCase()) {
        n = n.slice(0, -step.suffix.length);
        reasons.push('去除后缀 ' + step.suffix);
      } else if (step.type === 'replace' && step.from) {
        n = n.split(step.from).join(step.to);
        if (n !== before) reasons.push('文本替换');
      } else if (step.type === 'lowercase') {
        n = n.toLowerCase();
      }
    });
    return { name: n, reasons: reasons };
  }

  /** 应用池名归一化：优先执行通用步骤；旧规则自动转换为映射与后缀步骤。 */
  function normalizePoolName(name, type, rules) {
    var pr = rules.poolNameRules || {};
    if (rules.poolNameSteps && rules.poolNameSteps.length) return applyPoolNameSteps(name, type, rules).name;
    var n = String(name || '').trim();
    if (n.slice(-1) === '.') n = n.slice(0, -1);
    if (pr.enableTest6Map && pr.test6Map) {
      var seen = {};
      for (var i = 0; i < 16; i++) {
        if (seen[n]) break;
        seen[n] = true;
        var next = pr.test6Map[n];
        if (!next || next === n) break;
        n = String(next);
      }
    }
    if (String(type || '').toUpperCase() === 'AAAA' && pr.enableAaaaSuffix) {
      var suffix = String(pr.aaaaSuffix || '_AAAA');
      if (n.slice(-suffix.length).toUpperCase() === suffix.toUpperCase()) n = n.slice(0, -suffix.length);
    }
    return n;
  }

  /**
   * 严格判定两个池名是否同一地址池：归一化后必须完全相同。
   * 仅允许配置的 AAAA 后缀与 test6 映射，不再接受 _ipv6 / 运营商后缀 / 成员集合相同等宽松等价。
   */
  function analyzePoolNamePair(zpool, fpool, type, rules) {
    var z = String(zpool || '').trim(), f = String(fpool || '').trim();
    if (z && z === f) return { equivalent: true, relation: '池名相同', logicalName: z };
    if (rules.poolNameSteps && rules.poolNameSteps.length) {
      var za = applyPoolNameSteps(z, type, rules), fa = applyPoolNameSteps(f, type, rules);
      if (za.name && za.name === fa.name) {
        return { equivalent: true, relation: Array.from(new Set(za.reasons.concat(fa.reasons))).join(' + ') || '池名归一化后相同', logicalName: za.name };
      }
      return { equivalent: false, relation: '池名不同（未命中归一化规则）', logicalName: '' };
    }
    var pr = rules.poolNameRules || {};
    function test6Name(n) {
      var seen = {};
      if (!pr.enableTest6Map || !pr.test6Map) return n;
      for (var i = 0; i < 16; i++) {
        if (seen[n]) break;
        seen[n] = true;
        var next = pr.test6Map[n];
        if (!next || next === n) break;
        n = String(next);
      }
      return n;
    }
    function stripAaaa(n) {
      if (String(type || '').toUpperCase() !== 'AAAA' || !pr.enableAaaaSuffix) return n;
      var suffix = String(pr.aaaaSuffix || '_AAAA');
      return n.slice(-suffix.length).toUpperCase() === suffix.toUpperCase() ? n.slice(0, -suffix.length) : n;
    }
    var zt = test6Name(z), ft = test6Name(f);
    var zn = stripAaaa(zt), fn = stripAaaa(ft);
    if (zn && zn === fn) {
      var reasons = [];
      if (zt !== z || ft !== f) reasons.push('地址池名称映射（旧名→新名）');
      if (stripAaaa(z) !== z || stripAaaa(f) !== f) reasons.push('AAAA 追加记录类型后缀（F5 可重名，ZDNS 不可）');
      return {
        equivalent: true,
        relation: reasons.length ? reasons.join(' + ') : '池名归一化后相同',
        logicalName: zn
      };
    }
    return { equivalent: false, relation: '池名不同（未命中归一化规则）', logicalName: '' };
  }

  /** 生成「映射规则」表（与 Python CLI 同名同列） */
  function mappingRows(rules) {
    var rows = [['类别', 'ZDNS', 'F5 / 说明']];
    rows.push(['当前规则包', rules.profileName || rules.profileId || '未命名', rules.description || '']);
    rows.push(['参与对比字段', getCompareFields(rules).map(function (f) { return f[0]; }).join('、'), '未列出的字段不参与差异判定']);
    var pairs = [
      ['数据中心', rules.dcMap],
      ['状态', rules.boolMap],
      ['失败应答', rules.frrMap],
      ['域名算法(待确认)', rules.wideipAlgoMap]
    ];
    var i, j, k;
    for (i = 0; i < pairs.length; i++) {
      var map = pairs[i][1];
      for (k in map) {
        if (Object.prototype.hasOwnProperty.call(map, k)) rows.push([pairs[i][0], k, map[k]]);
      }
    }
    var primaryGroups = Array.isArray(rules.poolPrimaryAlgoGroups) ? rules.poolPrimaryAlgoGroups : [];
    for (i = 0; i < primaryGroups.length; i++) {
      rows.push(['池主算法(待确认)', primaryGroups[i].z.join(' / '), primaryGroups[i].f.join(' / ')]);
    }
    var backupKeys = Object.keys(rules.poolBackupAlgoMap).sort();
    for (i = 0; i < backupKeys.length; i++) {
      rows.push(['池备算法(待确认)', backupKeys[i], rules.poolBackupAlgoMap[backupKeys[i]]]);
    }
    var hmKeys = Object.keys(rules.hmFlagMap).sort();
    for (i = 0; i < hmKeys.length; i++) {
      rows.push(['健康检查有效性', hmKeys[i], rules.hmFlagMap[hmKeys[i]]]);
    }
    rows.push(['健康检查模板', '服务成员健康检查模板', '优先 vs-monitor，为空时回退 monitor']);
    rows.push(['服务成员状态', 'data_center[].gmembers[].enable', 'F5 server-State 与 vs-status 任一 disabled -> disabled（仅 F5 联合判定）']);
    rows.push(['成员权重', 'member.ratio', 'pool-member-ratio（按原值比较，不同计入不一致）']);
    if (rules.poolNameSteps && rules.poolNameSteps.length) {
      rules.poolNameSteps.forEach(function (step, i) {
        rows.push(['池名步骤 ' + (i + 1), step.type, step.type === 'mapping' ? Object.keys(step.values || {}).length + ' 条映射' : (step.suffix || step.from || '')]);
      });
    }
    rows.push(['相同池判定', '池名归一化后必须相同', '仅允许配置的归一化步骤；不再按成员集合指纹判同池']);
    rows.push(['AAAA池名规则', rules.poolNameRules.enableAaaaSuffix ? '启用' : '关闭', '后缀 ' + rules.poolNameRules.aaaaSuffix + '（仅 AAAA 类型）']);
    rows.push(['地址池名称映射', rules.poolNameRules.enableTest6Map ? '启用' : '关闭',
      '映射 ' + Object.keys(rules.poolNameRules.test6Map).length + ' 条（旧名→新名，精确匹配）']);
    var tkeys = Object.keys(rules.poolNameRules.test6Map).sort();
    for (j = 0; j < tkeys.length; j++) rows.push(['地址池名称映射', tkeys[j], rules.poolNameRules.test6Map[tkeys[j]]]);
    for (j = 0; j < rules.f5OnlyFields.length; j++) rows.push(['F5 独有字段', '', rules.f5OnlyFields[j]]);
    return rows;
  }

  /**
   * 规则说明（分组结构）：页面「规则修改说明」按此渲染，内容与 rules/RULES-GUIDE.md 一致。
   * 每组可含 intro（一句话解释）与 json（可直接抄用的写法片段）。
   */
  var RULE_GUIDE_SECTIONS = [
    {
      title: '这套规则在做什么',
      intro: '规则只做三件事，不改变原始数据，只决定“什么算一致、什么算不一致”。所以同一组文件换一份规则，结论可能不同，这是正常的。',
      rows: [
        ['字段对齐', 'ZDNS 的哪一列对应 F5 的哪一列，默认 14 个字段。'],
        ['取值归一', '写法不同但意思相同的值变成同一个词，例如 yes ↔ enabled、sp ↔ topology。'],
        ['判定口径', '数据中心对应关系、地址池改名的对应关系、空 TTL 是否豁免。']
      ]
    },
    {
      title: '参与比较的字段（compareFields）',
      intro: '只有列在这里的字段参与差异判定；未列出的字段不进明细，也不影响结论。名称即 compareFields 里要写的名字。',
      rows: [
        ['域名启用', '域名是否启用 → wideip-State；走 boolMap'],
        ['失败应答策略', '失败应答策略 → failure-rcode-response；走 frrMap'],
        ['域名负载均衡算法', '域名负载均衡算法 → pool-lb-mode；走 wideipAlgoMap'],
        ['地址池类型', '地址池类型 → type；统一转小写后比 a / aaaa'],
        ['TTL', 'TTL → ttl；按原值比，F5 为空是否豁免看口径开关'],
        ['地址池主算法', '地址池主算法 → load-balancing-mode；走算法分组'],
        ['地址池备算法', '地址池备算法 → alternate-mode；走 poolBackupAlgoMap'],
        ['地址池是否启用', '地址池是否启用 → pool-State；走 boolMap'],
        ['健康检查有效性', 'pool.hm_gool_flag → Verify Member Availability；走 hmFlagMap（反向语义）'],
        ['成员端口', '成员端口 → destination 的端口段；ZDNS 空值按 0，F5 从 IP:端口 / IPv6.端口 中取'],
        ['健康检查模板', '服务成员健康检查模板 → monitor（优先 vs-monitor）；转小写精确比较'],
        ['地址池成员是否启用', '地址池成员是否启用 → member-status；走 boolMap'],
        ['服务成员状态', '服务成员是否启用 → server-State + vs-status；F5 任一 disabled 即 disabled'],
        ['成员权重', 'member.ratio → pool-member-ratio；按原值比']
      ]
    },
    {
      title: '取值映射（枚举归一）',
      intro: '键是 ZDNS 的写法，值是 F5 的写法。改完两侧同名的词就视为一致。',
      rows: [
        ['状态 boolMap', '"yes": "enabled"，"no": "disabled"；适用于域名启用、池启用、池成员启用、服务成员状态'],
        ['失败应答 frrMap', '"return_to_dns": "disabled"，"noerror": "enabled"'],
        ['域名算法 wideipAlgoMap', '"sp": "topology"，"rr": "round-robin"，"ga": "global-availability"'],
        ['池备算法 poolBackupAlgoMap', '"none": "none"，"rr": "round-robin"，"ga": "global-availability"，"sp": "topology"'],
        ['健康检查有效性 hmFlagMap', '"no": "enable"，"yes": "disable"；ZDNS 这一列问的是“是否忽略健康检查”，所以 no 才对应 enable'],
        ['遇到未列出的取值', '直接在对应映射对象里补一行，例如 "wrr": "ratio"；不补则该值保持原样与 F5 比，容易被判差异']
      ]
    },
    {
      title: '池主算法：分组等价（poolPrimaryAlgoGroups）',
      intro: '这不是一对一映射，而是分组：同一组内互相等价，不同组之间不等价。',
      rows: [
        ['wrr', '↔ ratio / lowest-round-trip-time，两种都算一致'],
        ['sp', '↔ topology'],
        ['ga', '↔ global-availability'],
        ['rr', '↔ round-robin'],
        ['为什么不用一张映射表', 'wrr 在 F5 有两种合法落地方式；若全部压成同一个词，会把 sp 与 rr 误判成一致'],
        ['poolPrimaryAlgoZ / poolPrimaryAlgoF', '只是合法取值清单，保留用于旧规则兼容；真正决定等价关系的是本分组']
      ],
      json: '"poolPrimaryAlgoGroups": [\n  { "z": ["wrr"], "f": ["ratio", "lowest-round-trip-time"] },\n  { "z": ["sp"], "f": ["topology"] },\n  { "z": ["ga"], "f": ["global-availability"] },\n  { "z": ["rr"], "f": ["round-robin"] }\n]'
    },
    {
      title: '地址池名称规则（poolNameRules）',
      intro: '决定“两个不同名字的池”什么时候可以算同一个池。池名归一化后必须完全相同，不再按成员集合猜同池。',
      rows: [
        ['enableAaaaSuffix / aaaaSuffix', 'F5 允许 A 与 AAAA 用同名池，ZDNS 不允许，导出时给 AAAA 池名加后缀；开启后仅对 AAAA 类型剥离该后缀再比较。默认开启'],
        ['enableTest6Map / test6Map', '地址池改名对应关系，"旧名": "新名"，精确匹配且区分大小写。默认关闭'],
        ['更省事的做法', '在「口径开关」勾选「启用地址池名称映射」并导入关系表，会自动写入这一段，不需要手改 JSON']
      ],
      json: '"poolNameRules": {\n  "enableAaaaSuffix": true,\n  "aaaaSuffix": "_AAAA",\n  "enableTest6Map": false,\n  "test6Map": { "pool_test6_web": "pool_web" }\n}'
    },
    {
      title: '口径开关与不参与判定的字段',
      intro: '页面「口径开关」的勾选框与 options 是同一份配置，勾选后点「开始对比」即写入。',
      rows: [
        ['excludeRatioZero', 'F5 pool-member-ratio=0 视为占位成员，排除后不计成员差异，但仍单独统计'],
        ['ignoreF5BlankTtl', 'F5 TTL 为空按“沿用全局默认”处理，不判差异，只单列提示。默认开启'],
        ['pendingFields', '“待确认”标记，不参与判定；项目确认后逐项删掉即可'],
        ['f5OnlyFields', 'F5 独有字段，只做说明，不判差异'],
        ['dcMap', '数据中心对应，"ZDNS 名": "F5 名"；键必须与 ZDNS 导出值完全一致（区分大小写）。写错不会报错，只会让成员配不上']
      ],
      json: '"options": { "excludeRatioZero": true, "ignoreF5BlankTtl": true }'
    },
    {
      title: 'JSON 写法要求与进阶键',
      intro: '规则框里是标准 JSON，比想象中严格。下面四条是最常见的报错原因。',
      rows: [
        ['不能有注释', '// 和 /* */ 都不允许'],
        ['不能有尾逗号', '最后一个元素后面不能再加逗号'],
        ['必须英文引号与英文逗号', '中文引号“”、中文逗号，会导致解析失败'],
        ['键必须加引号', '{A: "a"} 是错的，必须 {"A": "a"}'],
        ['校验方式', '改完点「开始对比」会先校验，报错显示在规则框下方；也可用 python3 -m json.tool 校验'],
        ['fieldBindings', '换导出格式时改列名，只写要改的字段，其余保持默认'],
        ['valueMaps / equivalenceGroups', '进阶：按字段自定义枚举归一或等价值组，默认映射不够用时才用'],
        ['poolNameSteps', '进阶：池名多步处理；一旦非空会替代 poolNameRules 生效，两者不叠加']
      ],
      json: '"fieldBindings": { "TTL": { "z": "TTL(秒)", "f": "ttl-seconds" } }'
    }
  ];

  return {
    RULES_VERSION: RULES_VERSION,
    DEFAULT_RULES: DEFAULT_RULES,
    COMPARE_FIELDS: COMPARE_FIELDS,
    RULE_GUIDE_SECTIONS: RULE_GUIDE_SECTIONS,
    createGenericRules: createGenericRules,
    createProjectRules: createProjectRules,
    getCompareFields: getCompareFields,
    normalizeRules: normalizeRules,
    parsePoolNameMapText: parsePoolNameMapText,
    normalizePoolName: normalizePoolName,
    analyzePoolNamePair: analyzePoolNamePair,
    mappingRows: mappingRows
  };
})();
