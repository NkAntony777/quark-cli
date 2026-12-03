# 证据索引（docs/evidence/）

本目录是 quark-cli 对夸克 Web API 的**可追溯取证记录**。
纪律：**每条接口结论都必须能指到一个具体文件里的具体字节位置**，不许凭印象写接口。

记录分两类：

| 类别 | 文件 | 内容 |
|---|---|---|
| **原始抓取** | `raw/`（不进 git，见下） | 夸克 Web 端 4.6.9 前端 bundle 原文（share.js / index.js / vendor.js） |
| **派生记录** | `*.txt`（进 git） | 抓取日志、端点调用点原文片段、匿名探测的完整请求与响应 |

## 为什么 raw/ 不进 git

三个 bundle 合计约 **10.6 MB** 的压缩 JS，属于**可再生的下载产物**。
把它们留在仓库里会让 git 历史背上 10 MB 的不可读 blob，而它们的**可追溯性并不依赖入库**：

- 下载 URL、抓取时间（UTC）、响应头、字节数、**sha256** 都记在 `<timestamp>_fetch_log.txt` 里；
- 用 `scripts/evidence/capture-bundles.mjs` 重跑即可复现同一份产物，并用 sha256 比对是否一致。

原始文件保留在本机 `docs/evidence/raw/`（已 gitignore），派生记录进 git。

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
| `<ts>_stage7_params_pathlist.txt` | 参���构造与 `file/info/path_list` 的封装/调用点排查 |
| `<ts>_stage8_shapes.txt` | 响应结构（token / detail / save / task / file 列表）字段 |
| `<ts>_stage9_login_hash.txt` | 登录态 cookie 名、hash 相关接口 |
| `<ts>_stage10_login_cookies.txt` | 登录/登出 cookie 与二维码登录端点 |
| `<ts>_stage11_download_pathlookup.txt` | 下载直链链路与路径查找方式排查 |
| `<ts>_stage12_task_member.txt` | task 端点与 member 端点 |

### 原始抓取（不进 git）

| 文件 | 大小 | sha256 记录在 |
|---|---|---|
| `raw/<ts>_share.js` | 1,111,469 B | `<ts>_fetch_log.txt` |
| `raw/<ts>_index.js` | 5,886,808 B | `<ts>_fetch_log.txt` |
| `raw/<ts>_vendor.js` | 3,604,480 B | `<ts>_fetch_log.txt` |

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
