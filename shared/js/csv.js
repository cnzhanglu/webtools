/**
 * 共享 CSV 解析与生成模块（无外部依赖，供各工具复用）
 *
 * 职责：
 *   - parse：解析 UTF-8（含 BOM）CSV 文本为表头与二维字符串数组
 *   - toCsv / encode：把表头与数据行序列化为 CSV 文本或字节流
 *
 * 数据流：
 *   原始 CSV 文本 → 逐字符状态机（处理引号、逗号、换行）→ { headers, rows }
 *   { headers, rows } → 转义与拼接 → UTF-8 BOM CSV 文本 / Uint8Array
 *
 * 兼容：Chrome 86+ / Go WebView；仅使用 ES5 语法与标准 TextEncoder。
 */
var BocCsv = (function () {
  'use strict';

  var BOM = '\ufeff';

  /**
   * 解析 CSV 文本
   * @param {string} text - 原始文本（自动去除 UTF-8 BOM）
   * @param {Object} [opts] - { delimiter=',', hasHeader=true, fillRow=true }
   * @returns {{headers: string[], rows: string[][]}}
   */
  function parse(text, opts) {
    var o = opts || {};
    var delim = o.delimiter || ',';
    var hasHeader = o.hasHeader !== false;
    var fillRow = o.fillRow !== false;
    var src = String(text === null || text === undefined ? '' : text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

    var records = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    var len = src.length;

    // 状态机：双引号内 ""表示一个字面引号，引号外遇分隔符结束字段、遇换行结束记录
    while (i < len) {
      var ch = src.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (src.charAt(i + 1) === '"') {
            field += '"';
            i += 2;
            continue;
          }
          inQuotes = false;
          i += 1;
          continue;
        }
        field += ch;
        i += 1;
        continue;
      }
      if (ch === '"' && field === '') {
        inQuotes = true;
        i += 1;
        continue;
      }
      if (ch === delim) {
        row.push(field);
        field = '';
        i += 1;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        row.push(field);
        records.push(row);
        row = [];
        field = '';
        if (ch === '\r' && src.charAt(i + 1) === '\n') i += 2;
        else i += 1;
        continue;
      }
      field += ch;
      i += 1;
    }

    // 收尾：非空字段或已有列时补最后一行
    if (field !== '' || row.length > 0) {
      row.push(field);
      records.push(row);
    }

    // 丢弃纯空行（所有列均为空字符串）
    records = records.filter(function (r) {
      for (var k = 0; k < r.length; k++) {
        if (r[k] !== '') return true;
      }
      return false;
    });

    var headers = [];
    var rows = [];
    if (hasHeader && records.length > 0) {
      headers = records[0].slice();
      rows = records.slice(1);
    } else {
      var maxCols = 0;
      for (var r = 0; r < records.length; r++) {
        if (records[r].length > maxCols) maxCols = records[r].length;
      }
      for (var c = 0; c < maxCols; c++) headers.push('列' + (c + 1));
      rows = records;
    }

    if (fillRow) {
      var width = headers.length;
      for (var m = 0; m < rows.length; m++) {
        while (rows[m].length < width) rows[m].push('');
      }
    }
    return { headers: headers, rows: rows };
  }

  /** 单个字段转义：含分隔符、引号或换行时包裹双引号 */
  function escapeField(value, delimiter) {
    var s = value === null || value === undefined ? '' : String(value);
    var d = delimiter || ',';
    if (s.indexOf('"') !== -1 || s.indexOf(d) !== -1 || s.indexOf('\n') !== -1 || s.indexOf('\r') !== -1) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  /**
   * 生成 CSV 文本（默认带 UTF-8 BOM，便于 Excel 直接双击打开）
   * @param {string[]} headers
   * @param {Array[]} rows
   * @param {Object} [opts] - { bom=true, delimiter=',' }
   */
  function toCsv(headers, rows, opts) {
    var o = opts || {};
    var delim = o.delimiter || ',';
    var bom = o.bom !== false;
    var lines = [];
    var h = headers || [];
    lines.push(h.map(function (v) { return escapeField(v, delim); }).join(delim));

    var data = rows || [];
    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var cells = [];
      for (var c = 0; c < h.length; c++) {
        cells.push(escapeField(r[c], delim));
      }
      lines.push(cells.join(delim));
    }
    return (bom ? BOM : '') + lines.join('\r\n') + '\r\n';
  }

  /** 生成 CSV 字节流（用于 zip 打包下载） */
  function encode(headers, rows, opts) {
    return new TextEncoder().encode(toCsv(headers, rows, opts));
  }

  return {
    parse: parse,
    toCsv: toCsv,
    encode: encode,
    escapeField: escapeField
  };
})();
