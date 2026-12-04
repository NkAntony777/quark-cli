# 证据索引（docs/evidence/）

本目录是 quark-cli 对夸克 Web API 的**可追溯取证记录**。
纪律：**每条接口结论都必须能指到一个具体文件里的具体字节位置**，不许凭印象写接口。

记录分两类：

| 类别 | 文件 | 内容 |
|---|---|---|
| **原始抓取** | `raw/`（不进 git，见下） | 夸克 Web 端 4.6.9 前端 bundle 原文（share.js / index.js / vendor.js） |
| **派生记录** | `*.txt`（进 git） | 抓取日志、端点调用点原文片段、匿名探测的完整请求与响应、真实账号的接口实测 |

## 为什么 raw/ 不进 git

三个 bundle 合计约 **10.6 MB** 的压缩 JS，属于**可再生的下载产物**。
把它们留在仓库里会让 git 历史背上 10 MB 的不可读 blob，而它们的**可追溯性并不依赖入库**：

- 下载 URL、抓取时间（UTC）、响应头、字节数、**sha256** 都记在 `<timestamp>_fetch_log.txt` 里；
- 用 `scripts/evidence/capture-bundles.mjs` 重跑即可复现同一份产物，并用 sha256 比对是否一致。

原始文件保留在本机 `docs/evidence/raw/`（已 gitignore），派生记录进 git。

## 份数口径（自检脚本按这个口径打印）

| 类别 | 份数 | 是否入库 |
|---|---|---|
| 派生记录（带时间戳的 `.txt`） | **33** | 是 |
| 证据说明（`README.md`） | 1 | 是 |
| **跟踪文件合计** | **34** | — |
| 原始抓取（`raw/` 下的 bundle） | **3** | 否（sha256 记在 `fetch_log.txt`，可复现） |

> 早期版本把 `raw/` 也算进"证据记录数"，报成 19 份 —— 口径是错的：原始 bundle 是可再生的下载产物，不是派生记录。
> 现在 `node scripts/check-evidence.js` 会**分别**打印「派生记录 N 份」「原始抓取 M 份」「跟踪文件合计 K 个」。
>
> 份数变化：2026-12-04 返工时为「stoken 放体 vs 放头」补了一份落证（`2026-12-03T17-50-09Z_stoken_placement.txt`），
> 派生记录 16 → 17、跟踪文件 17 → 18；同日又补「真实账号跑通转存」与「直连下载修复」两份，
> 派生记录 17 → 19、跟踪文件 18 → 20；原始抓取仍是 3 份。
> 2026-12-04 补「分享管理三端点」（P1 批次），派生记录 19 → **20**、跟踪文件 20 → **21**；
> 同日再补「盘内写操作四端点」（P2 批次），派生记录 20 → **21**、跟踪文件 21 → **22**；
> 再补「容量统计」（P3 批次），派生记录 21 → **22**、跟踪文件 22 → **23**；
> 再补「第 0 批契约硬化与只读能力」（A/B/C/D 四组），派生记录 22 → **23**、跟踪文件 23 → **24**；
> 再补「写操作端点取证与实测」（第 1+2 批），派生记录 23 → **24**、跟踪文件 24 → **25**；
> 再补「第 3 批：内容级端点 + offline 原始响应落证」，派生记录 24 → **26**、跟踪文件 25 → **27**；
> 再补「第 3 批核验收尾：5 个必修项的取证与修复记录」，派生记录 26 → **27**、跟踪文件 27 → **28**；
> 2026-12-04 发版准备与真实账号实跑又补 6 份（含「skill zip 重建」
> `2026-12-04T09-41-57Z_release_skill_zip_rebuild.txt`），派生记录 27 → **33**、跟踪文件 28 → **34**
> —— 此表此前停在第 3 批口径，本次按 `node scripts/check-evidence.js` 的**实测值**一并对齐。

## 文件清单

### 派生记录（进 git）

| 文件 | 内容 |
|---|---|
| `<ts>_fetch_log.txt` | 三个 bundle 的抓取日志（URL / 请求头 / 响应头 / 字节数 / sha256）+ 7 次**匿名只读**探测的完整请求与响应 |
| `<ts>_endpoint_spec.txt` | **端点规格正文**：11 节 × 37 段 bundle 调用点的**逐字原文片段** + 字符 offset |
| `<ts>_stage1_literal_scan.txt` | 端点字面量全量扫描结果 |
| `<ts>_stage2_snippets.txt` | 各端点调用点上下文片段 |
| `<ts>_stage3_marker_scan.txt` | 请求头 / `pr``fr` / cookie / 二维码登录的关键字扫描 |
| `<ts>_stage4_search.txt` | 关键字检索结果 |
| `<ts>_stage5_inventory_windows.txt` | 全部 `/1/clouddrive/` 字面量及其上下文窗口 |
| `<ts>_stage6_request_module.txt` | axios 请求层（基础参数、拦截器、信封判定）源码片段 |
| `<ts>_stage7_params_pathlist.txt` | 参数构造与 `file/info/path_list` 的封装/调用点排查 |
| `<ts>_stage8_shapes.txt` | 响应结构（token / detail / save / task / file 列表）字段 |
| `<ts>_stage9_login_hash.txt` | 登录态 cookie 名、hash 相关接口 |
| `<ts>_stage10_login_cookies.txt` | 登录/登出 cookie 与二维码登录端点 |
| `<ts>_stage11_download_pathlookup.txt` | 下载直链链路与路径查找方式排查 |
| `<ts>_stage12_task_member.txt` | task 端点与 member 端点 |
| `2026-12-03T17-35-09Z_real_account_run.txt` | **真实账号**跑 doctor / ls / search / transfer / verify 的命令与输出 + 退出码。分享 token 与提取码已掩码（`<TOKEN>` / `<REDACTED>`） |
| `2026-12-03T17-35-09Z_cdn_download_behavior.txt` | 下载直链的 CDN 行为实测：同一 URL 浏览器导航 200 / fetch 412 的全部组合与响应原文 |
| `2026-12-03T17-50-09Z_stoken_placement.txt` | stoken 放请求体 vs 放请求头的**原始响应**（pwd_id/stoken 全掩码，未使用真实提取码） |
| `2026-12-04T00-40-00Z_share_endpoints.txt` | **分享管理三端点**（`share` / `share/mypage/detail` / `share/delete`）的 bundle 原文出处 + 真实账号实测响应形状；含「建分享是异步任务」「服务端覆盖 title」「提取码由使用者自备」三个坑 |
| `2026-12-04T01-05-00Z_write_endpoints.txt` | **盘内写操作四端点**（`file` 建目录 / `file/rename` / `file/move` / `file/delete`）的 bundle 原文出处 + 真实账号实测；含「dir_init_lock 决定建出什么」「rename 响应是空对象」「delete 是异步任务」「列表有索引延迟」四个坑；另含**否定结论**：夸克**没有复制端点** |
| `2026-12-04T01-35-00Z_stats.txt` | **容量统计**（member 配额字段语义 + du 递归统计）；含**否定结论**：member **不返回昵称**；含**交叉验证**：du 遍历累加的字节数与 quota 的 used **逐字节相等** |
| `2026-12-04T02-20-00Z_batch0_hardening.txt` | **第 0 批**：契约硬化（未知选项报错 / `--json-file` ACL / `--profile` 全局）+ 护栏（`lib/guard.js`：上传·写·删根·正则 ReDoS）+ **会话类型判定**（网页版 `__puus` 可下载 / APP 扫码不能）+ 只读能力（`error --list` / `profile use\|unset` / `search --glob --fields` / `get --dry-run --progress`）；含「修复前红 20 条」实测记录与**一处口径订正** |
| `2026-12-04T03-00-00Z_write_endpoints.txt` | **写操作端点取证表**（17 个端点/方法/body/返回/错误码/出处）+ 真实账号沙箱实测（put 6 MiB 上传→下载 **md5 逐字节一致**、rm/rename/mkdir/mv、recycle 只读、share password）；含**明确「不支持」清单**（`cp`/`offline`/回收站清空还原/目录递归上传）与**上传两条路径**（`form-` vs `rapid-`）的实测发现 |
| `2026-12-04T01-51-21Z_offline_unsupported_evidence.txt` | **offline 端点的原始响应落证**（P2d 修复）：`offline/download/parse` 与 `submit` 各两次（明文体 / 带 wg 头）共 **4 次**探测的原始响应 —— 全部 **HTTP 401 + code 31007 + `decrypt_fail`**；另含 `window.encryption` 命中计数的**订正**（实测 **4 处调用**（index.js 2 + share.js 2）、**0 处定义**，此前写的 3 处有误） |
| `2026-12-04T03-12-00Z_batch4_audit_fixes.txt` | **第 3 批核验收尾的 5 个必修项**：P2-1 scoped build 不刷新全局新鲜度时钟（**真实账号实测**：`indexed_at` 逐毫秒不变、`state=partial`）+ P3-1 `indexPath` 脱敏 + P3-2 MCP 描述改为与实现一致（并从命令目录派生） + P3-3 证据脚本改为**可入库可复现** + P3-4 命令计数**现算**（34 = 31 + 2 + 1）+ P3-5 专用 Chrome 口径 |
| `2026-12-04T08-17-24Z_real_account_cp_put.txt` | **真实账号**跑 put 目录递归 + cp 单文件（**整改前**的基线）：含 `put` 目录分支恒抛 ReferenceError、`cp` 在默认配置下恒被护栏拒（errno=2）、`md5` 字段跨命令语义不一致三个**实测缺陷**；文末「⑬bis 后续更正」记录这些结论后来如何被推翻 | **第 3 批内容级端点取证**：预览类端点的 bundle 请求形态（11 条）+ **Range 读取实测**（含**后缀 Range** ⇒ `tail` 不下载整个文件）+ 预览端点实测（`pdf/preview` 对非 PDF 报 26001 ⇒ 按类型分流；`doc/previewnew` 只给 WPS 在线预览 ⇒ Office 正文不支持；`archive/preview_tree` 的键名是 **`file_list`** 不是 `list`）+ **md5 的真相**（混淆值，但**内容派生且跨路径稳定** ⇒ 可作 dedup 分组键）+ **批量移动实测** + 运行时能力闸门 |
| `2026-12-04T09-41-57Z_release_skill_zip_rebuild.txt` | **发版资产 skill zip 重建**：旧 zip 自 review-r1（`92236b5`）后未随 review-r2 的 3 个文档更新重建 ⇒ 逐文件 sha256 比对 8 个文件里 **3 个不一致**，且差异是**实质口径差异**（旧 zip 把 md5 当本地明文、称 cp 两端「跨端不可比」；现口径 md5 = 网盘声明混淆值 / localMd5 = 本地明文 / cp 同口径可比）⇒ 直接上传会与 release notes 的 md5 口径**矛盾**。重建后 zip 24432 B、sha256 `c77938d6…b468e1`，解包逐文件 sha256 **8/8 一致**，原始字节扫描确认不含本机用户名与本机绝对路径 |

### 原始抓取（不进 git）

| 文件 | 大小 | sha256 记录在 |
|---|---|---|
| `raw/<ts>_share.js` | 1,111,469 B | `<ts>_fetch_log.txt` |
| `raw/<ts>_index.js` | 5,886,808 B | `<ts>_fetch_log.txt` |
| `raw/<ts>_vendor.js` | 3,604,481 B | `<ts>_fetch_log.txt` |

## 复现

```powershell
node scripts/evidence/capture-bundles.mjs   # 重抓 bundle（生成新时间戳记录）
node scripts/evidence/probe-endpoints.mjs   # 重跑匿名只读探测
node scripts/check-evidence.js              # 校验证据完整性 + 扫描是否含凭据
```

## 探测纪律

所有探测都是**匿名、只读**的：

- 不带任何 Cookie、不登录、不扫码；
- 写操作接口（save / delete / move / rename / upload）**只探测其参数校验分支**，
  用的都是**假的 pwd_id**（分享不存在），不会碰到任何真实数据；
- `file/download` 只验证了「GET 会 405」的方法校验行为，没有请求任何真实文件。
