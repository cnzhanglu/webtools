/**
 * ZDNS / F5 GTM 对比 — 纯函数计算引擎（无 DOM，可被 Node 单测直接加载）
 *
 * 职责：
 *   1. 解析两侧 CSV 并归一字段、数据中心、IP/端口、枚举值
 *   2. 行级对齐：业务键 = 域名 + 类型 + 数据中心(已映射) + 成员名称 + 成员IP，同键多池按组内序号配对
 *   3. 池级相同：同一地址池内「记录名称 + IP + 端口」集合一致即相同，池名不同不计差异
 *   4. 联合状态：F5 server-State 与 vs-status 任一 disabled 即服务成员禁用
 *   5. 生成与 Python CLI 同名的 15 张报告表（二维字符串数组，供 CSV 导出）
 *
 * 数据流：
 *   ZDNS CSV 文本 + F5 CSV 文本 + rules → run() → { tables, stats }
 */
var ZdnsF5Process = (function () {
  'use strict';

  var ZDNS_FIELDS = [
    '域名名称', '域名类型', '域名负载均衡算法', '失败应答策略', '域名是否启用',
    '地址池名称', '地址池类型', 'TTL', '地址池主算法', '地址池备算法',
    'pool.hm_gool_flag', 'member.ratio', '地址池是否启用', '所属数据中心', '成员名称',
    '成员IP', '成员端口', '服务成员健康检查模板', '地址池成员是否启用', '服务成员是否启用'
  ];

  var ZDNS_EXTRA_FIELDS = [
    '域名是否启用', '失败应答策略', '域名负载均衡算法', '地址池类型', 'TTL',
    '地址池主算法', '地址池备算法', 'pool.hm_gool_flag', 'member.ratio', '地址池是否启用', '成员端口',
    '服务成员健康检查模板', '地址池成员是否启用', '服务成员是否启用'
  ];

  var F5_FIELDS = [
    'wideip', 'type', 'pool-lb-mode', 'failure-rcode-response', 'wideip-State',
    'pool-name', 'ttl', 'load-balancing-mode', 'alternate-mode', 'fallback-mode',
    'Verify Member Availability', 'pool-member-ratio', 'member-status', 'pool-State',
    'datacenter', 'server-name', 'monitor', 'destination', 'server-State',
    'vs-name', 'vs-ip：port', 'vs-monitor', 'vs-status'
  ];

  var F5_EXTRA_FIELDS = [
    'wideip-State', 'failure-rcode-response', 'pool-lb-mode', 'ttl',
    'load-balancing-mode', 'alternate-mode', 'Verify Member Availability',
    'pool-member-ratio', 'pool-State', 'destination', 'monitor', 'member-status',
    'server-State', 'vs-status', 'vs-ip：port', 'vs-monitor'
  ];

  var BASE_HEADER = ['域名', '类型', '数据中心', '成员名称', '成员IP', '组内序号',
    'ZDNS池名', 'F5池名', 'ZDNS行号', 'F5行号'];
  var ONLY_HEADER = ['域名', '类型', '数据中心', '成员名称', '成员IP', '组内序号',
    'ZDNS行号', 'F5行号', 'ZDNS池名', 'F5池名'];

  /** 字典序比较（避免 localeCompare 在不同环境排序不一致） */
  function cmpStr(a, b) {
    var x = String(a === null || a === undefined ? '' : a);
    var y = String(b === null || b === undefined ? '' : b);
    if (x < y) return -1;
    if (x > y) return 1;
    return 0;
  }

  function trim(v) {
    return v === null || v === undefined ? '' : String(v).trim();
  }

  function normDomain(s) {
    return trim(s).replace(/\.+$/, '').toLowerCase();
  }

  function normType(s) {
    return trim(s).toUpperCase();
  }

  /** IPv6 规范化（RFC 5952，等同于 Python ipaddress.IPv6Address 的字符串输出） */
  function normIPv6(addr) {
    var s = addr.toLowerCase();
    var halves = s.split('::');
    if (halves.length > 2) return addr;
    var left = halves[0] ? halves[0].split(':') : [];
    var right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    // 兼容末尾 IPv4 点分写法
    var tail = left.length ? left[left.length - 1] : (right.length ? right[right.length - 1] : '');
    if (tail.indexOf('.') !== -1) {
      var parts = tail.split('.');
      if (parts.length !== 4) return addr;
      var h1 = ((parseInt(parts[0], 10) << 8) | parseInt(parts[1], 10)).toString(16);
      var h2 = ((parseInt(parts[2], 10) << 8) | parseInt(parts[3], 10)).toString(16);
      if (left.length) left = left.slice(0, -1).concat([h1, h2]);
      else right = right.slice(0, -1).concat([h1, h2]);
    }
    var groups = [];
    var i;
    for (i = 0; i < left.length; i++) {
      if (!/^[0-9a-f]{1,4}$/.test(left[i])) return addr;
      groups.push(parseInt(left[i], 16));
    }
    if (halves.length === 1) {
      if (groups.length !== 8) return addr;
    } else {
      var need = 8 - groups.length - right.length;
      if (need < 0) return addr;
      for (i = 0; i < need; i++) groups.push(0);
      for (i = 0; i < right.length; i++) {
        if (!/^[0-9a-f]{1,4}$/.test(right[i])) return addr;
        groups.push(parseInt(right[i], 16));
      }
    }
    // 找最长连续 0 段（长度 >= 2），并列取最左
    var bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
    for (i = 0; i < 8; i++) {
      if (groups[i] === 0) {
        if (curStart === -1) { curStart = i; curLen = 1; }
        else curLen++;
        if (curLen > bestLen) { bestStart = curStart; bestLen = curLen; }
      } else {
        curStart = -1; curLen = 0;
      }
    }
    if (bestLen < 2) {
      var plain = [];
      for (i = 0; i < 8; i++) plain.push(groups[i].toString(16));
      return plain.join(':');
    }
    var head = [], tailGroups = [];
    for (i = 0; i < bestStart; i++) head.push(groups[i].toString(16));
    for (i = bestStart + bestLen; i < 8; i++) tailGroups.push(groups[i].toString(16));
    return head.join(':') + '::' + tailGroups.join(':');
  }

  /** 去掉 F5 destination 端口后缀（IPv4 :0 / IPv6 .0）并规范化 IPv6 */
  function normIp(s) {
    var v = trim(s);
    if (!v) return '';
    // F5 destination：IPv4 使用 ip:port，IPv6 使用 ip.port；端口可能为非零值。
    if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(v)) v = v.replace(/:\d+$/, '');
    else if (v.indexOf(':') !== -1 && /\.\d+$/.test(v)) v = v.replace(/\.\d+$/, '');
    v = v.toLowerCase();
    if (v.indexOf(':') !== -1) return normIPv6(v);
    return v;
  }

  /**
   * 成员名后缀归一化：ZDNS 导出时对重名记录会追加 `__1` / `___1` 这类后缀，
   * F5 侧同一 IP 的成员往往是不带后缀的原名。仅剥离「2 个及以上下划线 + 数字」结尾，
   * 避免误伤 `vs_xxx_01`（单个下划线）这类正常名称。
   */
  function memberBaseName(s) {
    return trim(s).replace(/_{2,}\d+$/, '');
  }

  /** 从 F5 destination 提取端口：IPv4 x.x.x.x:port，IPv6 x::x.port */
  function normPortFromDestination(s) {
    var v = trim(s);
    if (!v) return '';
    var colons = v.split(':').length - 1;
    var tail = colons >= 2 ? v.split('.').pop() : v.split(':').pop();
    return /^\d+$/.test(tail) ? tail : '0';
  }

  /** 按列名与出现次序定位列索引（F5 表有两个同名 type） */
  function colIndex(headers, name, occurrence) {
    var nth = occurrence || 0;
    var hits = [];
    for (var i = 0; i < headers.length; i++) {
      if (trim(headers[i]) === name) hits.push(i);
    }
    return hits.length > nth ? hits[nth] : -1;
  }

  function getByIndex(row, idx) {
    if (idx < 0 || idx >= row.length) return '';
    return trim(row[idx]);
  }

  /** F5 健康模板优先取 VS 监控，旧格式再回退到 pool monitor。 */
  function getF5Field(rec, name) {
    if (name === 'monitor') {
      var vsMonitor = getByIndex(rec['_row'], rec['_idx']['vs-monitor']);
      if (vsMonitor) return vsMonitor;
    }
    return getByIndex(rec['_row'], rec['_idx'][name]);
  }

  function buildIndex(headers, names) {
    var out = {};
    for (var i = 0; i < names.length; i++) {
      var pos = colIndex(headers, names[i], 0);
      if (pos < 0) throw new Error('表头缺少列：' + names[i]);
      out[names[i]] = pos;
    }
    return out;
  }

  /** 池主算法按对应分组归一；不同分组保持不同，兼容旧的单组 weighted 配置。 */
  function normalizePoolPrimaryAlgo(value, side, rules) {
    var groups = rules.poolPrimaryAlgoGroups;
    if (Array.isArray(groups) && groups.length) {
      for (var i = 0; i < groups.length; i++) {
        var values = groups[i][side] || [];
        for (var j = 0; j < values.length; j++) {
          if (String(values[j]).toLowerCase() === value) return 'algo-group-' + i;
        }
      }
      return value;
    }
    var legacy = side === 'z' ? rules.poolPrimaryAlgoZ : rules.poolPrimaryAlgoF;
    return legacy.indexOf(value) !== -1 ? 'weighted' : value;
  }

  /** 把两侧字段归一到 F5 取值域后比较；空值原样返回 */
  function normalizeLegacyValue(field, val, side, rules) {
    var v = trim(val);
    if (!v) return '';
    var low = v.toLowerCase();
    if (side === 'Z') {
      if (field === 'bool') return rules.boolMap[low] || low;
      if (field === 'frr') return rules.frrMap[low] || low;
      if (field === 'wideip_algo') return rules.wideipAlgoMap[low] || low;
      if (field === 'pool_primary_algo') return normalizePoolPrimaryAlgo(low, 'z', rules);
      if (field === 'pool_backup_algo') return rules.poolBackupAlgoMap[low] || low;
      if (field === 'hm_flag') return rules.hmFlagMap[low] || low;
    } else {
      if (field === 'pool_primary_algo') return normalizePoolPrimaryAlgo(low, 'f', rules);
    }
    if (field === 'type') return normType(v);
    if (field === 'port') {
      return side === 'F' ? normPortFromDestination(v) : (v || '0');
    }
    if (field === 'ttl') return v;
    return low;
  }

  function normalizeValue(field, val, side, rules) {
    var out = normalizeLegacyValue(field, val, side, rules);
    if (!out) return out;
    var key = String(out).toLowerCase();
    var maps = rules.valueMaps && rules.valueMaps[field] && rules.valueMaps[field][side];
    if (maps && Object.prototype.hasOwnProperty.call(maps, key)) key = String(maps[key]).toLowerCase();
    var groups = rules.equivalenceGroups && rules.equivalenceGroups[field];
    if (Array.isArray(groups)) {
      for (var i = 0; i < groups.length; i++) {
        if (groups[i].indexOf(key) !== -1) return 'group:' + groups[i].slice().sort(cmpStr).join('|');
      }
    }
    return key;
  }

  /** 严格池名关系：只有命中配置的 AAAA 后缀 / test6 映射才等价，不再按成员集合判同池 */
  function poolNameRelation(zpool, fpool, ztype, rules) {
    return ZdnsF5Rules.analyzePoolNamePair(zpool, fpool, ztype, rules).relation;
  }

  function parseZdns(parsed, rules) {
    var headers = parsed.headers, rows = parsed.rows;
    var idx = buildIndex(headers, ZDNS_FIELDS);
    var extra = buildIndex(headers, ZDNS_EXTRA_FIELDS);
    ZdnsF5Rules.getCompareFields(rules).forEach(function (f) {
      if (extra[f[1]] === undefined && colIndex(headers, f[1]) >= 0) extra[f[1]] = colIndex(headers, f[1]);
    });
    var valid = [], noPool = [];
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r], lineno = r + 2;
      var head = {
        '行号': lineno,
        '域名': normDomain(getByIndex(row, idx['域名名称'])),
        '类型': normType(getByIndex(row, idx['域名类型'])),
        '启用': getByIndex(row, idx['域名是否启用']),
        '失败应答': getByIndex(row, idx['失败应答策略']),
        '域名算法': getByIndex(row, idx['域名负载均衡算法']),
        '池名': getByIndex(row, idx['地址池名称'])
      };
      if (!head['池名']) { noPool.push(head); continue; }
      var dc = getByIndex(row, idx['所属数据中心']);
      var mname = getByIndex(row, idx['成员名称']);
      var ip = normIp(getByIndex(row, idx['成员IP']));
      var rec = {
        '行号': lineno, '域名': head['域名'], '类型': head['类型'],
        '启用': head['启用'], '失败应答': head['失败应答'], '域名算法': head['域名算法'],
        '池名': head['池名'], '池类型': getByIndex(row, idx['地址池类型']),
        'TTL': getByIndex(row, idx['TTL']), '池主算法': getByIndex(row, idx['地址池主算法']),
        '池备算法': getByIndex(row, idx['地址池备算法']),
        'pool.hm_gool_flag': getByIndex(row, idx['pool.hm_gool_flag']),
        'member.ratio': getByIndex(row, idx['member.ratio']),
        '池启用': getByIndex(row, idx['地址池是否启用']),
        '数据中心': dc, '成员名称': mname, '成员IP': ip,
        '成员端口': getByIndex(row, idx['成员端口']),
        '健康检查模板': getByIndex(row, idx['服务成员健康检查模板']),
        '池成员启用': getByIndex(row, idx['地址池成员是否启用']),
        '服务成员启用': getByIndex(row, idx['服务成员是否启用']),
        '_emptyPool': !!parsed.emptyPoolIndexes && !!parsed.emptyPoolIndexes[r],
        '_row': row, '_idx': extra,
        '_bkey': [head['域名'], head['类型'], rules.dcMap[dc] || dc, memberBaseName(mname), ip]
      };
      valid.push(rec);
    }
    return { headers: headers, rows: rows, valid: valid, no_pool: noPool, raw_count: rows.length };
  }

  function parseF5(parsed, rules) {
    var headers = parsed.headers, rows = parsed.rows;
    var idx = buildIndex(headers, F5_FIELDS);
    idx['pool-type'] = colIndex(headers, 'type', 1);
    if (idx['pool-type'] < 0) throw new Error('表头缺少第 2 次出现的 type 列（pool type）');
    var extra = buildIndex(headers, F5_EXTRA_FIELDS);
    extra['type'] = idx['pool-type'];
    ZdnsF5Rules.getCompareFields(rules).forEach(function (f) {
      if (extra[f[2]] === undefined) {
        var pos = f[2] === 'type' ? idx['pool-type'] : colIndex(headers, f[2]);
        if (pos >= 0) extra[f[2]] = pos;
      }
    });
    var valid = [], noPool = [], ratioZero = [];
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r], lineno = r + 2;
      var head = {
        '行号': lineno,
        '域名': normDomain(getByIndex(row, idx['wideip'])),
        '类型': normType(getByIndex(row, idx['type'])),
        '启用': getByIndex(row, idx['wideip-State']),
        '失败应答': getByIndex(row, idx['failure-rcode-response']),
        '域名算法': getByIndex(row, idx['pool-lb-mode']),
        '池名': getByIndex(row, idx['pool-name'])
      };
      if (!head['池名']) { noPool.push(head); continue; }
      var ratio = getByIndex(row, idx['pool-member-ratio']);
      var dest = getByIndex(row, idx['destination']);
      var dc = getByIndex(row, idx['datacenter']);
      var mname = getByIndex(row, idx['vs-name']);
      var serverName = getByIndex(row, idx['server-name']);
      var ip = normIp(dest);
      if (rules.options.excludeRatioZero && ratio === '0') {
        ratioZero.push({
          '行号': lineno, '域名': head['域名'], '类型': head['类型'],
          '池名': head['池名'], '数据中心': dc, '成员名称': mname, '成员IP': ip
        });
        continue;
      }
      var rec = {
        '行号': lineno, '域名': head['域名'], '类型': head['类型'],
        '启用': head['启用'], '失败应答': head['失败应答'], '域名算法': head['域名算法'],
        '池名': head['池名'], '池类型': getByIndex(row, idx['pool-type']),
        'TTL': getByIndex(row, idx['ttl']), '池主算法': getByIndex(row, idx['load-balancing-mode']),
        '池备算法': getByIndex(row, idx['alternate-mode']),
        'fallback-mode': getByIndex(row, idx['fallback-mode']),
        'Verify Member Availability': getByIndex(row, idx['Verify Member Availability']),
        'pool-member-ratio': ratio, '池启用': getByIndex(row, idx['pool-State']),
        '数据中心': dc, '成员名称': mname, '成员IP': ip,
        '成员端口': normPortFromDestination(dest),
        '健康检查模板': getByIndex(row, extra['vs-monitor']) || getByIndex(row, idx['monitor']),
        '池成员启用': getByIndex(row, idx['member-status']),
        '服务成员启用': getByIndex(row, idx['server-State']),
        'VS状态': getByIndex(row, idx['vs-status']),
        'vs-ip：port': getByIndex(row, idx['vs-ip：port']),
        '_emptyPool': !dest && !mname && !serverName,
        '_row': row, '_idx': extra,
        '_bkey': [head['域名'], head['类型'], dc, memberBaseName(mname), ip]
      };
      valid.push(rec);
    }
    return { headers: headers, rows: rows, valid: valid, no_pool: noPool,
      ratio_zero: ratioZero, raw_count: rows.length };
  }

  /** 按业务键分组 + 组内按池名与行号稳定排序，产出带组内序号的映射 */
  function alignRecords(records) {
    var groups = {};
    var i;
    for (i = 0; i < records.length; i++) {
      var key = records[i]['_bkey'].join('\0');
      if (!groups[key]) groups[key] = [];
      groups[key].push(records[i]);
    }
    for (key in groups) {
      if (!Object.prototype.hasOwnProperty.call(groups, key)) continue;
      groups[key].sort(function (a, b) {
        var c = cmpStr(a['池名'], b['池名']);
        return c !== 0 ? c : a['行号'] - b['行号'];
      });
    }
    return groups;
  }

  /** ZDNS 无 VS：F5 server 与 vs 任一 disabled 即服务成员禁用 */
  function jointServerVsState(serverState, vsStatus) {
    var a = serverState.toLowerCase(), b = vsStatus.toLowerCase();
    return (a === 'disabled' || b === 'disabled') ? 'disabled' : 'enabled';
  }

  function baseOf(key, seq, z, f) {
    var parts = key.split('\0');
    var out = {
      '域名': parts[0], '类型': parts[1], '数据中心': parts[2],
      '成员名称': parts[3], '成员IP': parts[4], '组内序号': seq
    };
    out['ZDNS行号'] = z ? z['行号'] : '';
    out['F5行号'] = f ? f['行号'] : '';
    out['ZDNS池名'] = z ? z['池名'] : '';
    out['F5池名'] = f ? f['池名'] : '';
    return out;
  }

  /** 按行级业务键逐项比对属性，并生成 server/vs 联合状态与池名映射明细 */
  function compare(zgroups, fgroups, rules, poolMap) {
    var allKeys = [];
    var map = {};
    var key;
    for (key in zgroups) {
      if (Object.prototype.hasOwnProperty.call(zgroups, key)) { allKeys.push(key); map[key] = true; }
    }
    for (key in fgroups) {
      if (Object.prototype.hasOwnProperty.call(fgroups, key) && !map[key]) { allKeys.push(key); map[key] = true; }
    }
    allKeys.sort(cmpStr);

    var onlyZ = [], onlyF = [], same = [], diff = [], poolMapRows = [], svRows = [];
    var fields = ZdnsF5Rules.getCompareFields(rules);
    var pending = {};
    var i, j;
    for (i = 0; i < rules.pendingFields.length; i++) pending[rules.pendingFields[i]] = true;

    for (i = 0; i < allKeys.length; i++) {
      key = allKeys[i];
      var zl = zgroups[key] || [], fl = fgroups[key] || [];
      var max = Math.max(zl.length, fl.length);
      for (var seq = 1; seq <= max; seq++) {
        var z = zl[seq - 1] || null, f = fl[seq - 1] || null;
        var base = baseOf(key, seq, z, f);
        if (!z || !f) {
          if (!(z && z['_emptyPool']) && !(f && f['_emptyPool'])) (z ? onlyZ : onlyF).push(base);
          continue;
        }
        if (z['_emptyPool'] || f['_emptyPool']) continue;
        var zpool = z['池名'], fpool = f['池名'];
        var rel = poolNameRelation(zpool, fpool, base['类型'], rules);
        if (zpool !== fpool) {
          var pm = {};
          for (var p in base) if (Object.prototype.hasOwnProperty.call(base, p)) pm[p] = base[p];
          pm['命名关系'] = rel;
          poolMapRows.push(pm);
        }

        var serverState = getByIndex(f['_row'], f['_idx']['server-State']);
        var vsStatus = getByIndex(f['_row'], f['_idx']['vs-status']);
        var joint = jointServerVsState(serverState, vsStatus);
        var dest = getByIndex(f['_row'], f['_idx']['destination']);
        var vsIpPort = getByIndex(f['_row'], f['_idx']['vs-ip：port']);
        var zSvc = getByIndex(z['_row'], z['_idx']['服务成员是否启用']);
        var sv = {};
        for (var s in base) if (Object.prototype.hasOwnProperty.call(base, s)) sv[s] = base[s];
        sv['F5 server-State'] = serverState;
        sv['F5 vs-status'] = vsStatus;
        sv['server+vs联合判定'] = joint;
        sv['ZDNS服务成员是否启用'] = zSvc;
        sv['联合状态一致'] = normalizeValue('bool', zSvc, 'Z', rules) === joint ? '一致' : '不一致';
        sv['F5 destination'] = dest;
        sv['F5 vs-ip：port'] = vsIpPort;
        sv['destination与vs-ip一致'] = dest === vsIpPort ? '一致' : '不一致';
        svRows.push(sv);

        var diffs = [], details = {};
        for (j = 0; j < fields.length; j++) {
          var label = fields[j][0], zcol = fields[j][1], fcol = fields[j][2], norm = fields[j][3];
          var rawZ = getByIndex(z['_row'], z['_idx'][zcol]);
          var rawF, zv, fv;
          if (norm === 'server_vs_state') {
            rawF = 'server=' + serverState + ' / vs=' + vsStatus;
            zv = normalizeValue('bool', rawZ, 'Z', rules);
            fv = joint;
          } else {
            rawF = getF5Field(f, fcol);
            zv = normalizeValue(norm, rawZ, 'Z', rules);
            fv = normalizeValue(norm, rawF, 'F', rules);
          }
          details[label + '(ZDNS)'] = rawZ;
          details[label + '(F5)'] = rawF;
          // F5 TTL 为空表示未单独配置（沿用全局默认），不判差异，但仍展示原值。
          if (label === 'TTL' && rawF === '' && rules.options.ignoreF5BlankTtl) continue;
          if (zv !== fv) diffs.push(label);
        }
        if (diffs.length) {
          var d = {};
          for (var q in base) if (Object.prototype.hasOwnProperty.call(base, q)) d[q] = base[q];
          var hasPending = false;
          for (j = 0; j < diffs.length; j++) if (pending[diffs[j]]) hasPending = true;
          d['差异字段'] = diffs.join('、');
          d['含待确认映射'] = hasPending ? '是' : '否';
          for (var t in details) if (Object.prototype.hasOwnProperty.call(details, t)) d[t] = details[t];
          diff.push(d);
        } else {
          var sm = {};
          for (var u in base) if (Object.prototype.hasOwnProperty.call(base, u)) sm[u] = base[u];
          sm['命名关系'] = rel;
          same.push(sm);
        }
      }
    }
    return {
      same: same, diff: diff, only_z: onlyZ, only_f: onlyF,
      pool_map_rows: poolMapRows, sv_rows: svRows
    };
  }

  /** 池级相同：同一 (域名,类型) 下「成员名称/IP/端口」集合一致即同一地址池 */
  function analyzePools(zdns, f5, rules, poolMap) {
    function build(records) {
      var pools = {};
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        var dt = rec['域名'] + '\0' + rec['类型'];
        if (!pools[dt]) pools[dt] = {};
        var pname = rec['池名'];
        if (!pools[dt][pname]) pools[dt][pname] = {};
        if (rec['_emptyPool']) continue;
        var member = [memberBaseName(rec['成员名称']), normIp(rec['成员IP']), String(rec['成员端口'] || '0')].join('/');
        pools[dt][pname][member] = true;
      }
      return pools;
    }
    var zp = build(zdns['valid']), fp = build(f5['valid']);
    var dts = {}, dt;
    for (dt in zp) if (Object.prototype.hasOwnProperty.call(zp, dt)) dts[dt] = true;
    for (dt in fp) if (Object.prototype.hasOwnProperty.call(fp, dt)) dts[dt] = true;
    var dtKeys = objKeysSorted(dts);
    var pairs = [], onlyZ = [], onlyF = [], memberDiffs = [];
    var zPoolCount = 0, fPoolCount = 0;
    for (dt in zp) if (Object.prototype.hasOwnProperty.call(zp, dt)) zPoolCount += Object.keys(zp[dt]).length;
    for (dt in fp) if (Object.prototype.hasOwnProperty.call(fp, dt)) fPoolCount += Object.keys(fp[dt]).length;

    for (var di = 0; di < dtKeys.length; di++) {
      dt = dtKeys[di];
      var sep = dt.indexOf('\0');
      var dom = dt.slice(0, sep), typ = dt.slice(sep + 1);
      var zNames = objKeysSorted(zp[dt] || {}), fNames = objKeysSorted(fp[dt] || {});
      var usedZ = {}, usedF = {};
      var addPair = function (zname, fname) {
        var zm = objKeysSorted(zp[dt][zname]), fm = objKeysSorted(fp[dt][fname]);
        var zset = {}, fset = {}, zo = [], fo = [], ii;
        for (ii = 0; ii < zm.length; ii++) zset[zm[ii]] = true;
        for (ii = 0; ii < fm.length; ii++) fset[fm[ii]] = true;
        for (ii = 0; ii < zm.length; ii++) if (!fset[zm[ii]]) zo.push(zm[ii]);
        for (ii = 0; ii < fm.length; ii++) if (!zset[fm[ii]]) fo.push(fm[ii]);
        var rel = poolNameRelation(zname, fname, typ, rules);
        var rec = {
          '域名': dom, '类型': typ, 'ZDNS池名': zname, 'F5池名': fname,
          '成员数': Math.min(zm.length, fm.length), '命名关系': rel
        };
        pairs.push(rec);
        if (zo.length || fo.length) {
          memberDiffs.push({
            '域名': dom, '类型': typ, 'ZDNS池名': zname, 'F5池名': fname,
            'ZDNS成员数': zm.length, 'F5成员数': fm.length,
            '仅ZDNS成员': zo.join('; '), '仅F5成员': fo.join('; '), '命名关系': rel
          });
        }
      };
      // 第一轮：池名字面相同优先，避免归一化造成多对一歧义
      for (var zi = 0; zi < zNames.length; zi++) {
        var zn = zNames[zi];
        if (fp[dt] && fp[dt][zn]) {
          usedZ[zn] = true; usedF[zn] = true; addPair(zn, zn);
        }
      }
      // 第二轮：仅按配置的池名归一化规则一对一配对
      for (zi = 0; zi < zNames.length; zi++) {
        zn = zNames[zi];
        if (usedZ[zn]) continue;
        for (var fi = 0; fi < fNames.length; fi++) {
          var fn = fNames[fi];
          if (usedF[fn]) continue;
          if (ZdnsF5Rules.analyzePoolNamePair(zn, fn, typ, rules).equivalent) {
            usedZ[zn] = true; usedF[fn] = true; addPair(zn, fn); break;
          }
        }
      }
      for (zi = 0; zi < zNames.length; zi++) {
        zn = zNames[zi];
        if (!usedZ[zn]) {
          var zms = objKeysSorted(zp[dt][zn]);
          onlyZ.push({ '域名': dom, '类型': typ, 'ZDNS池名': zn,
            '成员数': zms.length, '成员明细': zms.join('; ') });
        }
      }
      for (fi = 0; fi < fNames.length; fi++) {
        fn = fNames[fi];
        if (!usedF[fn]) {
          var fms = objKeysSorted(fp[dt][fn]);
          onlyF.push({ '域名': dom, '类型': typ, 'F5池名': fn,
            '成员数': fms.length, '成员明细': fms.join('; ') });
        }
      }
    }
    return {
      pairs: pairs, only_z: onlyZ, only_f: onlyF, member_diffs: memberDiffs,
      z_pool_count: zPoolCount, f_pool_count: fPoolCount
    };
  }

  /**
   * 逐池成员数量对照：解释 F5「池内挂接多条、ratio=0 屏蔽」与 ZDNS 单条成员的关系；
   * 同时找出 ratio=0 占位中在 ZDNS 完全没有归属的 IP（提示，不改配置差异口径）。
   */
  function analyzePoolMembership(zdns, f5, rules, poolRes) {
    var fAll = {}, fValid = {}, shielded = {}, zValid = {}, zKey = {};
    var i, rec, k;
    for (i = 0; i < f5['valid'].length; i++) {
      rec = f5['valid'][i];
      if (rec['_emptyPool']) continue;
      k = [rec['域名'], rec['类型'], rec['池名']].join('\0');
      fAll[k] = (fAll[k] || 0) + 1;
      fValid[k] = (fValid[k] || 0) + 1;
    }
    for (i = 0; i < f5['ratio_zero'].length; i++) {
      rec = f5['ratio_zero'][i];
      k = [rec['域名'], rec['类型'], rec['池名']].join('\0');
      fAll[k] = (fAll[k] || 0) + 1;
      if (!shielded[k]) shielded[k] = [];
      shielded[k].push((rec['数据中心'] || '') + ':' + rec['成员IP']);
    }
    for (i = 0; i < zdns['valid'].length; i++) {
      rec = zdns['valid'][i];
      if (rec['_emptyPool']) continue;
      k = [rec['域名'], rec['类型'], rec['池名']].join('\0');
      zValid[k] = (zValid[k] || 0) + 1;
      var zk = [rec['域名'], rec['类型'], rules.dcMap[rec['数据中心']] || rec['数据中心'], rec['成员IP']].join('\0');
      zKey[zk] = true;
    }
    var f2z = {}, z2f = {};
    for (i = 0; i < poolRes['pairs'].length; i++) {
      var p = poolRes['pairs'][i];
      var pk = [p['域名'], p['类型'], p['F5池名']].join('\0');
      var zk2 = [p['域名'], p['类型'], p['ZDNS池名']].join('\0');
      f2z[pk] = p['ZDNS池名'];
      z2f[zk2] = true;
    }
    var countRows = [['域名', '类型', 'F5池名', 'ZDNS池名', 'F5挂接数', 'F5有效数',
      'ZDNS成员数', '被屏蔽数', '被屏蔽IP明细（数据中心:IP）', '有效数与ZDNS是否相同']];
    var keys = Object.keys(fAll).sort(cmpStr);
    var shieldedPools = 0;
    for (i = 0; i < keys.length; i++) {
      k = keys[i];
      var parts = k.split('\0');
      var total = fAll[k], valid = fValid[k] || 0;
      var zp = f2z[k] || '';
      var zc = zp ? (zValid[[parts[0], parts[1], zp].join('\0')] || 0) : 0;
      var shield = shielded[k] || [];
      if (shield.length) shieldedPools++;
      countRows.push([parts[0], parts[1], parts[2], zp, total, valid, zc, shield.length,
        shield.slice().sort(cmpStr).join('; '), valid === zc ? '相同' : '不相同']);
    }
    // 仅 ZDNS 存在的池（F5 无对应有效池）
    var zOnlyKeys = Object.keys(zValid).filter(function (s) {
      return !z2f[s];
    }).sort(cmpStr);
    for (i = 0; i < zOnlyKeys.length; i++) {
      var zp2 = zOnlyKeys[i].split('\0');
      countRows.push([zp2[0], zp2[1], '', zp2[2], 0, 0, zValid[zOnlyKeys[i]], 0, '', '不相同']);
    }

    var orphanRows = [['域名', '类型', 'F5池名', '数据中心', '成员名称', '成员IP', 'F5行号', '说明']];
    for (i = 0; i < f5['ratio_zero'].length; i++) {
      rec = f5['ratio_zero'][i];
      var ok = [rec['域名'], rec['类型'], rec['数据中心'], rec['成员IP']].join('\0');
      if (!zKey[ok]) {
        orphanRows.push([rec['域名'], rec['类型'], rec['池名'], rec['数据中心'],
          rec['成员名称'], rec['成员IP'], rec['行号'], 'ratio=0 不参与负载，且 ZDNS 无同域名+类型+数据中心+IP 归属']);
      }
    }
    return {
      countRows: countRows, orphanRows: orphanRows,
      shieldedPools: shieldedPools, orphanCount: orphanRows.length - 1
    };
  }

  function toRows(headers, records) {
    var out = [headers.slice()];
    for (var i = 0; i < records.length; i++) {
      var r = [];
      for (var j = 0; j < headers.length; j++) {
        var v = records[i][headers[j]];
        r.push(v === null || v === undefined ? '' : String(v));
      }
      out.push(r);
    }
    return out;
  }

  /** 计数排序：次数降序，同次数按首次出现顺序 */
  function sortedCounter(counter) {
    var pairs = [];
    for (var k in counter) {
      if (Object.prototype.hasOwnProperty.call(counter, k)) pairs.push([k, counter[k]]);
    }
    pairs.sort(function (a, b) { return b[1] - a[1]; });
    return pairs;
  }

  function rowsFromMatrix(matrix) {
    return matrix.map(function (r) { return r.slice(); });
  }

  function objKeysSorted(obj) {
    var out = [];
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) out.push(k);
    return out.sort(cmpStr);
  }

  function arrEq(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  /**
   * 三层递进一致性校验：
   *   L1 域名层：同一「域名+类型」整域（不拆数据中心）引用的 pool 全集是否一致（按池等价关系，池名不同但成员相同判一致）；并列展示 ZDNS/F5 池名与引用池数
   *   L2 地址池层：逻辑池内有效 IP 集合（成员名称+IP+端口）与池级参数是否一致；并列展示 ZDNS/F5 池成员明细与归一化参数
   *   L3 IP 层：逐条有效成员的算法、健康探测、状态、成员权重等完整参数是否一致
   * 另生成「三层下钻结论树」，按 L1→L2→L3 标注首次不一致落点。
   */
  function analyzeLayers(zg, fg, rules, res, poolRes, poolMap) {
    var fields = ZdnsF5Rules.getCompareFields(rules);
    var domainLabels = ['域名启用', '失败应答策略', '域名负载均衡算法', '地址池类型'];
    var poolLabels = ['地址池类型', 'TTL', '地址池主算法', '地址池备算法', '地址池是否启用', '健康检查有效性'];
    var domainFields = fields.filter(function (f) { return domainLabels.indexOf(f[0]) !== -1; });
    var poolFields = fields.filter(function (f) { return poolLabels.indexOf(f[0]) !== -1; });
    var allKeys = [], k, i, j, seq;
    var seen = {};
    for (k in zg) if (Object.prototype.hasOwnProperty.call(zg, k) && !seen[k]) { allKeys.push(k); seen[k] = true; }
    for (k in fg) if (Object.prototype.hasOwnProperty.call(fg, k) && !seen[k]) { allKeys.push(k); seen[k] = true; }
    allKeys.sort(cmpStr);

    // 逐行字段取值（与 compare 同一归一口径）
    function rowValues(z, f, serverState, vsStatus) {
      var vals = {}, diffs = [];
      for (var fi = 0; fi < fields.length; fi++) {
        var label = fields[fi][0], zcol = fields[fi][1], fcol = fields[fi][2], norm = fields[fi][3];
        var rawZ = getByIndex(z['_row'], z['_idx'][zcol]);
        var rawF, zv, fv;
        if (norm === 'server_vs_state') {
          rawF = 'server=' + serverState + ' / vs=' + vsStatus;
          zv = normalizeValue('bool', rawZ, 'Z', rules);
          fv = jointServerVsState(serverState, vsStatus);
        } else {
          rawF = getF5Field(f, fcol);
          zv = normalizeValue(norm, rawZ, 'Z', rules);
          fv = normalizeValue(norm, rawF, 'F', rules);
        }
        vals[label + '(ZDNS)'] = rawZ;
        vals[label + '(F5)'] = rawF;
        if (label === 'TTL' && rawF === '' && rules.options.ignoreF5BlankTtl) continue;
        if (zv !== fv) diffs.push(label);
      }
      return { vals: vals, diffs: diffs };
    }

    /** 严格池名规则等价判定（不依赖 IP 成员对齐，保证 L1 独立于 L2） */
    function poolsEquivalentByName(zpool, fpool, typ) {
      return ZdnsF5Rules.analyzePoolNamePair(zpool, fpool, typ, rules).equivalent;
    }

    /** 把 F5 池名映射到 ZDNS 逻辑池名：只按配置的池名归一化规则，最后保留原池名 */
    function mapF5Pool(zp, fpool, typ) {
      for (var q = 0; q < zp.length; q++) {
        if (poolsEquivalentByName(zp[q], fpool, typ)) return zp[q];
      }
      return fpool;
    }

    // 预收集每个 (域名,类型) 下的 ZDNS 池名全集，供单侧行也能归一到逻辑池
    var zpByDt = {};
    for (i = 0; i < allKeys.length; i++) {
      var zl0 = zg[allKeys[i]] || [];
      for (j = 0; j < zl0.length; j++) {
        var dt0 = zl0[j]['域名'] + '\0' + zl0[j]['类型'];
        if (!zpByDt[dt0]) zpByDt[dt0] = {};
        zpByDt[dt0][zl0[j]['池名']] = true;
      }
    }

    // ---- L1 聚合：域名 + 类型（域名层不拆数据中心，整域看引用的 pool 全集） ----
    var l1 = {}, l3Rows = [], weightRows = [];
    for (i = 0; i < allKeys.length; i++) {
      k = allKeys[i];
      var zlist = zg[k] || [], flist = fg[k] || [];
      var n = Math.max(zlist.length, flist.length);
      for (seq = 1; seq <= n; seq++) {
        var z = zlist[seq - 1] || null, f = flist[seq - 1] || null;
        var base = baseOf(k, seq, z, f);
        var l1key = [base['域名'], base['类型']].join('\0');
        if (!l1[l1key]) {
          l1[l1key] = {
            '域名': base['域名'], '类型': base['类型'],
            zPools: {}, fPools: {}, zRows: [], fRows: [],
            logicalPools: {}, l3Bad: false
          };
        }
        var e = l1[l1key];
        if (z) { e.zPools[z['池名']] = true; e.zRows.push(z); }
        if (f) { e.fPools[f['池名']] = true; e.fRows.push(f); }
        if ((z && z['_emptyPool']) || (f && f['_emptyPool'])) {
          var emptyLogical = z ? z['池名'] : mapF5Pool(objKeysSorted(zpByDt[base['域名'] + '\0' + base['类型']] || {}), f['池名'], base['类型']);
          if (emptyLogical) e.logicalPools[emptyLogical] = true;
          continue;
        }

        // L3 明细行（含算法 / 健康探测 / 状态完整参数对照）
        var l3 = {};
        for (var b in base) if (Object.prototype.hasOwnProperty.call(base, b)) l3[b] = base[b];
        var rowStatus = '不一致', rowDiffs = '', vals = {};
        if (!z || !f) {
          rowDiffs = '单侧缺失';
        } else {
          var ss = getByIndex(f['_row'], f['_idx']['server-State']);
          var vs = getByIndex(f['_row'], f['_idx']['vs-status']);
          var rv = rowValues(z, f, ss, vs);
          vals = rv.vals;
          rowDiffs = rv.diffs.join('、');
          rowStatus = rv.diffs.length ? '不一致' : '一致';
        }
        l3['IP参数是否一致'] = rowStatus;
        l3['差异字段'] = rowDiffs;
        for (var vk in vals) if (Object.prototype.hasOwnProperty.call(vals, vk)) l3[vk] = vals[vk];
        var zWeight = z ? getByIndex(z['_row'], z['_idx']['member.ratio']) : '';
        var fWeight = f ? getByIndex(f['_row'], f['_idx']['pool-member-ratio']) : '';
        var weightHint = (z && f && zWeight !== fWeight)
          ? 'ZDNS member.ratio 与 F5 pool-member-ratio 不相同' : '';
        l3Rows.push(l3);
        if (rowStatus === '不一致') e.l3Bad = true;
        if (weightHint) {
          weightRows.push({
            '域名': base['域名'], '类型': base['类型'], '数据中心': base['数据中心'],
            '成员名称': base['成员名称'], '成员IP': base['成员IP'],
            'ZDNS池名': base['ZDNS池名'], 'F5池名': base['F5池名'],
            'ZDNS权重(member.ratio)': zWeight, 'F5权重(pool-member-ratio)': fWeight,
            '说明': '成员权重已纳入 IP 参数一致性判定：ZDNS member.ratio 对应 F5 pool-member-ratio'
          });
        }

        // 逻辑池归属：F5 池名归一到 ZDNS 逻辑池，保证两侧 IP 集合归到同一池
        var zLogical = z ? z['池名'] : '';
        var zpAll = objKeysSorted(zpByDt[base['域名'] + '\0' + base['类型']] || {});
        var fLogical = f ? mapF5Pool(zpAll, f['池名'], base['类型']) : '';
        var logical = zLogical || fLogical;
        if (logical) e.logicalPools[logical] = true;
      }
    }

    var l1Header = ['域名', '类型', 'ZDNS引用池数', 'F5引用池数', 'ZDNS池名', 'F5池名',
      '池名字面是否相同', '池调用是否一致', '命名关系', '域名启用(ZDNS)', '域名启用(F5)',
      '失败应答策略(ZDNS)', '失败应答策略(F5)', '域名负载均衡算法(ZDNS)', '域名负载均衡算法(F5)',
      'TTL(ZDNS)', 'TTL(F5)', '域名属性是否一致', '差异说明'];
    var l1Matrix = [l1Header];
    var l1Keys = objKeysSorted(l1);
    var l1Map = {};
    for (i = 0; i < l1Keys.length; i++) {
      var d1 = l1[l1Keys[i]];
      var zp = objKeysSorted(d1.zPools);
      var fp = objKeysSorted(d1.fPools);
      var fpMapped = {}, relTexts = {};
      for (j = 0; j < fp.length; j++) {
        var mappedPool = mapF5Pool(zp, fp[j], d1['类型']);
        fpMapped[mappedPool] = true;
        var matched = zp.indexOf(mappedPool) !== -1;
        var rel = matched ? poolNameRelation(mappedPool, fp[j], d1['类型'], rules)
          : '池名不同（未命中归一化规则）';
        relTexts[rel] = true;
      }
      var fpEq = objKeysSorted(fpMapped);
      var literalEq = arrEq(zp, fp) ? '相同' : '不相同';
      var callOk = arrEq(zp, fpEq);
      var callNote = '';
      if (!callOk) callNote = !zp.length ? '仅F5存在' : (!fp.length ? '仅ZDNS存在' : '调用池不相同');

      // 域名级属性独立校验（仅比较规则启用的域名字段，不依赖成员行对齐）
      var zAttr = {}, fAttr = {};
      for (j = 0; j < d1.zRows.length; j++) {
        for (var fi = 0; fi < domainFields.length; fi++) {
          var al = domainFields[fi][0];
          var av = getByIndex(d1.zRows[j]['_row'], d1.zRows[j]['_idx'][domainFields[fi][1]]);
          zAttr[al + '=' + normalizeValue(domainFields[fi][3], av, 'Z', rules)] = true;
        }
      }
      for (j = 0; j < d1.fRows.length; j++) {
        for (fi = 0; fi < domainFields.length; fi++) {
          var fl = domainFields[fi][0];
          var fv = getByIndex(d1.fRows[j]['_row'], d1.fRows[j]['_idx'][domainFields[fi][2]]);
          fAttr[fl + '=' + normalizeValue(domainFields[fi][3], fv, 'F', rules)] = true;
        }
      }
      var attrOk = arrEq(objKeysSorted(zAttr), objKeysSorted(fAttr));
      var zr = d1.zRows[0] || null, fr = d1.fRows[0] || null;
      var row1 = [
        d1['域名'], d1['类型'], zp.length, fp.length,
        zp.join('; '), fp.join('; '), literalEq, callOk ? '一致' : '不一致',
        objKeysSorted(relTexts).join('; ') || (zp.length && !fp.length ? '仅ZDNS' : '仅F5'),
        zr ? getByIndex(zr['_row'], zr['_idx']['域名是否启用']) : '',
        fr ? getByIndex(fr['_row'], fr['_idx']['wideip-State']) : '',
        zr ? getByIndex(zr['_row'], zr['_idx']['失败应答策略']) : '',
        fr ? getByIndex(fr['_row'], fr['_idx']['failure-rcode-response']) : '',
        zr ? getByIndex(zr['_row'], zr['_idx']['域名负载均衡算法']) : '',
        fr ? getByIndex(fr['_row'], fr['_idx']['pool-lb-mode']) : '',
        zr ? getByIndex(zr['_row'], zr['_idx']['TTL']) : '',
        fr ? getByIndex(fr['_row'], fr['_idx']['ttl']) : '',
        attrOk ? '一致' : '不一致', callNote
      ];
      l1Matrix.push(row1);
      l1Map[l1Keys[i]] = {
        row: row1, callOk: callOk, attrOk: attrOk,
        logicalPools: objKeysSorted(d1.logicalPools), l3Bad: d1.l3Bad
      };
    }

    // ---- L2 聚合：逻辑池内有效 IP 集合 + 池级参数 ----
    var l2 = {};
    for (i = 0; i < allKeys.length; i++) {
      k = allKeys[i];
      var p2 = k.split('\0');
      var zl2 = zg[k] || [], fl2 = fg[k] || [];
      var n2 = Math.max(zl2.length, fl2.length);
      for (seq = 1; seq <= n2; seq++) {
        var z2 = zl2[seq - 1] || null, f2 = fl2[seq - 1] || null;
        if (!z2 && !f2) continue;
        var b2 = baseOf(k, seq, z2, f2);
        var zPool = z2 ? z2['池名'] : '';
        var fPool = f2 ? f2['池名'] : '';
        var zpAll2 = objKeysSorted(zpByDt[b2['域名'] + '\0' + b2['类型']] || {});
        var logical2 = zPool || mapF5Pool(zpAll2, fPool, b2['类型']);
        var l2key = [b2['域名'], b2['类型'], logical2].join('\0');
        if (!l2[l2key]) {
          l2[l2key] = {
            '域名': b2['域名'], '类型': b2['类型'], 'ZDNS池名': zPool, 'F5池名': fPool,
            zMembers: {}, fMembers: {}, zParams: {}, fParams: {}, dcs: {}
          };
        }
        var p = l2[l2key];
        p.dcs[b2['数据中心']] = true;
        if (!p['ZDNS池名'] && zPool) p['ZDNS池名'] = zPool;
        if (!p['F5池名'] && fPool) p['F5池名'] = fPool;
        if (z2 && !z2['_emptyPool']) {
          var zm = [b2['成员名称'], b2['成员IP'], String(z2['成员端口'] || '0')].join('/');
          p.zMembers[zm] = true;
        }
        if (f2 && !f2['_emptyPool']) {
          var fm = [b2['成员名称'], b2['成员IP'], String(f2['成员端口'] || '0')].join('/');
          p.fMembers[fm] = true;
        }
        if (z2 && f2) {
          var ss3 = getByIndex(f2['_row'], f2['_idx']['server-State']);
          var vs3 = getByIndex(f2['_row'], f2['_idx']['vs-status']);
          var rv3 = rowValues(z2, f2, ss3, vs3);
          for (j = 0; j < poolFields.length; j++) {
            var flab = poolFields[j][0];
            var zv3 = rv3.vals[flab + '(ZDNS)'], fv3 = rv3.vals[flab + '(F5)'];
            if (flab === 'TTL' && !fv3 && rules.options.ignoreF5BlankTtl) continue;
            p.zParams[flab + '=' + normalizeValue(poolFields[j][3], zv3, 'Z', rules)] = true;
            p.fParams[flab + '=' + normalizeValue(poolFields[j][3], fv3, 'F', rules)] = true;
          }
        }
      }
    }
    var l2ParamLabels = poolFields.map(function (f) { return f[0]; });
    var l2Header = ['域名', '类型', 'ZDNS池名', 'F5池名', '覆盖数据中心',
      'ZDNS有效成员数', 'F5有效成员数',
      'ZDNS池成员(成员名称/IP/端口)', 'F5池成员(成员名称/IP/端口)',
      'IP集合是否一致', '仅ZDNS存在(成员名称/IP/端口)', '仅F5存在(成员名称/IP/端口)'];
    for (j = 0; j < l2ParamLabels.length; j++) {
      l2Header.push(l2ParamLabels[j] + '(ZDNS归一)');
      l2Header.push(l2ParamLabels[j] + '(F5归一)');
    }
    l2Header.push('池级参数是否一致', '池级参数差异');
    var l2Matrix = [l2Header];
    var l2Keys = objKeysSorted(l2);
    var l2Map = {};
    for (i = 0; i < l2Keys.length; i++) {
      var pp = l2[l2Keys[i]];
      var zms = objKeysSorted(pp.zMembers), fms = objKeysSorted(pp.fMembers);
      var zSet2 = {}, fSet2 = {};
      for (j = 0; j < zms.length; j++) zSet2[zms[j]] = true;
      for (j = 0; j < fms.length; j++) fSet2[fms[j]] = true;
      var zOnly2 = [], fOnly2 = [];
      for (j = 0; j < zms.length; j++) if (!fSet2[zms[j]]) zOnly2.push(zms[j]);
      for (j = 0; j < fms.length; j++) if (!zSet2[fms[j]]) fOnly2.push(fms[j]);
      var ipOk = arrEq(zms, fms);
      var zp2 = objKeysSorted(pp.zParams), fp2 = objKeysSorted(pp.fParams);
      var paramDiff = [];
      // 池级参数必须比较「全体成员的有效取值集合」，不能只保留最后一个值。
      // 例如池内同时出现 TTL=30 与 TTL=300 时，展示 30 / 300 并判为与仅 30 的池不同。
      function collectParamValues(list) {
        var out = {}, name, parts;
        for (var pi = 0; pi < list.length; pi++) {
          parts = list[pi].split('=');
          name = parts.shift();
          if (!out[name]) out[name] = {};
          out[name][parts.join('=')] = true;
        }
        var result = {};
        for (name in out) {
          if (Object.prototype.hasOwnProperty.call(out, name)) {
            result[name] = objKeysSorted(out[name]).join(' / ');
          }
        }
        return result;
      }
      var zParamMap = collectParamValues(zp2), fParamMap = collectParamValues(fp2);
      var paramNames = {};
      for (var pn in zParamMap) if (Object.prototype.hasOwnProperty.call(zParamMap, pn)) paramNames[pn] = true;
      for (pn in fParamMap) if (Object.prototype.hasOwnProperty.call(fParamMap, pn)) paramNames[pn] = true;
      var pNames = objKeysSorted(paramNames);
      for (j = 0; j < pNames.length; j++) {
        if (pNames[j] === 'TTL' && fParamMap[pNames[j]] === undefined &&
            rules.options.ignoreF5BlankTtl) continue;
        if (zParamMap[pNames[j]] !== fParamMap[pNames[j]]) {
          paramDiff.push(pNames[j] + ':' + (zParamMap[pNames[j]] === undefined ? '缺失' : zParamMap[pNames[j]]) +
            ' vs ' + (fParamMap[pNames[j]] === undefined ? '缺失' : fParamMap[pNames[j]]));
        }
      }
      var paramsOk = paramDiff.length === 0;
      var r2 = [
        pp['域名'], pp['类型'], pp['ZDNS池名'], pp['F5池名'], objKeysSorted(pp.dcs).join('; '),
        zms.length, fms.length, zms.join('; '), fms.join('; '),
        ipOk ? '一致' : '不一致', zOnly2.join('; '), fOnly2.join('; ')
      ];
      for (j = 0; j < l2ParamLabels.length; j++) {
        var pl = l2ParamLabels[j];
        r2.push(zParamMap[pl] === undefined ? '缺失' : zParamMap[pl]);
        r2.push(fParamMap[pl] === undefined ? '缺失' : fParamMap[pl]);
      }
      r2.push(paramsOk ? '一致' : '不一致', paramDiff.join('; '));
      l2Matrix.push(r2);
      l2Map[l2Keys[i]] = { ipOk: ipOk, paramsOk: paramsOk };
    }

    // ---- 三层下钻结论树（域名层不拆数据中心，主键 域名+类型） ----
    var treeMatrix = [['域名', '类型', 'L1_调用pool是否一致', 'L1_域名属性是否一致',
      'L1_引用池数(Z/F)', 'L1_池名映射类型', 'L2_池IP集合是否一致', 'L2_池级参数是否一致',
      'L3_IP参数是否一致', '首次不一致层级', '最终结论']];
    var stats = {
      l1Total: l1Keys.length, l1Ok: 0, l1Bad: 0,
      l2Total: l2Keys.length, l2Ok: 0, l2Bad: 0,
      l3Total: l3Rows.length, l3Ok: 0, l3Bad: 0,
      treeTotal: l1Keys.length, treeOk: 0, treeBad: 0, firstL1: 0, firstL2: 0, firstL3: 0,
      weightDiff: weightRows.length
    };
    var l1CallIdx = l1Header.indexOf('池调用是否一致');
    var l2IpIdx = l2Header.indexOf('IP集合是否一致');
    var l2ParamIdx = l2Header.indexOf('池级参数是否一致');
    for (i = 1; i < l1Matrix.length; i++) if (l1Matrix[i][l1CallIdx] === '一致') stats.l1Ok++; else stats.l1Bad++;
    for (i = 1; i < l2Matrix.length; i++) {
      if (l2Matrix[i][l2IpIdx] === '一致' && l2Matrix[i][l2ParamIdx] === '一致') stats.l2Ok++; else stats.l2Bad++;
    }
    for (i = 0; i < l3Rows.length; i++) {
      if (l3Rows[i]['IP参数是否一致'] === '一致') stats.l3Ok++; else stats.l3Bad++;
    }
    for (i = 0; i < l1Keys.length; i++) {
      var t = l1Map[l1Keys[i]];
      var l2OkAll = true, l2ParamAll = true;
      for (j = 0; j < t.logicalPools.length; j++) {
        var l2k = [t.row[0], t.row[1], t.logicalPools[j]].join('\0');
        if (!l2Map[l2k] || !l2Map[l2k].ipOk) l2OkAll = false;
        if (!l2Map[l2k] || !l2Map[l2k].paramsOk) l2ParamAll = false;
      }
      if (!t.logicalPools.length) { l2OkAll = false; l2ParamAll = false; }
      var l2Reached = t.callOk ? (l2OkAll && l2ParamAll ? '一致' : '不一致') : '未下钻';
      var l3Reached = (t.callOk && l2OkAll && l2ParamAll) ? (t.l3Bad ? '不一致' : '一致') : '未下钻';
      var first = (!t.callOk || !t.attrOk) ? 'L1' :
        (!l2OkAll || !l2ParamAll) ? 'L2' : (t.l3Bad ? 'L3' : '无');
      if (first === 'L1') stats.firstL1++;
      else if (first === 'L2') stats.firstL2++;
      else if (first === 'L3') stats.firstL3++;
      if (first === '无') stats.treeOk++; else stats.treeBad++;
      treeMatrix.push([
        t.row[0], t.row[1],
        t.callOk ? '一致' : '不一致', t.attrOk ? '一致' : '不一致',
        t.row[2] + ' / ' + t.row[3], t.row[8], l2Reached,
        t.callOk ? (l2ParamAll ? '一致' : '不一致') : '未下钻',
        l3Reached, first, first === '无' ? '一致' : '不一致'
      ]);
    }

    var l3Header = BASE_HEADER.concat(['IP参数是否一致', '差异字段']);
    for (i = 0; i < fields.length; i++) {
      l3Header.push(fields[i][0] + '(ZDNS)');
      l3Header.push(fields[i][0] + '(F5)');
    }
    var l3Matrix = [l3Header];
    for (i = 0; i < l3Rows.length; i++) {
      var r3 = [], h3 = l3Header;
      for (j = 0; j < h3.length; j++) {
        var v3 = l3Rows[i][h3[j]];
        r3.push(v3 === null || v3 === undefined ? '' : String(v3));
      }
      l3Matrix.push(r3);
    }
    var weightMatrix = [['域名', '类型', '数据中心', '成员名称', '成员IP', 'ZDNS池名', 'F5池名',
      'ZDNS权重(member.ratio)', 'F5权重(pool-member-ratio)', '说明']];
    for (i = 0; i < weightRows.length; i++) {
      var wr = weightRows[i], wrow = [];
      for (j = 0; j < weightMatrix[0].length; j++) {
        var wv = wr[weightMatrix[0][j]];
        wrow.push(wv === null || wv === undefined ? '' : String(wv));
      }
      weightMatrix.push(wrow);
    }

    return {
      tables: {
        'L1_域名调用pool一致性': l1Matrix,
        'L2_地址池IP集合一致性': l2Matrix,
        'L3_IP参数一致性': l3Matrix,
        '三层下钻结论树': treeMatrix,
        'L3_权重差异提示': weightMatrix
      },
      stats: stats
    };
  }

  /**
   * 主入口：解析 → 对齐 → 校验 → 生成报告表
   * @param {string} zdnsText
   * @param {string} f5Text
   * @param {Object} [rulesInput]
   * @param {Object} [poolMap]
   * @param {Object} [fileNames] - { zdns, f5 }，写入汇总表便于归档
   * @returns {{tables: Object, stats: Object, rules: Object}}
   */
  function run(zdnsText, f5Text, rulesInput, poolMap, fileNames, formats) {
    var rules = ZdnsF5Rules.normalizeRules(rulesInput);
    poolMap = poolMap || {};
    // 兼容 CLI --pool-map：显式映射并入统一池名规则，启用 test6Map 通道
    var hasPoolMap = false;
    for (var pmKey in poolMap) {
      if (Object.prototype.hasOwnProperty.call(poolMap, pmKey)) { hasPoolMap = true; break; }
    }
    if (hasPoolMap) {
      rules.poolNameRules.enableTest6Map = true;
      for (pmKey in poolMap) {
        if (Object.prototype.hasOwnProperty.call(poolMap, pmKey)) {
          rules.poolNameRules.test6Map[pmKey] = String(poolMap[pmKey]);
        }
      }
    }
    formats = formats || {};
    var zParsed, fParsed;
    if (formats.zdns === 'json') {
      if (typeof ZdnsF5Adapters === 'undefined') throw new Error('ZDNS JSON 适配器未加载');
      zParsed = ZdnsF5Adapters.zdnsJson(zdnsText);
    } else {
      zParsed = BocCsv.parse(zdnsText);
    }
    if (formats.f5 === 'conf') {
      if (typeof ZdnsF5Adapters === 'undefined') throw new Error('F5 CONF 适配器未加载');
      fParsed = ZdnsF5Adapters.f5Conf(f5Text);
    } else {
      fParsed = BocCsv.parse(f5Text);
    }
    var zdns = parseZdns(zParsed, rules);
    var f5 = parseF5(fParsed, rules);
    var zg = alignRecords(zdns['valid']);
    var fg = alignRecords(f5['valid']);
    var res = compare(zg, fg, rules, poolMap);
    var poolRes = analyzePools(zdns, f5, rules, poolMap);
    var memberCount = analyzePoolMembership(zdns, f5, rules, poolRes);
    var layerRes = analyzeLayers(zg, fg, rules, res, poolRes, poolMap);
    var ls = layerRes.stats;

    var totalKeys = 0, k;
    for (k in zg) if (Object.prototype.hasOwnProperty.call(zg, k)) totalKeys += Math.max(zg[k].length, (fg[k] || []).length);
    for (k in fg) if (Object.prototype.hasOwnProperty.call(fg, k) && !zg[k] && !fg[k].every(function (r) { return r['_emptyPool']; })) totalKeys += fg[k].length;

    var diffFields = {};
    for (var i = 0; i < res['diff'].length; i++) {
      var fields = res['diff'][i]['差异字段'].split('、');
      for (var j = 0; j < fields.length; j++) {
        diffFields[fields[j]] = (diffFields[fields[j]] || 0) + 1;
      }
    }
    var relCounter = {};
    for (i = 0; i < poolRes['pairs'].length; i++) {
      var rel = poolRes['pairs'][i]['命名关系'];
      relCounter[rel] = (relCounter[rel] || 0) + 1;
    }

    // 无池域名状态核对
    var noPoolZ = {}, noPoolF = {};
    for (i = 0; i < zdns['no_pool'].length; i++) noPoolZ[zdns['no_pool'][i]['域名']] = zdns['no_pool'][i];
    for (i = 0; i < f5['no_pool'].length; i++) noPoolF[f5['no_pool'][i]['域名']] = f5['no_pool'][i];
    var noPoolRows = [['域名', 'ZDNS类型', 'ZDNS启用', 'ZDNS失败应答',
      'F5类型', 'F5启用', 'F5失败应答', '状态是否一致']];
    var noPoolDomains = [];
    for (k in noPoolZ) if (Object.prototype.hasOwnProperty.call(noPoolZ, k)) noPoolDomains.push(k);
    for (k in noPoolF) if (Object.prototype.hasOwnProperty.call(noPoolF, k) && !noPoolZ[k]) noPoolDomains.push(k);
    noPoolDomains.sort(cmpStr);
    for (i = 0; i < noPoolDomains.length; i++) {
      var dom = noPoolDomains[i], zr = noPoolZ[dom], fr = noPoolF[dom];
      var zFrr = zr ? (rules.frrMap[zr['失败应答'].toLowerCase()] || zr['失败应答']) : '';
      var flag = (zr && fr && normType(zr['类型']) === fr['类型'] &&
        rules.boolMap[zr['启用'].toLowerCase()] === fr['启用'] && zFrr === fr['失败应答']) ? '一致' : '不一致/单侧缺失';
      noPoolRows.push([dom, zr ? zr['类型'] : '', zr ? zr['启用'] : '', zr ? zr['失败应答'] : '',
        fr ? fr['类型'] : '', fr ? fr['启用'] : '', fr ? fr['失败应答'] : '', flag]);
    }

    // F5 ratio=0 占位成员：逐条展示实际 IP，不再只显示行数
    var ratio0Rows = [['域名', '类型', 'F5池名', '数据中心', '成员名称', '成员IP', '说明']];
    for (i = 0; i < f5['ratio_zero'].length; i++) {
      var rz = f5['ratio_zero'][i];
      ratio0Rows.push([rz['域名'], rz['类型'], rz['池名'], rz['数据中心'],
        rz['成员名称'], rz['成员IP'], 'ratio=0：F5 已挂接但此成员不参与负载']);
    }

    // F5 空成员池：保留池级记录用于 L1/L2，但不能虚构成 //0 成员。
    var f5EmptyPoolRows = [['域名', '类型', 'F5池名', 'F5行号', '地址池主算法', '地址池备算法', '说明']];
    for (i = 0; i < f5['valid'].length; i++) {
      var emptyRec = f5['valid'][i];
      if (!emptyRec['_emptyPool']) continue;
      f5EmptyPoolRows.push([emptyRec['域名'], emptyRec['类型'], emptyRec['池名'], emptyRec['行号'],
        emptyRec['池主算法'], emptyRec['池备算法'],
        'F5 地址池存在，但成员字段为空：按 0 个有效成员参与 L2 比较。若源 .conf 中该池确有成员，说明这份 CSV 由旧版导出工具生成（旧版无法解析含 IPv6 冒号的成员节点名），请用最新版本重新导出 F5 CSV，或直接改用「配置文件对比」加载 .conf']);
    }

    // F5 TTL 空值提示
    var ttlBlankRows = [['域名', '类型', '数据中心', '成员名称', '成员IP',
      'ZDNS池名', 'F5池名', 'ZDNS行号', 'F5行号', 'ZDNS TTL', 'F5 TTL']];
    var commonKeys = [];
    for (k in zg) if (Object.prototype.hasOwnProperty.call(zg, k) && fg[k]) commonKeys.push(k);
    commonKeys.sort(cmpStr);
    var ttlBlankCount = 0;
    for (i = 0; i < commonKeys.length; i++) {
      k = commonKeys[i];
      var zl2 = zg[k], fl2 = fg[k];
      var n = Math.min(zl2.length, fl2.length);
      for (var q = 0; q < n; q++) {
        var zrec = zl2[q], frec = fl2[q];
        if (getByIndex(frec['_row'], frec['_idx']['ttl']) === '') {
          ttlBlankCount++;
          var bp = baseOf(k, q + 1, zrec, frec);
          ttlBlankRows.push([bp['域名'], bp['类型'], bp['数据中心'], bp['成员名称'], bp['成员IP'],
            bp['ZDNS池名'], bp['F5池名'], bp['ZDNS行号'], bp['F5行号'],
            getByIndex(zrec['_row'], zrec['_idx']['TTL']), '']);
        }
      }
    }

    var svOk = 0, addrOk = 0;
    for (i = 0; i < res['sv_rows'].length; i++) {
      if (res['sv_rows'][i]['联合状态一致'] === '一致') svOk++;
      if (res['sv_rows'][i]['destination与vs-ip一致'] === '一致') addrOk++;
    }

    var names = fileNames || {};
    var summary = [
      ['项目', '数值 / 说明'],
      ['ZDNS 源文件', names.zdns || ''],
      ['F5 源文件', names.f5 || ''],
      ['当前规则包', (rules.profileName || rules.profileId || '未命名') + ' | ' + (rules.description || '')],
      ['输入格式', 'ZDNS ' + String(formats.zdns || 'csv').toUpperCase() + ' / F5 ' + String(formats.f5 || 'csv').toUpperCase()],
      ['ZDNS 原始行数（不含表头）', zdns['raw_count']],
      ['F5 原始行数（不含表头）', f5['raw_count']],
      ['ZDNS 有效成员行', zdns['valid'].length],
      ['F5 有效成员行（已排除 ratio=0 与空成员池）', f5['valid'].filter(function (r) { return !r['_emptyPool']; }).length],
      ['F5 ratio=0 占位成员行（单独统计，不计差异）', f5['ratio_zero'].length],
      ['F5 空成员池数（按 0 个有效成员比较）', f5EmptyPoolRows.length - 1],
      ['F5 池内挂接数与有效数不同的池数', memberCount.shieldedPools],
      ['F5 ratio=0 占位 IP 在 ZDNS 无归属（提示）', memberCount.orphanCount],
      ['对齐后总键数（含组内序号）', totalKeys],
      ['完全一致（配置相同）', res['same'].length],
      ['配置不相同行数', res['diff'].length],
      ['仅 ZDNS 存在', res['only_z'].length],
      ['仅 F5 存在', res['only_f'].length],
      ['ZDNS 地址池数 / F5 有效地址池数', poolRes['z_pool_count'] + ' / ' + poolRes['f_pool_count']],
      ['池名规则配对成功对数（归一化后池名相同）', poolRes['pairs'].length],
      ['池名配对但成员集合不相同的池对数', poolRes['member_diffs'].length],
      ['仅 ZDNS 存在的池（未命中池名规则）', poolRes['only_z'].length],
      ['仅 F5 存在的池（未命中池名规则）', poolRes['only_f'].length],
      ['池名经规则归一化后相同的成员行（非差异）', res['pool_map_rows'].length],
      ['server+vs 联合状态一致', svOk + ' / ' + res['sv_rows'].length],
      ['F5 destination 与 vs-ip：port 一致', addrOk + ' / ' + res['sv_rows'].length],
      ['无池域名（两侧各）', zdns['no_pool'].length + ' / ' + f5['no_pool'].length],
      ['F5 有效成员 TTL 空（按默认不判差异）', ttlBlankCount],
      ['', ''],
      ['【三层递进校验】', '一致 / 总数'],
      ['L1 域名层：调用 pool 一致（域名+类型，不拆数据中心）', ls.l1Ok + ' / ' + ls.l1Total],
      ['L2 地址池层：IP 集合与池级参数一致', ls.l2Ok + ' / ' + ls.l2Total],
      ['L3 IP 层：算法/健康探测/状态等参数一致', ls.l3Ok + ' / ' + ls.l3Total],
      ['三层下钻最终一致', ls.treeOk + ' / ' + ls.treeTotal],
      ['首次不一致落点：L1 / L2 / L3', ls.firstL1 + ' / ' + ls.firstL2 + ' / ' + ls.firstL3],
      ['成员权重不相同（member.ratio / pool-member-ratio）', ls.weightDiff],
      ['', ''],
      ['【差异字段分布】', '出现次数']
    ];
    var df = sortedCounter(diffFields);
    for (i = 0; i < df.length; i++) summary.push(df[i]);
    summary.push(['', ''], ['【相同池的命名关系分布】', '池对数']);
    var rc = sortedCounter(relCounter);
    for (i = 0; i < rc.length; i++) summary.push(rc[i]);
    summary = summary.concat([
      ['', ''], ['【口径与提示】', ''],
      ['业务键', '域名 + 类型 + 数据中心(已映射) + 成员名称 + 成员IP；池名不参与主键，同键多池按组内序号配对'],
      ['相同池判定', '池名按当前规则包归一化后必须相同；不使用成员集合指纹判同池，详见「映射规则」表'],
      ['server/vs 联合校验', 'F5 server-State 与 vs-status 任一 disabled 即配置禁用，再与 ZDNS 服务成员启用字段比对'],
      ['健康检查有效性', '按当前规则包的 hm_flag 映射比较配置，不把 Unknown 运行状态当作健康结果'],
      ['数据中心映射', '当前规则包配置 ' + Object.keys(rules.dcMap).length + ' 条；未配置时按原值比较'],
      ['F5 池挂接数', 'ratio=0 是否排除由当前规则包决定；逐池数量见「池成员数量对照」'],
      ['F5 TTL 空值', rules.options.ignoreF5BlankTtl ? '当前规则包：空值按沿用默认处理，不判差异' : '当前规则包：空值参与差异判定'],
      ['待确认映射', rules.pendingFields.length ? rules.pendingFields.join('、') : '无'],
      ['F5 独有字段', rules.f5OnlyFields.join('、')]
    ]);

    var diffHeader = BASE_HEADER.concat(['差异字段', '含待确认映射']);
    var detailCols = [];
    var activeFields = ZdnsF5Rules.getCompareFields(rules);
    for (i = 0; i < activeFields.length; i++) {
      detailCols.push(activeFields[i][0] + '(ZDNS)');
      detailCols.push(activeFields[i][0] + '(F5)');
    }
    diffHeader = diffHeader.concat(detailCols);

    var svHeader = BASE_HEADER.concat(['F5 server-State', 'F5 vs-status', 'server+vs联合判定',
      'ZDNS服务成员是否启用', '联合状态一致', 'F5 destination', 'F5 vs-ip：port', 'destination与vs-ip一致']);
    var poolUnmatched = [['侧别', '域名', '类型', '池名', '成员数', '成员明细（记录名称/IP/端口）']];
    for (i = 0; i < poolRes['only_z'].length; i++) {
      var oz = poolRes['only_z'][i];
      poolUnmatched.push(['仅ZDNS', oz['域名'], oz['类型'], oz['ZDNS池名'], oz['成员数'], oz['成员明细']]);
    }
    for (i = 0; i < poolRes['only_f'].length; i++) {
      var of = poolRes['only_f'][i];
      poolUnmatched.push(['仅F5', of['域名'], of['类型'], of['F5池名'], of['成员数'], of['成员明细']]);
    }
    for (i = 0; i < poolRes['member_diffs'].length; i++) {
      var md = poolRes['member_diffs'][i];
      poolUnmatched.push(['池名配对·成员不同', md['域名'], md['类型'],
        md['ZDNS池名'] + ' ↔ ' + md['F5池名'], md['ZDNS成员数'] + ' / ' + md['F5成员数'],
        '仅ZDNS: ' + (md['仅ZDNS成员'] || '无') + ' | 仅F5: ' + (md['仅F5成员'] || '无')]);
    }

    var tables = {};
    for (var tname in layerRes.tables) {
      if (Object.prototype.hasOwnProperty.call(layerRes.tables, tname)) tables[tname] = layerRes.tables[tname];
    }
    tables['汇总'] = rowsFromMatrix(summary);
    tables['配置不相同'] = toRows(diffHeader, res['diff']);
    tables['仅ZDNS存在'] = toRows(ONLY_HEADER, res['only_z']);
    tables['仅F5存在'] = toRows(ONLY_HEADER, res['only_f']);
    tables['相同池对照'] = toRows(['域名', '类型', 'ZDNS池名', 'F5池名', '成员数', '命名关系'], poolRes['pairs']);
    tables['池成员集合差异'] = rowsFromMatrix(poolUnmatched);
    tables['池名映射明细'] = toRows(BASE_HEADER.concat(['命名关系']), res['pool_map_rows']);
    tables['server_vs联合校验'] = toRows(svHeader, res['sv_rows']);
    tables['无池域名'] = rowsFromMatrix(noPoolRows);
    tables['F5_ratio0占位统计'] = rowsFromMatrix(ratio0Rows);
    tables['F5空成员池提示'] = rowsFromMatrix(f5EmptyPoolRows);
    tables['池成员数量对照'] = rowsFromMatrix(memberCount.countRows);
    tables['F5占位IP无ZDNS归属'] = rowsFromMatrix(memberCount.orphanRows);
    tables['F5_TTL空值提示'] = rowsFromMatrix(ttlBlankRows);
    tables['映射规则'] = rowsFromMatrix(ZdnsF5Rules.mappingRows(rules));
    tables['相同明细'] = toRows(BASE_HEADER.concat(['命名关系']), res['same']);

    return {
      tables: tables,
      rules: rules,
      stats: {
        layers: ls,
        totalKeys: totalKeys,
        same: res['same'].length,
        diff: res['diff'].length,
        onlyZ: res['only_z'].length,
        onlyF: res['only_f'].length,
        poolPairs: poolRes['pairs'].length,
        poolUnmatched: poolRes['only_z'].length + poolRes['only_f'].length + poolRes['member_diffs'].length,
        svOk: svOk,
        svTotal: res['sv_rows'].length,
        addrOk: addrOk,
        ratioZero: f5['ratio_zero'].length,
        f5EmptyPools: f5EmptyPoolRows.length - 1,
        shieldedPools: memberCount.shieldedPools,
        ratioOrphan: memberCount.orphanCount,
        ttlBlank: ttlBlankCount,
        noPoolZ: zdns['no_pool'].length,
        noPoolF: f5['no_pool'].length
      }
    };
  }

  return {
    run: run,
    normIp: normIp,
    normIPv6: normIPv6,
    normPortFromDestination: normPortFromDestination,
    jointServerVsState: jointServerVsState,
    poolNameRelation: poolNameRelation,
    normalizeValue: normalizeValue
  };
})();
