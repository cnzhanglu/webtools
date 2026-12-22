/** GSLB 多文件对比：全局地址池与成员启用状态分离。 */
module.exports = function (test, assert, assertEq) {
  function fixture(states, order, memberEnable, dcEnable) {
    return {
      ADD: [{ name: 'example.test', type: 'A', gpool_list: order.map(function (name) {
        return { gpool_name: name, enable: 'reference-not-global' };
      }) }],
      gpool: Object.keys(states).map(function (name) {
        return { name: name, enable: states[name], gmember_list: [
          { dc_name: 'dc', gmember_name: 'gm', ip: '192.0.2.1', port: 443, status: 'up', enable: memberEnable || 'no' }
        ] };
      }),
      data_center: [{ name: 'dc', gmembers: [{ gmember_name: 'gm', enable: dcEnable || 'yes' }] }]
    };
  }

  function compare(jsons, keys) {
    return GslbCompareProcess.buildComparison(jsons.map(function (json, i) {
      return {
        displayName: 'file' + (i + 1),
        rowMap: GslbCompareProcess.extractRows(json, keys)
      };
    }), keys);
  }

  function byPool(rows, name) {
    return rows.find(function (row) { return row['pool.gpool_name'] === name; });
  }

  test('全局地址池：为原对比列的可选字段，默认不勾选', function () {
    var field = GslbCompareFields.STATUS_COLUMNS.find(function (f) { return f.key === 'pool.enable'; });
    assert(field);
    assertEq(field.checked, false);
    assertEq(GslbCompareFields.keyLabel(field.key), '全局地址池是否启用');
    assertEq(GslbCompareFields.getKeyColumns(['member.status']).length, 6);
    assertEq(GslbCompareFields.getKeyColumns(['pool.enable']).length, 7);
  });

  test('全局地址池：同域名的相同成员在不同池中独立对比，不受池顺序影响', function () {
    var rows = compare([
      fixture({ p1: 'yes', p2: 'no' }, ['p1','p2']),
      fixture({ p1: 'no', p2: 'no' }, ['p2','p1']),
      fixture({ p1: 'yes', p2: 'no' }, ['p2','p1'])
    ], ['member.status', 'pool.enable', 'member.pool_enable', 'member.enable']);
    assertEq(rows.length, 2);
    var a = byPool(rows, 'p1');
    assertEq(a['file1.pool.enable'], 'yes');
    assertEq(a['file2.pool.enable'], 'no');
    assertEq(a['result.pool.enable'], '不一致');
    assertEq(a['result.member.status'], '一致');
    assertEq(a['result.member.pool_enable'], '一致');
    assertEq(a['result.member.enable'], '一致');
    assertEq(a['result.summary'], '不一致');
    assertEq(byPool(rows, 'p2')['result.summary'], '一致');
  });

  test('全局地址池：地址池或 enable 字段缺失，不视为禁用', function () {
    var rows = compare([
      fixture({ p1: 'no' }, ['p1','missing']),
      fixture({ p1: undefined }, ['p1','missing'])
    ], ['pool.enable']);
    assertEq(byPool(rows, 'p1')['result.summary'], '缺失');
    assertEq(byPool(rows, 'p1')['file1.pool.enable'], 'no');
    assertEq(byPool(rows, 'p1')['file2.pool.enable'], '');
    assertEq(byPool(rows, 'missing')['result.summary'], '缺失');
    assertEq(byPool(rows, 'missing')['file1.pool.enable'], '');
  });

  test('全局地址池：无成员的已引用池仍参与对比；false 与 0 保留', function () {
    var a = fixture({ p1: false, p2: 0 }, ['p1','p2']);
    var b = fixture({ p1: false, p2: 1 }, ['p1','p2']);
    a.gpool.forEach(function (pool) { pool.gmember_list = []; });
    b.gpool.forEach(function (pool) { pool.gmember_list = []; });
    var rows = compare([a,b], ['pool.enable']);
    assertEq(rows.length, 2);
    assertEq(byPool(rows, 'p1')['file1.pool.enable'], false);
    assertEq(byPool(rows, 'p1')['result.summary'], '一致');
    assertEq(byPool(rows, 'p2')['file1.pool.enable'], 0);
    assertEq(byPool(rows, 'p2')['result.summary'], '不一致');
  });

  test('原成员对比：未勾选池启用状态时，维持原唯一键和字段', function () {
    var rows = compare([
      fixture({ p1: 'yes', p2: 'no' }, ['p1','p2'], 'no','yes'),
      fixture({ p1: 'no', p2: 'yes' }, ['p2','p1'], 'no','no')
    ], ['member.pool_enable', 'member.enable']);
    assertEq(rows.length, 1);
    assertEq(rows[0]['domain.name'], 'example.test');
    assertEq(rows[0]['member.port'], '443');
    assertEq(rows[0]['result.member.pool_enable'], '一致');
    assertEq(rows[0]['result.member.enable'], '不一致');
    assertEq(rows[0]['result.summary'], '不一致');
    assertEq(rows[0]['pool.gpool_name'], undefined);
  });
};
