# GSLB 多文件对比（gslb-json-compare）

## 功能
- 多个 GSLB JSON 横向比对状态字段
- 唯一键：域名+类型+数据中心+成员名称+成员IP
- 在原对比列勾选“全局地址池是否启用”即可和其他状态同时对比，读取全局 `gpool[].enable`，而非池成员或 DC 成员的启用字段。勾选时显示全局地址池名称，并将地址池名称纳入唯一键，避免同一域名下多个池中的相同成员被合并。无对应地址池或启用字段为空判为缺失。沿用域名引用的地址池范围（未被域名引用的池不展开）。
- 支持文件重命名、结果过滤、Excel 导出

## 模块逻辑
1. `app.js/onFilesSelected` 读取多文件 JSON
2. `process.js/extractRows` 标准化成 rowMap
3. `process.js/buildComparison` 按唯一键对齐并判定一致/不一致/缺失
4. `app.js/renderTable + applyFilter` 预览过滤
5. `app.js/exportExcel` 调 `BocXlsx.generate` 导出

