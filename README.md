# quark-netdisk-cli — 夸克网盘 CLI

> 夸克网盘的「检索 → 资源候选 → 交接清单 → 转存 → 下载」执行端。
> 命令形态、输出信封、退出码语义与 [baiduwangpan-cli](https://github.com/NkAntony777/baiduwangpan-cli)（下称 **bdp**）同口径，
> 契约来源见 netdisk-search 的 `docs/architecture.md` §12.5。

本 CLI **负责**：分享转存、网盘内检索、目录列举、分块下载与落盘校验、
**免下载内容读取**（cat/head/tail/grep/peek/preview）、**本地文件名级索引与问答**、
**内容整理计划**（organize/dedup）、**MCP 服务端**（stdio + HTTP）。
它**不**做：不代理下载、**不镜像正文**（索引与内容读取都只取必要的字节）、
**不建网盘全文索引**（索引只到文件名级）、不收集账号凭据入库。

---

## 安装

要求 **Node.js ≥ 22.16（22.x）或 ≥ 24**（本仓库在 Node 24.20 上验证）。
⚠️ **Node 23.x 整条线都没有 FTS5** —— `quark index` / `quark ask` 依赖内置 SQLite 的 FTS5，
在 23.x 上会明确报 `[FTS5_UNSUPPORTED]`（其余命令不受影响）。

```powershell
# 从源码跑
node bin/quark.js --help

# 全局安装（可选）
npm install -g .

# Windows 上把 npm 缓存指到 D 盘（别往 C 盘写产物）
npm config set cache D:\npm-cache
```

零运行时依赖（只用 Node 内置模块），因此 `npm install` 不会往 C 盘拉任何东西。

## 登录

夸克的 Web API 用**纯 Cookie** 鉴权（无 Bearer Token）。登录态在浏览器里产生，本 CLI 只消费。

**方式 A · 扫码登录（本 CLI 自带）**

```powershell
$env:QUARK_CONFIG_DIR = "<仓库路径>\.secrets"
node "<仓库路径>\bin\quark.js" login --qr
```

会弹出一个**专用 Chrome 窗口**（独立 profile，落在 D 盘，不影响你正在用的浏览器），
用夸克 APP 扫码即可；登录态由 CDP 读出（含 HttpOnly 的 `__pus`），掩码写入本地配置，窗口自动关闭。
扫码这一步是**你本人**的动作，CLI 不代替、也不绕过任何人机校验。

**方式 B · 网页版登录态（`get` 直连下载需要它）**

夸克的下载 CDN 只认**网页版登录会话**（扫码会话过不了下载回调，见「已知限制」）。拿到它的可复现做法：

```powershell
# 用一个**独立的** Chrome profile（落在 D 盘）打开 pan.quark.cn，扫码登录，然后：
#   启动时加 --remote-debugging-port=9528 --user-data-dir=<该 profile>
# 再用 CDP 的 Network.getAllCookies 读全部 cookie（Chrome 自己解密，HttpOnly 也拿得到），
# 交给 quark login 写入（只写 cookie 名+值到 .secrets/config.json，掩码不回显）。
```

仓库里的 `.tmp/cdp-capture.js`（抓取并写 `web-cookie.txt`）与 `.tmp/cdp-cookie-names.js`（只打印 cookie 名）是可复用脚本；
`.secrets/web-profile` 就是这样一份**已登录**的专用 Chrome（调试端口 9528，CLI 的浏览器腿会复用它）。

**专用 Chrome 的运行口径（重要，2026-12-04 第 3 批核验 P3-5 补充）**：

| 项 | 口径 |
|---|---|
| 是什么 | 一份**独立 profile** 的 Chrome（`--user-data-dir=.secrets\web-profile`），
**落 D 盘**，与**你**平时用的浏览器互不干扰 |
| 端口 | **9528**（可用 `QUARK_CDP_PORT` 改） |
| 里面存着什么 | **网页版登录会话**（`__pus` + `__puus`）—— 下载直链的鉴权回调只认它 |
| 需不需要一直开着 | **需要**。它没在运行时：
① 直链下载会退到"浏览器腿"并尝试**自行拉起**一个（慢，且可能撞上风控）；
② 续会话要用它 —— 重启后用 `quark login --cdp --port 9528` 从它读回会话 |
| CLI 会不会关掉它 | **不会**。复用时**只读**（CDP `Network.getAllCookies`），**不关闭那个实例** |
| 怎么续会话 | 手动用同一个 profile 拉起它（带 `--remote-debugging-port=9528 --user-data-dir=.secrets\web-profile`），
再跑 `quark login --cdp --port 9528` —— profile 还在磁盘上，会话通常仍在 |
| profile 丢了怎么办 | 重新用方式 B 登录一次（profile 是本机状态，不入库） |

> ⚠️ **不要删 `.secrets\web-profile`** —— 它是网页版会话的载体，删了就得重新登录。
> 同理 **`.secrets\config.json` / `.secrets\web-cookie.txt` 是 CLI 登录态，也不要删**。
> 这三项**只在本机、不入库**（已在 `.gitignore` 里）。

**方式 C · 手动复制 Cookie（通用兜底）**

1. 用 Chrome/Edge 打开 <https://pan.quark.cn/> 并登录；
2. F12 → Network → 随便点一个请求 → Request Headers → 复制整条 `Cookie:`；
3. 把它交给 CLI（**两种方式都不会把码写进命令行历史**，但环境变量方式更短）：

```powershell
# 方式 A：环境变量（临时）
$env:QUARK_COOKIE = "<把整条 Cookie 粘到这里>"

# 方式 B：写入本地配置（推荐长期使用）
Get-Content -LiteralPath D:\path\to\cookie.txt | node bin/quark.js login
# 或：$env:QUARK_COOKIE = "..."; node bin/quark.js login
```

配置文件位置：`%QUARK_CONFIG_DIR%\config.json`（默认 `%USERPROFILE%\.quark-cli\config.json`）。
写盘时会收紧 ACL（同机其他用户读不到明文 Cookie）。

**关键 Cookie 字段**：`__pus` / `__puus`（会话）、`__kp`（登录标志）、`__uid` / `__kps`（账号标识）、`__chkey`。
前端退出登录时会清 `__pus,__puus,__kp,__kps,__uid,__ktd`。

**关于扫码 / 验证码**：本 CLI **不做**扫码自动化，也**绝不绕过**任何人机校验。
夸克 Web 端的二维码登录由三个接口组成（`uop.quark.cn/cas/ajax/getTokenForQrcodeLogin` → 扫码页
`su.quark.cn/4_eMHBJ?token=…` → `uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken`），
**人工扫码**后由浏览器拿到 Cookie，再按上面交给 CLI。
若接口返回需要人工介入，CLI 会以 `errno=8`（HUMAN_INTERACTION_REQUIRED）停下并说明原因。

**没登录时**：`doctor` 的 `login.ok=false`，退出码 **3**；其它命令返回 `errno=3` 且退出码 **3**。

## 命令表

| 命令 | 形态 | 说明 |
|---|---|---|
| `transfer` | `quark transfer <url> [--pwd CODE] [--dry-run] [--yes]` | 分享转存；成功输出给出落地名字与**权威落地路径**（`savedName` / `savedPaths` / `landingDir` / `workdir`）。落地目录由夸克决定（实测是「来自：分享」），路径取自 `file/info` 的 `full_path` |
| `search` | `quark search <keyword> [--regex\|--glob] [--fields A,B] [--limit N]` | 按名字找网盘内路径。默认走夸克原生检索；`--regex` 遍历后正则过滤（带上限）；`--glob` 支持 `*`/`?`（原生检索只支持字面量，故客户端精确过滤）；`--fields` 只输出指定字段 |
| `ls` | `quark ls [path]` | 列目录。**单文件路径也返回该文件自身**，结果可直接喂给 `get` |
| `get` | `quark get <path> [-o dir] [--resume] [--force] [--dry-run] [--progress]` | 分块下载（Range）+ **size 校验** + **断点续传**；输出 `size` / `verified` / `md5` / `localMd5` / `md5Match` 与**落盘路径**。`--dry-run` 只报将要下什么、落哪；`--progress` 写 stderr。**前提是「网页版登录态」**（见「已知限制」）；直连被 CDN 拒绝时自动切浏览器腿 |
| `doctor` | `quark doctor` | 体检：配置 / 登录态 / 接口可达性。`ok=false` 时退出码非 0 |
| `verify` | `quark verify <本地文件> [--path <网盘路径>]` | 把本地已下载的文件与网盘权威元数据（size + md5）逐项比对，输出 `verified` / `md5Match` / `md5Obfuscated` / 文件头；`md5` = **网盘声明的 md5**（混淆值）、`localMd5` = **本地明文 MD5** |
| `error` | `quark error <code>` / `quark error --list` | 离线查结构化错误码；`--list` 列出全部（23 条），`--verbose` 才附内部细节 |
| `login` | `quark login [--qr\|--cdp] [--port N]` | 写入登录态。默认从环境变量或标准输入读（**不接受命令行明文 Cookie**）；`--qr` 扫码（**APP 会话，不能下载**）；`--cdp` 从已运行的 Chrome 调试端口抓**网页版会话**（能下载，只读且不关那个实例） |
| `profile` | `quark profile [list|use <name>|unset]` | 列出 / 切换 / 取消 profile（Cookie 掩码）。`use` 只切到**已存在**的 profile，不存在则报错（不静默新建空 profile） |
| `share` | `quark share set <path> [--pwd CODE] [--expire-days N] [--yes] | quark share cancel <shareId>... | quark share list` | 分享管理：建 / 取消 / 列我的分享。**顶层命令 + 三动作，缺省动作 = `list`**（与 bdp 同口径）。建分享走 `--yes` 闸门；提取码由使用者自备（`--pwd` / `QUARK_PWD`），本 CLI 不生成也不回显 |
| `mkdir` | `quark mkdir <网盘内路径> [--yes]` | 新建目录（**幂等**：已存在返回 `exists:true`、退出码 0）。**不自动补建多级父目录** —— 父目录必须已存在 |
| `rm` | `quark rm <路径> [...] [--yes]` | 删除（批量，逐条独立）。**默认只打印计划**，加 `--yes` 才真删；部分失败 → `ok:false` + `reason:partial-failure` + 退出码 9；拒绝删网盘根目录 |
| `put` | `quark put <本地文件\|本地目录> [远端目录] [--yes] [--resume] [--dry-run] [--max-files N]` | 上传本地**文件或目录**（**目录会递归上传**）。夸克上传链只支持单文件，由 CLI 层遍历目录逐个上传，并按本地结构**自动创建远端子目录**；输出里每个文件都带 **size** 与校验字段（`md5`/`localMd5`/`sha1`）—— `md5` 是**上传后按 fid 查 `file/download` 取得的网盘声明值**（`upload/finish` 回显的那个 md5 只是本地明文的回显，不是权威值），拿不到就是 `null`。走夸克表单上传（`formupload/pre` → OSS 直传 → `upload/finish`）；校验以 **size** 为准（md5 是混淆值）；拒绝上传凭证类本地文件（目录里**任一**文件命中即整体拒绝） |
| `recycle` | `quark recycle [list]` | 回收站列表（**只读**）。夸克只有列表端点，**不提供**清空/还原（登记为 `errno=16` 不支持） |
| `offline` | `quark offline add <url>` | **不支持（`errno=16`）**：夸克离线端点要求浏览器端加密体（`window.encryption` 密文 + `X-U-Content-Encoding: wg`）。**两条路线均已实测证伪**：① 真实网页版登录会话的页面上下文里 `window.encryption` 既无静态定义也无运行期注入（document-start 陷阱 0 命中）；② bundle 里只有调用点、**0 个定义点**。替代路径：用夸克官方客户端 / App；或 `get` + `put` |
| `cp` | `quark cp <src> <dstDir> [--yes] [--dry-run] [--resume]` | 复制（**单文件**）。夸克 Web 端**没有复制接口**（bundle 检索 `file/copy`、`copy_file` 均 0 命中）⇒ **组合实现**：`get` 下载到本机临时目录 → `put` 上传到目标目录。⚠️ **经本机磁盘中转**（大文件占用 ≈ 文件大小、耗时 = 下载+上传，中转文件用完即删）；源端与目标端 md5 都是**网盘声明的混淆值**（同口径 ⇒ **可比**，输出 `md5`/`srcMd5`/`md5Match`），**校验仍以 size 为准** |
| `mv` | `quark mv <源路径> <目标目录> [--yes]` | 移动。顶层 `src`/`dst`/`op`/`renamed`/`raw`（与 bdp 同构） |
| `rename` | `quark rename <网盘内路径> <新名字> [--yes]` | 改名（只改名字，不跨目录；跨目录用 `mv`）。**默认只预览**，加 `--yes` 才真改（与 bdp 同口径） |
| `quota` | `quark quota` | 账号容量（总 / 已用 / 剩余 / 占比 / 会员等级）。数据来自 member 接口的 `total_capacity`/`use_capacity`（权威字节数）。夸克**不返回昵称**，故 `username` 恒为空串 |
| `du` | `quark du [path] [--depth N] [--top N]` | 目录占用统计（递归，找空间大户）。统计的是**各文件 size 之和**，不是磁盘占用；触顶时 `truncated=true` |
| `whoami` | `quark whoami` | 当前登录态、profile 与账号信息（会员等级 / 容量）。凭证明文永不出现 |
| `config` | `quark config | quark config --set <key> <value>` | 查看配置 / 改可写项（`userAgent` / `apiBase` / `activeProfile`）。**凭据类键拒绝 `--set`**，必须走 `quark login` |
| `help` | `quark help [command]` | 总览 / 单命令详情页（NOTE → USAGE → OPTIONS → EXAMPLES）。`quark <cmd> --help` 等价于 `quark help <cmd>` |
| `cat` | `quark cat <网盘内路径> [--max-bytes N]` | 读文件正文。走 Range **只取头部字节**（默认上限 1 MiB），**不下载整个文件**。自动判定 UTF-8 / GBK / GB18030 并报告实际编码。**二进制文件报错**而不是返回乱码 |
| `head` | `quark head <网盘内路径> [-n N]` | 看开头若干行（默认 20）。只取头部字节 |
| `tail` | `quark tail <网盘内路径> [-n N]` | 看末尾若干行（默认 20）。走**后缀 Range**（`bytes=-N`），**不下载整个文件** |
| `grep` | `quark grep <模式> <网盘内路径> [--regex] [--ignore-case]` | 在正文里按行检索（给出行号）。`--regex` **必须过 ReDoS 护栏**（静态检测 + worker 2 秒硬超时），危险正则报 `errno=2` 且 `reason` 可判定 |
| `peek` | `quark peek <网盘内路径>` | 元信息（大小 / 类型 / 编码 / 网盘 md5）+ 前 10 行预览 |
| `preview` | `quark preview <网盘内路径>` | 多类型预览：**PDF** → 页数/页面尺寸/页面图数量（服务端渲染）；**压缩包** → **成员列表**（不下载整个包）；**文本** → 正文片段。⚠️ **Office 正文不支持**（`errno=16`）：夸克只给 WPS 在线预览（HTML 预览器），拿不到正文 |
| `index` | `quark index build [path] \| quark index status \| quark index prune [path]` | 本地索引（**文件名级**：只存路径/名字/大小/时间/扩展名，**不下载正文** ⇒ 零正文流量）。中文按**二元分词**（索引侧补单字）。索引落**配置目录**的 `index/`，按 profile 隔离，**不进仓库**。新鲜度 7 天，`index status` / `ask` / `doctor` **三处同源** |
| `ask` | `quark ask <关键词> [--limit N] [--path <前缀>]` | 检索本地索引。⚠️ 本 CLI 的索引是**文件名级** ⇒ 只能按名字/路径检索，**不能**搜正文。状态五档：**`missing`/`empty` 是「没得查」**（报错），**`stale` 结果照给**但带 note 说明来源已降级 |
| `organize` | `quark organize [path] [--by type\|year\|source] [--layout L] [--target DIR] [--apply --yes]` | 按类型/年份/来源归类。**默认只出计划**，执行需 `--apply` **且** `--yes`（确认闸在任何网络请求之前）。同名目标自动加序号 |
| `dedup` | `quark dedup [path] [--depth N] [--top N] [--keep K]` | 找重复文件。**只检测，不下载不删除**。两阶段：按 size 粗筛（零额外请求）→ 在 size 相同的组内按网盘声明 md5 细分。⚠️ 网盘 md5 是**混淆值**（≠ 明文 MD5）但**内容派生且跨路径稳定** ⇒ 可作分组键，**不可**用于校验下载字节 |
| `serve` | `quark serve [--http] [--port N] [--host H] [--token-file F]` | MCP 服务器（**stdio 与 HTTP 同时提供**）。HTTP：`POST /mcp` + `GET /health`；**只认 `Authorization: Bearer`**（不支持 `?token=`）；令牌文件 **0600**（Windows 补 icacls），**令牌本体绝不回显**；默认只绑 `127.0.0.1`；跨源需 `QUARK_MCP_ALLOWED_ORIGINS` 白名单。工具清单**只含夸克真实支持的能力** —— **不含** `offline`（夸克侧浏览器端加密无法复现） |

全局选项：`--json`（输出 JSON 信封）、`--no-meta`、`--profile NAME`、`--verbose`、`--quiet`、`--json-file`、`--help`、`--version`。

> 命令目录（`lib/commands.js`）是**唯一事实来源**：分发、`--help`、`help <cmd>` 读同一份，
> 不会再出现"帮助里写了、代码里没有"的选项。

当前共 **34** 条命令。按**命令名**与 bdp 对照（现算，`node scripts/count-commands.cjs`）：

| 类别 | 数 | 说明 |
|---|---|---|
| 与 bdp **同名且能力对齐** | **32** | 含 `index`/`ask`/`preview` 等第 3 批新增项；`cp` 也计入（夸克无原生复制接口，但本 CLI 用 get+put **组合实现**了它） |
| 同名但夸克侧**明确不支持** | **1** | `offline`（`errno=16`，见下） |
| **本 CLI 独有** | **1** | `verify`（把本地已下载文件与网盘元数据逐项比对） |

> 32 + 1 + 1 = 34 ✅（自检脚本会验这个等式）
>
> ⚠️ `index`/`ask` 与 bdp **同名但能力面不同**：bdp 的索引是**正文级**（逐文件下载抽文本），
> 本 CLI 是**文件名级**（**不下载正文**）—— 用户在本批明确拍板"索引做文件名级"。
> 逐条对照见 [`docs/gap-vs-bdp.md`](docs/gap-vs-bdp.md)。

## 输出信封

成功：

```json
{
  "ok": true,
  "path": "/movie.bin",
  "fid": "f1",
  "name": "movie.bin",
  "size": 12345,
  "verified": true,
  "verifiedBy": "size",
  "md5": "…",
  "localMd5": "…",
  "md5Match": null,
  "localPath": "D:\\downloads\\movie.bin",
  "meta": { "command": "get", "version": "0.1.0", "profile": "default", "elapsedMs": 812 }
}
```

失败（**必须**带 `error`，建议带 `errno` 与结构化 `errorCode`）：

```json
{
  "ok": false,
  "error": "该分享需要提取码，但没有提供。提取码必须是 4 位字母或数字（[A-Za-z0-9]{4}）；请加 --pwd <4位字母数字>。无提取码分享本 CLI 不支持（不会静默走错路径）。",
  "errno": 7,
  "errorCode": {
    "errno": 7,
    "name": "EXTRACTION_CODE_ERROR",
    "description": "提取码缺失或格式不合法。",
    "severity": "user-error",
    "retryable": false,
    "action": "用 --pwd <4位字母数字> 提供提取码；无提取码的分享本 CLI 不支持，请换分享或直接下载。"
  },
  "meta": { "command": "transfer", "version": "0.1.0", "profile": "default", "elapsedMs": 3 }
}
```

## 写操作护栏（`lib/guard.js`）

| 护栏 | 触发条件 | 拒绝时 |
|---|---|---|
| 拒绝**上传**凭证类本地文件 | 文件名是 `config.json`/`.env`/`.npmrc`/`id_rsa`/`.pem`… 或落在配置目录/浏览器会话目录内 | `errno=2` |
| 拒绝**写入**凭证类本地路径 | 同上（下载覆盖凭证文件） | `errno=2` |
| 拒绝**删除网盘根目录** | 目标是 `/` | `errno=2` |
| 用户正则**长度上限** | > 1000 字符 | `errno=2` |
| 用户正则**灾难性回溯** | 嵌套量词（`(.+)+`）或同层重叠交替（`(a|a)*b`） | `errno=2` |
| 用户正则**执行超时** | worker 线程跑、主线程硬超时（默认 2000 ms） | `errno=2` |

另外：**未知选项会报错**（不再静默丢弃 —— 静默丢弃是假绿灯：用户以为开关生效了，
实际按默认行为跑）；**远端可控字段**（文件名等）会去掉终端控制字符；
**配置布局类本地路径**在信封里脱敏（但 `localPath` 保留 —— 那是 Agent 要用的产物路径）。

## 退出码

| 码 | 含义 | 可重试 |
|---|---|---|
| 0 | 成功 | — |
| 1 | 一般失败 | 视 `errorCode.retryable` |
| 2 | 用法错误（缺参数/未知选项/缺 `--yes`） | 否 |
| 3 | 未登录 / 登录态失效 | 否（要人工） |
| 5 | size 校验失败 | 否（重下或查链路） |
| 6 | 路径或分享不存在 | 否 |
| 7 | 提取码缺失或非法 | 否（换码） |
| 8 | 需要人工介入（扫码/验证码） | 否 |
| 9 | 批量部分失败 | 部分 |
| 10 | 网络错误 | 是 |
| 11 | 被限流 | 是 |
| 12 | 下载直链过期 | 是 |
| 13 | 分享失效 / stoken 过期 | 否 |
| 15 | 下载中断 | 是（用 `--resume`） |
| 16 | 不支持的能力 | 否 |
| 17 | 夸克禁止转存自己创建的分享（远端 41017） | 否（换别的账号创建的分享） |

> 与 bdp 的差异：bdp 只有 0/1 两种退出码；本 CLI 给出可判定的细分码，语义仍是「0 = 成功，非 0 = 失败」。

## 错误码表

结构化错误码共 **23** 条（用 `quark error <code> --json` 查；表即 `lib/error-codes.js` 的 `ERRORS`，条数由 `REGISTERED_COUNT` 维护）：

- CLI 自身 errno：`1` GENERIC_FAILURE、`2` USAGE_ERROR、`3` NOT_LOGGED_IN、`4` REMOTE_REJECTED、`5` VERIFY_FAILED、
  `6` NOT_FOUND、`7` EXTRACTION_CODE_ERROR、`8` HUMAN_INTERACTION_REQUIRED、`9` PARTIAL_FAILURE、
  `10` NETWORK_ERROR、`11` RATE_LIMITED、`12` DOWNLOAD_URL_EXPIRED、`13` SHARE_EXPIRED、
  `14` API_ENVELOPE_ERROR、`15` DOWNLOAD_INTERRUPTED、`16` UNSUPPORTED、`17` CANNOT_SAVE_OWN_SHARE；
- 夸克远端业务码：`31001` 需登录（**实测**）、`31004` 需登录（**bundle 静态事实**，未单独观测）、
  `41006` 分享不存在（实测）、`41008` 需要访问码（bundle 静态事实）、`41016` stoken 过期（bundle 静态事实）、
  `14001` 参数不合法（**实测**，见 `docs/evidence/2026-12-03T17-50-09Z_stoken_placement.txt`）。

每条都有 `name` / `description` / `severity` / `retryable` / `action`，Agent 可据此判断「退避重试」还是「要人介入」。
`--verbose` 会额外给出 `internalDetail`（实测记录与排查线索）。

## 提取码口径（硬要求）

1. **只在运行时内存里过一手**：命令行 → 内存 → HTTP 请求体；**不进缓存、不进日志、不进任何落盘文件**。
2. **不回显**：成功与失败的输出里都不出现码（`--pwd` 的值在参数解析那一刻就被登记进脱敏闸，见 `lib/sanitize.js`）。
   提取码也可走**环境变量 `QUARK_PWD`**：命令行参数会进进程列表与 shell 历史，环境变量只在当次进程内存里，用完即弃。
3. **无码分享明确报错**：`errno=7`，不会静默走一条错路径。
4. **自加限制**：提取码必须是 **4 位字母或数字**（`[A-Za-z0-9]{4}`）——限制字符集是为了避免空白/控制字符进入请求体；
   4 位是对齐夸克分享码的实际形态。限制值写进了错误信息。
5. 链接里带的 `?pwd=` 参数会被归一化剥离，输出里的链接永远是干净的 `https://pan.quark.cn/s/<token>`。

## 已知限制

- **md5 口径（全仓统一，2026-12-04 复核整改）**：
  - `md5` = **网盘声明的 md5**（夸克 `/1/clouddrive/file/download` 给的那个值），**所有命令一致**；
    `localMd5` = **本地文件内容的明文 MD5**。同一个字段名不再有两种含义。
  - 夸克给的是**混淆值**，**不是**文件内容的明文 MD5（实测：网盘声明 `933298a4…`、文件明文 `c42e3e93…`，
    而字节数与文件头/尾部都证明内容完好）⇒ `md5Match` 恒为 **null**（表示「未知」，不是 false）、
    `md5Obfuscated=true`，`verified=true` 来自 **size 校验**。两个 md5 都会如实输出，供人工判断。
  - ⚠️ **`upload/finish` 回显的 md5 是本地明文的回显，不是权威值**（实测两者逐字相同）——
    网盘权威 md5 **只在 `file/download` 的条目里** ⇒ put/cp 上传后要按 fid 再查一次。
  - **远端 ↔ 远端可比**（混淆是确定性的：同内容 ⇒ 同网盘 md5）⇒ cp 的 `md5Match` 是两端混淆值的真实比对结果；
    不可比的只有「本地明文 md5 vs 网盘混淆 md5」这一对。
- **路径定位靠逐段下钻**：前端 Web 端也没有「路径 → fid」的通用接口（`file/info/path_list` 在 4.6.9 bundle 里只有封装、没有调用点，
  请求体字段未确认），所以本 CLI 用 `file/sort` 逐层匹配 `file_name`。深目录会多次往返。
- **默认数据目录在用户主目录（Windows 上是 C 盘）**：本项目要求「一切落 D 盘」，跑之前请显式指定
  `$env:QUARK_CONFIG_DIR` / `$env:QUARK_HOME` 指向 D 盘；`doctor` 的 `config.file` 会显示实际生效路径。
- **doctor 的登录态是三态**：`logged-in` / `not-logged-in` / `unknown`。网络故障时给 `unknown`（"无法判定"），
  不会把"网断了"误报成"未登录"。
- **转存落点是网盘根目录**：夸克没有 bdp 的「引擎当前工作目录」概念，`destination` 固定为 `quark-root`，
  `savedPath` 形如 `/目录名`。
- `search --regex` 会遍历目录树（默认上限 2000 项 / 8 层），**不是**批量抓取正文。
- 只支持**单文件**下载；目录请逐个文件下载（本 CLI 不做 zip 打包）。
- 风控参数（`baxia` 的 `uab/umid/et`）未验证是否必须；正常登录态下目前不需要。
- 未实现扫码自动化与验证码处理（刻意为之）。
- 夸克接口**随时可能变**：接口形态结论都带证据（见下），但结构变更时 CLI 会以 `errno=14` 明确报错而不是静默出错。
- **下载的前提是「网页版登录态」**。夸克 CDN 的签名直链带**鉴权回调**，回调要读请求里的会话：
  - `dl-pc-*.pds.quark.cn`（OSS 预签名 + 回调）：**带会话 cookie → 206/200**；不带 → `403 RequestDeniedByCallback: require login`。
  - `dl-pc-*.drive.quark.cn`（Tengine `auth_key` 型）：同一份 URL **浏览器文档导航 200**、fetch → `412 Precondition`。
  - 四组对照证明**决定因素是会话类型而不是 URL 或客户端**：网页版登录会话 → 200/206，
    **扫码（UOP CAS）会话 → 403/412**（换专用 Chrome、复制 profile、换 UA、换出口 IP 都一样）。
  - ⇒ **写入哪种会话，决定 `get` 能不能直连**：用**网页版登录态**（浏览器登录 pan.quark.cn 后的 Cookie）执行
    `quark login`，纯 HTTP 直连分块下载即可走通（实测 61,798 B / 1.2 s / `verified=true`）。
  - 直连仍被拒时，**浏览器腿**接管：优先**复用已带网页登录态的专用 Chrome**（`.secrets/web-profile`，
    调试端口 9528，可用 `QUARK_CDP_PORT` 改；复用时**不关那个实例**），没有才自起一个。
  - 实测记录：`docs/evidence/2026-12-04T00-05-00Z_direct_download_fix.txt`。
- **不能转存自己创建的分享**：夸克硬规则（远端 `41017`，前端直接隐藏转存按钮）。
  真实转存需要**别的账号**创建的分享；自有分享会如实报 `errno=17`。
- **建分享是异步任务**：`POST /share` 返回的是 `{task_id, task_sync, task_resp}` 任务信封，
  **分享链接不在响应里** —— 本 CLI 拿 `share_id` 去 `share/mypage/detail` 回查（实测 `resolved:true`）。
  取不到链接时不会假装成功：`link` 为空串并如实说明。
- **服务端会覆盖分享标题**：实测传 `title` 无效（服务端用自己的文件名），故本 CLI
  **不提供"自定义分享标题"选项**（给了也不生效）。
- **分享提取码由使用者自备**：前端是本地生成 4 位码再放进请求体；本 CLI 改为
  「自备（`--pwd` / `QUARK_PWD`）、不生成、不回显」，带码分享时 `url_type=2`。
- **分享管理的接口只在网页版会话下验证过**（本轮实测用的是网页版登录会话）。
- **写操作（mkdir/rm/mv/rename）全部要 `--yes`**，且**确认闸在任何网络请求之前** ——
  缺它时一个请求都不发（实测口径：`server.requests.length === 0`）。
  理由：删文件、移文件不可逆，确认必须发生在副作用**之前**，而不是"先删了再问"。
- **建目录有两个容易踩的坑**（均为实测）：
  ① `dir_init_lock=true` 建出来的是**上传链的锁定占位目录**，不出现在列表里（`file/search` 能搜到）——
  本 CLI 固定用 `false`；
  ② 新建/移动后**列表有索引延迟**（约 4~6 秒），本 CLI 的 `mkdir` 会等目录可见再返回，
  `mv` 则如实返回并说明。
- **夸克没有"复制"接口**：bundle（约 7 MB 原文）检索 `file/copy` / `copy_file` **0 命中** ⇒
  本 CLI **不提供 `cp`**；现实替代路径是 `get` + `put`（下载再上传，`put` 待实测）。
- **改名接口的响应是空对象**：成功与否要再查一次列表确认，不能只看响应体。
- **夸克的 member 接口不返回昵称**：`quota` 的 `username` 恒为空字符串（本 CLI 不编造）。
- **下载能力取决于会话类型（夸克侧机制，不是本 CLI 的缺陷）**：

  | 会话类型 | cookie 标记 | 能不能下载 |
  |---|---|---|
  | 网页版登录 | `__pus` + **`__puus`** | **能**（直链 206/200） |
  | APP 扫码（UOP CAS） | 只有 `__pus`（**没有** `__puus`） | **不能**（CDN 回调 403） |

  `quark doctor` 会直接报 `login.sessionType` 与 `login.canDownload`；
  `quark login --qr` 也会提示「扫码会话不能下载」。
  要下载用 `quark login --cdp --port <端口>`：从**已登录网页版**的 Chrome 调试端口抓会话
  （**只读**，且**不关闭**那个实例）。
- **`du` 不是磁盘占用**：是各文件 `size` 之和（夸克的 size 是文件字节数，目录 size 为 0）。
- **本地索引是「文件名级」的**：只索引路径 / 名字 / 大小 / 时间 / 扩展名，**不下载正文**。
  ⇒ `quark ask` 只能回答"哪些文件的名字像这个"，**不能**回答"文件里写了什么"。
  要搜正文内容，用 `quark grep`（单个文件）或 `quark get` 下载后本地处理。
- **索引新鲜度 7 天，且判定只有一处**：`index status` / `ask` / `doctor` 都走 `lib/index-store.js` 的
  `indexHealth()`。**残缺构建不刷新新鲜度**，全失败构建**什么都不写** ——
  否则"749 小时没更新的老索引"会被一次失败构建刷成"0 小时"。
- **`index build <路径>` 是 scoped 构建**：只扫该子目录 ⇒ **整库新鲜度不会被刷新**
  （`index status` 报 `state=partial` + `scoped=true`，退出码非 0）。
  要整库新鲜请**不带路径**跑 `index build`（= 全量）。
- **`preview` 不承诺抽 PDF 文字层**：夸克的服务端预览给的是**页面渲染信息**（页数、页面图）；
  该 PDF 的 `avg_text_length=0`（扫描件、无文本层）⇒ 需要文字请 `quark get` 后本地 OCR。
- **`preview` 读不了 Office 正文**：夸克只给 WPS 在线预览（HTML 预览器 + 一次性 token），
  拿不到正文 ⇒ 登记为 `errno=16`（替代：`quark get` 下载后本地处理）。
- **移动/建目录后列表有 4~6 秒索引延迟**：立刻 `ls` 看不到**不是**操作失败。
- **`quark serve --http` 默认只绑 `127.0.0.1`**；对外暴露必须显式 `--host` 并自行加反向代理与 TLS。
  MCP 工具清单**不含** `offline` —— 夸克侧要求浏览器端加密体，CLI 无法复现（errno=16），
  给 Agent 假能力比不给更糟。`cp` 已用 get+put 组合实现，但它是**两条真实链路的拼接**
  （会占用本机磁盘与带宽），不是一条原生接口 ⇒ 仍**不进 MCP 工具清单**；
  Agent 需要复制时用 `quark_get` + `quark_put` 两个既有工具组合即可。
- **`cp` 经本机磁盘中转**：夸克没有复制接口 ⇒ cp = 下载 + 上传。
  大文件会占用 ≈ 文件大小的本地磁盘，耗时 = 下载 + 上传；中转文件用完即删（失败也删）。
- **`cp` 只支持单文件**：源是目录时**明确报错**（不做部分复制的假成功）；
  目录请用 `put` 的目录递归上传。
- **`put` 目录递归时新建远端子目录有索引延迟**（实测约 4 秒才出现在 `file/sort`）：
  这**不是**操作失败 —— 实现攥着 fid 往下传，不回头按路径查。

## 与 bdp 的差异（口径对齐的具体位置）

> 表里每一行都给出**原因**，不只是"不一样"。bdp 侧的事实来自
> **同级仓** `baiduwangpan-cli` 的只读考察（`bin/bdp.js` / `lib/*.js`），
> 逐条对照见 [`docs/gap-vs-bdp.md`](docs/gap-vs-bdp.md)。

| 项 | bdp | quark-cli | 为什么不同 |
|---|---|---|---|
| 信封 | 命令字段 + `meta` | 同 | 契约对齐（netdisk-search `docs/architecture.md` §12.5） |
| 失败信封 | `error` + `errno?` + `errorCode` | 同 | 同上 |
| **退出码** | **只有 0 / 1**（失败一律 1） | 0 + **细分语义码**（1–17，见上表） | bdp 把"该不该重试/要不要人介入"放在 JSON 字段里（`severity`/`retryable`/`action`），退出码只做成功/失败二值。本 CLI **两者都给**：退出码可判定 + 字段可判定。⚠️ **注意**：bdp 的 `errno` 命名空间是**百度接口原样返回值**（`-6`/`2131`/`31045`…），与 quark 的 1–17 **不可直接映射** —— 两边只能按 `severity`/`retryable` 对齐，不能按数值对齐 |
| **网页版会话要求** | 下载走**引擎 + dlink 直链**，用 BDUSS/STOKEN 派生的 `bdstoken`，**不依赖浏览器页面会话** | 下载直链带**鉴权回调**，回调只认**网页版登录会话**（含 HttpOnly 的 `__puus`） | 夸克侧的机制：APP 扫码会话（只有 `__pus`、没有 `__puus`）能过 API、过不了下载回调（403/412）。⚠️ **判据是 `__puus` 不是 `__pus`**（两种会话都有 `__pus`）—— 以 `doctor --json` 的 `login.sessionType`（web/app/unknown）与 `login.canDownload`（true/false/null，unknown 不猜）为准，**只有 web + canDownload=true 才放行下载路径** |
| **整份转存** | 引擎**只支持整份**（链接里的子目录/文件选择参数会被显式拒绝） | `transfer` 也是**整份**（`pdir_save_all`） | 对齐；两边都不支持"只转存分享里的某一个文件" |
| **md5 混淆值** | 百度返回混淆 md5，但 bdp **实现了反混淆算法**（`lib/md5.js` 的 `decryptMD5`），dedup 路径会先解密 | 夸克返回混淆 md5，**反混淆算法未公开/未实现** ⇒ `md5Match=null`、`md5Obfuscated=true`，`verified` 靠 **size** | 两家是**不同的混淆方案**。但夸克侧混淆值**内容派生且跨路径稳定**（同内容 ⇒ 同 md5）⇒ 可直接作 dedup 的**分组键**（不需要反混淆），只是**不可**用于校验下载字节；⚠️ 夸克侧 `md5` 字段**全仓统一为「网盘声明值」**，本地明文另放 `localMd5` |
| `ls` 单文件 | 只列目录（返回空） | **单文件也返回该文件**（契约要求） | 契约要求（ls 的结果要能直接喂给 get） |
| 落点 | 引擎当前工作目录 | 网盘根目录（`quark-root`） | 夸克侧 transfer 落 **save-as 目录「来自：分享」**，路径取自 `file/info` 的 `full_path` |
| 凭据 | BDUSS/STOKEN | Cookie（`__pus`/`__puus`/…） | 网盘厂商差异 |
| **`cp` 复制** | `bdp cp <src> <dst>` 是**一条原生接口** | **组合实现**：`get` 下载 + `put` 上传，**经本机磁盘中转** | 夸克 Web 端**没有复制接口**（`file/copy`、`copy_file` 检索 0 命中）⇒ 不假造端点。代价：大文件占本机磁盘、耗时 = 下载+上传；源端与目标端 md5 都是混淆值、跨端不可比 ⇒ 校验以 size 为准；只支持单文件 |
| **`offline` 离线下载** | bdp **有真能力**（`offline add`/`list`，共 8 条离线任务状态错误码） | **不支持（errno=16）** | 夸克要求**浏览器端加密体**（`window.encryption` 密文 + `X-U-Content-Encoding: wg`）。**两条路线均已实测证伪**：① 真实网页版登录会话的页面上下文里既无静态定义也无运行期注入；② bundle 里只有调用点、**0 个定义点**。服务端侧明文体与带 wg 头一律 **401 / 31007 / `decrypt_fail`**。⇒ **不做假实现**，替代路径：夸克官方客户端 / App，或 `get` + `put` |
| **MCP 工具清单** | **23 个工具**，含 `bdp_copy`、不含 `bdp_offline` | **31 个工具**，**不含** `offline`；**`cp` 也不在清单里** | 清单只放**能给出真实语义**的能力。`offline` 是真没有；`cp` 虽有组合实现，但它是**两条链路的拼接**（占本机磁盘与带宽），不是一条原生接口 ⇒ 仍不进清单，Agent 用 `quark_get` + `quark_put` 组合即可 |
| **目录递归上传** | bdp `put` 无 `--recursive` 开关（远端子目录由**引擎**创建） | `put` **目录会递归上传**（CLI 层遍历 + 自动建远端子目录） | 夸克上传链只支持单文件 ⇒ 递归必须由 CLI 层做 |
| 提取码输入 | `--pwd` 或链接内 `?pwd=`（**不支持**环境变量/stdin） | `--pwd`、链接内 `?pwd=`、**`QUARK_PWD` 环境变量** | 环境变量只在当次进程内存里，用完即弃 —— 命令行参数会进进程列表与 shell 历史 |

## 开发与测试

```powershell
npm test          # node --test test/*.test.js，全离线（HTTP 层用本地假服务器）
npm run test:evidence
```

测试**不依赖真实账号**：HTTP 层用 `test/helpers/fake-server.js` 起本地假服务器，把请求形态（方法/路径/query/请求体/请求头）
钉成断言。提取码测试用**合成夹具**，并断言产物与输出里没有码。

## 证据

夸克 Web API 的端点、请求头、登录态形态**不是凭印象写的**，全部来自真实前端 bundle 与匿名探测：

- 规格文档：[`docs/quark-api.md`](docs/quark-api.md)
- 抓取记录：[`docs/evidence/`](docs/evidence/)（带时间戳，含 sha256 与原始响应）
- 复现脚本：`scripts/evidence/`

## 许可证

MIT，见 [LICENSE](LICENSE)。
