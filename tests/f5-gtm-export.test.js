'use strict';

/** F5 GTM 配置导出 — 合成 tmsh 样例；不使用任何真实设备配置。 */
var FIXTURE = [
  '# synthetic BIG-IP configuration',
  'gtm wideip a /Common/example.test {',
  '    pool-lb-mode round-robin',
  '    failure-rcode-response enabled',
  '    failure-rcode nxdomain',
  '    pools {',
  '        /Common/pool-a { }',
  '    }',
  '}',
  'gtm pool a /Common/pool-a {',
  '    ttl 60',
  '    load-balancing-mode global-availability',
  '    alternate-mode round-robin',
  '    fallback-mode none',
  '    disabled',
  '    members {',
  '        /Common/ltm-a:/Common/vs-a {',
  '            ratio 5',
  '            disabled',
  '        }',
  '        /Common/legacy-unknown:192_0_2_10 {',
  '            ratio 1',
  '        }',
  '    }',
  '}',
  'gtm wideip aaaa /Common/v6.example.test {',
  '    failure-rcode-response enabled',
  '    pools {',
  '        /Common/pool-v6 { }',
  '    }',
  '}',
  'gtm pool aaaa /Common/pool-v6 {',
  '    members {',
  '        /Common/ltm-v6:/Common/vs-v6 { }',
  '    }',
  '}',
  'gtm wideip a /Common/no-pool.example.test {',
  '    disabled',
  '}',
  'gtm wideip a /Common/missing.example.test {',
  '    pools {',
  '        /Common/not-present { }',
  '    }',
  '}',
  'gtm server /Common/ltm-a {',
  '    product bigip',
  '    datacenter /Common/dc-a',
  '    monitor /Common/tcp',
  '    devices {',
  '        device-a {',
  '            addresses {',
  '                192.0.2.10 { }',
  '            }',
  '        }',
  '    }',
  '    virtual-servers {',
  '        /Common/vs-a {',
  '            destination 192.0.2.10:443',
  '            disabled',
  '        }',
  '        /Common/vs-other {',
  '            destination 192.0.2.20:443',
  '        }',
  '    }',
  '}',
  'gtm server /Common/ltm-v6 {',
  '    datacenter /Common/dc-v6',
  '    virtual-servers {',
  '        /Common/vs-v6 {',
  '            destination 2001:db8::10.443',
  '        }',
  '    }',
  '}'
].join('\n');

module.exports = function (test, assert, assertEq) {
  var result = F5GtmProcess.parse(FIXTURE);
  test('25 列字段契约和全量预设保持一致', function () {
    assertEq(F5GtmProcess.COLUMNS.length, 25);
    var columns = [];
    F5Fields.GROUPS.forEach(function (group) {
      columns = columns.concat(F5Fields.BASE_SCHEMES['全量导出'][group]);
    });
    assertEq(columns.join(','), F5GtmProcess.COLUMNS.join(','));
    assertEq(F5Fields.FIELD_MAP['vs.ip-port'], 'vs-ip：port');
  });
  test('A/AAAA、server 后置、传统地址引用与新版名称引用准确解析', function () {
    assertEq(result.rows.length, 5);
    assertEq(result.stats.row, 5);
    assertEq(result.stats.wideipsA, 3);
    assertEq(result.stats.wideipsAAAA, 1);
    assertEq(result.stats.pools, 2);
    assertEq(result.stats.noServer, 0);
    var rows = result.rows.filter(function (row) { return row['wideip.name'] === 'example.test'; });
    assertEq(rows.length, 2);
    rows.forEach(function (row) {
      assertEq(row['server.name'], 'ltm-a');
      assertEq(row['server.datacenter'], 'dc-a');
      assertEq(row['server.monitor'], 'tcp');
      assertEq(row['vs.name'], 'vs-a');
      assertEq(row['vs.ip-port'], '192.0.2.10:443');
      assertEq(row['vs.status'], 'disabled');
      assertEq(row['pool.state'], 'disabled');
      assertEq(row['wideip.failure-rcode-response'], 'nxdomain');
      assertEq(row['pool.ttl'], '60');
      assertEq(row['pool.verify-member-availability'], '');
    });
    assertEq(rows[0]['pool.member-ratio'], '5');
    assertEq(rows[0]['pool.member-status'], 'disabled');
    assertEq(rows[1]['pool.member-status'], 'enabled');
    var v6 = result.rows.filter(function (row) { return row['wideip.type'] === 'aaaa'; })[0];
    assertEq(v6['vs.ip-port'], '2001:db8::10.443');
    assertEq(v6['wideip.failure-rcode-response'], 'enabled');
  });
  test('无池或未解析池保留 wideip 行，统计包含所有行', function () {
    assertEq(result.stats.noPool, 2);
    assertEq(result.stats.unresolved, 1);
    var row = result.rows.filter(function (r) { return r['wideip.name'] === 'no-pool.example.test'; })[0];
    assertEq(row['pool.name'], '');
    assertEq(row['wideip.state'], 'disabled');
    assertEq(row['wideip.failure-rcode-response'], 'disabled');
  });
  test('failure-rcode-response 缺省、enabled、disabled 规则', function () {
    assertEq(F5GtmProcess.failureRcodeResponse({}), 'disabled');
    assertEq(F5GtmProcess.failureRcodeResponse({'failure-rcode': 'nxdomain'}), 'disabled');
    assertEq(F5GtmProcess.failureRcodeResponse({'failure-rcode-response': 'enabled'}), 'enabled');
    assertEq(F5GtmProcess.failureRcodeResponse({'failure-rcode-response': 'enabled', 'failure-rcode': 'nxdomain'}), 'nxdomain');
    assertEq(F5GtmProcess.failureRcodeResponse({'failure-rcode-response': 'disabled', 'failure-rcode': 'nxdomain'}), 'disabled');
  });
  test('配置字段与对象名不使用原型链', function () {
    var obj = F5GtmProcess.parseTmsh('gtm server sample {\n__proto__ {\n disabled\n}\n}\n');
    assertEq(Object.getPrototypeOf(obj), null);
    assertEq(Object.getPrototypeOf(obj['gtm server sample']), null);
    assertEq({}.disabled, undefined);
  });
  test('预览过滤只匹配选中列，不改变原始数据', function () {
    assertEq(F5GtmProcess.filterRows(result.rows, 'DC-A', ['server.datacenter']).length, 2);
    assertEq(F5GtmProcess.filterRows(result.rows, 'nonexistent', ['wideip.name']).length, 0);
    assertEq(result.rows.length, 5);
  });
  test('CSV 包含 BOM、原始行，按指定列顺序且转义特殊字符', function () {
    var csv = F5GtmProcess.toCsv([{'a':'中文,字段','b':'";x','c':'=1+1'}], ['b','a','c'], ['B','A','C']);
    assertEq(csv, '\uFEFFB,A,C\r\n""";x","中文,字段",\'=1+1');
  });
  test('字段偏好保存全部空选择而非恢复默认，清洗未知或重复字段', function () {
    var old = global.localStorage, saved = null;
    global.localStorage = { getItem: function () { return saved; }, setItem: function (key, v) { saved = v; } };
    try {
      var pref = F5Fields.loadPref();
      assertEq(pref.orders['全量导出'], null);
      pref.orders['全量导出'] = { wideip: [], pool: [], server: [], vs: [] };
      F5Fields.savePref(pref);
      var reloaded = F5Fields.loadPref();
      assertEq(reloaded.orders['全量导出'].wideip.length, 0);
      pref.orders['全量导出'].wideip = ['bogus', 'wideip.name', 'wideip.name'];
      F5Fields.savePref(pref);
      assertEq(F5Fields.loadPref().orders['全量导出'].wideip.join(','), 'wideip.name');
    } finally {
      if (typeof old === 'undefined') delete global.localStorage;
      else global.localStorage = old;
    }
  });
};
