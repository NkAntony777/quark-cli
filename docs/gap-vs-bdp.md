# 能力面差距表：quark-cli vs baiduwangpan-cli（bdp）

> 目的：用户的目标是「**获得和 bdp 差不多的能力面**」，不是只满足最小命令集。
> 本表把两边的命令面逐条对齐，给出**夸克侧接口依据**（来自 docs/quark-api.md 与 docs/evidence/）与补齐难度。
> **补齐范围由用户拍板**（本表只给依据与建议，不擅自开工）。
>
> 计数可复算：bdp 侧从 `baiduwangpan-cli/bin/bdp.js` 的 `^cmds.<name> =` 去重抽取（41 条）；
> quark-cli 侧从本仓 `bin/quark.js` 的命令分发抽取（9 条）。分类覆盖 41/41、无重复。

## 计数（现算，2026-12-04，P1 + P2 + P3 + 第 0 批 + 第 1+2 批落地后重算）

| 项 | 数 |
|---|---|
| bdp 顶层命令（`bin/bdp.js` 的 `cmds.*` 去重计数） | **41** |
| quark-cli 命令（本仓 `lib/commands.js` 命令目录） | **23**（初始 9 → P1 +4 → P2 +4 → P3 +2 → 第 1+2 批 +4） |
| 其中与 bdp 同名同义、已对齐 | **21**（初始 8 → P1 +4 → P2 +4 → P3 +2 → 第 1+2 批 +3） |
| quark-cli 独有（bdp 无等价物） | **1**（`verify`） |
| 百度群聊专有（夸克无对应能力，N/A） | **7** |
| 夸克侧**待补齐** | **13**（初始 26 → P1 补 4 → P2 补 4 → P3 补 2 → 第 1+2 批补 3） |
| **夸克侧无对应接口 / 明确不支持**（不是差距，是后端没有） | **5**（`cp`、`offline`、`recycle clear/restore`、`put` 目录递归、`share/password` 的自定义码） |

> 计数口径：quark-cli 侧从 `lib/commands.js` 的命令目录取（**唯一事实来源**，
> 分发、`--help`、`help <cmd>` 都读它），不再从 `bin/quark.js` 的 switch 里数 ——
> 后者会漏掉子动作（如 `share` 下的 set/cancel/list）。

## 一、已对齐（8）

| bdp | quark-cli | 备注 |
|---|---|---|
| `ls [path]` | `ls [path]` | quark-cli 额外支持**单文件路径**（bdp 只列目录），契约要求 |
| `search <keyword>` | `search <keyword> [--regex]` | quark-cli 的 `--regex` 走遍历+正则（夸克原生检索只支持字面量） |
| `get <path> [-o dir]` | `get <path> [-o dir] [--resume] [--force]` | 分块下载 + size 校验 + 断点续传；**但夸克 CDN 只认网页版登录会话**（见下） |
| `transfer <url> [--pwd]` | `transfer <url> [--pwd] [--dry-run] [--yes]` | 落地路径取自 `file/info` 的 `full_path`；提取码支持 `QUARK_PWD` 环境变量 |
| `doctor` | `doctor` | 登录态三态（logged-in / not-logged-in / unknown） |
| `error [<code>]` | `error <code>` | 23 条结构化错误码 |
| `login` | `login [--qr]` | `--qr` 扫码登录（专用 Chrome + CDP） |
| `profile list` | `profile` | 凭据掩码 |
| `share set` / `share cancel` / `share list` | `share set` / `share cancel` / `share list` | **P1 已补齐**：顶层 `share` + 三动作，缺省动作 = `list`；`set` 走 `--yes` 闸门。夸克侧建分享是**异步任务**，链接要回查 `mypage/detail` |
| `whoami` | `whoami` | **P1 已补齐**：登录态 + profile + 账号信息；凭证明文永不出现 |
| `config` | `config` | **P1 已补齐**：无子命令；查看 或 `--set <key> <value>`；凭据类键拒绝 `--set` |
| `help` | `help [command]` | **P1 已补齐**：总览 + 单命令详情页（NOTE/USAGE/OPTIONS/EXAMPLES）；未知命令回 `available[]` |
| `mkdir` | `mkdir <path> [--yes]` | **P2 已补齐**：幂等（已存在 → `exists:true`，退出码 0）；**不自动补建多级父目录** |
| `rm` | `rm <path> [...] [--dry-run] [--yes]` | **P2 已补齐**：批量逐条独立；部分失败 → `ok:false` + `reason:partial-failure` + 退出码 9；**删网盘根目录被拒**；夸克侧删除是异步任务，本 CLI 轮询到终态才报成功 |
| `mv` | `mv <src> <dst> [--yes]` | **P2 已补齐**：顶层 `src/dst/op/renamed/raw`（与 bdp 同构） |
| `rename` | `rename <path> <新名> [--yes]` | **P2 已补齐**：**默认只预览**（`dryRun:true`），加 `--yes` 才真改（与 bdp 同口径）；顶层 `dryRun/total/succeeded/failed/results[]` |
| `quota` | `quota` | **P3 已补齐**：顶层 `total/used/free/ratio/username`（+ `memberType`）。⚠️ 夸克不返回昵称，`username` 恒为空 |
| `du` | `du [path] [--depth N] [--top N]` | **P3 已补齐**：递归统计各文件 size 之和（**不是**磁盘占用）；`--top` 返回最大的 N 个子目录 |

## 二、quark-cli 独有（1）

| 命令 | 为什么有 |
|---|---|
| `verify <本地文件> [--path <网盘路径>]` | 把已下载文件与网盘权威元数据（size + md5）逐项比对，给出 `verified` / `md5Match` / `md5Obfuscated` / 文件头。bdp 没有等价命令 |

## 三、夸克侧待补齐（26）——按能力族分组

### A. 写入类（6）：`put` `mkdir` `rm` `mv` `rename` `cp` —— 4 条已补齐，1 条待做，1 条无接口

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/file/move`（bundle 已见：`{action_type, to_pdir_fid, filelist, exclude_fids}`） | ✅ **P2 已实测并落地**（SYNC=1，finish:true） |
| `POST /1/clouddrive/file/delete`（bundle 已见） | ✅ **P2 已实测并落地**（ASYNC=2，需轮询 task） |
| 建目录 `POST /1/clouddrive/file`（`{pdir_fid, file_name, dir_path, dir_init_lock}`） | ✅ **P2 已实测并落地**。⚠️ `dir_init_lock` 必须 `false`：`true` 建的是**上传暂存用的锁定占位目录**（列表里看不到） |
| 改名 `POST /1/clouddrive/file/rename`（`{fid, file_name}`） | ✅ **P2 已实测并落地**（响应是**空对象**，成功与否要复查列表） |
| 上传链 `file/formupload/pre` → OSS 直传 → `file/upload/finish` | ✅ **第 1+2 批已实测并落地**（`put`）。实测 6 MiB 上传后下载回来 md5 **逐字节一致**。⚠️ 上传有**两条路径**：`upload_id` 前缀 `form-`（表单，要 OSS 直传）/ `rapid-`（快速，服务端直接 finish） |
| `cp`（复制） | ❌ **夸克侧无此接口**：两个 bundle（约 7 MB 原文）检索 `/1/clouddrive/file/copy` 与 `copy_file` **0 命中**。⇒ **不是差距而是后端没有**；现实替代路径是 `get` + `put` |

### B. 免下载读取类（6）：`cat` `head` `tail` `grep` `peek` `preview`

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/file/info`（已实测可用） | 可拿元数据 |
| `GET /1/clouddrive/doc/previewnew`、`/1/clouddrive/pdf/preview`、`/1/clouddrive/archive/preview_tree`、`/1/clouddrive/file/advanced_preview`（bundle 已见） | 未实测，是否能拿到**内容**待验 |

### C. 统计类（2）：`quota` `du` —— ✅ **P3 已补齐**

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/member`（**已实测**，含 `total_capacity` / `use_capacity`） | ✅ 已实现（P3）。⚠️ member **不返回昵称** ⇒ `username` 恒为空串 |
| `du`：递归 `file/sort` 汇总（**已实测**） | ✅ 已实现（P3）。统计的是**各文件 size 之和**，不是磁盘占用 |

⇒ 证据见 `docs/evidence/2026-12-04T01-35-00Z_stats.txt`，含一条**交叉验证**：
du 遍历累加的字节数与 quota 的 `used` **逐字节相等**（两条独立路径互证）。

### D. 分享管理（2）：`share set` `shared list` —— ✅ **P1 已补齐**

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/share`（**已实测**：建分享成功；返回异步任务信封） | 已验证 |
| `GET /1/clouddrive/share/mypage/detail`（**已实测**：列出我的分享） | 已验证 |
| `POST /1/clouddrive/share/delete`（**已实测**：取消分享成功） | 已验证 |

⇒ CLI 外壳已落地（`quark share set|cancel|list`），证据见
`docs/evidence/2026-12-04T00-40-00Z_share_endpoints.txt`。
实测踩出的三个坑已写进实现注释：**建分享是异步任务**、**服务端覆盖 title**、
**提取码由使用者自备**。

### E. 离线下载（1）：`offline add`

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/offline/download/parse`、`/1/clouddrive/offline/download/submit`、`/1/clouddrive/offline/download/target_dir`（bundle 已见） | 未实测 |

### F. 内容整理（2）：`organize` `dedup`

| 夸克侧接口依据 | 状态 |
|---|---|
| 纯本地逻辑 + `file/move`（批量改名/归类） | 可实现（`organize` 默认出计划不动文件，与 bdp 同口径） |
| `dedup` 按 size 粗筛 + md5 精算：夸克 md5 是**混淆值** → 需要像 bdp 那样「自动反混淆」，否则去重会误判 | 需专门处理 |

### G. 本地索引与问答（2）：`index build/status/prune` `ask`

| 夸克侧接口依据 | 状态 |
|---|---|
| 与网盘无关（本地 SQLite FTS5 索引） | 可实现；`ask` 需覆盖中文分词 |

### H. 配置与诊断（3）：`whoami` `config` `help <command>` —— ✅ **P1 已补齐**

| 夸克侧接口依据 | 状态 |
|---|---|
| `whoami`：查 `member`（已实测） | ✅ 已实现（P1） |
| `config`：读/写配置（quark-cli 已有 config.js） | ✅ 已实现（P1）：可写键白名单 `userAgent`/`apiBase`/`activeProfile`，凭据类拒绝 |
| `help <command>`：结构化单命令详情（`--json`） | ✅ 已实现（P1）：**命令目录 `lib/commands.js` 成为唯一事实来源**（分发/`--help`/`help <cmd>` 同源） |

### J. 回收站（1）：`recycle list` —— ✅ **只读已落地**，清空/还原**明确不支持**

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/file/recycle/list`（**实测找到**：bundle 端点表里确实没有，但**真实账号实测可用**；bundle 检索只命中 UI 文案与埋点） | ✅ 已实现（`quark recycle`，只读） |
| 回收站的**清空 / 还原**端点 | ❌ **不支持（errno=16）**：bundle 里检索不到；`file/delete` 的语义是「移入回收站」而不是「从回收站删除」 |

### I. MCP 服务（1）：`serve --mcp`

| 夸克侧接口依据 | 状态 |
|---|---|
| 与网盘无关；bdp 已提供 stdio/HTTP 两种模式 | **差距明显**：quark-cli 目前**没有任何 MCP 入口**，Agent 侧只能走 CLI 进程 |

## 四、百度群聊专有（7，夸克无对应，N/A）

`groups` `gshares` `gls` `gtree` `gsearch` `gdownload` `cache`

夸克没有群聊文件体系，这些**不应算作差距**。

## 五、建议的补齐批次（P1 已落地，其余待用户拍板）

| 批次 | 内容 | 理由 |
|---|---|---|
| **P1** ✅ | `share set`/`share cancel`/`share list` / `whoami` / `config` / `help <cmd>` | 接口**已实测**，几乎零风险，直接补齐「分享管理 + 诊断」面。**2026-12-04 已落地**：13 条命令、12 条对齐；证据 `2026-12-04T00-40-00Z_share_endpoints.txt` |
| **P2** ✅ | `mkdir` `rm` `mv` `rename`（+`put` 见 P2b） | **2026-12-04 已落地**：17 条命令、16 条对齐。四个端点均**真实账号实测**过，证据 `2026-12-04T01-05-00Z_write_endpoints.txt`。`cp` 除外（夸克无接口） |
| **P2b** ⏳ | `put`（上传） | 上传链四步（pre → OSS 直传 → auth → finish）本轮**未实测** ⇒ 不写进实现；待实测后单独做 |
| **P3** ✅ | `quota` `du` | **2026-12-04 已落地**：纯读，`member`/`file/sort` 均已实测。证据 `2026-12-04T01-35-00Z_stats.txt` |
| **P4** | `cat` `head` `tail` `grep` `peek` `preview` | 依赖「免下载读取」接口能否拿到内容，未实测，**风险最高** |
| **P5** | `serve --mcp` | Agent 接入面；独立于网盘，可单独做 |
| **P6** | `index` + `ask` | 本地索引，能力显著但工作量不小 |
| **P7** | `organize` `dedup` | `dedup` 需先解决夸克 md5 混淆值的反混淆 |
| **P8** | `offline add` | 需要实测离线接口 |

## 六、两条横切结论（影响上面的排序）

1. **下载能力被夸克侧会话体系卡住**：直链只认真实浏览器导航 + **网页版登录会话**；扫码(UOP)会话能过 API、过不了下载回调。
   ⇒ 补齐 `put`/`cat`/… 之前，先把「网页版登录态」这条路径在 CLI 里做顺（`quark login` 已能写 cookie，缺的是说明与默认）。
2. **md5 是混淆值**：任何依赖 md5 的功能（`dedup`、`verify` 的 md5 判定）都要按 bdp 的「自动反混淆」思路处理，
   否则会误判内容不一致。
