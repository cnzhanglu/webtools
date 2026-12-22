#!/usr/bin/env node
/**
 * 工具箱单元测试入口（Node.js，无外部依赖）
 *
 * 用法：node tests/run-tests.js
 * 退出码：0 = 全部通过；1 = 存在失败
 */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');
var passed = 0;
var failed = 0;

function loadScript(relPath) {
  var full = path.join(ROOT, relPath);
  var code = fs.readFileSync(full, 'utf8');
  vm.runInThisContext(code, { filename: relPath });
}

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  \u2713 ' + name);
  } catch (e) {
    failed++;
    console.error('  \u2717 ' + name);
    console.error('    ' + (e && e.message ? e.message : e));
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEq(a, b, msg) {
  if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b));
}

loadScript('shared/js/utils.js');
console.log('\nBocUtils');
require('./utils.test.js')(test, assert, assertEq);

loadScript('shared/js/ipcidr.js');
console.log('\nBocIpCidr');
require('./ipcidr.test.js')(test, assert, assertEq);

loadScript('tools/net-policy/js/ip.js');
console.log('\nNetPolicyIp');
require('./net-policy-ip.test.js')(test, assert, assertEq);

loadScript('tools/cidr-vs/js/process.js');
console.log('\nCidrVsProcess');
require('./cidr-vs.test.js')(test, assert, assertEq);

loadScript('tools/cidr-vs/js/excel-lookup.js');
console.log('\nCidrExcelLookup');
require('./cidr-excel-lookup.test.js')(test, assert, assertEq);

loadScript('tools/net-summary/js/process.js');
console.log('\nNetSummaryProcess');
require('./net-summary.test.js')(test, assert, assertEq);

loadScript('tools/subnet-calc/js/ip.js');
loadScript('tools/subnet-calc/js/calc.js');
console.log('\nSubnetCalc');
require('./subnet-calc.test.js')(test, assert, assertEq);

loadScript('tools/iptables-gen/js/template.js');
loadScript('tools/iptables-gen/js/parse.js');
console.log('\nIptablesParse');
require('./iptables-parse.test.js')(test, assert, assertEq);

loadScript('tools/text-join/js/process.js');
console.log('\nTextJoinProcess');
require('./text-join.test.js')(test, assert, assertEq);

loadScript('tools/excel2json/js/validate.js');
console.log('\nExcel2JsonValidate');
require('./excel2json-validate.test.js')(test, assert, assertEq);

loadScript('tools/excel2json/js/process.js');
console.log('\nExcel2JsonProcess');
require('./excel2json-process.test.js')(test, assert, assertEq);

loadScript('shared/js/xlsx.js');
loadScript('tools/excel2json/js/gslb-lookup.js');
loadScript('tools/excel2json/js/dns-lookup.js');
loadScript('tools/excel2json/js/emergency-cmd.js');
console.log('\nExcel2JsonEmergency');
require('./excel2json-emergency.test.js')(test, assert, assertEq);

loadScript('shared/js/utils.js');
loadScript('tools/gslb-json-export/js/fields.js');
loadScript('tools/gslb-json-export/js/process.js');
loadScript('tools/gslb-json-export/js/commands.js');
console.log('\nGslbCommands');
require('./gslb-commands.test.js')(test, assert, assertEq);

console.log('\nGslbTopology');
require('./gslb-topology.test.js')(test, assert, assertEq);

loadScript('tools/gslb-json-compare/js/fields.js');
loadScript('tools/gslb-json-compare/js/process.js');
console.log('\nGslbCompare');
require('./gslb-compare.test.js')(test, assert, assertEq);

loadScript('tools/dynamic-routing/js/process.js');
console.log('\nDynamicRoutingProcess');
require('./dynamic-routing.test.js')(test, assert, assertEq);

loadScript('tools/dns-zone-summary/js/process.js');
console.log('\nDnsZoneSummaryProcess');
require('./dns-zone-summary.test.js')(test, assert, assertEq);

loadScript('tools/f5-gtm-export/js/fields.js');
loadScript('tools/f5-gtm-export/js/process.js');
console.log('\nF5GtmProcess');
require('./f5-gtm-export.test.js')(test, assert, assertEq);

console.log('\nSW / Registry');
require('./sw-precache.test.js')(test, assert, assertEq, ROOT);

console.log('\n' + '-'.repeat(40));
console.log('通过 ' + passed + '，失败 ' + failed);
process.exit(failed > 0 ? 1 : 0);
