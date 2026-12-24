# 默认规则说明（ZDNS / F5 配置文件对比）

这份文档解释 `generic-strict.json`（页面「默认规则」框里那段 JSON）每一个字段的意思、怎么写、什么时候需要改。
读法建议：先看第一节，再看第二节字段表，最后按第五节改。

---

## 一、这套规则在做什么

对比工具会把 ZDNS 与 F5 两侧的配置都归一到**同一套取值**，然后再比。规则只干三件事：

1. **字段对齐**：ZDNS 的哪一列，对应 F5 的哪一列（默认 14 个字段，见第二节）。
2. **取值归一**：两侧写法不同但意思相同，把它们变成同一个词，例如 ZDNS `yes` 与 F5 `enabled`、ZDNS `sp` 与 F5 `topology`。
3. **判定口径**：哪些情况算差异、哪些算等价（数据中心的对应关系、地址池改名的对应关系、空 TTL 是否豁免）。

规则不改变原始数据，只决定“什么算一致、什么算不一致”。所以**同一组文件换一份规则，结论可能不同**——这是正常的，不是工具读错。

---

## 二、14 个参与比较的字段（默认全开）

只有列在这里的字段参与差异判定。表头顺序即页面明细表顺序。

| # | 展示名（`compareFields` 用这个名） | ZDNS 列 | F5 列 | 怎么比 |
|---|---|---|---|---|
| 1 | 域名启用 | 域名是否启用 | wideip-State | 走 `boolMap`：`yes`→`enabled`、`no`→`disabled` |
| 2 | 失败应答策略 | 失败应答策略 | failure-rcode-response | 走 `frrMap` |
| 3 | 域名负载均衡算法 | 域名负载均衡算法 | pool-lb-mode | 走 `wideipAlgoMap` |
| 4 | 地址池类型 | 地址池类型 | type | 统一转小写 `a` / `aaaa` |
| 5 | TTL | TTL | ttl | 按原值比；F5 为空是否豁免由 `options.ignoreF5BlankTtl` 决定 |
| 6 | 地址池主算法 | 地址池主算法 | load-balancing-mode | 走 `poolPrimaryAlgoGroups` 分组 |
| 7 | 地址池备算法 | 地址池备算法 | alternate-mode | 走 `poolBackupAlgoMap` |
| 8 | 地址池是否启用 | 地址池是否启用 | pool-State | 走 `boolMap` |
| 9 | 健康检查有效性 | pool.hm_gool_flag | Verify Member Availability | 走 `hmFlagMap`（注意是反向语义） |
| 10 | 成员端口 | 成员端口 | destination（取端口段） | ZDNS 空值按 `0`；F5 从 `IP:端口` / `IPv6.端口` 中取端口 |
| 11 | 健康检查模板 | 服务成员健康检查模板 | monitor（优先 `vs-monitor`） | 转小写后精确比较 |
| 12 | 地址池成员是否启用 | 地址池成员是否启用 | member-status | 走 `boolMap` |
| 13 | 服务成员状态 | 服务成员是否启用 | server-State + vs-status | ZDNS 走 `boolMap`；F5 两者任一为 disabled 即 `disabled` |
| 14 | 成员权重 | member.ratio | pool-member-ratio | 按原值比，不同即计差异 |

三个容易搞混的点：

- **第 9 项是反向语义**。ZDNS `pool.hm_gool_flag` 表示“是否忽略健康检查”：`no` = 不忽略 = 健康检查有效，对应 F5 `Verify Member Availability = enable`。所以映射表写成 `no → enable`、`yes → disable`。
- **第 12 与第 13 项必须分开**。地址池成员启停取 `gmember_list[].enable`，服务成员状态取成员定义里的 `enable`，两者不是一回事。
- **成员 IP 不参与字段比较**，它是配对用的键。F5 侧 IP 带非零端口时会先剥离（`11.43.32.5:18081` → `11.43.32.5`，`fd00::5.18081` → `fd00::5`）。

---

## 三、映射关系（默认值 + 含义）

### 3.1 数据中心 `dcMap`

默认是空对象，因为每个项目的数据中心命名不同。

```json
"dcMap": {
  "PBA4_TEL": "aw_tel",
  "PBA4_CMCC": "aw_mobile"
}
```

写法是 `"ZDNS 的数据中心名": "F5 的数据中心名"`。
**键必须与 ZDNS 导出值完全一致（区分大小写）**，值必须与 F5 侧一致。写错的表现是：成员全部落进「仅 ZDNS 存在」和「仅 F5 存在」，两侧一条都配不上。

### 3.2 状态 `boolMap`

```json
"boolMap": { "yes": "enabled", "no": "disabled" }
```

键是 ZDNS 写法，值是 F5 写法。适用于域名启用、地址池启用、地址池成员启用、服务成员状态。

### 3.3 失败应答策略 `frrMap`

```json
"frrMap": { "return_to_dns": "disabled", "noerror": "enabled" }
```

即：ZDNS 返回 DNS（交由后端解析）＝ F5 关闭失败应答；ZDNS 返回 noerror ＝ F5 开启失败应答。

### 3.4 域名负载均衡算法 `wideipAlgoMap`

```json
"wideipAlgoMap": { "sp": "topology", "rr": "round-robin", "ga": "global-availability" }
```

如果项目里出现表里没有的取值（例如 ZDNS 侧还有 `wrr`），补一行 `"wrr": "ratio"` 即可，否则该值会保持原样与 F5 比，容易被判为差异。

### 3.5 地址池主算法 `poolPrimaryAlgoGroups`

这是最容易看错的一段。它不是“一对一映射”，而是**分组**：同一组内互相等价，不同组之间不等价。

```json
"poolPrimaryAlgoGroups": [
  { "z": ["wrr"], "f": ["ratio", "lowest-round-trip-time"] },
  { "z": ["sp"],  "f": ["topology"] },
  { "z": ["ga"],  "f": ["global-availability"] },
  { "z": ["rr"],  "f": ["round-robin"] }
]
```

含义：

- ZDNS `wrr` 的两个成员，分别对应 F5 `ratio` 和 `lowest-round-trip-time`，这两种都算一致；
- ZDNS `sp` 只对应 `topology`；`ga` 只对应 `global-availability`；`rr` 只对应 `round-robin`；
- 组与组之间不互通：`sp` 对 `round-robin` 会被判为不同。

**为什么不能写成一张简单映射表**：`wrr` 在 F5 有两个合法落地方式，而 `sp`、`rr` 各只有一个。若全部压成同一个词，会把 `sp` 和 `rr` 误判成一致。

`poolPrimaryAlgoZ` / `poolPrimaryAlgoF` 只是**合法取值清单**，保留用于旧规则兼容；真正决定等价关系的是 `poolPrimaryAlgoGroups`。

### 3.6 地址池备算法 `poolBackupAlgoMap`

```json
"poolBackupAlgoMap": { "none": "none", "rr": "round-robin", "ga": "global-availability", "sp": "topology" }
```

### 3.7 健康检查有效性 `hmFlagMap`

```json
"hmFlagMap": { "no": "enable", "yes": "disable" }
```

注意是**反向**的：ZDNS 这一列答的是“是否忽略健康检查”，所以 `no` 才对应 F5 的 `enable`。

### 3.8 地址池名称规则 `poolNameRules`

```json
"poolNameRules": {
  "enableAaaaSuffix": true,
  "aaaaSuffix": "_AAAA",
  "enableTest6Map": false,
  "test6Map": {}
}
```

- `enableAaaaSuffix`：F5 允许 A 与 AAAA 用同名池，ZDNS 不允许，导出时会加 `_AAAA` 后缀。开启后仅对 AAAA 类型剥离这个后缀再比较。默认开启。
- `enableTest6Map` + `test6Map`：地址池改名的对应关系，写法是 `"旧名": "新名"`，**精确匹配、区分大小写**。默认关闭，需要在页面「口径开关」里勾选，或导入映射关系表。

```json
"test6Map": { "pool_test6_web": "pool_web", "pool_test6_api_AAAA": "pool_api" }
```

页面上勾选「启用地址池名称映射」并导入 TXT 后，会自动写入这一段，不需要手改 JSON。

---

## 四、JSON 逐键说明

下表按“是否需要改”排序。**标「一般不用改」的键保持默认即可。**

| 键 | 类型 | 默认 | 作用 | 什么时候改 |
|---|---|---|---|---|
| `version` / `schemaVersion` | 数字 | `2` | 规则包版本，写 2 表示按新版合并 | 一般不用改 |
| `compareFields` | 数组 | 14 项 | 参与判定的字段清单（用第二节的展示名） | 只想比部分字段时删项 |
| `dcMap` | 对象 | `{}` | 数据中心对应 | 每个新项目基本都要填 |
| `boolMap` | 对象 | 2 项 | 状态枚举 | 两侧状态写法不同时 |
| `frrMap` | 对象 | 2 项 | 失败应答枚举 | 同上 |
| `wideipAlgoMap` | 对象 | 3 项 | 域名算法枚举 | 出现新取值时补 |
| `poolPrimaryAlgoGroups` | 数组 | 4 组 | 池主算法分组等价 | 算法对应不同时 |
| `poolBackupAlgoMap` | 对象 | 4 项 | 池备算法枚举 | 同上 |
| `hmFlagMap` | 对象 | 2 项 | 健康检查有效性（反向语义） | 同上 |
| `poolNameRules` | 对象 | 见 3.8 | AAAA 后缀 / 池名映射 | 需要用池名映射时 |
| `options` | 对象 | 2 项 | 口径开关 | 见 4.1 |
| `fieldBindings` | 对象 | `{}` | 换一套导出格式时改列名 | 列名与默认不同时 |
| `valueMaps` | 对象 | `{}` | 进阶：按字段自定义枚举归一 | 默认映射不够用时 |
| `equivalenceGroups` | 对象 | `{}` | 进阶：按字段自定义等价值组 | 同上 |
| `poolNameSteps` | 数组 | `[]` | 进阶：池名多步处理 | 仅在需要复杂池名规则时 |
| `f5OnlyFields` | 数组 | 4 项 | F5 独有字段，**只做说明、不判差异** | 一般不用改 |
| `pendingFields` | 数组 | 14 项 | 「待确认」标记，**不参与判定** | 项目确认后逐项去掉 |

### 4.1 口径开关 `options`

```json
"options": {
  "excludeRatioZero": true,
  "ignoreF5BlankTtl": true
}
```

- `excludeRatioZero`：F5 `pool-member-ratio = 0` 视为占位成员，排除后不参与成员差异（但仍单独统计）。
- `ignoreF5BlankTtl`：F5 TTL 为空时按“沿用全局默认”处理，不判差异，只单列提示。默认开启。

页面「口径开关」里的勾选框与这两项是同一份配置，勾选后点「开始对比」即写入。

### 4.2 换导出格式时用 `fieldBindings`

```json
"fieldBindings": {
  "TTL": { "z": "TTL(秒)", "f": "ttl-seconds" },
  "成员权重": { "z": "权重", "f": "pool-member-ratio" }
}
```

键是第二节的展示名，`z` / `f` 分别是两侧实际列名。只写要改的字段，其余保持默认。

### 4.3 进阶：`valueMaps` 与 `equivalenceGroups`

```json
"valueMaps": {
  "地址池主算法": { "Z": { "weighted": "wrr" }, "F": { "ratio": "wrr" } }
},
"equivalenceGroups": {
  "健康检查模板": [["tcp", "tcp_80"], ["icmp", "icmp_default"]]
}
```

- `valueMaps`：按“字段 → 侧（`Z`/`F`）→ 原值 → 目标值”改写取值。
- `equivalenceGroups`：同一数组内的值视为等价。

两者优先级：先走默认映射，再走 `valueMaps`，最后走 `equivalenceGroups`。能改默认映射时优先改默认映射，这两项留给特殊情况。

### 4.4 进阶：`poolNameSteps`

```json
"poolNameSteps": [
  { "type": "mapping", "values": { "pool_test6_web": "pool_web" } },
  { "type": "stripSuffix", "suffix": "_AAAA", "types": ["AAAA"] },
  { "type": "lowercase" }
]
```

按数组顺序执行，只有处理结果相同才判为同一地址池。

**注意**：`poolNameSteps` 一旦非空，会**替代** `poolNameRules` 里的 AAAA 后缀与地址池名称映射生效（两者不再叠加）。如果只是想用页面上的 AAAA 开关和映射导入，这一项保持 `[]`。

---

## 五、常见改法（照抄改值即可）

### 场景 1：新项目数据中心名不同（最常见）

```json
"dcMap": {
  "PBA4_TEL": "aw_tel",
  "PBA4_UNICOM": "aw_cnc",
  "PBA4_CMCC": "aw_mobile"
}
```

判断是否配对成功的标志：明细里「仅 ZDNS 存在」「仅 F5 存在」应当明显下降。

### 场景 2：某算法对应关系不同

只改组内内容，不要把不同算法并到一组：

```json
"poolPrimaryAlgoGroups": [
  { "z": ["wrr"], "f": ["ratio"] },
  { "z": ["sp"],  "f": ["topology"] },
  { "z": ["ga"],  "f": ["global-availability"] },
  { "z": ["rr"],  "f": ["round-robin"] }
]
```

### 场景 3：地址池改过名

```json
"poolNameRules": {
  "enableAaaaSuffix": true,
  "aaaaSuffix": "_AAAA",
  "enableTest6Map": true,
  "test6Map": { "pool_test6_web": "pool_web" }
}
```

或在页面勾选「启用地址池名称映射」并「导入地址池映射关系表」，TXT 每行 `旧名 -> 新名` 或 `旧名 新名`。

### 场景 4：只比某几个字段

```json
"compareFields": ["地址池主算法", "地址池备算法", "健康检查模板", "成员权重"]
```

数组里没有的字段不进明细表，也不影响结论。

### 场景 5：列名换了（换了导出工具或改了导出字段）

```json
"fieldBindings": { "TTL": { "z": "TTL(秒)" } }
```

---

## 六、改完怎么验证

1. **JSON 语法**：页面点「开始对比」会先校验，报错会显示在规则框下方。命令行可先跑：
   ```bash
   python3 -m json.tool generic-strict.json > /dev/null && echo 语法正确
   ```
2. **看「映射规则」表**：页面结果里的这张表会把当前生效的映射逐条列出来，改完对照一眼就能确认是否真的生效。
3. **看三层数字变化**：只改 `dcMap` 应显著改善「仅 ZDNS / 仅 F5」；只改池名规则应改善 L1（域名调用池），对 L2/L3 无影响。
4. **命令行同口径复核**：
   ```bash
   python3 zdns_f5_compare.py <ZDNS文件> <F5文件> --rules generic-strict.json -o report.xlsx
   ```

---

## 七、写 JSON 的四个硬性要求

JSON 比想象中严格，下面四类错误最常见：

1. **不能有注释**。`//` 和 `/* */` 都不允许。
2. **不能有尾逗号**。最后一个元素后面不能再加逗号：
   ```json
   "dcMap": { "A": "a", }   ← 错，} 前的逗号要删掉
   ```
3. **必须用英文引号与英文逗号**。中文引号 `“”`、中文逗号 `，` 会导致解析失败。
4. **每个键都要加引号**。`{A: "a"}` 是错的，必须 `{"A": "a"}`。

最省事的做法：在页面规则框里改，点「开始对比」自动校验；通过了再把这段 JSON 导出归档给命令行复用。

---

## 八、记住三句话

1. **默认规则只含通用口径**，不含任何项目的数据中心、地址池改名——所以新项目直接套默认规则，出现大量「仅 ZDNS / 仅 F5」是正常的，补 `dcMap` 即可。
2. **`dcMap` 和池名映射是“配对用”的**，改错不会报错，只会让两侧配不上；这是排查差异时第一要看的地方。
3. **`pendingFields` 只是标记，`f5OnlyFields` 只是说明**，都不影响结论；真正决定比什么的是 `compareFields`。
