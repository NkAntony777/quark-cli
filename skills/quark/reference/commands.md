# quark 命令参考（完整）

> 本文件与 `quark help <command> --json` 的输出同源（命令目录是唯一事实来源）。
> 不确定参数时优先跑 `quark help <命令> --json` —— 那是结构化的，不会过时。

## 全局选项

| 选项 | 说明 |
|:-----|:-----|
| `--json` | 输出 JSON 信封（Agent 首选） |
| `--json-file <路径>` | JSON 写文件（UTF-8，绕过控制台编码） |
| `--no-meta` | 不带 meta 字段 |
| `--profile <名>` | 切换 profile（**必须已存在**，拼错报错，不静默建号） |
| `--verbose` | 错误详情附内部排查细节 |
| `--quiet` | 少打印几行 |
| `--help` / `--version` | 帮助 / 版本号 |

全局选项可以放在**命令之前或之后**，布尔开关与带值选项可任意交错。

## 网盘操作

### `quark ls [path]`

列目录。**单文件路径也返回该文件自身**（结果可直接喂给 `quark get`）。

### `quark search <keyword> [--regex|--glob] [--fields A,B] [--limit N]`

按名字找网盘内路径。

- 默认走夸克原生检索（字面量）。
- `--regex` 遍历目录树后正则过滤（**过 ReDoS 护栏**；默认上限 2000 项 / 8 层）。
- `--glob` 支持 `*` / `?`（原生检索只支持字面量，故客户端精确过滤）。
- `--fields` 只输出指定字段（name,path,fid,type,size）。

### `quark get <path> [-o dir] [--resume] [--force] [--dry-run] [--progress]`

分块下载（Range）+ **size 校验** + **断点续传**。输出 `size` / `verified` / `md5` / `localMd5` / `md5Match` 与落盘路径。

⚠️ **md5 口径（全仓统一）**：`md5` = **网盘声明的 md5**（混淆值）；`localMd5` = **本地落盘文件的明文 MD5**。
两者不是一回事，`md5Match` 恒为 `null`（混淆值不可与明文比对），`verified` 以 **size** 为准。

⚠️ **前提是「网页版登录态」** —— 夸克下载 CDN 的鉴权回调只认网页版会话；
扫码（APP）会话能过 API、过不了下载回调。

### `quark put <本地文件|本地目录> [远端目录] [--yes] [--resume] [--dry-run] [--max-files N]`

上传本地**文件或目录**。**目录会递归上传**：夸克的上传链只支持单文件，由 CLI 层遍历目录
逐个上传，并按本地结构**自动创建远端子目录**；输出里每个文件都带 **size** 与校验字段
（`md5`/`localMd5`/`sha1`）。`md5` 是**上传后按 fid 查 file/download 取得的网盘声明值**
（`upload/finish` 回显的那个 md5 只是本地明文的回显，不是权威值）；拿不到就是 `null`。
校验以 **size** 为准（混淆值不可与明文比对）。
拒绝上传凭证类本地文件 —— 目录里**任一**文件命中即**整体拒绝**。

### `quark cp <src> <dstDir> [--yes] [--dry-run] [--resume]`

复制**单个文件**。夸克 Web 端**没有复制接口**（bundle 检索 `file/copy`/`copy_file` 均 0 命中）
⇒ **组合实现**：`quark get` 下载到本机临时目录 → `quark put` 上传到目标目录。
⚠️ **经本机磁盘中转**（大文件占用 ≈ 文件大小、耗时 = 下载+上传，中转文件用完即删）；
源端与目标端的 md5 都是**网盘声明的混淆值**（同口径 ⇒ **可比**：混淆是确定性的，同内容 ⇒ 同 md5），
故输出给出 `md5`（目标端）、`srcMd5`（源端）与 `md5Match`；**校验仍以 size 为准**。
目录源会**明确报错**（不做部分复制的假成功）。

### `quark mkdir <网盘内路径> [--yes]`

新建目录（**幂等**：已存在返回 `exists:true`、退出码 0）。**不自动补建多级父目录**。

### `quark rm <路径> [...] [--yes]`

删除（批量，逐条独立）。**默认只打印计划**，加 `--yes` 才真删；
部分失败 → `ok:false` + `reason:partial-failure` + 退出码 9；拒绝删网盘根目录。

### `quark mv <源路径> <目标目录> [--yes]` / `quark rename <网盘内路径> <新名字> [--yes]`

移动 / 改名（只改名字，不跨目录）。**改名默认只预览**，加 `--yes` 才真改。

⚠️ 夸克**移动/新建后列表有 4~6 秒索引延迟** —— 立刻列不到**不是**操作失败。

### `quark quota` / `quark du [path] [--depth N] [--top N]`

账号容量 / 目录占用。夸克**不返回昵称**，故 `username` 恒为空串。
`du` 统计的是**各文件 size 之和**，不是磁盘占用。

### `quark share set|cancel|list` / `quark recycle [list]` / `quark whoami` / `quark config`

分享管理 / 回收站（只读）/ 登录态 / 配置。建分享走 `--yes` 闸门；
提取码由使用者自备（`--pwd` / `QUARK_PWD`），本 CLI **不生成也不回显**。

### `quark transfer <url> [--pwd CODE] [--dry-run] [--yes]`

分享转存。落地目录由夸克决定（实测是「来自：分享」），路径取自 `file/info` 的 `full_path`。

### `quark doctor` / `quark error <code>` / `quark help [command]`

体检（配置 / 登录态 / 接口可达性 / **索引新鲜度**）/ 查结构化错误码 / 单命令详情页。

## 内容读取

### `quark cat <网盘内路径> [--max-bytes N]`

读正文。走 Range **只取头部字节**，不下载整个文件（默认上限 1 MiB）。
自动判定 UTF-8 / GBK / GB18030 并报告实际编码。**二进制文件报错**而不是返回乱码。

### `quark head <path> [-n N]` / `quark tail <path> [-n N]`

前/后 N 行（默认 20）。`tail` 走**后缀 Range**（`bytes=-N`），同样不下载整个文件。

### `quark grep <模式> <网盘内路径> [--regex] [--ignore-case]`

在正文里按行检索（返回行号 + 该行内容）。
默认字面量；`--regex` 过 ReDoS 护栏（静态检测 + worker 2 秒硬超时）。

### `quark peek <网盘内路径>`

元信息（大小 / 类型 / 编码 / 网盘 md5）+ 前 10 行预览。

⚠️ 网盘 md5 是**混淆值**（≠ 明文 MD5），只可用于"同内容分组"，不可用于校验字节。

### `quark preview <网盘内路径>`

多类型预览，按类型分流到**实测可用**的端点：

| 类型 | 端点 | 输出 |
|:-----|:-----|:-----|
| PDF | `/1/clouddrive/pdf/preview` | 页数、页面尺寸、页面图**数量**（签名直链不回显）、是否有文本层 |
| 压缩包 | `/1/clouddrive/archive/preview_tree` | **成员列表**（未下载整个包）、总文件数/总大小 |
| 文本 | `/1/clouddrive/rich_text/preview` | 正文片段（前若干行）+ 编码 |
| Office（docx/xlsx/pptx） | — | **不支持（errno=16）**：夸克只给 WPS 在线预览（HTML 预览器），拿不到正文 |
| 其它二进制 | — | 类型 + 大小（需要内容请 `quark get`） |

## 索引与问答

### `quark index build [path] [--depth N] [--max-files N] [--concurrency N]`

建本地索引。**只索引文件名与元数据，不下载正文** ⇒ 零正文流量、快（实测 1908 个文件约 3.5 秒）。

三种状态必须分开：
- `complete` —— 全部扫到，刷新新鲜度。
- `partial` —— 部分目录失败/分页截断/深度封顶 ⇒ 索引**不完整**，**不刷新新鲜度**。
- `failed` —— 所有目录都失败 ⇒ **本次什么都没索引**，**不刷新新鲜度**，`ok:false` + 非 0 退出码。

### `quark index status`

看索引状态：`state`（complete/partial/stale/empty/missing）、`files`、`ageHours`、`dbBytes`、`indexPath`。

### `quark index prune [path]`

清掉索引里"网盘上已不存在"的条目。扫描不完整时**不删任何条目**并说明原因
（无法区分"已删除"与"没扫到"）。

### `quark ask <关键词> [--limit N] [--path <前缀>]`

检索本地索引（按文件名与路径）。中文二元分词，"风水"能命中"倪海厦讲的风水古籍.pdf"。

⚠️ 本 CLI 的索引是**文件名级** ⇒ ask **不能**回答"文件里写了什么"。

## 内容整理

### `quark organize [path] [--by type|year|source] [--layout L] [--target DIR] [--apply --yes]`

按维度归类。**默认只出计划**；执行需 `--apply` **且** `--yes`。

| 维度 | 说明 |
|:-----|:-----|
| `--by type` | 文件类型 → 文档/图片/视频/音频/压缩包/代码/数据/安装包/其他 |
| `--by year` | 修改年份 |
| `--by source` | 来源目录 |

`--layout`：`type-year` / `year-type` / `type-source` / `source-type` / `year-source` / `source-year`。

### `quark dedup [path] [--depth N] [--top N] [--keep K]`

找重复文件。**只检测，不下载、不删除任何东西。**

两阶段：① 按 size 粗筛（零额外请求）② 在 size 相同的组内按网盘声明 md5 细分。
`--keep`：`shortest`（默认）/ `oldest` / `newest` / 完整路径。

⚠️ 默认策略只是启发式，**不保证符合用户意图** —— 知道要留哪份时用 `--keep /完整/路径`。

## Agent 接入

### `quark serve [--http] [--port N] [--host H] [--token-file F]`

MCP 服务器。stdio 走 JSON-RPC 2.0（每行一条消息）；`--http` 额外提供 HTTP。

| 端点 | 说明 |
|:-----|:-----|
| `POST /mcp` | JSON-RPC 2.0 |
| `GET /health` | 健康检查，**无需令牌** |

HTTP 安全：只绑 `127.0.0.1`（默认）；只认 `Authorization: Bearer <token>`；
令牌文件 0600（Windows 补 icacls）；**令牌本体绝不回显**；
Origin 白名单（`QUARK_MCP_ALLOWED_ORIGINS`，默认空 = 拒绝一切跨源）；
Content-Type 强制 `application/json`；路由精确匹配；令牌常量时间比较；请求体上限 8 MiB。
