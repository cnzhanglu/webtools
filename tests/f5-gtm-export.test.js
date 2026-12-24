'use strict';

/** F5 GTM parser tests use synthetic tmsh input only. */
module.exports = function (test, assert, assertEq) {
  test('解析器提供 25 列契约', function () {
    assertEq(F5Parser.COLUMNS.length, 25);
    assertEq(F5Parser.COLUMNS[0], 'wideip.name');
    assertEq(F5Parser.COLUMNS[24], 'vs.status');
  });

  test('解析 wideip 默认值、状态与 /Common/ 前缀', function () {
    var result = F5Parser.parse([
      'gtm wideip a /Common/example.test {',
      '  disabled',
      '  failure-rcode-response enabled',
      '  failure-rcode nxdomain',
      '}'
    ].join('\n'));
    assertEq(result.rows.length, 1);
    assertEq(result.rows[0]['wideip.name'], 'example.test');
    assertEq(result.rows[0]['wideip.state'], 'disabled');
    assertEq(result.rows[0]['wideip.pool-lb-mode'], 'round-robin');
    assertEq(result.rows[0]['wideip.failure-rcode-response'], 'nxdomain');
  });

  test('无池 wideip 仍保留一条记录', function () {
    var result = F5Parser.parse('gtm wideip a /Common/no-pool.example {\n}\n');
    assertEq(result.rows.length, 1);
    assertEq(result.rows[0]['wideip.name'], 'no-pool.example');
    assertEq(result.rows[0]['pool.name'], '');
    assertEq(result.stats.noPool, 1);
  });
};
