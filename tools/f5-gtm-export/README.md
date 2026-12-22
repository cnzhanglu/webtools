# F5 GTM 配置导出（f5-gtm-export）

## 功能
- 导入 F5 BIG-IP GTM 配置（bigip_gtm.conf），浏览器本地解析，不上传
- 提取 wideip / pool / server / virtual-server 四层对象，形成 25 列明细表
- 字段穿梭框自由选择与排序，方案记忆（localStorage）
- 虚拟滚动预览、关键字过滤、导出带 UTF-8 BOM 的 CSV

## 取值口径
- failure-rcode-response：无该行 -> `disabled`；仅 `enabled` -> `enabled`；`failure-rcode <值>` + `enabled` -> 取 `<值>`（如 nxdomain）
- State/status 列：有 `disabled` 标记 -> `disabled`，无 -> `enabled`
- 所有单元格统一去掉 `/Common/` 前缀
- `Verify Member Availability` / `vs-monitor` / `pool-ratio`：F5 配置无对应字段，留空
- 行粒度：每个「成员 × 虚拟服务」一行；无池 wideip 保留一行、其余列留空
- 数据中心、监控模板、算法名等取 F5 配置原值，不做术语翻译

## 模块逻辑
1. `parser.js/parseTmsh` 解析 tmsh 配置块
2. `parser.js/buildObjects` 关联 server（含 IPv6 规范化）/ pool / wideip
3. `parser.js/buildRows` 生成 25 列行数据（成员 × 虚拟服务）
4. `app.js/onFileSelected` 读取文件并调用解析
5. `transfer.js/TransferGroup` 字段穿梭与排序
6. `app.js/preview` 虚拟滚动预览；`app.js/exportCsv` 导出 CSV

## 验证
- 用真实 bigip_gtm.conf 解析：8426 数据行 + 6 无池 = 8432 行，与 Python 版 `f5_gtm_25col.py` 完全一致
- failure-rcode-response 分布、各 State 列分布、/Common/ 残留均为 0，与 Python 版一致
