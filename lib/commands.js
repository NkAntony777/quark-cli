// lib/commands.js — 命令目录（CLI 分发与帮助页的**唯一事实来源**）
//
// 为什么单独成文件：命令名、分组、用法、选项以前散落在 USAGE 文本与分发 switch 里，
// 两处各写一份必然漂移。实测漂移过两处：
//   - USAGE 写了 --target-dir，但 cmdTransfer 从来没用它；
//   - --profile 不在 GLOBAL_FLAGS 里，于是 `quark doctor --profile work` 的
//     profile 被当成"未知选项"丢掉，doctor 永远只看 default。
// 现在分发、--help、help <cmd>、离线自检都读这一份目录。
//
// 字段名与 bdp 的 help 输出对齐（name / group / usage / desc / flags / options / examples / note）。

"use strict";

/** 全局选项（所有命令都认）。 */
const GLOBAL_OPTIONS = [
  { name: "json", desc: "输出 JSON 信封（Agent 用）" },
  { name: "no-meta", desc: "不带 meta 字段" },
  { name: "profile", desc: "选择 profile（默认 default）" },
  { name: "verbose", desc: "错误详情里附内部排查细节" },
  { name: "quiet", desc: "少打印几行" },
  { name: "json-file", desc: "把 JSON 写到文件而不是 stdout" },
  { name: "help", desc: "本帮助 / 单命令帮助" },
  { name: "version", desc: "版本号" },
];

/**
 * 命令目录。
 * flags 用对象数组（name + desc）：派发用的选项名集合与帮助页的文案都由它派生，
 * 不会再出现"帮助里写了但代码里没有"的选项。
 */
const COMMANDS = [
  {
    name: "transfer",
    group: "网盘操作",
    desc: "把别人的分享转存到我的网盘",
    usage: "quark transfer <url> [--pwd CODE] [--dry-run] [--yes]",
    flags: [
      { name: "pwd", desc: "提取码（4 位字母数字；也可用环境变量 QUARK_PWD）" },
      { name: "dry-run", desc: "只打印将要做什么，不实际写入" },
      { name: "yes", desc: "确认写入（缺它拒绝写网盘）" },
    ],
    examples: [
      'quark transfer "https://pan.quark.cn/s/xxxxxxxx" --pwd abcd --yes --json',
    ],
    note: "落地目录由夸克决定（实测是「来自：分享」），路径取自 file/info 的 full_path。",
  },
  {
    name: "search",
    group: "网盘操作",
    desc: "按名字找网盘内路径",
    usage: "quark search <keyword> [--regex | --glob] [--fields A,B] [--limit N]",
    flags: [
      { name: "regex", desc: "把关键词当正则（遍历目录树后过滤，有上限）" },
      { name: "glob", desc: "把关键词当 glob 模式（支持 * 与 ?；原生检索只支持字面量，故客户端精确过滤）" },
      { name: "fields", desc: "只输出指定字段（name,path,fid,type,size），逗号分隔" },
      { name: "limit", desc: "最多返回多少条（默认 100）" },
      { name: "max-files", desc: "遍历上限：最多看多少个条目（默认 2000）" },
      { name: "max-depth", desc: "遍历上限：最深多少层（默认 8）" },
    ],
    examples: [
      'quark search "重命名对照表" --json',
      'quark search "*.csv" --glob --fields name,size --json',
    ],
  },
  {
    name: "ls",
    group: "网盘操作",
    desc: "列目录（单文件路径也返回该文件自身）",
    usage: "quark ls [path]",
    flags: [
      { name: "limit", desc: "最多列多少项" },
      { name: "page-size", desc: "每页多少条（默认 100）" },
    ],
    examples: ['quark ls "/" --json'],
    note: "结果可直接喂给 get：ls 的单文件结果含 fid 与 size。",
  },
  {
    name: "get",
    group: "网盘操作",
    desc: "分块下载 + size 校验 + 断点续传",
    usage: "quark get <path> [-o dir] [--resume] [--force] [--dry-run] [--progress]",
    flags: [
      { name: "output", desc: "输出目录（**默认当前工作目录**，输出里会给出完整落盘路径）" },
      { name: "resume", desc: "续传（复用已落盘分片）" },
      { name: "force", desc: "丢弃残留分片重新下" },
      { name: "dry-run", desc: "只报将要下什么、落哪，不发下载请求" },
      { name: "progress", desc: "进度写 stderr（不污染 JSON 信封）" },
      { name: "concurrency", desc: "并发分片数（默认 1 = 顺序；夸克直链对并发无保证）" },
      { name: "chunk-size", desc: "分片大小（字节）" },
    ],
    examples: ['quark get "/来自：分享/x.csv" -o D:\\out --force --json'],
    note:
      "前提是「网页版登录态」：夸克下载 CDN 的鉴权回调只认网页版会话。" +
      "md5 口径（全仓统一）：md5 = 网盘声明的 md5（混淆值），localMd5 = 本地明文 MD5。",
  },
  {
    name: "verify",
    group: "网盘操作",
    desc: "把本地文件与网盘权威元数据逐项比对",
    usage: "quark verify <本地文件> [--path <网盘路径>]",
    flags: [
      { name: "path", desc: "对应的网盘内路径（给了才比 size/md5）" },
    ],
    examples: ['quark verify "D:\\out\\x.csv" --path "/来自：分享/x.csv" --json'],
    note:
      "夸克的 md5 是混淆值：md5Match 恒为 null，verified 以 size 为准。" +
      "md5 口径（全仓统一）：md5 = 网盘声明的 md5，localMd5 = 本地明文 MD5。",
  },
  {
    name: "share",
    group: "网盘操作",
    desc: "分享管理：set 建分享 / cancel 取消分享 / list 列我的分享",
    usage: "quark share set <path> [--pwd CODE] [--expire-days N] [--dry-run] [--yes] | quark share cancel <shareId>... | quark share list [--page N] | quark share password <shareId> [--yes]",
    flags: [
      { name: "pwd", desc: "带码分享的提取码（4 位字母数字；也可用环境变量 QUARK_PWD）" },
      { name: "expire-days", desc: "有效期天数：0=永久 / 1 / 7 / 30（默认 1）" },
      { name: "dry-run", desc: "只打印将要创建什么，不实际创建" },
      { name: "yes", desc: "确认建分享（缺它拒绝创建）" },
      { name: "page", desc: "list 的页码（默认 1）" },
      { name: "limit", desc: "list 每页条数（默认 50）" },
      { name: "yes", desc: "确认重设提取码（缺它只预览）" },
    ],
    examples: [
      'quark share set "/来自：分享/x.csv" --expire-days 1 --yes --json',
      'quark share list --json',
      'quark share cancel <shareId> --json',
    ],
    note:
      "建分享是**异步任务**：POST /share 返回 task_id，成功与否看 task_resp；" +
      "分享链接要拿 share_id 去 mypage/detail 回查。" +
      "提取码由使用者自备（给了 --pwd 才是带码分享），本 CLI 不生成也不回显。",
  },
  {
    name: "mkdir",
    group: "网盘操作",
    desc: "新建目录（幂等：已存在不算失败）",
    usage: "quark mkdir <网盘内路径> [--yes]",
    flags: [
      { name: "yes", desc: "确认写入（缺它拒绝写网盘）" },
    ],
    examples: ['quark mkdir "/quark-cli-test" --yes --json'],
    note:
      "**不自动补建多级父目录** —— 父目录必须已存在（补建会让路径写错变得不可察觉）。" +
      "建完约 4 秒才在列表里可见（夸克索引延迟），本 CLI 会等它可见再返回。",
  },
  {
    name: "rm",
    group: "网盘操作",
    desc: "删除文件或目录（批量，逐条独立）",
    usage: "quark rm <路径> [...] [--yes]",
    flags: [
      { name: "dry-run", desc: "只打印将要删什么（**默认行为**，可显式写）" },
      { name: "yes", desc: "确认删除（**默认只打印计划**，不加就只是 dry-run）" },
    ],
    examples: ['quark rm "/来自：分享/x.csv" --yes --json'],
    note:
      "删除**不可逆**，必须 --yes。部分失败时顶层带 ok=false + reason=partial-failure。" +
      "夸克的删除是异步任务，本 CLI 会等任务到终态才报成功。",
  },
  {
    name: "mv",
    group: "网盘操作",
    desc: "把文件/目录挪到另一个目录下",
    usage: "quark mv <源路径> <目标目录> [--yes]",
    flags: [
      { name: "yes", desc: "确认写入（缺它拒绝写网盘）" },
    ],
    examples: ['quark mv "/来自：分享/x.csv" "/归档" --yes --json'],
  },
  {
    name: "rename",
    group: "网盘操作",
    desc: "改名（只改名字，不跨目录；跨目录用 mv）",
    usage: "quark rename <网盘内路径> <新名字> [--yes]",
    flags: [
      { name: "yes", desc: "真正执行改名（不加就是预览）" },
    ],
    examples: ['quark rename "/来自：分享/x.csv" "新名字.csv" --yes --json'],
    note: "默认只预览（dry-run），加 --yes 才真改 —— 与 bdp 同口径。",
  },
  {
    name: "quota",
    group: "网盘操作",
    desc: "账号容量（总 / 已用 / 剩余 / 占比）",
    usage: "quark quota",
    flags: [],
    examples: ["quark quota --json"],
    note: "数据来自 member 接口的 total_capacity / use_capacity（权威字节数）。夸克**不返回昵称**，故 username 恒为空。",
  },
  {
    name: "du",
    group: "网盘操作",
    desc: "目录占用统计（递归，找空间大户）",
    usage: "quark du [path] [--depth N] [--top N]",
    flags: [
      { name: "depth", desc: "递归深度上限（默认 8）" },
      { name: "top", desc: "返回最大的 N 个子目录（0 = 不返回明细）" },
      { name: "max-files", desc: "遍历上限：最多统计多少个文件（默认 20000）" },
    ],
    examples: ['quark du "/" --top 5 --json'],
    note: "统计的是**各文件 size 之和**，不是磁盘占用（夸克的 size 是文件字节数，目录 size 为 0）。",
  },
  {
    name: "put",
    group: "网盘操作",
    desc: "上传本地文件**或目录**到网盘（目录会递归上传）",
    usage: "quark put <本地文件|本地目录> [远端目录] [--yes] [--resume] [--dry-run]",
    flags: [
      { name: "yes", desc: "确认写入（缺它拒绝上传）" },
      { name: "resume", desc: "断点续传（文件级：已完成的文件不重传）" },
      { name: "dry-run", desc: "只报将要上传什么，不实际上传" },
      { name: "progress", desc: "进度写 stderr（不污染 JSON 信封）" },
      { name: "max-files", desc: "目录递归时的遍历上限：最多上传多少个文件（默认不限）" },
    ],
    examples: [
      "quark put D:`out`movie.bin /目标目录 --yes --json",
      'quark put "./data" "/备份/data" --yes --json',
    ],
    note:
      "走夸克表单上传（formupload/pre → OSS 直传 → upload/finish）。" +
      "**目录会递归上传**：夸克的上传链只支持单文件，由 CLI 层遍历目录逐个上传，" +
      "并按本地结构**自动创建远端子目录**（新建目录有索引延迟，CLI 攥着 fid 往下传）。" +
      "输出里每个文件都带 **size** 与校验字段（md5 / localMd5 / sha1）。" +
      "md5 = 上传后按 fid 查 file/download 取得的网盘声明值（upload/finish 回显的只是本地明文回显）；" +
      "localMd5 = 本地明文 MD5。校验以 **size** 为准（夸克返回的 md5 是混淆值，md5Match 恒为 null）。" +
      "拒绝上传凭证类本地文件（见 lib/guard.js）—— 目录里**任一**文件命中即整体拒绝。",
  },
  {
    name: "recycle",
    group: "网盘操作",
    desc: "回收站列表（**只读**）",
    usage: "quark recycle [list] [--page N] [--limit N]",
    flags: [
      { name: "page", desc: "页码（默认 1）" },
      { name: "limit", desc: "每页条数（默认 50）" },
    ],
    examples: ["quark recycle --json"],
    note:
      "**只读**：夸克 Web 端只有回收站列表端点，没有公开的清空/还原接口，" +
      "故本 CLI **不提供** clear/restore（登记为 errno=16 不支持）。",
  },
  {
    name: "offline",
    group: "网盘操作",
    desc: "离线下载（夸克侧需浏览器端加密 → 本 CLI 不支持）",
    usage: "quark offline add <url> [--pwd CODE]",
    flags: [
      { name: "pwd", desc: "提取码（4 位字母数字；也可用环境变量 QUARK_PWD）—— **认下但不用**：离线下载不支持，本项只为不撞「未知选项」" },
    ],
    examples: [
      "quark offline add \"https://example.com/a.zip\"",
      'quark offline add "https://example.com/a.zip" --pwd abcd',
    ],
    note:
      "**不支持（errno=16）**：夸克的 offline/download/parse 与 submit 端点要求" +
      "**浏览器端加密体**（请求头 X-U-Content-Encoding: wg + 请求体为 window.encryption(...) 的密文）。" +
      "两条路线均已实测证伪（2026-12-04，证据见 docs/evidence/" +
      "2026-12-04T06-39-43Z_offline_encryption_probe.txt" +
      " —— **该文件自带服务端原始响应**：" +
      "parse/submit × 明文体/带 wg 头 共 4 次探测，全部 HTTP 401 + code 31007 + decrypt_fail）：" +
      "① 页面上下文路线 —— 真实网页版登录会话的页面里 window.encryption 既无静态定义、" +
      "也无运行期注入（document-start 陷阱 0 命中）；" +
      "② CLI 侧复刻路线 —— index/share/vendor 及各 chunk 里只有调用点、**0 个定义点**。" +
      "服务端侧同样确认：明文体与带 wg 头的明文体一律 HTTP 401 + code 31007 + decrypt_fail。" +
      "**不做假实现**。替代路径：用夸克官方客户端 / App 提交离线下载任务。",
  },
  {
    name: "cp",
    group: "网盘操作",
    desc: "复制文件（夸克无复制接口 → 下载 + 上传组合实现）",
    usage: "quark cp <src> <dstDir> [--yes] [--dry-run] [--resume] [--progress]",
    flags: [
      { name: "yes", desc: "确认写入网盘（缺它拒绝写）" },
      { name: "dry-run", desc: "只打印将要复制什么，不实际复制" },
      { name: "resume", desc: "续传（下载腿复用已落盘分片；上传腿命中 checkpoint 不重传）" },
      { name: "progress", desc: "进度写 stderr（不污染 JSON 信封）" },
    ],
    examples: [
      'quark cp "/来自：分享/a.csv" "/备份" --yes --json',
      'quark cp "/来自：分享/a.csv" "/备份" --dry-run --json',
    ],
    note:
      "夸克 Web 端**没有复制接口**（bundle 里 /1/clouddrive/file/copy 与 copy_file 均 0 命中）" +
      "⇒ cp 是**组合实现**：先 quark get 下载到本机临时目录，再 quark put 上传到目标目录。" +
      "⚠️ 因此**经本机磁盘中转**：大文件会占用 ≈ 文件大小的本地磁盘，" +
      "耗时 = 下载 + 上传；中转文件用完即删。" +
      "源端与目标端的 md5 都是夸克的**网盘声明混淆值**（同口径 ⇒ 可比，输出 md5 / srcMd5 / md5Match），" +
      "**校验仍以 size 为准**。" +
      "只支持**单个文件**（目录源会直接报错，不做部分复制）。",
  },
  // ── 第 3 批：本地索引（文件名级）───────────────────────────────────────
  {
    name: "index",
    group: "索引与问答",
    desc: "本地索引：build 建索引 / status 看状态 / prune 清失效条目",
    usage: "quark index build [path] | quark index status | quark index prune [path]",
    flags: [
      { name: "depth", desc: "扫描深度上限（默认 12）" },
      { name: "max-files", desc: "遍历上限：最多索引多少个文件（默认 20000）" },
      { name: "concurrency", desc: "列目录并发（默认 4）" },
    ],
    examples: [
      "quark index build --json",
      "quark index status --json",
      "quark index prune --json",
    ],
    note:
      "索引是**文件名级**的：只存路径 / 名字 / 大小 / 时间 / 扩展名，**不下载正文**（建索引零正文流量）。" +
      "中文检索按 bdp 同款**二元分词**（索引侧另补单字）。索引落在配置目录的 index/ 下，按 profile 隔离，**不进仓库**。" +
      "新鲜度 7 天，状态分 complete / partial / stale / empty / missing 五档 —— " +
      "**index status、ask、doctor 三处走同一个判定**（别各算各的）。" +
      "⚠️ **build 带路径 = scoped 构建**（只扫子目录）⇒ 整库新鲜度**不会被刷新**、" +
      "状态报 partial 且退出码非 0；要整库新鲜请**不带路径**跑（= 全量）。",
  },
  {
    name: "ask",
    group: "索引与问答",
    desc: "检索本地索引（按文件名与路径）",
    usage: "quark ask <关键词> [--limit N] [--path <前缀>]",
    flags: [
      { name: "limit", desc: "返回条数（默认 20）" },
      { name: "path", desc: "只在该目录前缀下搜" },
    ],
    examples: ['quark ask "风水" --json'],
    note:
      "⚠️ 本 CLI 的索引是**文件名级**的 ⇒ ask 只能回答\"哪些文件的名字/路径像这个\"，" +
      "**不能**回答\"文件里写了什么\"（那是 bdp 那套正文索引的能力，本 CLI 不下载正文）。" +
      "索引状态分五档，**\"没得查\"与\"查了没有\"必须分开**：missing / empty 时报 errno=6，" +
      "stale 时**结果照给**但带 note 说明来源已降级。",
  },
  // ── 第 3 批：内容级能力 ──────────────────────────────────────────────────
  {
    name: "cat",
    group: "内容读取",
    desc: "读文件正文（免下载全文，只取前 N 字节）",
    usage: "quark cat <网盘内路径> [--max-bytes N]",
    flags: [
      { name: "max-bytes", desc: "最多读多少字节（默认 1 MiB）" },
    ],
    examples: ['quark cat "/文档/说明.txt" --json'],
    note:
      "走 Range 请求只取头部字节，**不下载整个文件**。自动判定 UTF-8 / GBK / GB18030 并报告实际编码。" +
      "二进制文件**报错**而不是返回乱码（免得把乱码灌进上下文）。",
  },
  {
    name: "head",
    group: "内容读取",
    desc: "看文件开头若干行",
    usage: "quark head <网盘内路径> [-n N]",
    flags: [
      { name: "n", desc: "行数（默认 20）" },
      { name: "max-bytes", desc: "最多读多少字节（默认 1 MiB）" },
    ],
    examples: ['quark head "/文档/日志.txt" -n 50 --json'],
    note: "走 Range 只取头部字节；行数不够就返回已有的那些。",
  },
  {
    name: "tail",
    group: "内容读取",
    desc: "看文件末尾若干行",
    usage: "quark tail <网盘内路径> [-n N]",
    flags: [
      { name: "n", desc: "行数（默认 20）" },
      { name: "max-bytes", desc: "最多读多少字节（默认 1 MiB）" },
    ],
    examples: ['quark tail "/文档/日志.txt" -n 50 --json'],
    note:
      "走**后缀 Range**（bytes=-N），**不下载整个文件** —— 这是与 cat/head 最大的差别。",
  },
  {
    name: "grep",
    group: "内容读取",
    desc: "在文件正文里按行检索",
    usage: "quark grep <模式> <网盘内路径> [--regex] [--ignore-case]",
    flags: [
      { name: "regex", desc: "把模式当正则（**过 ReDoS 护栏**：静态检测 + worker 超时）" },
      { name: "ignore-case", desc: "忽略大小写" },
      { name: "max-bytes", desc: "最多读多少字节（默认 1 MiB）" },
    ],
    examples: ['quark grep "配置" "/文档/说明.txt" --json'],
    note:
      "默认字面量匹配。--regex 模式**必须过护栏**（lib/guard.js）：" +
      "静态检测灾难性回溯（嵌套量词 / 同层重叠交替）+ worker 线程 2 秒硬超时，" +
      "危险正则报 errno=2 且 reason 可判定（regex-redos / regex-timeout）。",
  },
  {
    name: "peek",
    group: "内容读取",
    desc: "看文件元信息 + 前几行预览",
    usage: "quark peek <网盘内路径>",
    flags: [],
    examples: ['quark peek "/文档/报告.pdf" --json'],
    note:
      "输出大小、类型（按魔数判定）、编码、网盘 md5（**混淆值**，不可用于校验字节）与前 10 行预览。",
  },
  {
    name: "preview",
    group: "内容读取",
    desc: "多类型内容预览（PDF 页信息 / 压缩包成员 / 文本正文）",
    usage: "quark preview <网盘内路径> [--max-bytes N]",
    flags: [
      { name: "max-bytes", desc: "文本类最多读多少字节（默认 1 MiB）" },
    ],
    examples: ['quark preview "/文档/指南.pdf" --json'],
    note:
      "按类型分流到**实测可用**的预览端点：PDF → /1/clouddrive/pdf/preview（页数、页面尺寸、页面图 URL）；" +
      "压缩包 → /1/clouddrive/archive/preview_tree（**不下载整个包**就能列成员）；" +
      "文本类 → 取正文片段。" +
      "⚠️ **Office 文档（docx/xlsx/pptx）不支持**（errno=16）：夸克只给 WPS 在线预览（HTML 预览器），拿不到正文 —— " +
      "替代路径是 quark get 下载后本地处理。",
  },
  // ── 第 3 批：内容整理 ────────────────────────────────────────────────────
  {
    name: "organize",
    group: "内容整理",
    desc: "按类型/年份/来源归类网盘文件（默认只出计划）",
    usage: "quark organize [path] [--by type|year|source] [--layout L] [--target DIR] [--apply --yes]",
    flags: [
      { name: "by", desc: "归类维度：type / year / source（可重复，逗号分隔）" },
      { name: "layout", desc: "层级顺序：type-year / year-type / type-source / source-type / year-source / source-year" },
      { name: "target", desc: "目标根目录（默认 /归档）" },
      { name: "depth", desc: "扫描深度上限（默认 12）" },
      { name: "apply", desc: "真正执行移动（缺它只出计划）" },
      { name: "yes", desc: "确认执行（**必须与 --apply 同时给**）" },
    ],
    examples: [
      "quark organize --by type --json",
      "quark organize --by type --apply --yes --json",
    ],
    note:
      "**默认只出计划，不动任何文件**；真要执行需 --apply **且** --yes（确认闸在任何网络请求之前）。" +
      "同名目标会自动加序号（report.pdf → report (2).pdf）避免冲突。" +
      "⚠️ 移动后**列表有 4~6 秒索引延迟** —— 实现以接口返回为准，不会因为立刻列不到就判失败。",
  },
  {
    name: "dedup",
    group: "内容整理",
    desc: "找重复文件（只检测，不删除）",
    usage: "quark dedup [path] [--depth N] [--top N]",
    flags: [
      { name: "depth", desc: "扫描深度上限（默认 12）" },
      { name: "top", desc: "返回多少组（默认 20）" },
      { name: "max-files", desc: "遍历上限（默认 20000）" },
      { name: "keep", desc: "保留哪一份：shortest / oldest / newest / 完整路径" },
    ],
    examples: ['quark dedup "/" --top 10 --json'],
    note:
      "两阶段：① 按 size 粗筛（**零额外请求**）② 在 size 相同的组内按网盘声明 md5 细分。" +
      "⚠️ 网盘 md5 是**混淆值**（≠ 明文 MD5），但**内容派生且跨路径稳定**（同内容 ⇒ 同 md5）⇒ 可作分组键；" +
      "**不可**用来校验下载字节。**本命令只检测，不下载、不删除任何东西。**" +
      "扫描不完整时（partial）必须把这一点转达给用户。",
  },
  // ── 第 3 批：MCP ────────────────────────────────────────────────────────
  {
    name: "serve",
    group: "Agent 接入",
    desc: "启动 MCP 服务器（stdio 与 HTTP 同时提供）",
    usage: "quark serve [--http] [--port N] [--host H] [--token-file F]",
    flags: [
      { name: "http", desc: "同时提供 HTTP 传输（默认只开 stdio）" },
      { name: "port", desc: "HTTP 端口（默认 8765；0 = 随机端口）" },
      { name: "host", desc: "HTTP 绑定地址（默认 127.0.0.1）" },
      { name: "token-file", desc: "令牌文件路径（默认 <配置目录>/mcp-token）" },
    ],
    examples: [
      "quark serve",
      "quark serve --http --port 8765",
    ],
    note:
      "stdio 走 JSON-RPC 2.0（每行一条消息）。HTTP 端点 POST /mcp + GET /health。" +
      "**只认 Authorization: Bearer <token>**（不支持 ?token=）—— URL 里的令牌会进 access log / 浏览器历史。" +
      "令牌文件落盘权限 0600（Windows 补 icacls 收紧 ACL），**令牌本体绝不回显**。" +
      "默认只绑定 127.0.0.1；跨源请求需在 QUARK_MCP_ALLOWED_ORIGINS 白名单里（默认空 = 拒绝）。" +
      "工具清单只含夸克**真实支持**的**原生**能力：" +
      "**不含** offline（夸克侧要求浏览器端加密体，真没有，errno=16）；" +
      "**也不含** cp（夸克无原生复制接口，CLI 侧的 cp 是 get+put **组合实现**、" +
      "语义不等价）—— 给 Agent 假能力比不给更糟；需要复制时用 quark_get + quark_put 组合。",
  },
  {
    name: "whoami",
    group: "账号与配置",
    desc: "当前登录态、profile 与账号信息",
    usage: "quark whoami",
    flags: [],
    examples: ["quark whoami --json"],
    note: "凭证明文永不出现：已设 = ***set***、未设 = 空。",
  },
  {
    name: "config",
    group: "账号与配置",
    desc: "查看配置 / 改可写项（凭据类请用 quark login）",
    usage: "quark config | quark config --set <key> <value>",
    flags: [
      { name: "set", desc: "要改的配置项（可写：userAgent / apiBase / activeProfile）" },
    ],
    examples: [
      "quark config --json",
      "quark config --set userAgent \"Mozilla/5.0 ...\"",
    ],
    note: "cookie / token 这类凭据**拒绝**用 --set 改，必须走 quark login。",
  },
  {
    name: "login",
    group: "账号与配置",
    desc: "写入登录态（环境变量 / 标准输入 / 扫码）",
    usage: "quark login [--qr | --cdp] [--port N] [--profile NAME]",
    flags: [
      { name: "qr", desc: "扫码登录（起专用 Chrome + CDP 读全部 cookie）—— **得到的是 APP 会话，不能下载**" },
      { name: "cdp", desc: "从已在运行的 Chrome 调试端口抓取**网页版**会话（能下载）" },
      { name: "port", desc: "Chrome 调试端口（--qr 默认 9527；--cdp 默认 9528）" },
      { name: "timeout", desc: "扫码等待超时（毫秒，默认 180000）" },
    ],
    examples: [
      "Get-Content cookie.txt | quark login",
      "quark login --qr --json",
      "quark login --cdp --port 9528 --json",
    ],
    note:
      "扫码这一步是用户本人的动作，CLI 不代替、不绕过任何人机校验。" +
      "**会话类型决定能力**：网页版会话（含 __puus）能下载；APP 扫码会话（只有 __pus）不能下载" +
      "—— 这是夸克侧机制，不是本 CLI 的缺陷。",
  },
  {
    name: "profile",
    group: "账号与配置",
    desc: "列出 profile（凭据掩码）",
    usage: "quark profile [list | use <name> | unset]",
    flags: [],
    examples: ["quark profile --json", "quark profile use work", "quark profile unset"],
    note: "缺省动作 = list。use 切到**已存在**的 profile（不存在则报错，不静默新建）。",
  },
  {
    name: "doctor",
    group: "诊断与帮助",
    desc: "体检：配置 / 登录态 / 接口可达性",
    usage: "quark doctor",
    flags: [],
    examples: ["quark doctor --json"],
    note: "登录态是三态：logged-in / not-logged-in / unknown（网络故障不误报成未登录）。",
  },
  {
    name: "error",
    group: "诊断与帮助",
    desc: "离线查结构化错误码",
    usage: "quark error <code> | quark error --list",
    flags: [
      { name: "list", desc: "离线列出全部已登记的错误码" },
    ],
    examples: ['quark error 7 --json', 'quark error --list --json'],
  },
  {
    name: "help",
    group: "诊断与帮助",
    desc: "本帮助 / 单命令详情页",
    usage: "quark help [command]",
    flags: [],
    examples: ["quark help --json", "quark help get --json"],
  },
];

/** 命令分组（按目录里的首次出现顺序）。 */
function groups() {
  const out = [];
  for (const c of COMMANDS) if (!out.includes(c.group)) out.push(c.group);
  return out;
}

/** 全部命令名。 */
function listCommands() {
  return COMMANDS.map((c) => c.name);
}

/**
 * 查一条命令。
 * @param {string} name
 * @returns {object|null}
 */
function getCommand(name) {
  const k = String(name || "").trim();
  if (!k) return null;
  return COMMANDS.find((c) => c.name === k) || null;
}

/**
 * 命令名 → 允许的选项名集合（派发时用来剔除不属于该命令的选项）。
 * @returns {Record<string, Set<string>>}
 */
function commandFlags() {
  const out = {};
  for (const c of COMMANDS) out[c.name] = new Set(c.flags.map((f) => f.name));
  return out;
}

/**
 * 单条命令的 JSON 形态（字段名与 bdp 对齐）。
 * @param {object} cmd
 * @returns {object}
 */
function toJson(cmd) {
  return {
    name: cmd.name,
    group: cmd.group,
    usage: cmd.usage,
    desc: cmd.desc,
    flags: cmd.flags.map((f) => f.name),
    options: cmd.flags.map((f) => "--" + f.name + "  " + f.desc),
    examples: cmd.flags.length || cmd.examples.length ? cmd.examples.slice() : [],
    note: cmd.note || "",
  };
}

/**
 * 总览页的 JSON 形态。
 * @param {string} version
 * @returns {object}
 */
function buildOverview(version) {
  return {
    tool: "quark",
    version,
    usage: buildUsage(version),
    globalOptions: GLOBAL_OPTIONS.map((o) => "--" + o.name + "  " + o.desc),
    commands: COMMANDS.map(toJson),
  };
}

/**
 * 总览页的纯文本。
 * @param {string} version
 * @returns {string}
 */
function buildUsage(version) {
  const lines = [];
  lines.push("夸克网盘 CLI v" + version + "（与 bdp 同口径）");
  lines.push("");
  lines.push("用法：");
  lines.push("  quark <command> [args] [options]");
  lines.push("");
  for (const g of groups()) {
    lines.push(g + "：");
    for (const c of COMMANDS.filter((x) => x.group === g)) {
      const head = "  " + c.usage;
      lines.push(head + (c.desc ? "   " + c.desc : ""));
    }
    lines.push("");
  }
  lines.push("全局选项：");
  for (const o of GLOBAL_OPTIONS) lines.push("  --" + o.name + "  " + o.desc);
  lines.push("");
  lines.push("退出码：");
  lines.push("  0 成功 / 1 一般失败 / 2 用法错误 / 3 未登录 / 5 校验失败 / 6 路径不存在 /");
  lines.push("  7 提取码错误 / 8 需要人工介入 / 9 批量部分失败 / 10 网络 / 11 限流 /");
  lines.push("  12 直链过期 / 13 分享失效 / 15 下载中断 / 16 不支持 / 17 不能转存自己的分享");
  return lines.join("\n");
}

/**
 * 单命令详情页的纯文本（小节顺序与 bdp 一致：NOTE → USAGE → OPTIONS → EXAMPLES）。
 * @param {object} cmd
 * @returns {string}
 */
function buildCommandText(cmd) {
  const lines = [];
  lines.push("quark " + cmd.name + " — " + cmd.desc);
  lines.push("");
  if (cmd.note) {
    lines.push("NOTE:");
    lines.push("  " + cmd.note);
    lines.push("");
  }
  lines.push("USAGE:");
  lines.push("  " + cmd.usage);
  lines.push("");
  if (cmd.flags.length) {
    lines.push("OPTIONS:");
    for (const f of cmd.flags) lines.push("  --" + f.name + "  " + f.desc);
    lines.push("");
  }
  if (cmd.examples.length) {
    lines.push("EXAMPLES:");
    for (const e of cmd.examples) lines.push("  " + e);
    lines.push("");
  }
  return lines.join("\n");
}

module.exports = {
  COMMANDS,
  GLOBAL_OPTIONS,
  groups,
  listCommands,
  getCommand,
  commandFlags,
  toJson,
  buildOverview,
  buildUsage,
  buildCommandText,
};
