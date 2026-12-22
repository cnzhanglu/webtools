/**
 * F5 GTM 配置导出 — 字段映射、预设方案与 localStorage 偏好
 *
 * FIELD_MAP：内部键 -> 表头（用户指定的 25 列 F5 参数名，原样）
 * BASE_SCHEMES：预设默认字段集合
 * loadPref/savePref：记住方案与穿梭框选中项
 */
var F5Fields = (function () {
  'use strict';

  var PREF_KEY = 'f5_gtm_export_pref_v1';
  var PREF_SCHEMA_VERSION = 1;

  // 表头严格按用户给定顺序（含 vs-ip：port 的全角冒号）
  var FIELD_MAP = {
    'wideip.name': 'wideip',
    'wideip.type': 'type',
    'wideip.pool-lb-mode': 'pool-lb-mode',
    'wideip.failure-rcode-response': 'failure-rcode-response',
    'wideip.pool-ratio': 'pool-ratio',
    'wideip.state': 'wideip-State',
    'pool.name': 'pool-name',
    'pool.type': 'type',
    'pool.ttl': 'ttl',
    'pool.load-balancing-mode': 'load-balancing-mode',
    'pool.alternate-mode': 'alternate-mode',
    'pool.fallback-mode': 'fallback-mode',
    'pool.verify-member-availability': 'Verify Member Availability',
    'pool.member-ratio': 'pool-member-ratio',
    'pool.member-status': 'member-status',
    'pool.state': 'pool-State',
    'server.datacenter': 'datacenter',
    'server.name': 'server-name',
    'server.monitor': 'monitor',
    'server.destination': 'destination',
    'server.state': 'server-State',
    'vs.name': 'vs-name',
    'vs.ip-port': 'vs-ip：port',
    'vs.monitor': 'vs-monitor',
    'vs.status': 'vs-status'
  };

  var GROUPS = ['wideip', 'pool', 'server', 'vs'];

  var GROUP_ALL = {
    wideip: ['wideip.name', 'wideip.type', 'wideip.pool-lb-mode', 'wideip.failure-rcode-response',
      'wideip.pool-ratio', 'wideip.state'],
    pool: ['pool.name', 'pool.type', 'pool.ttl', 'pool.load-balancing-mode', 'pool.alternate-mode',
      'pool.fallback-mode', 'pool.verify-member-availability', 'pool.member-ratio', 'pool.member-status',
      'pool.state'],
    server: ['server.datacenter', 'server.name', 'server.monitor', 'server.destination', 'server.state'],
    vs: ['vs.name', 'vs.ip-port', 'vs.monitor', 'vs.status']
  };

  var BASE_SCHEMES = {
    '全量导出': {
      wideip: GROUP_ALL.wideip.slice(), pool: GROUP_ALL.pool.slice(),
      server: GROUP_ALL.server.slice(), vs: GROUP_ALL.vs.slice()
    },
    '核心字段': {
      wideip: ['wideip.name', 'wideip.type', 'wideip.pool-lb-mode', 'wideip.failure-rcode-response', 'wideip.state'],
      pool: ['pool.name', 'pool.type', 'pool.ttl', 'pool.load-balancing-mode', 'pool.alternate-mode',
        'pool.fallback-mode', 'pool.member-ratio', 'pool.member-status', 'pool.state'],
      server: ['server.datacenter', 'server.name', 'server.monitor', 'server.destination', 'server.state'],
      vs: ['vs.name', 'vs.ip-port', 'vs.status']
    }
  };

  var DEFAULT_PREF = {
    version: PREF_SCHEMA_VERSION,
    last_scheme: '全量导出',
    orders: {
      '全量导出': { wideip: [], pool: [], server: [], vs: [] },
      '核心字段': { wideip: [], pool: [], server: [], vs: [] }
    }
  };

  function keyToCn(key) {
    return FIELD_MAP[key] || key;
  }

  function loadPref() {
    try {
      var raw = localStorage.getItem(PREF_KEY);
      if (!raw) {
        savePref(DEFAULT_PREF);
        return JSON.parse(JSON.stringify(DEFAULT_PREF));
      }
      var data = JSON.parse(raw);
      if (data.version !== PREF_SCHEMA_VERSION) {
        data = JSON.parse(JSON.stringify(DEFAULT_PREF));
        savePref(data);
        return data;
      }
      if (!data.orders) data.orders = JSON.parse(JSON.stringify(DEFAULT_PREF.orders));
      return data;
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_PREF));
    }
  }

  function savePref(cfg) {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
  }

  function getSchemeNames() {
    return Object.keys(BASE_SCHEMES);
  }

  function getKnownFields(groupKey) {
    return GROUP_ALL[groupKey] ? GROUP_ALL[groupKey].slice() : [];
  }

  function mergeFieldPool(groupKey, fromJson) {
    var known = getKnownFields(groupKey);
    if (!fromJson || !fromJson.length) return known;
    var out = [], seen = {};
    fromJson.concat(known).forEach(function (k) {
      if (!seen[k]) { out.push(k); seen[k] = true; }
    });
    return out;
  }

  return {
    FIELD_MAP: FIELD_MAP,
    GROUPS: GROUPS,
    BASE_SCHEMES: BASE_SCHEMES,
    DEFAULT_PREF: DEFAULT_PREF,
    keyToCn: keyToCn,
    loadPref: loadPref,
    savePref: savePref,
    getSchemeNames: getSchemeNames,
    getKnownFields: getKnownFields,
    mergeFieldPool: mergeFieldPool
  };
})();
