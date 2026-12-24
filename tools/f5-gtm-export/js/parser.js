/**
 * F5 GTM 配置导出 — tmsh 解析器（纯前端，零依赖）
 *
 * 输入：bigip_gtm.conf 文本
 * 输出：25 列行数据（内部键对象数组），供穿梭框选列 / 预览 / CSV 导出
 *
 * 移植自 f5_gtm_25col.py，口径与 Python 版完全一致：
 *   - failure-rcode-response 三条规则
 *   - State/status 列：有 disabled flag -> disabled，无 -> enabled
 *   - 空值默认（配置有值取原值，仅空时填默认）:
 *       域名层（wideip.pool-lb-mode -> round-robin；wideip.pool-ratio -> 1）：所有域名行都填；
 *       地址池/member 层（见 POOL_DEFAULTS）：仅当该域名真正引用了地址池时才填，
 *       没有引用地址池的“新建域名”只给域名层默认值，其余留空。
 *       未引用地址池导出同样补地址池层默认值。
 *   - vs-monitor -> 取 VS 块内 monitor 原值（有则填、无则留空）
 *   - 所有单元格统一去掉 /Common/ 前缀
 *   - 行粒度：成员 × 虚拟服务
 */
var F5Parser = (function () {
  'use strict';

  /** 25 列内部键顺序（与表头一一对应） */
  var COLUMNS = [
    'wideip.name', 'wideip.type', 'wideip.pool-lb-mode', 'wideip.failure-rcode-response',
    'wideip.pool-ratio', 'wideip.state',
    'pool.name', 'pool.type', 'pool.ttl', 'pool.load-balancing-mode',
    'pool.alternate-mode', 'pool.fallback-mode', 'pool.verify-member-availability',
    'pool.member-ratio', 'pool.member-status', 'pool.state',
    'server.datacenter', 'server.name', 'server.monitor', 'server.destination', 'server.state',
    'vs.name', 'vs.ip-port', 'vs.monitor', 'vs.status'
  ];

  /** 默认值分层：域名层（任何域名行都填） vs 地址池层（仅引用了地址池的行才填） */
  var WIDEIP_DEFAULTS = {
    'wideip.pool-lb-mode': 'round-robin',
    'wideip.pool-ratio': '1'
  };
  var POOL_DEFAULTS = {
    'pool.load-balancing-mode': 'round-robin',
    'pool.alternate-mode': 'round-robin',
    'pool.fallback-mode': 'return_to_dns',
    'pool.verify-member-availability': 'enable',
    'pool.member-ratio': '1'
  };

  // -------------------------------------------------------------------------
  // 1. tmsh 解析
  // -------------------------------------------------------------------------
  function parseBody(lines, i, body) {
    var n = lines.length;
    while (i < n) {
      var line = lines[i];
      if (line === '}') return i + 1;
      if (line.slice(-3) === '{ }' || line.slice(-2) === '{}') {
        var head = line.slice(-3) === '{ }' ? line.slice(0, -3).trim() : line.slice(0, -2).trim();
        var parts = head.split(/\s+/);
        if (parts[0]) body[parts[0]] = {};
        i++;
        continue;
      }
      if (line.slice(-1) === '{') {
        var head2 = line.slice(0, -1).trim();
        var parts2 = head2.split(/\s+/);
        if (parts2[0]) {
          var child = {};
          i = parseBody(lines, i + 1, child);
          body[parts2[0]] = child;
          continue;
        }
        i++;
        continue;
      }
      var parts3 = line.split(/\s+/);
      if (parts3[0]) {
        // disabled 这类 flag：单独一行、无值，保留参数名作为值
        body[parts3[0]] = parts3.length > 1 ? parts3[1] : parts3[0];
      }
      i++;
    }
    return i;
  }

  function parseTmsh(text) {
    var lines = [];
    text.split(/\r?\n/).forEach(function (raw) {
      var s = raw.trim();
      if (s && s.charAt(0) !== '#') lines.push(s);
    });
    var data = {};
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (line.slice(-1) === '{' && line.slice(-3) !== '{ }') {
        var header = line.slice(0, -1).trim();
        var body = {};
        i = parseBody(lines, i + 1, body);
        data[header] = body;
      } else {
        i++;
      }
    }
    return data;
  }

  // -------------------------------------------------------------------------
  // 2. 工具函数
  // -------------------------------------------------------------------------
  function stateOf(item) {
    return item.disabled ? 'disabled' : 'enabled';
  }

  /** IPv6 规范化（去前导 0、压缩最长连续 0 组），用于关联 server */
  function normalizeIPv6(raw) {
    try {
      var s = String(raw).toLowerCase();
      var parts = s.split('::');
      var left = parts[0] ? parts[0].split(':') : [];
      var right = (parts.length > 1 && parts[1]) ? parts[1].split(':') : [];
      var groups;
      if (parts.length > 1) {
        var missing = 8 - left.length - right.length;
        groups = left.concat(new Array(Math.max(0, missing)).fill('0'), right);
      } else {
        groups = left;
      }
      groups = groups.map(function (g) {
        var v = parseInt(g, 16);
        return isNaN(v) ? '0' : v.toString(16);
      });
      var bestStart = -1, bestLen = 0, i = 0;
      while (i < groups.length) {
        if (groups[i] === '0') {
          var j = i;
          while (j < groups.length && groups[j] === '0') j++;
          if (j - i > bestLen) { bestLen = j - i; bestStart = i; }
          i = j;
        } else { i++; }
      }
      if (bestLen >= 2) {
        return groups.slice(0, bestStart).join(':') + '::' + groups.slice(bestStart + bestLen).join(':');
      }
      return groups.join(':');
    } catch (e) {
      return String(raw).toLowerCase();
    }
  }

  /** 按未转义冒号切分成员名，返回 [serverRef, vsRef]。tmsh 里 IPv6 冒号转义为 '\\:' */
  function splitMemberKey(memberKey) {
    var parts = [];
    var buf = [];
    var i = 0;
    while (i < memberKey.length) {
      var ch = memberKey.charAt(i);
      if (ch === '\\' && memberKey.charAt(i + 1) === ':') {
        buf.push(':'); i += 2; continue;          // 转义冒号还原
      }
      if (ch === ':') { parts.push(buf.join('')); buf = []; i++; continue; }
      buf.push(ch); i++;
    }
    parts.push(buf.join(''));
    if (parts.length >= 2) return [parts.slice(0, -1).join(':'), parts[parts.length - 1]];
    return [parts[0], ''];
  }

  /** 把 VS 名/成员尾段还原成 IP，用于按设备地址关联 server */
  function vsRefToIp(vsRef, typ) {
    var tail = String(vsRef).replace(/\/Common\//g, '');
    if (typ === 'a' && tail.indexOf('.') >= 0) {
      var candidate = tail.replace(/_/g, '.');
      var seg = candidate.split('.');
      if (seg.length === 4 && seg.every(function (s) { return /^\d+$/.test(s); })) return candidate;
    }
    if (typ === 'aaaa') {
      var candidate6 = tail.replace(/__/g, '::').replace(/_/g, ':');
      var norm = normalizeIPv6(candidate6);
      if (norm.indexOf(':') >= 0) return norm;
    }
    return tail.toLowerCase();
  }

  /**
   * 成员节点名切分（按已知 server 名做前缀匹配）。
   * 真实导出的 tmsh 里 IPv6 地址冒号常常没有转义（如
   * /Common/server_amrs2_ipv6_YZ:vs_amrs2_fd00:0:2:1200:11:175:32:71_8848），
   * 单纯按冒号切分会把 vs 名切碎、导致 server 关联失败、整行成员丢失。
   */
  function splitMemberKeyByServer(memberKey, serverNameKeys) {
    var k = String(memberKey).replace(/\/Common\//g, '');
    var i;
    // 1) 原样大小写精确匹配（配置里可能存在只差大小写的同名 server）
    for (i = 0; i < serverNameKeys.length; i++) {
      var s = serverNameKeys[i];
      if (k.length > s.length && k.slice(0, s.length) === s && k.charAt(s.length) === ':') {
        return [k.slice(0, s.length), k.slice(s.length + 1)];
      }
    }
    // 2) 忽略大小写再匹配一次
    var lower = k.toLowerCase();
    for (i = 0; i < serverNameKeys.length; i++) {
      var sl = serverNameKeys[i].toLowerCase();
      if (lower.length > sl.length && lower.slice(0, sl.length) === sl && lower.charAt(sl.length) === ':') {
        return [k.slice(0, sl.length), k.slice(sl.length + 1)];
      }
    }
    return splitMemberKey(memberKey);
  }

  function memberKeyToIp(memberKey, typ) {
    var ref = splitMemberKey(memberKey);
    return vsRefToIp(ref[1], typ);
  }

  /** failure-rcode-response 三条规则 */
  function failureRcodeResponse(item) {
    var frr = item['failure-rcode-response'];
    var rcode = item['failure-rcode'];
    if (frr === undefined && rcode === undefined) return 'disabled';   // 规则1
    if (frr === 'enabled') {
      if (rcode) return rcode;                                          // 规则3
      return 'enabled';                                                // 规则2
    }
    if (frr !== undefined) return frr;
    return rcode;
  }

  // -------------------------------------------------------------------------
  // 3. 构建对象
  // -------------------------------------------------------------------------
  function buildObjects(data) {
    var serverDict = {};        // 按设备地址
    var serverByName = {};      // 按 server 完整名（去 /Common/、小写）
    var serverByExact = {};     // 按 server 完整名（去 /Common/，保留原大小写）
    var poolDict = { a: {}, aaaa: {} };
    var wideipDict = { a: {}, aaaa: {} };
    // 未引用对象统计：对象全集 + 被引用标记（引用同一对象引用，Has 判断可靠）
    var allServers = [];
    var refPools = {};
    var refServers = new Set();
    var refVS = new Set();

    // 预扫描：收集 server 全名（去掉 /Common/，保留原大小写），供成员节点名切分时做前缀匹配
    var serverNameKeys = [];
    Object.keys(data).forEach(function (key) {
      var parts = key.split(/\s+/);
      if (parts.length >= 3 && parts[0] === 'gtm' && parts[1] === 'server') {
        serverNameKeys.push(parts.slice(2).join(' ').replace(/\/Common\//g, ''));
      }
    });
    serverNameKeys.sort(function (a, b) { return b.length - a.length; });

    Object.keys(data).forEach(function (key) {
      var item = data[key];
      var parts = key.split(/\s+/);
      if (parts.length < 3 || parts[0] !== 'gtm') return;

      // ---- gtm server ----
      if (parts[1] === 'server') {
        // 新版配置里 product=bigip 的 server 是有效 GTM 节点，不能跳过。
        var devices = item.devices;
        var deviceAddr = '';
        if (devices && typeof devices === 'object') {
          Object.keys(devices).some(function (deviceName) {
            var dev = devices[deviceName] && typeof devices[deviceName] === 'object' ? devices[deviceName] : {};
            var addresses = dev.addresses;
            if (addresses && typeof addresses === 'object' && Object.keys(addresses).length) {
              deviceAddr = Object.keys(addresses)[0].toLowerCase();
              return true;
            }
            return false;
          });
        }

        var vsMap = {};
        var vs = item['virtual-servers'];
        if (vs && typeof vs === 'object') {
          Object.keys(vs).forEach(function (vsname) {
            var vi = vs[vsname] && typeof vs[vsname] === 'object' ? vs[vsname] : {};
            vsMap[vsname] = {
              'vs.name': vsname,
              'vs.ip-port': vi.destination || '',
              'vs.monitor': vi.monitor || '',   // VS 块有 monitor 则填原值，无则留空
              'vs.status': stateOf(vi)
            };
          });
        }

        var serverFull = parts.slice(2).join(' ');
        var rec = {
          'server.datacenter': item.datacenter || '',
          'server.name': serverFull,
          'server.monitor': item.monitor || '',
          'server.product': item.product || '',
          'server.state': stateOf(item),
          vs: vsMap
        };
        allServers.push(rec);   // server 全集（用于未引用导出）
        if (deviceAddr) {
          serverDict[deviceAddr] = rec;
          var norm = normalizeIPv6(deviceAddr);
          if (norm !== deviceAddr && !serverDict[norm]) serverDict[norm] = rec;
        }
        var nameKey = serverFull.replace(/\/Common\//g, '').toLowerCase();
        serverByName[nameKey] = rec;
        serverByName[serverFull.toLowerCase()] = rec;
        serverByExact[serverFull.replace(/\/Common\//g, '')] = rec;
        return;
      }

      // ---- gtm pool ----
      if (parts[1] === 'pool' && parts.length >= 4) {
        var typ = parts[2].toLowerCase();
        if (typ !== 'a' && typ !== 'aaaa') return;
        var pool = parts[3];
        var membersBlock = item.members;
        var mb = [];
        if (membersBlock && typeof membersBlock === 'object') {
          Object.keys(membersBlock).forEach(function (mname) {
            var mi = membersBlock[mname] && typeof membersBlock[mname] === 'object' ? membersBlock[mname] : {};
            var ref = splitMemberKeyByServer(mname, serverNameKeys);
            var serverRef = ref[0], vsRef = ref[1];
            // 策略1: server 名精确匹配（新版配置 LTM/LTM_gz/www_aaaa）
            var nameKey2 = serverRef.replace(/\/Common\//g, '').toLowerCase();
            // 大小写精确匹配优先：配置里可能存在只差大小写的同名 server（server_IFMS / server_ifms）
            var srv = serverByExact[serverRef.replace(/\/Common\//g, '')]
              || serverByName[nameKey2] || serverByName[serverRef.toLowerCase()] || {};
            var srvIp = '';
            if (!srv || !Object.keys(srv).length) {
              // 策略2: 用 vsRef 还原 IP 匹配设备地址（旧版配置）
              srvIp = vsRefToIp(vsRef, typ);
              srv = serverDict[srvIp] || {};
            }
            // 注意：此处不标记 refServers —— 未引用 pool 的 member 也在这里，
            // 应以「最终进入明细行」为准，在 buildRows 里标记。
            mb.push({
              'member-name': mname,
              'pool.member-ratio': mi.ratio || '',
              'pool.member-status': stateOf(mi),
              server: srv,
              serverRef: serverRef,
              vsRef: vsRef,
              srvIp: srvIp
            });
          });
        }
        poolDict[typ][pool] = {
          'pool.name': pool,
          'pool.type': typ,
          'pool.ttl': item.ttl || '',
          'pool.load-balancing-mode': item['load-balancing-mode'] || '',
          'pool.alternate-mode': item['alternate-mode'] || '',
          'pool.fallback-mode': item['fallback-mode'] || '',
          'pool.verify-member-availability': '',
          'pool.state': stateOf(item),
          members: mb
        };
        return;
      }

      // ---- gtm wideip ----
      if (parts[1] === 'wideip' && parts.length >= 4) {
        var typ2 = parts[2].toLowerCase();
        if (typ2 !== 'a' && typ2 !== 'aaaa') return;
        var wideip = parts[3];
        var pblocks = item.pools;
        var pools = (pblocks && typeof pblocks === 'object') ? Object.keys(pblocks) : [];
        pools.forEach(function (p) { refPools[typ2 + '|' + p] = true; });   // 被 wideip 引用
        wideipDict[typ2][wideip] = {
          'wideip.name': wideip,
          'wideip.type': typ2,
          'wideip.pool-lb-mode': item['pool-lb-mode'] || '',
          'wideip.failure-rcode-response': failureRcodeResponse(item),
          'wideip.pool-ratio': '',
          'wideip.state': stateOf(item),
          pools: pools
        };
      }
    });

    return {
      poolDict: poolDict, wideipDict: wideipDict,
      allServers: allServers, refPools: refPools,
      refServers: refServers, refVS: refVS
    };
  }

  // -------------------------------------------------------------------------
  // 4. 生成行（成员 × 虚拟服务）
  // -------------------------------------------------------------------------
  function buildRows(obj) {
    var poolDict = obj.poolDict;
    var wideipDict = obj.wideipDict;
    var rows = [];
    var stats = { wideip: 0, noPool: 0, unresolved: 0, noServer: 0, row: 0 };

    ['a', 'aaaa'].forEach(function (typ) {
      Object.keys(wideipDict[typ]).forEach(function (wname) {
        var w = wideipDict[typ][wname];
        stats.wideip++;
        var head = {
          'wideip.name': w['wideip.name'],
          'wideip.type': w['wideip.type'],
          'wideip.pool-lb-mode': w['wideip.pool-lb-mode'],
          'wideip.failure-rcode-response': w['wideip.failure-rcode-response'],
          'wideip.pool-ratio': '',
          'wideip.state': w['wideip.state']
        };
        var resolved = [];
        w.pools.forEach(function (pool) {
          var p = poolDict[typ][pool];
          if (p) resolved.push(p); else stats.unresolved++;
        });

        if (!resolved.length) {
          stats.noPool++;
          var emptyRow = {};
          COLUMNS.forEach(function (c) { emptyRow[c] = head[c] !== undefined ? head[c] : ''; });
          emptyRow.__hasPool = false;   // 未引用任何地址池的“新建域名”
          rows.push(emptyRow);
          return;
        }

        resolved.forEach(function (p) {
          p.members.forEach(function (m) {
            var srv = m.server;
            if (!srv || !Object.keys(srv).length) stats.noServer++;
            var vsMap = (srv && srv.vs) ? srv.vs : {};
            var vsRef = m.vsRef || '';
            // 精确匹配成员引用的 VS；未命中按设备 IP 找 destination 匹配；都不命中才全展开兜底
            var matched = null;
            var vsKeys = Object.keys(vsMap);
            if (vsRef && vsMap[vsRef]) {
              matched = vsMap[vsRef];
            } else if (vsRef.replace(/\/Common\//g, '') && vsMap[vsRef.replace(/\/Common\//g, '')]) {
              matched = vsMap[vsRef.replace(/\/Common\//g, '')];
            } else if (m.srvIp) {
              for (var vi = 0; vi < vsKeys.length; vi++) {
                if (vsMap[vsKeys[vi]]['vs.ip-port'] && vsMap[vsKeys[vi]]['vs.ip-port'].indexOf(m.srvIp) >= 0) {
                  matched = vsMap[vsKeys[vi]];
                  break;
                }
              }
            }
            var vsList;
            if (matched) {
              vsList = [matched];
            } else if (vsKeys.length) {
              vsList = vsKeys.map(function (k) { return vsMap[k]; });
            } else {
              vsList = [{ 'vs.name': '', 'vs.ip-port': '', 'vs.monitor': '', 'vs.status': 'enabled' }];
            }
            vsList.forEach(function (vs) {
              // 只有真正进入明细行的 server / VS 才算被引用（未引用 pool 的 member 不进入 buildRows）
              if (srv && Object.keys(srv).length) obj.refServers.add(srv);
              obj.refVS.add(vs);
              var row = {};
              COLUMNS.forEach(function (c) { row[c] = head[c] !== undefined ? head[c] : ''; });
              row['pool.name'] = p['pool.name'];
              row['pool.type'] = p['pool.type'];
              row['pool.ttl'] = p['pool.ttl'];
              row['pool.load-balancing-mode'] = p['pool.load-balancing-mode'];
              row['pool.alternate-mode'] = p['pool.alternate-mode'];
              row['pool.fallback-mode'] = p['pool.fallback-mode'];
              row['pool.verify-member-availability'] = '';
              row['pool.member-ratio'] = m['pool.member-ratio'];
              row['pool.member-status'] = m['pool.member-status'];
              row['pool.state'] = p['pool.state'];
              if (srv) {
                row['server.datacenter'] = srv['server.datacenter'];
                row['server.name'] = srv['server.name'];
                row['server.monitor'] = srv['server.monitor'];
                row['server.destination'] = vs['vs.ip-port'];
                row['server.state'] = srv['server.state'];
              } else {
                row['server.destination'] = vs['vs.ip-port'];
                row['server.state'] = 'enabled';
              }
              row['vs.name'] = vs['vs.name'];
              row['vs.ip-port'] = vs['vs.ip-port'];
              row['vs.monitor'] = vs['vs.monitor'] || '';
              row['vs.status'] = vs['vs.status'];
              row.__hasPool = true;   // 真正引用了地址池的行
              rows.push(row);
              stats.row++;
            });
          });
        });
      });
    });
    return { rows: rows, stats: stats };
  }

  /**
   * 计算未被引用的对象（与明细表口径一致）：
   *   pool   = 存在但未被任何 wideip 的 pools 列出
   *   server = 存在但未被任何 member 关联
   *   VS     = 存在但未被任何 member 展开（精确匹配或兜底全展开）
   */
  function computeUnreferenced(obj) {
    var pools = [];
    Object.keys(obj.poolDict).forEach(function (t) {
      Object.keys(obj.poolDict[t]).forEach(function (name) {
        if (obj.refPools[t + '|' + name]) return;
        var p = obj.poolDict[t][name];
        pools.push({
          'type': p['pool.type'],
          'pool-name': p['pool.name'],
          'ttl': p['pool.ttl'],
          'load-balancing-mode': p['pool.load-balancing-mode'],
          'alternate-mode': p['pool.alternate-mode'],
          'fallback-mode': p['pool.fallback-mode'],
          'member-count': p.members.length,
          'members': p.members.map(function (m) { return m['member-name'] || ''; }).join('; '),
          'pool-State': p['pool.state']
        });
      });
    });
    var servers = [];
    obj.allServers.forEach(function (s) {
      if (obj.refServers.has(s)) return;
      servers.push({
        'server-name': s['server.name'],
        'datacenter': s['server.datacenter'],
        'monitor': s['server.monitor'],
        'product': s['server.product'],
        'vs-count': Object.keys(s.vs || {}).length,
        'server-State': s['server.state']
      });
    });
    var vs = [];
    obj.allServers.forEach(function (s) {
      Object.keys(s.vs || {}).forEach(function (vn) {
        var v = s.vs[vn];
        if (obj.refVS.has(v)) return;
        vs.push({
          'server-name': s['server.name'],
          'datacenter': s['server.datacenter'],
          'vs-name': v['vs.name'],
          'vs-ip：port': v['vs.ip-port'],
          'vs-monitor': v['vs.monitor'],
          'vs-status': v['vs.status']
        });
      });
    });
    return { pools: pools, servers: servers, vs: vs };
  }

  /** 主入口：解析配置文本，返回 25 列行数据 */
  function parse(text) {
    var data = parseTmsh(text);
    var obj = buildObjects(data);
    var result = buildRows(obj);
    // 全局去掉 /Common/ 前缀（对所有单元格）
    result.rows.forEach(function (row) {
      Object.keys(row).forEach(function (k) {
        if (typeof row[k] === 'string') row[k] = row[k].replace(/\/Common\//g, '');
      });
    });
    // 空值填默认（分层）：
    //   域名层（wideip.pool-ratio）所有行都填；
    //   地址池/member 层仅当该行真正引用了地址池时填，未引用地址池的“新建域名”留空。
    result.rows.forEach(function (row) {
      Object.keys(WIDEIP_DEFAULTS).forEach(function (k) {
        if (!row[k]) row[k] = WIDEIP_DEFAULTS[k];
      });
      if (row.__hasPool) {
        Object.keys(POOL_DEFAULTS).forEach(function (k) {
          if (!row[k]) row[k] = POOL_DEFAULTS[k];
        });
      }
      delete row.__hasPool;   // 移除内部标记，避免污染导出列
    });
    // 未引用对象（同样统一去掉 /Common/ 前缀）
    result.unreferenced = computeUnreferenced(obj);
    [result.unreferenced.pools, result.unreferenced.servers, result.unreferenced.vs].forEach(function (arr) {
      arr.forEach(function (o) {
        Object.keys(o).forEach(function (k) {
          if (typeof o[k] === 'string') o[k] = o[k].replace(/\/Common\//g, '');
        });
      });
    });
    // 未引用地址池导出也补默认值（配置有值取原值，仅空填默认）
    result.unreferenced.pools.forEach(function (p) {
      if (!p['load-balancing-mode']) p['load-balancing-mode'] = POOL_DEFAULTS['pool.load-balancing-mode'];
      if (!p['alternate-mode']) p['alternate-mode'] = POOL_DEFAULTS['pool.alternate-mode'];
      if (!p['fallback-mode']) p['fallback-mode'] = POOL_DEFAULTS['pool.fallback-mode'];
    });
    result.stats.blocks = Object.keys(data).length;
    result.stats.pools = Object.keys(obj.poolDict.a).length + Object.keys(obj.poolDict.aaaa).length;
    result.stats.wideipsA = Object.keys(obj.wideipDict.a).length;
    result.stats.wideipsAAAA = Object.keys(obj.wideipDict.aaaa).length;
    return result;
  }

  return {
    COLUMNS: COLUMNS,
    parse: parse,
    parseTmsh: parseTmsh,
    buildObjects: buildObjects,
    buildRows: buildRows,
    computeUnreferenced: computeUnreferenced,
    failureRcodeResponse: failureRcodeResponse
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = F5Parser;
