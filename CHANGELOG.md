# CHANGELOG

本文件记录本 CLI 的 notable changes。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 第 3 批核验收尾 · 5 个必修项（2026-12-04 11:12 CST，未发布）

> 独立核验（mvs_0e2c672e67624b949ef54c9ecfd11d28）在 bf38b5e 上的结论是"带保留通过"，
> 提出 1 个 P2 + 4 个 P3。本节逐条记录修法与回归测试。

- **P2-1 · scoped `index build` 会刷新全局新鲜度时钟（又一处假绿灯）**：
  `lib/index-builder.js` 的 complete 分支**无条件**写 `META_INDEXED_AT` ——
  `index build <子目录>` 只扫了该子目录，却把**整库**标成 complete + fresh。
  核验方实测：一次 3 文件的 scoped build 把 1908 行老索引的 `indexed_at` 全刷成"现在"，
  而未被重扫的条目**根本没动**。
  **已修**：**只有全量扫描（root === "/"）才刷新 `indexed_at`**；scoped 构建走 partial 语义
  （新增 `META_SCOPED_ROOT`/`META_SCOPED_AT` 记录"这次扫了哪个范围"），
  对外 `status=partial`、**退出码非 0**，`indexHealth()` 如实报 `scoped=true`。
  真实账号实测：scoped build 后 `indexed_at` **逐毫秒不变**、`state=partial`、`fresh=false`。
- **P3-1 · `index status/build/prune --json` 泄漏本地绝对路径**：
  `indexPath` 不在脱敏白名单里（此前只有 `file`）。**已修**：加入 `ENVELOPE_LOCAL_PATH_KEYS`。
- **P3-2 · MCP 工具描述与实现相反**（说"全文索引"、"检索网盘内容…正文片段"，实际是文件名级）：
  MCP 描述是**直接给 Agent 看的**，会误导 Agent 规划。
  **已修**：三个索引/问答工具的描述改为与实现一致，并显式写明"文件名级"、"搜不到正文"、
  scoped 构建的影响；**新增 `capabilityNote()` 从 `lib/commands.js` 的命令目录派生**能力口径 ——
  从根上消掉"CLI 说明"与"MCP 描述"两处各写一份的漂移。
- **P3-3 · 证据文档引用了未入库的脚本**（取证不可复现）：
  **已修**：新增**通用、可入库、可复现**的 `scripts/evidence/scan-local-secrets.cjs`
  （扫任意目录里内嵌凭据的文件，只报计数不打印值），证据文档改指向它并加口径订正段。
- **P3-4 · 文档命令计数不自洽**（README 18+16 vs gap 21+13，且都不是现算）：
  **已修**：新增 `scripts/count-commands.cjs` **现算**并做等式自检 ——
  **34 = 31 同名对齐 + 2 同名但明确不支持（cp/offline）+ 1 独有（verify）**；
  bdp 独有 8 条（群聊专有 7 + `shared`）。README 与 gap 文档改用同一套数字。
  ⚠️ 口径要点：**同名 ≠ 同义** —— `cp`/`offline` 在 bdp 是真能力，夸克侧是 errno=16。
- **P3-5 · 专用 Chrome（9528）口径**：**不改代码**，README 与 skill 的认证文档各加一张表 ——
  profile 落 D 盘、端口 9528、存的是网页版登录会话、**需不需要一直开着**、
  **CLI 不关闭那个实例**、**怎么续会话**（`login --cdp --port 9528`）、哪些文件不能删。

> 回归测试：新增 `test/batch4-fixes.test.js`（**13 条**），覆盖上述 5 项。
> 证据：`docs/evidence/2026-12-04T03-12-00Z_batch4_audit_fixes.txt`。

## 第 3 批 · 本地索引 + MCP + 内容级能力 + Skill 包（2026-12-04 10:10 CST，未发布）

### 新增

- **本地索引（文件名级）**：`index build` / `index status` / `index prune` + `ask`。
  用 Node 内置 `node:sqlite` 的 **FTS5**，只索引路径/名字/大小/时间/扩展名 —— **不下载正文**
  （实测 1908 个文件约 3.5 秒，零正文流量）。中文按 **bdp 同款二元分词**（索引侧另补单字）。
  索引落**配置目录**的 `index/`，按 profile 隔离，**不进仓库**。
  ⚠️ **需要 Node 22.16+ 的 22.x 或 24+** —— **23.x 整条线从未内置 FTS5**（`engines` 已相应收紧）。
- **MCP 服务端**：`quark serve` —— **stdio 与 HTTP 同时提供**。
  HTTP：`POST /mcp` + `GET /health`；**只认 `Authorization: Bearer`**（不支持 `?token=`）；
  令牌文件 **0600**（Windows 补 icacls 收紧 ACL），**令牌本体绝不回显**；默认只绑 `127.0.0.1`；
  跨源需 `QUARK_MCP_ALLOWED_ORIGINS` 白名单（默认空 = 拒绝一切带 Origin 的请求）；
  Content-Type 强制 `application/json`；路由精确匹配；令牌常量时间比较；请求体上限 8 MiB。
  **31 个工具**，清单**只含夸克真实支持的能力** —— **不含** `offline`/`cp`。
- **内容级读取**：`cat` / `head` / `tail` / `grep` / `peek` / `preview`。
  走 Range 请求**只取需要的字节**（`tail` 用**后缀 Range** `bytes=-N`，**不下载整个文件**）；
  自动判定 UTF-8 / GBK / GB18030；**二进制报错**而不是返回乱码。
  `preview` 按类型分流到**实测可用**的端点：PDF → 页数/页面尺寸/页面图数量；
  压缩包 → **成员列表**（不下载整个包）；文本 → 正文片段。
- **内容整理**：`organize`（按类型/年份/来源归类，**默认只出计划**，执行需 `--apply` **且** `--yes`）
  与 `dedup`（**只检测，不下载不删除**）。
- **Agent Skill 包**：`skills/quark/`（SKILL.md + reference/ + scripts/）与 `skills/quark-skill.zip`。
  **仓库资产，不随 npm 分发**（`package.json` 的 `files` 只含 `bin/`、`lib/`、`scripts/check-evidence.js`）。
  zip 由 `npm run build:skill` 可复现生成（附逐文件 sha256）。

### 修复（独立核验的 9 个问题，逐条）

- **P1 · 正则 ReDoS 护栏没接进命令路径**（原为**假绿灯**）：
  `lib/guard.js` 的 `safeUserRegExp` / `testUserRegExpSync` 全仓**只有定义、没有调用点**，
  而 `quark search --regex` 走 `new RegExp(keyword,"i")` 直连 ——
  实测 `quark search "(a|a)*b" --regex` **exit 0、返回 18 条**。
  **已修**：静态检测 + worker 硬超时两层接进 `search --regex` 与 `grep --regex`，
  且**在登录检查之前**校验（参数错要先于远端副作用报出来）。
  同批补上 `testUserRegExpBatchSync`（**一个 worker 处理整批**，避免扫 2000 个文件名起 2000 次 worker）。
  修复前后实测：旧写法 **95,347 ms** → 修复后 **exit 2 / errno=2**（毫秒级）。
- **P2a · 下载写盘护栏没接入下载路径**：`assertSafeLocalWrite` 此前**无调用点** ——
  网盘里名为 `config.json`/`.npmrc` 的文件会**覆盖**本地同名凭证文件。
  **已修**：`lib/download.js` 的 `downloadFile` 在落盘**之前**判定。
- **P2b · `doctor --json` 输出明文本地路径**：`config.file` 的键名不在脱敏白名单里。
  **已修**：加入 `ENVELOPE_LOCAL_PATH_KEYS`。
- **P2c · `sanitizeUntrusted` 是死代码**（定义并导出但无调用点）——
  "远端文件名/正文 → 间接提示注入"这一半风险**实际没被缓解**。
  **已修**：接进 CLI 的 emit 出口（**默认生效**，新命令忘了显式标记也不会漏）；
  标识符字段（`name`/`path`/`fid`）**不**包标记（包了 Agent 就无法回传路径寻址）。
- **P2d · offline 的 401/31007 没有原始响应落证**：
  **已修**：补 `docs/evidence/2026-12-04T01-51-21Z_offline_unsupported_evidence.txt`，
  含 parse/submit 各两次（明文体 / 带 wg 头）共 **4 次**探测的原始响应 ——
  全部 **HTTP 401 / code 31007 / `decrypt_fail`**。
- **P3e · `window.encryption` 命中计数订正**：实测 **4 处调用**（index.js 2 + share.js 2）、**0 处定义**；
  原写的"3 处"有误，证据与 CHANGELOG 已同步订正。
- **P3f · 对外口径数字订正**：`/来自：分享` 是 **68** 项不是 66；根目录探测产物是 **23** 项不是 11
  （29 = 用户自有 6 + 探测产物 23）—— 原表按"组"编号成 11 行，**组数 ≠ 条数**。
- **P3g · `.tmp\b12-forbidden.txt` 落盘了真实凭据**：已**移到 `.secrets\` 并收紧 ACL**
  （同批扫出 `b12-dlhost.js` 也内嵌凭据，一并处理）。内容一个字都没进输出。
- **P3h · 证据自检只覆盖 docs/evidence + 占位形态误报**：
  **已修**：形态扫描**扩到全部 git 跟踪文件**；并给**占位形态**（`--pwd CODE` / `<REDACTED>` / `xxxx`）
  与**非 ASCII 散文**加白名单 —— 否则扩面之前每一份文档都会假红。

### 明确不支持（errno=16，不做假实现）

- `preview` 读 **Office 正文**（docx/xlsx/pptx）：夸克只给 WPS 在线预览
  （`preview_url` + 一次性 `access_token`），实测取回的是 WPS 预览器的 **HTML 页面**（57,600 字节），
  **不是正文**；该 token 属凭据、本 CLI 不落盘不回显 ⇒ 拿不到正文。
  替代路径：`quark get` 下载后本地处理。

## 第 1+2 批 · 只读取证 + 写操作全套（2026-12-04 11:00 CST，未发布）

### 新增

- `put`：上传单个本地文件（`--yes` 闸门 / `--dry-run` / `--resume`）。
  走夸克表单上传：`formupload/pre` → OSS 直传 → `upload/finish`。
  实测 6 MiB 真上传后下载回来 **md5 逐字节一致**。
- `recycle`：回收站列表（**只读**，端点 `GET /1/clouddrive/file/recycle/list`）。
  夸克只有列表端点 ⇒ **不提供**清空/还原（登记为 errno=16）。
- `share password <shareId>`：重设分享提取码（缺 --yes 只预览；**新码不回显**）。
- 写操作端点封装补齐：`formupload/pre` / `upload/finish` / `file/recycle/list` / `share/password`。

### 明确不支持（errno=16，不做假实现）

- `cp`：夸克 Web 端**没有复制接口**（bundle 检索 `/1/clouddrive/file/copy` 与 `copy_file` 均 0 命中）。
- `offline add`：夸克离线端点要求**浏览器端加密体**（`X-U-Content-Encoding: wg` + `window.encryption`），
  该加密在 bundle 里只有调用点、没有可独立调用的定义（实测命中 **4 处调用**（index.js 2 + share.js 2）、**0 处定义**）
  ⇒ CLI 无法复现（实测明文体与 wg 头都 **HTTP 401 / code 31007 / `decrypt_fail`**，原始响应见
  `docs/evidence/2026-12-04T01-51-21Z_offline_unsupported_evidence.txt`）。
- `recycle clear/restore`：夸克没有公开的清空/还原端点。
- `put` 的**目录递归上传**（上传链按单文件设计）。

### 变更

- `rm` **默认改为 dry-run**：删除不可逆，不带 `--yes` 只打印计划（此前是缺 --yes 直接报错）。
  与 bdp 的差异已在 `docs/gap-vs-bdp.md` 标注。

### 测试与证据

- 测试：**160 tests / 160 pass / 0 fail**（上一批 149 → 本批新增 11 条）。
- 证据：`docs/evidence/2026-12-04T03-00-00Z_write_endpoints.txt`（含 17 个端点的取证表）。
- 沙箱：所有写操作只在 `/quark-cli-selftest-2026-12-04` 内进行；用户原有数据全程未触碰。

## 第 0 批 · 契约硬化与只读能力补齐（2026-12-04 10:20 CST，未发布）

### 契约硬化（A 组）

- **未知选项现在报错**（`errno=2`，并在错误里列出该命令支持的选项）：
  此前未知选项被**静默丢弃** —— 假绿灯（用户以为开关生效了，实际按默认行为跑）。
  实现要点：`parseArgs` 抛出的错走**同一条结构化失败出口**（否则退出码是 1、输出是 Node 堆栈）；
  新增 `parseArgsLenient()` 只为在构造失败信封时拿到用户实际用的 `--json`/`--profile`/`--json-file`。
- **`--json-file` 补 ACL 收紧**：写完文件后调 `lib/file-perm.js` 的 `hardenFileMode()`，
  失败时写 stderr 警告（Windows 上 `mode:0o600` 不收紧 ACL）。失败路径也会写文件。
- **`--profile` 全局生效**（命令前后皆可，任何命令都认）—— 这两项在上一批已修，本批补回归测试钉住。

### 护栏与净化（B 组）

- **新增 `lib/guard.js`**（后续一切写操作的地基）：
  拒绝上传/写入凭证类本地文件；拒绝删除网盘根目录；用户正则长度上限 1000 字符；
  检测灾难性回溯（**嵌套量词 + 同层重叠交替两类**）；正则执行放 worker 线程并设硬超时（默认 2000 ms，
  `QUARK_REGEX_TIMEOUT_MS` 可调）—— 静态启发式必有漏网，漏网的代价是进程被卡死。
- **`lib/sanitize.js` 扩展**：新增控制字符净化（`sanitizeControl` / `sanitizeRemoteFields` 等），
  远端可控字段（文件名）不再原样进终端与 Agent 上下文；新增本地路径脱敏（`redactLocalPaths` / `redactEnvelopePaths`）。
  刻意**不**脱敏 `localPath` —— 那是 Agent 下载后要用的产物路径，脱敏了等于把下载结果变得不可用。

### 下载会话口径（C 组）

- **`doctor` 新增 `login.sessionType` 与 `login.canDownload`**（实测口径）：
  网页版登录会话（含 `__puus`）**能下载**；APP 扫码会话（只有 `__pus`、**没有** `__puus`）**不能下载**。
  ⇒ 这属**夸克侧机制**，不是本 CLI 的缺陷；此前用户只能看到一句没头没尾的 403。
- **`login --qr` 的输出明确提示**「扫码得到的是 APP 会话：可以浏览/转存，但不能下载」。
- **新增 `quark login --cdp --port <端口> [--profile <名>]`**：从**已运行的** Chrome 调试端口抓取网页版会话。
  **只读**（读 cookie，不导航不点击）、**不关闭**那个实例（实测抓取前后同一进程 pid 33636）。

### 只读能力与命令行补齐（D 组）

- `error --list`：离线列出全部 23 条错误码（`--verbose` 才附内部细节）。
- `profile use <name>` / `profile unset`：切换/取消 profile；`use` 只切到**已存在**的 profile，
  不存在则报错（不静默新建空 profile —— 那会让写操作打到错误的账号）。
- `search --glob`（支持 `*`/`?`）、`search --fields`（只输出指定字段）、
  以及分页元数据（`limit` / `fields`）。
- `get --dry-run`（只报将要下什么、落哪）、`get --progress`（进度写 stderr）、`get --concurrency`；
  并明确输出**默认落盘目录**（当前工作目录）。

### 测试与证据

- 测试：**149 tests / 149 pass / 0 fail**（上一批 118 → 本批新增 31 条）。
- 「修复前红」实测：把本批新测试复制到 **master（未修版本）** 上跑 → **149 tests / 20 fail**，
  20 条逐条落到具体断言（不是加载失败）。
- 证据：`docs/evidence/2026-12-04T02-20-00Z_batch0_hardening.txt`。

### 本批未做

按约定**未做任何写操作实测**（rm/mv/rename/put/offline/share 修改）—— 等拍板后再做。

## [0.1.0] - 2026-12-04

首个版本（里程碑一）。命令形态、输出信封、退出码语义与结构化错误码对齐 bdp
（契约见 netdisk-search `docs/architecture.md` §12.5）。

### 新增

- `transfer`：分享转存到网盘根目录（`--pwd` / `--dry-run` / `--yes`），成功输出给出落地名字
  （`savedName` / `savedNames` / `savedPath` / `savedPaths`）。
- `search`：按名字找网盘内路径（`--regex` 走遍历 + 正则过滤，带上限）。
- `ls`：列目录；**单文件路径也返回该文件自身**，结果可直接喂给 `get`。
- `get`：直链分块下载（Range）+ **size 校验** + **断点续传**（`--resume`）；输出
  `size` / `verified` / `verifiedBy` / `md5` / `md5Match` / `localPath`。
- `doctor`：配置 / 登录态 / 接口可达性体检；`ok=false` 时退出码非 0。
- `error`：离线查结构化错误码（`<errno>` 与夸克远端业务码都能查）。
- `login` / `profile`：登录态写入与查看（凭据一律掩码）。
- 统一输出信封：成功 = 命令自有字段 + `meta{command, version, profile, elapsedMs}`；
  失败 = `error` + `errno` + `errorCode{name, description, severity, retryable, action}`。
- 细分退出码（0 成功；2 用法；3 未登录；5 校验失败；6 不存在；7 提取码；8 需人工；
  9 部分失败；10 网络；11 限流；12 直链过期；13 分享失效；15 下载中断；16 不支持）。
- 提取码纪律：只在运行时内存里过一手；**不回显**；无码明确报错；
  自加限制 `[A-Za-z0-9]{4}`，限制值写进错误信息。
- 凭据纪律：只从环境变量（`QUARK_COOKIE`）或本地配置读；输出掩码；不写进日志；
  配置文件写盘时收紧 ACL。
- 证据库：`docs/quark-api.md`（端点规格）+ `docs/evidence/`（带时间戳的抓取记录与匿名探测）
  + `scripts/evidence/`（可复现脚本）。
- 离线测试：`node --test test/*.test.js`，HTTP 层用本地假服务器把请求形态钉成断言。

### 明确不做

不代理下载、不镜像正文、不做网盘索引、不收集账号凭据入库、不做扫码自动化、不绕过验证码/人机校验。

### 里程碑一的补充（2026-12-04 晚，真实账号实测后）

- **修正转存请求形态**：`sharepage/save` 的 `stoken` 必须放在**请求体**（放 `x-clouddrive-st` 头会被服务端拒为「非法token」）。
- **新增 `quark login --qr`**：扫码登录（起专用 Chrome + CDP 读全部 cookie，含 HttpOnly 的 `__pus`），不碰用户正在用的浏览器。
- **新增 `quark verify`**：把本地已下载文件与网盘权威元数据（size + md5）逐项比对，输出 `verified` / `md5Match` / `md5Obfuscated` / 文件头。
- **新增浏览器辅助下载腿**（`lib/browser-download.js`）：直连被 CDN 以 412 拒绝时，交给 Chrome 导航直链下载。
- **新增错误码 17 `CANNOT_SAVE_OWN_SHARE`**：夸克硬规则「不能转存自己创建的分享」（远端 41017）。
- **md5 口径修正**：实测确认夸克返回的 md5 是**混淆值** → `md5Match=null`、`md5Obfuscated=true`，`verified` 以 size 为准（与 bdp 的百度口径同款）。
- **失败路径 meta.elapsedMs 修正**：此前在 catch 里重建 ctx，导致失败输出的耗时恒为 0。
- **证据**：新增 `docs/evidence/2026-12-03T17-35-09Z_real_account_run.txt`（真实账号链路记录）与
  `..._cdn_download_behavior.txt`（下载直链的 CDN 行为明细）；`docs/quark-api.md` 追加 §15 实测定补。
- **测试**：68 条全绿（新增扫码登录纯逻辑、落盘校验、转存字段形状等用例）。

### 里程碑一收口（2026-12-04 02:0x–03:0x，真实账号 + 他人分享）

- **真实转存跑通**（此前只跑到夸克自有分享被 41017 拦下）：用 netdisk-search 的实时候选里**他人创建的**分享跑通，
  `transfer` exit 0、落库到「来自：分享」、`ls` 能看到落地目录与文件。
- **修正转存落地路径**：夸克把转存内容放在 **save-as 目录「来自：分享」**，不是根目录 —— 早先按「根目录+文件名」
  拼出来的 `savedPath` 是错的。新增 `GET /1/clouddrive/file/info?fid=&_fetch_full_path=1`（`lib/api.js:fileInfo`）
  作为路径的唯一权威来源；`destination` 由 `quark-root` 改为 `quark-saveas`，新增 `landingDir`。
- **提取码新增环境变量入口 `QUARK_PWD`**：命令行参数会进进程列表与 shell 历史；环境变量只在当次进程内存里，用完即弃。
- **下载 403 分流**（`lib/download.js`）：`RequestDeniedByCallback` / `require login` 判为 `errno=3`（会话类型不对，
  不是直链过期），不再误触发浏览器腿；412 仍走浏览器腿。
- **下载口径定稿**：正式路径是「**浏览器下载 + quark verify 校验**」；直连被夸克 CDN 以 412/403 挡下**属夸克侧行为**，
  不是本 CLI 的 bug。四组对照（同一页面上下文）证明决定因素是**会话类型**而非 URL 或客户端：网页版登录会话 → 200/206，
  扫码(UOP CAS)会话 → 403/412（换专用 Chrome / 复制 profile / 换 UA / 换出口 IP 均无效）。
- **旧带码分享已删除并重建**（用户明确授权）：分享计数 1→0、页面提示「取消外链分享成功」；
  新分享对根目录的 `夸克网盘使用指南.pdf`（666,920 B）创建，**1 天有效 + 需要 4 位提取码**，提取码未回显未落盘。
- **新增证据**：`docs/evidence/2026-12-03T18-30-00Z_real_transfer_third_party_share.txt`（转存/落地/下载/CDN 四组对照/分享删建，
  分享 token 写 `<TOKEN>`、提取码写 `<REDACTED>`）。

### 里程碑一收口二（2026-12-04 08:0x，网页版会话就位后的直连下载修复）

- **修好 `quark get` 直连腿**：根因是**下载请求没带会话 cookie** —— 夸克 CDN 的直链带鉴权回调，回调要读请求里的会话。
  实测：带 cookie + Range → **206**；带 cookie 不带 Range → **200**；不带 cookie → **403 `RequestDeniedByCallback: require login`**。
  修复后实测：`quark get` exit 0、`transport=http`、61,798 B、`verified=true`、`verifiedBy=size`、耗时 1.2 s。
- **传输层错误改为可判定**：新增 `describeTransportError(e)`，把 undici 的 `error.cause` 链
  （code / errno / syscall / host / message）打进错误信息 —— 此前只报一句没有信息量的 "fetch failed"。
  另附实测排除项：DNS 正常（10 个 IPv4）、TLS 握手成功（TLSv1.3）、undici 默认不走环境里的 `HTTP_PROXY`。
- **浏览器腿改为复用已在跑的网页登录态实例**（`lib/browser-download.js`）：优先连 CDP 端口（默认 9528，
  可用 `QUARK_CDP_PORT` 覆盖），连上就复用（profile `.secrets/web-profile`）；没有才自起一个 Chrome。
  复用时**只关自己新建的标签页，不关那个实例**。实测：`transport=browser-cdp(reused)`、61,798 B、1.99 s。
- **文档口径同步**：README/CHANGELOG 把下载写成「**直连可用，前提是网页版登录态**」，并说明扫码(UOP)会话会被拒；
  补「如何拿到网页版登录态」的可复现步骤与可复用脚本（`.tmp/cdp-capture.js` / `.tmp/cdp-cookie-names.js`）。
- **新增证据**：`docs/evidence/2026-12-04T00-05-00Z_direct_download_fix.txt`
  （cookie **名字** 19 个、不写值；直链形态与拒绝原文；修复前后对照；环境因素排除表）。
- **新增测试** 2 条（`test/download-cookie.test.js`）：下载请求带 cookie+UA+Range；传输层失败能看到 cause。