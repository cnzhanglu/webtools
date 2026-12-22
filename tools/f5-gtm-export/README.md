# F5 GTM 配置导出

在浏览器本地解析 F5 BIG-IP GTM 的多行 tmsh 文本（例如 bigip_gtm.conf），按 wideip、pool、server、virtual-server 四组字段导出 CSV。支持 A / AAAA，以及传统设备地址和新版 server / VS 名称引用。不是运行状态检测工具。

## 使用

1. 从工具箱打开本工具，选择 GTM 配置文本（.conf、.txt）；不上传文件。
2. 导入后自动预览。展开字段选择，使用「全量导出」或「核心字段」，增减和调整字段顺序。
3. 搜索可过滤预览；「导出全量 CSV」按当前字段导出所有解析行（UTF-8 BOM，Excel 可打开）。
4. 字段方案保存在本地浏览器中，不保存原始配置。

## 取值口径

- 全量默认 25 列，保留原工具的表头与 F5 参数名称。
- failure-rcode-response 缺省为 disabled；只有 enabled 输出 enabled；同时配置 failure-rcode 时输出其值。
- State/status 表示配置中的 disabled 标记，无标记为 enabled，不代表实时健康状态。
- 所有单元格移除 /Common/ 前缀。未对应字段 Verify Member Availability、vs-monitor、pool-ratio 留空。
- 成员优先按 server 名关联，传统命名按地址回退；VS 优先匹配引用，未匹配时沿用原工具全展开规则。无可解析地址池的 wideip 保留一行。实际配置请核验未关联 server 和未解析 pool 数量；其他记录类型及非多行 tmsh 语法不在当前支持范围。
- 对可能被电子表格当作公式的 CSV 单元格添加文本前缀。

## 文件

- index.html / css/tool.css：工具界面，复用根站点样式和 PWA。
- js/process.js：tmsh 解析、关联、过滤与 CSV 构建。
- js/fields.js：25 列字段、预设及本地偏好。
- js/transfer.js：字段穿梭及排序。
- js/app.js：导入、交互、虚拟滚动、预览与下载。
- tests/f5-gtm-export.test.js：合成 tmsh 配置回归用例。

不依赖后端或外部 CDN，支持 file:// 双击、HTTP 和 HTTPS/PWA。不会连接 F5 设备或修改其配置。
