/**
 * ZDNS / F5 输入格式适配器
 * 将 CSV 之外的 ZDNS JSON、F5 BIG-IP conf 转换为现有对比引擎使用的扁平表。
 * 业务判定仍由 process.js 统一执行，格式差异在本层隔离。
 */
var ZdnsF5Adapters = (function () {
  'use strict';

  var ZDNS_HEADERS = [
    '域名名称', '域名类型', '域名负载均衡算法', '失败应答策略', '域名是否启用',
    '地址池名称', '地址池类型', 'TTL', '地址池主算法', '地址池备算法',
    'pool.hm_gool_flag', 'member.ratio', '地址池是否启用', '所属数据中心', '成员名称',
    '成员IP', '成员端口', '服务成员健康检查模板', '地址池成员是否启用', '服务成员是否启用'
  ];

  var F5_HEADERS = [
    'wideip', 'type', 'pool-lb-mode', 'failure-rcode-response', 'wideip-State',
    'pool-name', 'type', 'ttl', 'load-balancing-mode', 'alternate-mode', 'fallback-mode',
    'Verify Member Availability', 'pool-member-ratio', 'member-status', 'pool-State',
    'datacenter', 'server-name', 'monitor', 'destination', 'server-State',
    'vs-name', 'vs-ip：port', 'vs-monitor', 'vs-status'
  ];

  function str(v) {
    return v === null || v === undefined ? '' : String(v).trim();
  }

  function scalar(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return '';
    return String(v).trim();
  }

  function getAddList(data) {
    var add = data && data.ADD;
    if (Array.isArray(add)) return add;
    if (add && typeof add === 'object') {
      var out = [];
      Object.keys(add).forEach(function (k) { if (Array.isArray(add[k])) out = out.concat(add[k]); });
      return out;
    }
    return [];
  }

  function normalizeHms(value) {
    if (!value) return '';
    if (Array.isArray(value)) {
      return value.map(function (item) {
        if (item && typeof item === 'object') return scalar(item.name || item.hm_name || item.template_name);
        return scalar(item);
      }).filter(Boolean).join(',');
    }
    return scalar(value);
  }

  function domainMap(data) {
    var map = {};
    getAddList(data).forEach(function (dom) {
      if (!dom || !dom.name) return;
      var key = str(dom.name).replace(/\.+$/, '').toLowerCase() + '\0' + str(dom.type).toUpperCase();
      map[key] = dom;
    });
    return map;
  }

  // 地址池成员启停以 gpool[].gmember_list[].enable 为准；健康模板从
  // data_center[].gmembers 中的成员定义读取，按数据中心 + 成员名 + IP 关联。
  function memberDefinitionIndex(data) {
    var exact = {}, byDcName = {}, byDcIp = {};
    (data.data_center || []).forEach(function (dc) {
      var dcName = scalar(dc && dc.name);
      (dc && Array.isArray(dc.gmembers) ? dc.gmembers : []).forEach(function (member) {
        if (!member || typeof member !== 'object') return;
        var name = scalar(member.gmember_name), ip = scalar(member.ip);
        exact[dcName + '\0' + name + '\0' + ip] = member;
        if (name) byDcName[dcName + '\0' + name] = member;
        if (ip) byDcIp[dcName + '\0' + ip] = member;
      });
    });
    return { exact: exact, byDcName: byDcName, byDcIp: byDcIp };
  }

  function findMemberDefinition(index, member) {
    var dc = scalar(member.dc_name), name = scalar(member.gmember_name), ip = scalar(member.ip);
    return index.exact[dc + '\0' + name + '\0' + ip] || index.byDcName[dc + '\0' + name] ||
      index.byDcIp[dc + '\0' + ip] || null;
  }

  function zdnsJson(text) {
    var data = JSON.parse(text);
    if (!data || typeof data !== 'object' || (!data.gpool && !data.ADD)) {
      throw new Error('不是有效的 ZDNS GSLB JSON：缺少 ADD 或 gpool');
    }
    var domains = domainMap(data);
    var memberDefinitions = memberDefinitionIndex(data);
    var rows = [];
    var usedDomains = {};
    (data.gpool || []).forEach(function (pool, poolIndex) {
      if (!pool || !pool.name) return;
      var typ = scalar(pool.type).toUpperCase();
      var refs = [];
      Object.keys(domains).forEach(function (key) {
        var dom = domains[key];
        if (String(dom.type || '').toUpperCase() !== typ) return;
        (dom.gpool_list || []).forEach(function (ref) {
          if (ref && scalar(ref.gpool_name) === scalar(pool.name)) refs.push(dom);
        });
      });
      // 未被域名引用的池不参与域名调用对比；仍保留在 JSON 中供其他工具使用。
      if (!refs.length) return;
      var members = Array.isArray(pool.gmember_list) ? pool.gmember_list : [];
      if (!members.length) members = [null];
      refs.forEach(function (dom) {
        usedDomains[String(dom.name).replace(/\.+$/, '').toLowerCase() + '\0' + String(dom.type).toUpperCase()] = true;
        members.forEach(function (member, memberIndex) {
          member = member || {};
          var definition = findMemberDefinition(memberDefinitions, member);
          var poolMemberEnabled = scalar(member.enable);
          var serviceMemberEnabled = definition && definition.enable !== undefined && definition.enable !== null
            ? scalar(definition.enable) : '';
          var memberHms = definition && definition.hms !== undefined ? definition.hms : '';
          var row = [
            scalar(dom.name), typ, scalar(dom.algorithm), scalar(dom.fail_policy), scalar(dom.enable),
            scalar(pool.name), scalar(pool.type), scalar(pool.ttl), scalar(pool.first_algorithm),
            scalar(pool.second_algorithm), scalar(pool.hm_gool_flag), scalar(member.ratio),
            scalar(pool.enable), scalar(member.dc_name), scalar(member.gmember_name), scalar(member.ip),
            scalar(member.port) || '0', normalizeHms(memberHms), poolMemberEnabled, serviceMemberEnabled
          ];
          rows.push({ values: row, emptyPool: !memberIndex && !Object.keys(member).length, source: poolIndex + 1 });
        });
      });
    });
    Object.keys(domains).forEach(function (key) {
      if (usedDomains[key]) return;
      var dom = domains[key];
      rows.push({ values: [scalar(dom.name), scalar(dom.type), scalar(dom.algorithm), scalar(dom.fail_policy), scalar(dom.enable),
        '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''], emptyPool: false });
    });
    var values = rows.map(function (r) { return r.values; });
    var emptyIndexes = {};
    rows.forEach(function (r, i) { if (r.emptyPool) emptyIndexes[i] = true; });
    return { headers: ZDNS_HEADERS, rows: values, emptyPoolIndexes: emptyIndexes };
  }

  function cleanCommon(v) { return str(v).replace(/\/Common\//g, ''); }

  function f5Conf(text) {
    if (typeof F5Parser === 'undefined') throw new Error('F5 配置解析组件未加载');
    if (!/^\s*gtm\s+(wideip|pool|server)\s+/m.test(text)) throw new Error('不是有效的 BIG-IP GTM 配置：未找到 gtm wideip/pool/server');
    var parsed = F5Parser.parse(text);
    var rows = parsed.rows.map(function (r) {
      function g(k) { return cleanCommon(r[k]); }
      return [
        g('wideip.name'), g('wideip.type'), g('wideip.pool-lb-mode'), g('wideip.failure-rcode-response'), g('wideip.state'),
        g('pool.name'), g('pool.type'), g('pool.ttl'), g('pool.load-balancing-mode'), g('pool.alternate-mode'),
        g('pool.fallback-mode'), g('pool.verify-member-availability') || 'enable', g('pool.member-ratio'),
        g('pool.member-status'), g('pool.state'), g('server.datacenter'), g('server.name'),
        g('vs.monitor') || g('server.monitor'), g('server.destination'), g('server.state'),
        g('vs.name'), g('vs.ip-port'), g('vs.monitor'), g('vs.status')
      ];
    });
    return { headers: F5_HEADERS, rows: rows, stats: parsed.stats };
  }

  function detect(text, fileName) {
    var name = String(fileName || '').toLowerCase();
    var head = String(text || '').replace(/^\uFEFF/, '').slice(0, 200).trim();
    if (/\.json$/i.test(name) || head.charAt(0) === '{' || head.charAt(0) === '[') return 'json';
    if (/\.(conf|cfg|txt)$/i.test(name) || /^(#TMSH-VERSION|gtm\s+)/m.test(String(text || '').slice(0, 500))) return 'conf';
    return 'csv';
  }

  return {
    ZDNS_HEADERS: ZDNS_HEADERS,
    F5_HEADERS: F5_HEADERS,
    zdnsJson: zdnsJson,
    f5Conf: f5Conf,
    detect: detect
  };
})();
