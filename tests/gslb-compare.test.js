/** GSLB 多文件对比：全局地址池与成员启用状态分离。 */
module.exports = function (test, assert, assertEq) {
  var poolKeys = GslbCompareFields.POOL_KEY_COLUMNS;
  var poolStatus = ['pool.enable'];

  function comparePools(jsons) {
    return GslbCompareProcess.buildComparison(jsons.map(function (json, i) {
      return {
        displayName: 'file' + (i + 1),
        rowMap: GslbCompareProcess.extractPoolRows(json)
      };
    }), poolStatus, poolKeys);
  }

  function byName(rows, name) {
    return rows.find(function (row) { return row['pool.name'] === name; });
  }

  test('全局地址池：按名称对齐，不受顺序、域名引用、成员状态影响', function () {
    var first = {
      ADD: [{ name: 'example.test', type: 'A', gpool_list: [{ gpool_name: 'shared' }] }],
      gpool: [
        { name: 'shared', enable: 'yes', gmember_list: [{ enable: 'no' }] },
        { name: 'unused', enable: 'no', gmember_list: [] },
        { name: 'empty', enable: 'yes' }
      ]
    };
    var second = {
      gpool: [
        { name: 'empty', enable: 'yes' },
        { name: 'unused', enable: 'yes' },
        { name: 'shared', enable: 'yes', gmember_list: [{ enable: 'yes' }] }
      ]
    };
    var third = { gpool: [{ name: 'shared', enable: 'yes' }, { name: 'unused', enable: 'no' }, { name: 'empty', enable: 'yes' }] };
    var rows = comparePools([first, second, third]);
    assertEq(rows.length, 3);
    assertEq(byName(rows, 'shared')['result.summary'], '一致');
    assertEq(byName(rows, 'unused')['file1.pool.enable'], 'no');
    assertEq(byName(rows, 'unused')['file2.pool.enable'], 'yes');
    assertEq(byName(rows, 'unused')['result.pool.enable'], '不一致');
    assertEq(byName(rows, 'empty')['result.summary'], '一致');
  });

  test('全局地址池：单侧地址池、单侧字段及全部字段缺失均为缺失', function () {
    var rows = comparePools([
      { gpool: [{ name: 'removed', enable: 'yes' }, { name: 'unknown', enable: 'no' }, { name: 'all-unknown' }] },
      { gpool: [{ name: 'added', enable: 'no' }, { name: 'unknown', enable: '' }, { name: 'all-unknown', enable: null }] }
    ]);
    ['removed', 'added', 'unknown', 'all-unknown'].forEach(function (name) {
      assertEq(byName(rows, name)['result.summary'], '缺失', name);
    });
    assertEq(byName(rows, 'unknown')['file1.pool.enable'], 'no');
    assertEq(byName(rows, 'unknown')['file2.pool.enable'], '');
  });

  test('全局地址池：false、0 均保留；特殊地址池名称不被原型属性覆盖', function () {
    var rows = comparePools([
      { gpool: [{ name: '__proto__', enable: false }, { name: 'constructor', enable: 0 }] },
      { gpool: [{ name: '__proto__', enable: false }, { name: 'constructor', enable: 1 }] }
    ]);
    assertEq(rows.length, 2);
    assertEq(byName(rows, '__proto__')['file1.pool.enable'], false);
    assertEq(byName(rows, '__proto__')['result.summary'], '一致');
    assertEq(byName(rows, 'constructor')['file1.pool.enable'], 0);
    assertEq(byName(rows, 'constructor')['result.summary'], '不一致');
  });

  test('全局地址池：不将缺少 gpool 的导出误判为禁用', function () {
    var rows = comparePools([{ ADD: [] }, { gpool: [{ name: 'p1', enable: 'no' }] }]);
    assertEq(rows.length, 1);
    assertEq(rows[0]['result.summary'], '缺失');
    assertEq(rows[0]['file1.pool.enable'], '');
  });

  test('原成员对比：地址池启用状态不影响地址池成员和 DC 成员启停结果', function () {
    var keys = ['member.pool_enable', 'member.enable'];
    function fixture(pool, member, dc) {
      return {
        ADD: [{ name: 'example.test', type: 'A', gpool_list: [{ gpool_name: 'pool' }] }],
        gpool: [{ name: 'pool', enable: pool, gmember_list: [
          { dc_name: 'dc', gmember_name: 'gm', ip: '192.0.2.1', port: 443, enable: member }
        ] }],
        data_center: [{ name: 'dc', gmembers: [{ gmember_name: 'gm', enable: dc }] }]
      };
    }
    var files = [fixture('yes', 'no', 'yes'), fixture('no', 'no', 'no')].map(function (json, i) {
      return { displayName: 'file' + (i + 1), rowMap: GslbCompareProcess.extractRows(json, keys) };
    });
    var rows = GslbCompareProcess.buildComparison(files, keys);
    assertEq(rows.length, 1);
    assertEq(rows[0]['domain.name'], 'example.test');
    assertEq(rows[0]['member.port'], '443');
    assertEq(rows[0]['result.member.pool_enable'], '一致');
    assertEq(rows[0]['result.member.enable'], '不一致');
    assertEq(rows[0]['result.summary'], '不一致');
    assertEq(rows[0]['pool.name'], undefined);
  });
};
