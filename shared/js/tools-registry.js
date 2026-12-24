/**
 * 工具箱注册表（分组）
 * - publicTools: 公共工具
 * - specialTools: 专用工具
 */
var BocToolRegistry = {
  publicTools: [
    {
      id: 'net-policy',
      name: '网络策略聚合',
      description: '输入 IP 端口数据，自动聚合 IPv4/IPv6 网段，按端口分组或压缩为一行，支持 xlsx 导出。所有计算在本地浏览器完成。',
      tags: ['网络', 'IPv4', 'IPv6'],
      path: 'tools/net-policy/index.html',
      status: 'ready',
    },
    {
      id: 'subnet-calc',
      name: '子网掩码计算器',
      description: '输入 IPv4/IPv6 地址与掩码，自动计算网络地址、广播地址、可用主机数、首尾主机地址等，支持 CIDR、点分掩码与滑动调节前缀。',
      tags: ['网络', 'IPv4', 'IPv6'],
      path: 'tools/subnet-calc/index.html',
      status: 'ready',
    },
    {
      id: 'cidr-vs',
      name: 'CIDR 网段对比',
      description: '对比两份 IP/CIDR 清单（IPv4/IPv6），判断 B 清单网段是否被 A 清单覆盖；或上传多个 xlsx 申请单，将待查 IP/CIDR 反查到对应文件与 Excel 行号（支持 NASP ACL 等模板）。',
      tags: ['网络', 'IPv4', 'IPv6', 'CIDR'],
      path: 'tools/cidr-vs/index.html',
      status: 'ready',
    },
    {
      id: 'net-summary',
      name: '网段汇总合并',
      description: '输入 IP/CIDR/范围（IPv4/IPv6），按严格、宽松或压缩模式合并为网段集；压缩模式每个连续区间输出单条最长覆盖 CIDR，可选允许 /31·/127，提供汇总报告、来源映射与 xlsx 导出。',
      tags: ['网络', 'IPv4', 'IPv6', 'CIDR'],
      path: 'tools/net-summary/index.html',
      status: 'ready',
    },
    {
      id: 'dynamic-routing',
      name: '动态路由工具',
      description: 'BGP AS 号（十进制 ↔ ASDOT）互转，支持 2/4 字节 AS 批量处理；OSPF Area ID（纯整数 ↔ 点分十进制）互转，骨干区域自动标注。',
      tags: ['网络', 'BGP', 'OSPF', '动态路由', 'AS'],
      path: 'tools/dynamic-routing/index.html',
      status: 'ready',
    },
    {
      id: 'base64-tool',
      name: 'Base64 编解码',
      description: '文本与文件 Base64 编解码，支持 5 MB 以上大文件；编码结果可下载为 .txt，Base64 内容可还原为任意格式文件。',
      tags: ['编解码', 'Base64'],
      path: 'tools/base64-tool/index.html',
      status: 'ready',
    },
    {
      id: 'punycode-tool',
      name: 'Punycode 域名编解码',
      description: '国际化域名（IDN）在 Unicode（中文/多语言）与 ACE（xn-- 格式）之间互转，符合 RFC 3492，支持批量与自动方向识别。',
      tags: ['域名', 'Punycode', 'IDN'],
      path: 'tools/punycode-tool/index.html',
      status: 'ready',
    },
    {
      id: 'dns-zone-summary',
      name: '域名区汇总',
      description: '批量输入 DNS 区名称，自动将子区归入输入中已存在的最短父区，输出精简区清单及合并明细。',
      tags: ['域名', 'DNS', '区名称', '汇总'],
      path: 'tools/dns-zone-summary/index.html',
      status: 'ready',
    },
    {
      id: 'url-codec',
      name: 'URL 编解码',
      description: '支持 encodeURIComponent / encodeURI / 表单编码三种模式，提供单行和批量编解码，并高亮显示编解码前后差异。',
      tags: ['编解码', 'URL'],
      path: 'tools/url-codec/index.html',
      status: 'ready',
    },
    {
      id: 'gslb-json-export',
      name: 'GSLB JSON 导出',
      description: '解析 GSLB 配置 JSON（域名、地址池、成员），支持预览过滤、关系图、CSV 导出，并可按当前域名生成成员隔离/恢复命令。',
      tags: ['GSLB', 'JSON', 'CSV', '关系图', '隔离恢复'],
      path: 'tools/gslb-json-export/index.html',
      status: 'ready',
    },
    {
      id: 'f5-gtm-export',
      name: 'F5 GTM 配置导出',
      description: '导入 BIG-IP GTM tmsh 配置，解析 A/AAAA wideip、pool、server 和 virtual-server；支持 25 列字段选择、排序、过滤预览和 CSV 导出。',
      tags: ['F5', 'GTM', 'GSLB', 'CSV'],
      path: 'tools/f5-gtm-export/index.html',
      status: 'ready',
    },
    {
      id: 'gslb-json-compare',
      name: 'GSLB 多文件对比',
      description: '上传多个 GSLB JSON，按“域名名称+域名类型+所属数据中心+成员名称+成员IP”横向对比状态，支持可选对比列、过滤预览与 Excel 导出。',
      tags: ['GSLB', 'JSON', '对比', 'Excel'],
      path: 'tools/gslb-json-compare/index.html',
      status: 'ready',
    },
    {
      id: 'zdns-f5-compare',
      name: 'ZDNS / F5 配置文件对比',
      description: '支持 ZDNS CSV/JSON 与 F5 CSV/BIG-IP conf，按 L1 域名调用池 → L2 地址池成员 → L3 IP 参数三层校验；项目规则包可配置字段、枚举、算法等价与池名归一化，支持本机保存、规则说明及 20 类 CSV 导出。',
      tags: ['GSLB', 'F5', 'ZDNS', 'CSV', 'JSON', 'CONF', '对比'],
      path: 'tools/zdns-f5-compare/index.html',
      status: 'ready',
    },
    {
      id: 'iptables-gen',
      name: 'iptables 规则生成',
      description: '固定前缀策略 + 白名单（DNS/集群内部/SNMP/mgmt）+ 结尾拒绝，三段式生成 iptables/ip6tables 规则字符串；IPv4/IPv6 分离，支持合法性校验、现有规则导入识别、可编辑模板与单文件多设备本地存储。',
      tags: ['安全', 'iptables', '防火墙'],
      path: 'tools/iptables-gen/index.html',
      status: 'ready',
    },
    {
      id: 'text-join',
      name: '字符拼接工具',
      description: '按分隔符拆分每行文本，用 $1 $2 占位符模版批量生成目标字符串，支持实时转换、模版历史与固定保存。',
      tags: ['文本', '模板', '拼接'],
      path: 'tools/text-join/index.html',
      status: 'ready',
    }
  ],
  specialTools: [
    {
      id: 'excel2json',
      name: 'Excel 切换 JSON',
      description: '上传域名/IP 切换 Excel，校验 D/E/F/G 列，按应用名生成切换与回切 JSON，支持动态/静态两种类型，全部在本地浏览器完成。',
      tags: ['GSLB', 'Excel', 'JSON', '切换'],
      path: 'tools/excel2json/index.html',
      status: 'ready',
    }
  ]
};
