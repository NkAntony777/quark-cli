# 能力面差距表：quark-cli vs baiduwangpan-cli（bdp）

> 目的：用户的目标是「**获得和 bdp 差不多的能力面**」，不是只满足最小命令集。
> 本表把两边的命令面逐条对齐，给出**夸克侧接口依据**（来自 docs/quark-api.md 与 docs/evidence/）与补齐难度。
> **补齐范围由用户拍板**（本表只给依据与建议，不擅自开工）。
>
> 计数可复算：bdp 侧从 `baiduwangpan-cli/bin/bdp.js` 的 `^cmds.<name> =` 去重抽取（41 条）；
> quark-cli 侧从本仓 `lib/commands.js` 的**命令目录**抽取（**34 条**）。分类覆盖 41/41、无重复。

## 计数（**现算**，2026-12-04 第 3 批核验后重算）

> 口径**按命令名**对齐（Agent 能直接对照的东西）。
> 现算脚本：`node scripts/count-commands.cjs` —— README 与本表引用的都是它跑出来的数，
> **不沿用旧值**（此前 README 说 18+16、本表说 21+13，互相矛盾且都不是现算）。

| 项 | 数 |
|---|---|
| bdp 顶层命令（`bin/bdp.js` 的 `cmds.*` 去重计数） | **41** |
| quark-cli 命令（本仓 `lib/commands.js` 命令目录） | **34**（初始 9 → P1 +4 → P2 +4 → P3 +2 → 第 1+2 批 +4 → 第 3 批 +11） |
| ├ 与 bdp **同名且能力对齐** | **32** |
| ├ 同名但夸克侧**明确不支持**（errno=16） | **1**（`offline`） |
| └ **quark-cli 独有**（bdp 无同名命令） | **1**（`verify`） |
| bdp 独有（夸克无对应能力，N/A） | **8**（群聊专有 7 + `shared` 1） |
| **夸克侧无对应接口 / 明确不支持**（不是差距，是后端没有） | **4**（`offline`、回收站清空/还原、`share/password` 的自定义码、**`preview` 读 Office 正文**） |
| **已用组合实现补上的差距**（后端无原生接口，但 CLI 层拼出等价能力） | **2**（`cp` = get+put 组合；`put` 目录递归 = CLI 层遍历 + 自动建远端子目录） |

> **自检**：32 + 1 + 1 = 34 ✅（`count-commands.cjs` 会验这个等式，不自洽就退出码非 0）
>
> 计数口径：quark-cli 侧从 `lib/commands.js` 的命令目录取（**唯一事实来源**，
> 分发、`--help`、`help <cmd>` 都读它），不再从 `bin/quark.js` 的 switch 里数 ——
> 后者会漏掉子动作（如 `share` 下的 set/cancel/list）。
>
> ⚠️ **`index`/`ask`/`preview` 与 bdp 同名但能力面不同**：bdp 的索引是**正文级**
> （要逐文件下载抽文本），本 CLI 的索引是**文件名级**（**不下载正文**）——
> 用户在本批明确拍板"索引做文件名级"。详见下表 G / B 组。
>
> ⚠️ **同名 ≠ 同义**：`offline` 在 bdp 里是真能力，在夸克侧是**明确不支持**（errno=16），
> 所以单列一类，不混进"已对齐"。
> ⚠️ `cp` 则相反：夸克**没有原生复制接口**，但本 CLI 已用 **get+put 组合**实现了它
> （见下面 A 组的 `cp` 行）⇒ 计入"同名且能力对齐"，但**实现机制不同**，
> 机制差异单列在第六节。

## 一、已对齐（**同名且能力对齐共 32 条**；下表逐条列出 19 条，其余按能力族见 B / F / G / I 组）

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

## 二、quark-cli 独有（**1 条** —— bdp 里**没有同名命令**）

| 命令 | 为什么有 |
|---|---|
| `verify <本地文件> [--path <网盘路径>]` | 把已下载文件与网盘权威元数据（size + md5）逐项比对，给出 `verified` / `md5Match` / `md5Obfuscated` / 文件头。bdp 没有等价命令 |

## 三、按能力族看（**原「待补齐 26 条」是第 3 批之前的状态；第 3 批已补齐 11 条，现存 2 条**）
>
> 现存 2 条 = `preview` 读 **Office 正文**（errno=16，见 B 组）与 `index`/**`ask` 的能力面差异**
> （bdp 是正文级索引，本 CLI 是文件名级 —— 用户在本批明确拍板，见 G 组）。

### A. 写入类（6）：`put` `mkdir` `rm` `mv` `rename` `cp` —— 4 条已补齐，1 条待做，1 条无接口

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/file/move`（bundle 已见：`{action_type, to_pdir_fid, filelist, exclude_fids}`） | ✅ **P2 已实测并落地**（SYNC=1，finish:true） |
| `POST /1/clouddrive/file/delete`（bundle 已见） | ✅ **P2 已实测并落地**（ASYNC=2，需轮询 task） |
| 建目录 `POST /1/clouddrive/file`（`{pdir_fid, file_name, dir_path, dir_init_lock}`） | ✅ **P2 已实测并落地**。⚠️ `dir_init_lock` 必须 `false`：`true` 建的是**上传暂存用的锁定占位目录**（列表里看不到） |
| 改名 `POST /1/clouddrive/file/rename`（`{fid, file_name}`） | ✅ **P2 已实测并落地**（响应是**空对象**，成功与否要复查列表） |
| 上传链 `file/formupload/pre` → OSS 直传 → `file/upload/finish` | ✅ **第 1+2 批已实测并落地**（`put`）。实测 6 MiB 上传后下载回来 md5 **逐字节一致**。⚠️ 上传有**两条路径**：`upload_id` 前缀 `form-`（表单，要 OSS 直传）/ `rapid-`（快速，服务端直接 finish） |
| `cp`（复制） | ❌ **夸克侧无此接口**：两个 bundle（约 7 MB 原文）检索 `/1/clouddrive/file/copy` 与 `copy_file` **0 命中**。⇒ **不是差距而是后端没有**；现实替代路径是 `get` + `put` |

### B. 免下载读取类（6）：`cat` `head` `tail` `grep` `peek` `preview` —— ✅ **第 3 批已落地**

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/file/info`（已实测可用） | ✅ 可拿元数据（`quark peek`） |
| **Range GET 直链**（`bytes=0-N` 与**后缀** `bytes=-N`） | ✅ **实测可用** ⇒ `cat`/`head`/`tail`/`grep` 只取需要的字节，**不下载整个文件** |
| `POST /1/clouddrive/pdf/preview`（`{fid}`） | ✅ **实测可用**：页数 / 页面尺寸 / 页面图数量。⚠️ 对非 PDF 报 `26001 doc preview unsupported` ⇒ **按类型分流** |
| `POST /1/clouddrive/archive/preview_tree`（`{fid,path_no,pwd,remember_pwd,_page,_size}`） | ✅ **实测可用**：**成员列表**（不必下载整个包）。⚠️ 键名是 `file_list` 不是 `list` |
| `POST /1/clouddrive/rich_text/preview`（`{fid}`） | ✅ **实测可用**：返回直链（支持 Range）⇒ 文本类正文片段 |
| `POST /1/clouddrive/doc/previewnew`（`{fid,version}`） | ⚠️ 只给 **WPS 在线预览**（HTML 预览器 + 一次性 token）⇒ **读不到正文**，Office 子类型登记为 **errno=16 不支持**（替代：`quark get` 下载后本地处理） |
| `GET /1/clouddrive/file/advanced_preview` | ❌ 不需要：那是**搜索预览**（按 q 过滤），不是文件内容预览 |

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
| `POST /1/clouddrive/offline/download/parse`、`/1/clouddrive/offline/download/submit`、`/1/clouddrive/offline/download/target_dir`（bundle 已见） | ❌ **实测不支持（errno=16）** —— **两条路线均已实测证伪**（第 5 批，2026-12-04）：<br>① **路线 A（页面上下文执行真 bundle）**：在**真实网页版登录会话**（pan.quark.cn，CDP 端口 9528）里，`window.encryption` **既无静态定义、也无运行期注入** —— 用 `Page.addScriptToEvaluateOnNewDocument` 在 document-start 装赋值陷阱，两个探针页面（`/list#/list/bt` 与分享页）**命中 0 次**；<br>② **路线 B（CLI 侧复刻算法）**：index/share/vendor 及各 chunk（4.6.9 与线上 4.6.11）里 `window.encryption` **只有调用点、0 个定义点**（`window.X=` / `defineProperty(window,"X")` / 顶层声明均为 0）；<br>③ **服务端侧**：明文体与带 wg 头的明文体共 4 次探测全部 **HTTP 401 / code 31007 / `decrypt_fail`**。<br>**⇒ 不做假实现**。替代路径：夸克官方客户端 / App；或 `quark get` + `quark put`。<br>证据：`docs/evidence/2026-12-04T06-39-43Z_offline_encryption_probe.txt` —— **该文件自带服务端原始响应**（四次探测的 HTTP 401 / code 31007 / `decrypt_fail`）+ 两条路线的判定。取证脚本 **已入库**：`scripts/evidence/probe-offline-encryption.mjs`（可复现） |

### F. 内容整理（2）：`organize` `dedup` —— ✅ **第 3 批已落地**

| 夸克侧接口依据 | 状态 |
|---|---|
| 纯本地逻辑 + `file/move`（批量归类） | ✅ 已实现：`organize` **默认只出计划**，执行需 `--apply` **且** `--yes`（确认闸在任何网络请求之前）。⚠️ 批量移动实测生效（`filelist` 多元素），但**列表有 4~6 秒索引延迟** |
| `dedup` 按 size 粗筛 + md5 精算 | ✅ 已实现（**只检测，不下载不删除**）。⚠️ 与 bdp 的差别：夸克 md5 是**混淆值**（≠ 明文 MD5，7 个文件实测全部不等）**但内容派生且跨路径稳定**（同内容 ⇒ 同 md5）⇒ 可直接作**分组键**（**不需要**像 bdp 那样反混淆）；但**不可**用于校验下载字节 |

### G. 本地索引与问答（2）：`index build/status/prune` `ask` —— ✅ **第 3 批已落地（文件名级）**

| 夸克侧接口依据 | 状态 |
|---|---|
| 与网盘无关（本地 SQLite FTS5 索引） | ✅ 已实现（**文件名级**：只存路径/名字/大小/时间/扩展名，**不下载正文** ⇒ 零正文流量，实测 1908 个文件约 3.5 秒）。中文按 **bdp 同款二元分词**（索引侧另补单字）。⚠️ **需要 Node 22.16+ 的 22.x 或 24+**（**23.x 整条线没有 FTS5**） |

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

### I. MCP 服务（1）：`serve --mcp` —— ✅ **第 3 批已落地**

| 夸克侧接口依据 | 状态 |
|---|---|
| 与网盘无关；bdp 已提供 stdio/HTTP 两种模式 | ✅ 已实现：`quark serve` **stdio 与 HTTP 同时提供**（HTTP：`POST /mcp` + `GET /health`；**只认 `Authorization: Bearer`**；令牌文件 **0600**（Windows 补 icacls），**令牌本体绝不回显**；默认只绑 `127.0.0.1`；跨源需 `QUARK_MCP_ALLOWED_ORIGINS` 白名单）。**31 个工具**，清单**只含夸克真实支持的能力** —— **不含** `offline`/`cp` |

## 四、bdp 独有（**8 条**，夸克无对应，N/A）
>
> 7 条群聊专有 + `shared`（个人版「共享给我的文件夹」）—— 夸克侧没有这套文件体系。

`groups` `gshares` `gls` `gtree` `gsearch` `gdownload` `cache`（群聊专有 7 条）
`shared`（个人版「共享给我的文件夹」）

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

## 六、逐条行为差异与**原因**（第 5 批补齐，2026-12-04）
> 目标：把「**哪里不一样**」写成「**为什么不一样、调用方该怎么应对**」——
> 让 Agent/人拿到 bdp 的直觉时，不会把夸克侧的机制差异误判成 CLI 的缺陷。
> bdp 侧事实来自**同级仓** `baiduwangpan-cli` 的**只读**考察
> （`bin/bdp.js` 的 `COMMANDS` 注册表、`lib/error-codes.js`、`lib/md5.js`、
> `lib/share-transfer.js`、`lib/pan.js`、`lib/mcp.js`）。

### 6.1 退出码：bdp 只有 0/1，本 CLI 是 0 + 细分语义码

| | bdp | quark-cli |
|---|---|---|
| 退出码 | **只有 0 / 1**（`bin/bdp.js` 失败路径统一 `exitCode = 1`；全仓搜 `return [2-9]` / `exitCode = [2-9]` **零命中**） | **0 + 细分语义码 1–17**（`lib/error-codes.js` 的 `EXIT_CODES`） |
| 分流信息放哪 | **全在 JSON 字段**：`errno` + `errorCode{name, severity, retryable, action}` | **两处都给**：退出码（只看码就能判定）+ 同款 JSON 字段 |
| 部分失败（批量 rm / dedup） | 退出码 **1** | 退出码 **9**（`PARTIAL_FAILURE`） |

**为什么不同**：bdp 把「该不该退避重试 / 要不要人介入」放进结构化字段，退出码只做二值分流；
本 CLI **额外**把同一信息编码进退出码，让「只看退出码、不解析 JSON」的调用方也能分流。

⚠️ **两个 errno 命名空间不可直接映射**：bdp 的 errno 是**百度接口的原样返回值**
（`-6` / `-3` / `2` / `142` / `2131` / `31045` / `31061` / `31062` / `31066` / `31090` / `31326`），
与 quark 的 1–17 是**两套完全不同的编号** ⇒
**跨 CLI 对照只能按 `severity` / `retryable` / `action` 对齐，不能按 errno 数值对齐**。
（例如 bdp 的 `31066`「文件不存在」与 quark 的 `6 NOT_FOUND` 语义相近，但数值毫无关系。）

### 6.2 网页版会话要求：**判据是 `__puus`，不是 `__pus`**

- **bdp**：下载走**引擎 + dlink 直链**，鉴权用 BDUSS/STOKEN 派生的 `bdstoken`，
  **不依赖浏览器页面会话**；网页 API / 群聊 API 才走 CDP 浏览器会话。
- **quark-cli**：下载直链带**鉴权回调**，回调只认**网页版登录会话**。
  ⚠️ **两种会话都有 `__pus`** —— 只有网页版会话**额外带 HttpOnly 的 `__puus`**。
  ⇒ APP 扫码（UOP CAS）会话：只有 `__pus`、**没有** `__puus` ⇒ 能过 API（浏览/转存），
  **过不了下载回调**（实测 403 `RequestDeniedByCallback` / 412）。
- **判定口径**（勿把 `__pus` 当成「网页版专属」标记）：
  以 `doctor --json` 的 `login.sessionType`（`web` / `app` / `unknown`）与
  `login.canDownload`（`true` / `false` / **`null` = unknown，不猜**）为准；
  **只有 `web` + `canDownload=true` 才放行下载路径**。
  实现见 `lib/browser-login.js` 的 `classifySession()`。

### 6.3 整份转存：两边都是**整份**，都不支持按文件转存

- **bdp**：引擎只支持整份 —— 分享链接里带子目录/文件选择参数会被**显式拒绝**
  （`FILE_SELECTION_PARAMS` 黑名单），落点是**引擎当前网盘工作目录**。
- **quark-cli**：`transfer` 同样走**整份**（`pdir_save_all: true`），
  落点是夸克自己的 **save-as 目录「来自：分享」**（路径取自 `file/info` 的 `full_path`，
  不是「根目录 + 文件名」）。
- ⇒ **能力面一致**：两边都**不能**「只转存分享里的某一个文件」。

### 6.4 md5 混淆值：两家方案不同，**反混淆算法只有 bdp 有**

| | bdp | quark-cli |
|---|---|---|
| 远端 md5 | 百度**混淆 md5**（第 10 位非 hex 字符即混淆键） | 夸克**混淆 md5** |
| 反混淆 | ✅ **已实现**（`lib/md5.js` 的 `decryptMD5`：取混淆键 → `num ^ (15 & i)` 异或 + 四段重排；自校验失败则保守返回原值） | ❌ **未实现**（算法未公开/未逆向出） |
| 校验用哪个 | `verified = sizeVerified || md5Verified`；但因远端 md5 常年含非 hex 字符，实际**以 size 为主** | `md5Match = null`（本地明文 vs 网盘混淆值不可比）、`md5Obfuscated = true`，**`verified` 以 size 为准**；⚠️ 夸克侧 `md5` 字段**全仓统一为「网盘声明值」**，本地明文另放 `localMd5`（2026-12-04 复核整改） |
| dedup 怎么用 | 先解密再比对（`lib/dedup.js`） | **不解密也能分组**：夸克混淆值**内容派生且跨路径稳定**（同内容 ⇒ 同 md5）⇒ 可直接作**分组键** |

⇒ **应对**：跨厂商比对 md5 没有意义；要确认内容一致用 **size**（两边都是权威 size）；
要判「是否重复文件」，quark-cli 的 `dedup` 靠「同 size + 同混淆 md5」分组即可。

### 6.5 `offline` 离线下载：bdp 有真能力，夸克侧**明确不支持**

- **bdp**：`bdp offline add <http_url> [--path /目录]` / `bdp offline list` ——
  真能力，另有 **8 条离线任务状态错误码**（状态 0–7）。
- **quark-cli**：`errno=16`（UNSUPPORTED）。**两条路线均已实测证伪**（第 5 批）：
  ① 真实网页版登录会话的页面上下文里 `window.encryption` **既无静态定义也无运行期注入**
     （document-start 赋值陷阱命中 0 次）；
  ② bundle 里 `window.encryption` **只有调用点、0 个定义点**；
  ③ 服务端侧明文体与带 `wg` 头一律 **401 / 31007 / `decrypt_fail`**。
  **⇒ 不做假实现**。替代路径：夸克官方客户端 / App；或 `quark get` + `quark put`。

### 6.6 `cp` 复制：bdp 是**一条原生接口**，夸克侧是**组合实现**

- **bdp**：`bdp cp <src> <dst>` 走**一条原生接口**（另暴露 MCP 工具 `bdp_copy`）。
- **quark-cli**：夸克 Web 端**没有** `/1/clouddrive/file/copy` 与 `copy_file`
  （4.6.9 与线上 4.6.11 的 index/share/vendor 检索均 **0 命中**）⇒
  **不假造端点**，用 **「get 下载 → put 上传」组合**实现（`lib/copy.js`）。
- **代价与限制**（如实说明）：
  - **经本机磁盘中转**：大文件占用 ≈ 文件大小的本地磁盘，耗时 = 下载 + 上传；
    中转文件**用完即删**（失败也删）。
  - **md5 口径（2026-12-04 复核整改后统一）**：`md5` = **网盘声明的混淆值**（所有命令一致），
    `localMd5` = **本地明文 MD5**。
    源端与目标端的 md5 都是网盘声明值 ⇒ **同口径、可比**（混淆确定性：同内容 ⇒ 同 md5），
    故 cp 给出 `md5`（目标端）/`srcMd5`（源端）/`md5Match`（**真实比对结果**）；
    **校验仍以 size 为准**。
  - **只支持单文件**：源是目录时**明确报错**（不做部分复制的假成功）；
    目录请用 `put` 的目录递归上传。
  - 写闸门（`--yes`）在**任何网络请求之前**；`--dry-run` / `--resume` 与其它写操作同口径。

### 6.7 MCP 工具清单里为什么**不出现** `offline` / `cp`

- **bdp**：**23 个工具**，含 `bdp_copy`，**不含** `bdp_offline`（bdp 的 offline 只在 CLI）。
- **quark-cli**：**31 个工具**，**不含** `offline`，**也不含** `cp`。
- **理由**（两条不同理由，别混为一谈）：
  1. **`offline` 是真没有** —— 夸克要求浏览器端加密体，CLI 无法复现（errno=16）。
     给 Agent 一个必然失败的「能力」，比不给更糟 —— Agent 会据此规划并浪费回合。
  2. **`cp` 是有但机制不同** —— 它是**两条真实链路的拼接**（会占用本机磁盘与带宽、
     不是一条原生接口），语义与 bdp 的原生 copy **不等价**。
     ⇒ 不进工具清单；但能力**确实存在**（CLI 层 `quark cp`），
     Agent 可用 **`quark_get` + `quark_put`** 两个既有工具组合达成同一效果。
- 两条都**不做假实现**：清单只放「能给出真实语义」的能力。

### 6.8 其它口径差异（速查）

| 项 | bdp | quark-cli |
|---|---|---|
| 目录递归上传 | `put` 无 `--recursive`（远端子目录由**引擎**创建） | **`put` 目录会递归上传**（CLI 层遍历 + 自动建远端子目录；新建目录有索引延迟，攥着 fid 往下传） |
| 提取码输入 | `--pwd` 或链接内 `?pwd=`（**不支持**环境变量/stdin） | `--pwd`、链接内 `?pwd=`、**`QUARK_PWD` 环境变量**（只在当次进程内存里） |
| `ls` 单文件 | 只列目录（返回空） | **单文件也返回该文件自身**（契约要求，结果可直接喂给 `get`） |
| `rm` 默认行为 | 缺 `--yes` 直接报错 | **默认只打印计划**，加 `--yes` 才真删（更保守一档） |
| 索引粒度 | **正文级**（逐文件下载抽文本） | **文件名级**（**不下载正文** ⇒ 零正文流量） |
| 凭据 | BDUSS/STOKEN（写 `~/.bdp/config.json`） | Cookie（写 `<配置目录>/config.json`；掩码输出） |

### 6.9 两条横切结论（影响上面的排序）

1. **下载能力被夸克侧会话体系卡住**：直链只认真实浏览器导航 + **网页版登录会话**；扫码(UOP)会话能过 API、过不了下载回调。
   ⇒ 补齐 `put`/`cat`/… 之前，先把「网页版登录态」这条路径在 CLI 里做顺（`quark login` 已能写 cookie，缺的是说明与默认）。
2. **md5 是混淆值**：任何依赖 md5 的功能（`dedup`、`verify` 的 md5 判定）都要按 bdp 的「自动反混淆」思路处理，
   否则会误判内容不一致。
