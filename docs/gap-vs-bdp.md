# 能力面差距表：quark-cli vs baiduwangpan-cli（bdp）

> 目的：用户的目标是「**获得和 bdp 差不多的能力面**」，不是只满足最小命令集。
> 本表把两边的命令面逐条对齐，给出**夸克侧接口依据**（来自 docs/quark-api.md 与 docs/evidence/）与补齐难度。
> **补齐范围由用户拍板**（本表只给依据与建议，不擅自开工）。
>
> 计数可复算：bdp 侧从 `baiduwangpan-cli/bin/bdp.js` 的 `^cmds.<name> =` 去重抽取（41 条）；
> quark-cli 侧从本仓 `bin/quark.js` 的命令分发抽取（9 条）。分类覆盖 41/41、无重复。

## 计数（现算，2026-12-04）

| 项 | 数 |
|---|---|
| bdp 顶层命令（`bin/bdp.js` 的 `cmds.*` 去重计数） | **41** |
| quark-cli 命令（本仓 `bin/quark.js` 分发） | **9** |
| 其中与 bdp 同名同义、已对齐 | **8** |
| quark-cli 独有（bdp 无等价物） | **1**（`verify`） |
| 百度群聊专有（夸克无对应能力，N/A） | **7** |
| 夸克侧**待补齐** | **26** |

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

## 二、quark-cli 独有（1）

| 命令 | 为什么有 |
|---|---|
| `verify <本地文件> [--path <网盘路径>]` | 把已下载文件与网盘权威元数据（size + md5）逐项比对，给出 `verified` / `md5Match` / `md5Obfuscated` / 文件头。bdp 没有等价命令 |

## 三、夸克侧待补齐（26）——按能力族分组

### A. 写入类（6）：`put` `mkdir` `rm` `mv` `rename` `cp`

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/file/move`（bundle 已见：`{action_type, to_pdir_fid, filelist, exclude_fids}`） | 未实测 |
| `POST /1/clouddrive/file/delete`（bundle 已见） | 未实测 |
| 上传链 `file/upload/pre` → `file/upload/auth` → OSS 直传 → `file/upload/finish`（bundle 已见全链） | 未实测（最复杂的一块） |
| 建目录 | bundle 里**没看到** mkdir 类端点 → 需确认（可能靠上传时指定 dir 参数） |

### B. 免下载读取类（6）：`cat` `head` `tail` `grep` `peek` `preview`

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/file/info`（已实测可用） | 可拿元数据 |
| `GET /1/clouddrive/doc/previewnew`、`/1/clouddrive/pdf/preview`、`/1/clouddrive/archive/preview_tree`、`/1/clouddrive/file/advanced_preview`（bundle 已见） | 未实测，是否能拿到**内容**待验 |

### C. 统计类（2）：`quota` `du`

| 夸克侧接口依据 | 状态 |
|---|---|
| `GET /1/clouddrive/member`（已实测，含 `total_capacity` / `use_capacity`） | 可实现 |
| `du`：递归 `file/sort` 汇总（已实测可用） | 可实现 |

### D. 分享管理（2）：`share set` `shared list`

| 夸克侧接口依据 | 状态 |
|---|---|
| `POST /1/clouddrive/share`（本轮**已实测**：建带码分享成功） | 已验证 |
| `GET /1/clouddrive/share/mypage/detail`（本轮**已实测**：列出我的分享） | 已验证 |
| `POST /1/clouddrive/share/delete` / 页面「取消分享」（本轮**已实测**：删除成功） | 已验证 |

⇒ 这一族基本是**已具备的接口**，缺的只是 CLI 命令外壳，性价比最高。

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

### H. 配置与诊断（3）：`whoami` `config` `help <command>`

| 夸克侧接口依据 | 状态 |
|---|---|
| `whoami`：查 `member`（已实测） | 易实现 |
| `config`：读/写配置（quark-cli 已有 config.js） | 易实现 |
| `help <command>`：结构化单命令详情（`--json`） | 易实现（quark-cli 现在只有整体 `--help`） |

### J. 回收站（1）：`recycle list`（列表/还原/清空）

| 夸克侧接口依据 | 状态 |
|---|---|
| bundle 端点表里**没有**回收站类端点 → 需确认（可能是 `file/sort` 的特殊 pdir_fid，或走 `file/delete` 的反向接口） | 未确认 |

### I. MCP 服务（1）：`serve --mcp`

| 夸克侧接口依据 | 状态 |
|---|---|
| 与网盘无关；bdp 已提供 stdio/HTTP 两种模式 | **差距明显**：quark-cli 目前**没有任何 MCP 入口**，Agent 侧只能走 CLI 进程 |

## 四、百度群聊专有（7，夸克无对应，N/A）

`groups` `gshares` `gls` `gtree` `gsearch` `gdownload` `cache`

夸克没有群聊文件体系，这些**不应算作差距**。

## 五、建议的补齐批次（供用户拍板）

| 批次 | 内容 | 理由 |
|---|---|---|
| **P1** | `share set` / `share list` / `whoami` / `config` / `help <cmd>` | 接口**已实测**，几乎零风险，直接补齐「分享管理 + 诊断」面 |
| **P2** | `put` `mkdir` `rm` `mv` `rename` `cp` | 写接口未实测但 bundle 有据；补齐后 quark-cli 才有完整的盘内写能力 |
| **P3** | `quota` `du` | 纯读，`member`/`file/sort` 已实测，最快见效 |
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
