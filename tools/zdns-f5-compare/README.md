# ZDNS / F5 配置文件对比（zdns-f5-compare）

## 功能
- 支持两种输入方式：**导出表对比**（ZDNS CSV + F5 CSV）与**配置文件对比**（ZDNS JSON + F5 BIG-IP conf）
- 四种输入格式经适配器转换为同一业务模型，三层判定、页面和导出逻辑共用
- 默认规则直接展示在可编辑 JSON 规则框中，支持字段映射、枚举、等价值组、池名步骤和口径开关；AAAA 后缀规则已移入口径开关并默认开启
- **三层递进主视图**：L1 域名调用 pool → L2 地址池引用 IP → L3 IP 参数（算法、健康探测、状态），逐层下钻并给出「一致 / 不一致」与「首次不一致层级」
- **每层并列展示 ZDNS 与 F5 各自是什么**：L1 并列两侧引用的池名与池数，L2 并列两侧池内成员明细与池级参数归一化值，L3 并列 14 项参数原始值
- 页面结构精简为「文件与口径 → 三层结果卡片 → 分类明细」，不重复展示结论横幅、快捷导航和看板内嵌表格
- 三层结论树保留在导出文件中，页面以 L1/L2/L3 三张结果卡片直接进入对应明细
- **相同池严格按池名规则判定**：池名归一化后必须相同，仅放行配置的 AAAA 后缀与地址池名称映射；不再按成员集合指纹判同池
- 20 类明细 Tab 使用直观分类名称，点击 L1/L2/L3 卡片可直接定位到对应明细并自动过滤异常行
- 表格预览与 CSV 导出隐藏源文件行号、组内序号等技术列；差异单元格红底高亮、池名经规则归一蓝底、口径提示黄底
- F5 `ratio=0` 分类逐条展示实际成员名称与 IP，不再只显示占位行数
- F5 地址池存在但成员字段全部为空时，按 0 个有效成员参与 L2 比较，并单列「F5空成员池提示」，不再虚构成 `//0` 成员
- 「F5空成员池提示」会给出排查方向：若源 `.conf` 中该池确有成员，则说明该 CSV 由旧版导出工具生成（旧版无法解析含 IPv6 冒号的成员节点名），需用最新版本重新导出，或直接改用「配置文件对比」加载 `.conf`
- F5 CONF 成员节点名的 IPv6 冒号未转义时（`/Common/server_x:vs_y_fd00:0:2:..._8848`），按已知 server 名前缀切分，不再把 vs 名切碎导致整池成员丢失
- 配置中存在只差大小写的同名 server（`server_IFMS` / `server_ifms`）时，成员按精确大小写匹配，避免串到另一个虚拟服务
- 成员名 `__1` / `___1` 重名后缀归一化后再配对：ZDNS 导出追加后缀、F5 用原名时，同一 IP/端口仍视为同一成员
- ZDNS JSON 找不到 `data_center[].gmembers[]` 定义时，服务成员状态与健康模板保持为空，不回退到池内成员状态或池级模板
- 池级 TTL 等参数按全体成员的有效取值集合比较；同一池存在多个不同取值时并列展示（如 `30 / 300`）
- 规则修改说明与默认规则 JSON 编辑框；修改后点击「开始对比」即生效
- F5 状态取 server / virtual-server 的配置启停；ZDNS 取 `enable`，不把 `Unknown` 运行状态当作健康结果
- 当前表 CSV 导出，或一键打包下载全部 20 张 UTF-8 BOM CSV（zip）

## 项目规则包怎么修改

1. 默认加载 **通用默认模板**，已包含状态、失败应答、域名算法、池主备算法、健康检查有效性等 F5/ZDNS 通用参数映射；不包含项目专属数据中心或地址池名称映射。
2. 先执行一次对比，再打开「规则修改说明」按实际差异核对口径。
3. 在下方默认规则 JSON 中补充数据中心、枚举、等价值组或池名规则。
4. AAAA 记录类型后缀规则在「口径开关」中控制，默认开启。
5. 修改完成后点击「开始对比」生效；规则 JSON 可复制供 CLI `--rules` 使用。

### 默认算法对应关系

- 域名算法：`sp ↔ topology`、`rr ↔ round-robin`、`ga ↔ global-availability`。
- 池主算法：`wrr ↔ ratio / lowest-round-trip-time`、`sp ↔ topology`、`ga ↔ global-availability`、`rr ↔ round-robin`。
- 池备算法：`none ↔ none`、`rr ↔ round-robin`、`ga ↔ global-availability`、`sp ↔ topology`。

池主算法使用 `poolPrimaryAlgoGroups` 保存分组对应，每组内部等价、不同组之间不相等，避免把 `sp` 和 `rr` 误判为相同。`poolPrimaryAlgoZ` / `poolPrimaryAlgoF` 保留用于兼容旧规则和说明。编辑 JSON 时注意对象键、数组元素之间必须有英文逗号。

常用 JSON 结构：

```json
{
  "schemaVersion": 2,
  "profileName": "项目A-生产对比",
  "dcMap": { "ZDNS数据中心": "F5数据中心" },
  "valueMaps": {
    "bool": { "Z": { "yes": "enabled", "no": "disabled" } }
  },
  "equivalenceGroups": {
    "pool_primary_algo": [["wrr", "ratio"]]
  },
  "poolNameSteps": [
    { "type": "mapping", "values": { "旧池名": "新池名" } },
    { "type": "stripSuffix", "suffix": "_AAAA", "whenType": "AAAA" }
  ],
  "options": {
    "excludeRatioZero": true,
    "ignoreF5BlankTtl": false
  }
}
```

`poolNameSteps` 支持 `mapping`、`stripSuffix`、`replace`、`lowercase`，按数组顺序执行。只有归一化后名称完全相同才判为同池。

## 相同池判定（重要口径）
**池名按配置规则归一化后必须完全相同，才视为同一地址池。** 不再使用「记录名称+IP+端口集合相同即同池」的指纹等价，也不再自动接受 `_ipv6`、运营商后缀等未配置的命名差异。

仅允许两类归一化规则：
1. **ZDNS AAAA 追加记录类型后缀**：仅当记录类型为 AAAA 时，去掉配置的后缀（默认 `_AAAA`）再比较；F5 允许 A/AAAA 池重名，ZDNS 不允许。
2. **地址池名称映射**：按「旧名→新名」映射精确匹配，支持 `_1` 撞名后缀；映射可链式应用。规则默认关闭，导入 TXT/JSON 后自动启用。

AAAA 后缀与地址池名称映射均位于「文件与对比口径 → 口径开关」。地址池名称映射默认关闭，点击「导入地址池映射关系表」选择 TXT 或 JSON 后自动启用；已加载数量会显示在按钮旁。映射关系保存在默认规则 JSON 的 `poolNameRules.test6Map` 中。

## 三层对比口径
| 层级 | 检查对象（主键） | 每层分别看 ZDNS / F5 | 判定口径 |
|---|---|---|---|
| **L1 域名层** | 域名 + 类型（**不拆数据中心**，整域看引用的 pool 全集） | `ZDNS引用池数` / `F5引用池数`、`ZDNS池名` / `F5池名`（两侧完整池名列表）；域名启用、失败应答策略、域名负载均衡算法、TTL 的 ZDNS/F5 原始值并列 | 两侧池名集合按配置规则归一化后必须相同；单列「池名字面是否相同」与「命名关系」，未命中规则判「不一致」 |
| **L2 地址池层** | 逻辑池（域名 + 类型 + ZDNS 池名） | `ZDNS池成员` / `F5池成员`（成员名称/IP/端口完整列表）、有效成员数；地址池类型、TTL、主/备算法、池启用、健康检查有效性 6 组归一化值 `X(ZDNS归一)` / `X(F5归一)` 并列 | 先按严格池名规则配对，再比较有效 IP 集合与池级参数；池名配对成功但成员不同记「池名配对·成员不同」 |
| **L3 IP 层** | 行级对齐后的每个有效成员 IP | 域名/池/IP 全量 14 项参数：算法（域名算法、主/备算法、端口、成员权重）、健康探测（有效性、模板、server+vs 状态）、启用/失败应答等，每项 `X(ZDNS)` / `X(F5)` 原始值并列 | 与「配置不相同」同口径逐字段对照；**ZDNS `member.ratio` 对应 F5 `pool-member-ratio`，权重不同计入不一致** |

**为何 L1 保留「类型」只去掉「数据中心」**：F5 允许 A/AAAA 池重名，ZDNS 靠追加 `_AAAA` 后缀区分；若按纯域名聚合，两类的池会混为 10 个 vs 5 个，制造假差异。数据中心是成员属性，放到 L2「覆盖数据中心」与 L3「数据中心」列展示。

三层彼此独立诊断，同时通过「三层下钻结论树」按 L1→L2→L3 标注首次不一致落点。

## 其余对比口径
1. 业务键：域名 + 类型 + 数据中心(已映射) + 成员名称(已去掉 `__1`/`___1` 重名后缀) + 成员IP；池名不参与主键，同键多池按组内序号配对
2. 占位成员：F5 会把全部 DC 的 Server 挂进每个 Pool，再用 `pool-member-ratio=0` 屏蔽不参与负载的成员；占位行单独统计不计差异（可关闭）。「池成员数量对照」逐池列出 F5 挂接数 / 有效数 / ZDNS 成员数 / 被屏蔽 IP 明细；「F5占位IP无ZDNS归属」单列在 ZDNS 完全找不到归属的占位 IP（仅提示，不计差异）
3. 状态分开比较：①地址池成员是否启用读取 ZDNS `gpool[].gmember_list[].enable`，对应 F5 `member-status`；②ZDNS 服务成员状态读取 `data_center[].gmembers[].enable`，F5 无同名概念，按 `server-State` 与 `vs-status` 任一 disabled 即禁用进行联合判定。两种 ZDNS 状态互不替代
4. 健康检查有效性：F5 `Verify Member Availability=enable` 等同于 ZDNS `pool.hm_gool_flag=no`
5. 健康检查模板：F5 CSV 优先读取 `vs-monitor`，为空时回退 `monitor`；F5 `destination` 的 IPv4 `ip:port` / IPv6 `ip.port` 会分离端口，成员 IP 按裸 IP 对齐
5. F5 TTL 为空默认按全局默认处理，不判差异，仍单列提示；关闭「F5 TTL 为空按全局默认处理，不判差异」开关后按实际空值参与比较

## 模块逻辑
1. `js/adapters.js` — ZDNS JSON、F5 conf 格式适配器，输出统一扁平表
2. `js/rules.js` — 版本化项目规则包、字段配置、枚举/等价值组、池名步骤、规则说明与严格同池判定
3. `js/process.js` — 纯函数引擎：解析、归一化、行级对齐、严格池名配对、联合状态校验、逐池成员数量对照、**三层递进校验**与 20 张报告表生成
4. `js/app.js` — 输入方式切换、文件读取、口径开关与默认规则 JSON、三层下钻看板、汇总卡/分类 Tab 预览、CSV 与 zip 导出
5. `shared/js/csv.js` — 共享 CSV 解析/生成模块（BOM、引号、CRLF）

## 输出清单（打包 zip 内）
`00_three_layer_tree.csv`、`01_l1_domain_pool.csv`、`02_l2_pool_ip.csv`、
`03_l3_ip_params.csv`、`04_l3_weight_hint.csv`、`05_summary.csv`、
`06_attribute_diff.csv`、`07_only_zdns.csv`、`08_only_f5.csv`、
`09_pool_equivalent.csv`、`10_pool_member_diff.csv`、`11_pool_name_mapping.csv`、
`12_server_vs_state.csv`、`13_no_pool_domain.csv`、`14_f5_ratio0_stats.csv`、
`15_pool_member_counts.csv`、`16_f5_orphan_placeholder.csv`、`17_f5_blank_ttl.csv`、
`18_mapping_rules.csv`、`19_consistent_detail.csv`

## 与 Python CLI 的关系
网页版用于交互核验与报告导出；批量/自动化仍可用 `zdns_f5_compare.py`。
CLI 支持 CSV、ZDNS JSON 与 F5 BIG-IP conf，需与本目录同级的 `zdns_f5_config_adapters.py` 配合。
网页规则包可通过 `--rules` 交给 CLI 复用核心映射、枚举、等价值组与池名步骤；网页高级字段绑定与字段筛选以网页端为准。

CLI 也可直接导入映射对应关系：

```bash
python3 zdns_f5_compare.py gslb.csv f5.csv \
  --pool-name-map "映射对应关系.txt" \
  -o report.xlsx
```

`--pool-name-map`（别名 `--test6-map`）支持 TXT 或 JSON；`--pool-map` 仍兼容旧 JSON 映射，并会启用统一池名规则。

配置文件模式：

```bash
python3 zdns_f5_compare.py "GSLB数据.json" "bigip_gtm.conf" \
  --rules "项目A规则包.json" -o report.xlsx
```

## 12-23 全量数据参考
- 通用默认模板默认启用 AAAA 后缀规则，但不包含项目数据中心或 test6 地址池名称映射；当前项目仍需补充对应规则。
- 当前项目模板启用 AAAA 后缀并导入 166 条地址池名称映射后：L1 294/294、L2 1331/1331、L3 3619/3619、最终一致 294/294；池配对 1331、未命中规则 0。
- 成员权重按 `member.ratio ↔ pool-member-ratio` 逐项校验；12-23 数据 3,619 条有效成员权重全部相同，其中 357 条非 1 权重也一致。
- ZDNS JSON 的地址池成员启停从 `gpool[].gmember_list[]` 中对应 `gmember_name` 条目的 `enable` 读取；服务成员状态从 `data_center[].gmembers[]` 中对应成员的 `enable` 读取；健康检查模板从同一成员定义的 `hms` 读取。三个字段来源独立。
- L3 权重只展示「成员权重(ZDNS)」「成员权重(F5)」两列，原始字段名保留在规则说明中，不再重复展示。
- 12-22 真实 JSON + F5 conf 验收（两种状态分离后）：L1 294/294、L2 1331/1331、L3 3619/3619，最终一致 294/294；配置不相同 0，健康检查模板差异 0，成员权重差异 0。
