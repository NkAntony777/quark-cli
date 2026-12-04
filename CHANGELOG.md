# CHANGELOG

本文件记录本 CLI 的 notable changes。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 第 5 批 · 独立复核第 1 轮整改（2026-12-04，未发布）

> 独立复核结论=**带保留通过**：核心实现（offline errno=16 登记 / cp 的 get+put 组合 /
> put 目录递归）经复核者独立取证确认真实现、真接线、无假绿灯。
> 本节逐条记录 **10 项必须整改** + 2 项小口径 + 2 项低成本建议的落地。

### M1 · SKILL.md 的 cp 与「不支持」表自相矛盾

- `skills/quark/SKILL.md`：把 `quark cp` 从「明确不支持（errno=16）」表里**移出**,
  改到新增的「**组合实现的能力**」小节（机制 = get+put，限制 = 经本机磁盘中转 /
  两端 md5 混淆不可比 / 只支持单文件）；与 `skills/quark/reference/commands.md` 的
  cp 说明**一致**（回归测试做脚本化比对）。
- 同文件 `version: 0.1.0` → **`0.2.0`**（与 package.json 对齐）。

### M2 / M3 / M4 · gap-vs-bdp.md 的口径与章节

- **M2**：「同名且能力对齐共 **31** 条」→ **32 条**（与计数表、现算脚本一致）。
- **M3**：文件里有两个「## 六」、且「## 五」排在「## 六」之后 ⇒
  章节顺序理成 **一 → 二 → 三 → 四 → 五 → 六**；旧的「六、两条横切结论」
  **并入**新六节成为 **6.9**（不再重复）。
- **M4**：「从 `bin/quark.js` 命令分发抽取（**9 条**）」→「从 `lib/commands.js`
  命令目录抽取（**34 条**）」；删掉重复的「计数口径」段（:36-41 与 :43-45）。

### M5 / M6 · npm 包名（用户已拍板 = `quark-netdisk-cli`）

- **M5（活缺陷）**：`skills/quark/scripts/setup.sh` / `setup.ps1` / `skills/quark/README.md`
  仍在 `npm install -g quark-cli` ⇒ 装到的是 npm 上**别人**的包（一个 React 组件生成器），
  **它的 bin 也叫 `quark`** ⇒ 会在 PATH 上留一个同名但完全无关的命令。已全部改到新包名。
- **M6**：新包名 **`quark-netdisk-cli`**（已用 `npm view` 确认 **E404 未被占用**）。
  改动位置：`package.json` 的 name、`setup.sh`、`setup.ps1`、`skills/quark/README.md`、
  `skills/quark/SKILL.md`、本仓 `README.md` 的标题与 npm 链接。
  **明确不动**：bin 名仍是 `quark`、GitHub 仓名、`~/.quark-cli` 配置目录、测试夹具、
  历史证据文件里的旧包名。
- 包名占用检查已固化进 `scripts/evidence/release-prep-0.2.0.mjs`（动态读 `pkg.name`）。

### M7 / M8 · 过时段落

- **M7**：`lib/upload.js` 里「目标是目录，quark put 只支持单个文件（**不支持目录递归上传**）」
  已删（现已支持；MCP 的 `quark_put` 会继承这条错误信息）⇒ 改为指向递归上传的说明。
- **M8**：`lib/mcp.js` 的「两者在 CLI 侧**都是 errno=16**」不成立（cp 已实现）；
  `lib/commands.js` 的「不含 offline / cp（夸克侧没有）」理由过时 ⇒
  改为「MCP 工具清单只含夸克**真实支持的原生能力**：offline 是真没有，cp 是 get+put
  拼接而非原生接口」，与 `README.md` 的口径对齐。

### M9 · 乱码字符

- `U+FFFD` 替换字符（UTF-8 下 1 个汉字 = 3 字节 ⇒ 2~3 个 U+FFFD 就是丢了 1 个字）
  共 **8 处**，分布在 README.md、offline 证据、lib/api.js、lib/guard.js、lib/index-store.js、
  docs/evidence/README.md、test/batch4-fixes.test.js、取证脚本 ⇒ **全部修复**。

### M10 · 真实用户名残留

- `docs/evidence/2026-12-03T17-35-09Z_cdn_download_behavior.txt` 与
  `docs/evidence/2026-12-03T18-30-00Z_real_transfer_third_party_share.txt` 里的
  真实 Windows 用户名 → 占位 `<user>`。
- ⚠️ **该用户名仍在已推历史里**（`git log -S` 定位到 `63863b4` 与 `036edcf` 引入）。
  本轮**只改工作树、不改写历史**（用户已定：只改后续提交、不动历史、不 force-push）
  ⇒ **仓转公开前需要单独决定是否做一次历史重写**。

### 两项小口径

- **offline 的 `--pwd`**：原先 `quark offline add <url> --pwd CODE` 会先撞上
  **errno=2「未知选项：--pwd」**（把「这个能力不支持」的真实原因掩盖成用法错误）。
  ⇒ 现在**认下 `--pwd`**（值只在内存过一手、不回显、不落盘；`bin/quark.js` 的 parseArgs
  已把它登记进脱敏闸），然后照旧按 **errno=16** 报不支持，并如实给出
  `pwdProvided`（只报给没给，不回显值）。
- **证据文件自证**：`bin/quark.js` 的 `evidence` 指针原先指向的文件**不含 401 原始响应**
  （真实落证在另一份文件里）⇒ 现已把**四次探测的原始响应体**并入被指针指向的那份
  （parse/submit × 明文体/带 wg 头，全部 HTTP 401 + code 31007 + `decrypt_fail`），
  **指针指向的文件自己就含原始响应**，不靠交叉引用。

### 两项低成本建议

- `scripts/count-commands.cjs`：bdp 源码缺失时降级态仍打印「✅ 口径自洽」并 exit 0
  （0+0+34=34 **恒真** = 假绿灯）⇒ 降级时打印「⚠️ 未校验」并以**非 0** 退出。
- `scripts/build-skill-zip.mjs`：`new URL(...).pathname` 在**含空格**的路径下会坏
  ⇒ 改用 `fileURLToPath`。

### 测试与证据

- 新增 `test/batch6-review-fixes.test.js`（**17 条**）：M1/M2/M3/M4/M5/M6/M7/M8/M9/M10
  逐条 + offline `--pwd` + 证据自证 + 两个低成本建议 + 本机绝对路径重扫。
  文档类改动用**脚本化比对**自证（README/SKILL.md 与 `lib/commands.js` 的口径一致、
  gap 文档章节顺序与计数对现算输出、`package.json` 与 SKILL.md 的 version 一致）。
- `npm test`：**311 tests / 311 pass / 0 fail / 0 skipped**（上一批 294 → 新增 17 条）。
- skill zip 重打包：sha256 **`090acef4b9fc4a4ac9aba9ff59b4286f7ec3072faf4a35455f32d37a2f7219f6`**
  （旧的 `da332c44…` 作废）。
## [0.2.0] - 2026-12-04

第 5 批：**集中更新与强化**。目标是对齐 bdp 的能力面、为发版做准备。
（本批**未发布**：不打 tag、不建 release、不 npm publish。）

### 新增

- **`cp` 复制（夸克无原生复制接口 ⇒ 组合实现）**：
  夸克 Web 端**没有** `/1/clouddrive/file/copy` 或 `copy_file`（4.6.9 与 4.6.11 的
  index/share/vendor 检索均 **0 命中**）⇒ 本 CLI **不假造端点**，而是用
  **「下载 + 上传」组合**实现（`lib/copy.js`）：
  `file/download` 取直链 → 分块下载（size 校验）→ `formupload/pre` → OSS 直传 →
  `upload/finish`。
  - ⚠️ **经本机磁盘中转**：大文件占用 ≈ 文件大小的本地磁盘，耗时 = 下载 + 上传；
    中转文件**用完即删**（失败也删）。
  - 源端与目标端的 md5 都是夸克的**混淆值**，跨端不可比 ⇒ **校验以 size 为准**
    （`md5Match` 恒为 `null`、`md5Obfuscated=true`）。
  - 只支持**单个文件**：目录源明确报错（不做部分复制的假成功）。
  - 写闸门（`--yes`）在**任何网络请求之前**；`--dry-run` / `--resume` 与其它写操作同口径。
- **`put` 目录递归上传**（`lib/upload.js` 的 `uploadDirectory`）：
  夸克的上传链只支持**单文件**，由 CLI 层遍历目录逐个上传，并按本地结构
  **自动创建远端子目录**。
  - ⚠️ 新建目录有**索引延迟**（实测约 4 秒才出现在 `file/sort`）——
    实现**攥着 fid 一路往下传**（`uploadFile` 新增 `remoteDirFid`），
    不回头按路径查（否则会误报 errno=6）。
  - 输出里**每个文件**都带 `size` 与校验字段（`md5` / `localMd5` / `sha1`）。
  - 护栏真正接线：目录里**任一**文件命中敏感名单 ⇒ **整体拒绝**（fail fast，一个都不传）。

### 变更

- **`offline` 攻坚结论：两条路线均不通 ⇒ 明确登记 errno=16（不做假实现）**：
  夸克的 `offline/download/parse` 与 `/submit` 要求请求体是
  **`window.encryption(...)` 的密文**（头 `X-U-Content-Encoding: wg`）。两条路线均已实测证伪：
  1. **路线 A（页面上下文执行真 bundle）**：在**真实网页版登录会话**
     （pan.quark.cn，CDP 端口 9528）里，`window.encryption` **既无静态定义、
     也无运行期注入** —— 用 `Page.addScriptToEvaluateOnNewDocument` 在 document-start
     装赋值陷阱，两个探针页面（`/list#/list/bt` 与分享页）**命中 0 次**。
  2. **路线 B（CLI 侧复刻算法）**：`index.js` / `share.js` / `vendor.js` 及各 chunk
     （4.6.9 与线上 4.6.11）里 `window.encryption` **只有调用点、0 个定义点**
     （`window.X=` / `defineProperty(window,"X")` / 顶层声明均为 0）。
  3. **服务端侧**：明文体与带 `wg` 头的明文体一律 **HTTP 401 / code 31007 / `decrypt_fail`**。
  ⇒ 错误信息里写清**替代路径**（用夸克官方客户端 / App；`quark get` + `quark put`），
  并给出**证据文件指针**与 `alternatives[]` 字段。
  取证脚本 **已入库**：`scripts/evidence/probe-offline-encryption.mjs`（可复现）。
- **能力面口径现算更新**：**34 = 32 同名对齐 + 1 同名但不支持（`offline`）+ 1 独有（`verify`）**
  （`cp` 已从「不支持」转为「组合实现」）。口径由 `scripts/count-commands.cjs` **现算**，
  不沿用旧值。
- **发版准备**（**本批不发布**）：版本号 `0.1.0` → **`0.2.0`**；
  `package.json` 去掉 `private: true`；`files` 字段确认只含
  `bin/`、`lib/`、`scripts/check-evidence.js`（**不含** `skills/` 与任何 `.secrets`）。
  skill zip 重打包，sha256 记入 docs/evidence/。
- ⚠️ **发现一个发布阻塞项**：npm 上 `quark-cli` 这个**包名已被别人占用**
  （现存版本 1.0.0–1.0.7，是个 React 组件生成器，与本项目无关）⇒ `npm publish` 会以
  **E403 失败**。**用户已拍板：新包名定为 `quark-netdisk-cli`**（该名已验证空闲）。
  ⇒ `package.json` 的 name、两个 setup 脚本、skill 包 README/SKILL.md、本仓 README
  里的 npm 安装指引全部改到新名。
  **明确不动**：bin 名仍是 `quark`（所有 `quark ...` 命令引用不受影响）、
  GitHub 仓名、`~/.quark-cli` 配置目录、测试夹具、历史证据里的旧包名。
  该检查已固化进 `scripts/evidence/release-prep-0.2.0.mjs`（发布前自动复查新名的占用状态）。
- **清掉本机绝对路径**：仓里 **39 个跟踪文件**含本机绝对路径（含 JS 字符串里的转义形态）
  ⇒ **全部清零**。区分处理：
  - **真实逻辑**（脚本里的 `REPO`/`MAIN`/`EV`/`DIR`/`OUT` 常量）⇒ 改成
    **按脚本自身位置推导**（`path.resolve(__dirname, '..','..')` /
    `fileURLToPath(import.meta.url)`），功能不变；
  - `scripts/count-commands.cjs` 的 bdp 源码路径 ⇒ 改成**环境变量优先 + 向上找同级目录**
    （兼容 git worktree：worktree 多一层 `.worktrees/<name>/`，固定 `'../'` 会找错位置）；
  - **示例文案**（README / skill 文档 / `lib/paths.js` 注释）⇒ 换成**占位表述**；
  - **测试夹具** ⇒ 换成**合成盘符路径**（`C:\synthetic-test\…`），
    脱敏逻辑验的是同一种形态。

### 修复

- **`cp` 的写闸门前置**：原先 `--yes` 校验在**路径解析之后** ⇒
  「缺 --yes」也会先打一轮接口。已移到**任何网络请求之前**（与其它写操作同口径）。
- **`uploadFile` 的 checkpoint key 可外部指定**（`checkpointKey`）：
  `cp` 的中转文件**每次路径都变**（临时目录），拿它当 key 会让断点续传永远命中不了
  ⇒ 改用「源路径|目标目录|文件名」这个**跨进程稳定**的 key。
- **`uploadFile` 的结果补 `localMd5`**：区分**本地内容 md5**（可比对）
  与**夸克返回的混淆 md5**（不可比对）。

### 测试与证据

- 新增 `test/batch5-copy-upload.test.js`（**12 条**）：put 目录递归 / dry-run 不发写请求 /
  缺 `--yes` 零请求 / 敏感文件整体拒绝 / `ensureRemoteDir` 的 `dir_init_lock=false` /
  cp 的 get+put 链路 / cp 零请求闸门 / cp 目录源明确报错 / cp 中转文件清理 /
  offline 的 errno=16 与证据指针 / 错误码表 / 命令目录口径。
- 「修复前红、修复后绿」：新测试对**未修版本**（`cp` 仍是 errno=16、`put` 仍拒目录）
  会失败；本批把两处旧断言同步改成新口径（`test/batch12-write.test.js` 的 cp 用例、
  `test/batch4-fixes.test.js` 的计数等式 31+2+1 → 32+1+1）。
- 新增证据：`docs/evidence/2026-12-04T06-39-43Z_offline_encryption_probe.txt`
  （两条路线的逐项判定，含 document-start 陷阱命中数与各 bundle 的定义点统计）。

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