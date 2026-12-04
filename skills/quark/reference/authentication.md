# 认证配置

夸克的 Web API 用**纯 Cookie** 鉴权（**无 Bearer Token**）。
登录态在浏览器里产生，本 CLI 只消费。

## 登录态的两种形态（**能力不同**）

| 会话类型 | cookie 标记 | 能不能下载 |
|:---------|:------------|:------------|
| **网页版登录** | `__pus` + **`__puus`** | **能**（直链 206/200） |
| **APP 扫码（UOP CAS）** | 只有 `__pus`（**没有** `__puus`） | **不能**（CDN 回调 403/412） |

⇒ **`quark get` / `cat` / `head` / `tail` / `grep` 都需要网页版登录态**。
`quark doctor` 会直接报 `login.sessionType` 与 `login.canDownload`。

## 方式 A · 网页版登录态（推荐，能下载）

1. 用 Chrome/Edge 打开 <https://pan.quark.cn/> 并登录；
2. F12 → Network → 随便点一个请求 → Request Headers → 复制整条 `Cookie:`；
3. 交给 CLI（**两种方式都不会把码写进命令行历史**，但环境变量方式更短）：

```bash
# 方式 A：环境变量（临时）
export QUARK_COOKIE="<把整条 Cookie 粘到这里>"

# 方式 B：写入本地配置（推荐长期使用）
cat cookie.txt | quark login
```

## 方式 B · 扫码登录（**不能下载**）

```bash
quark login --qr
```

会弹出一个**专用 Chrome 窗口**（独立 profile），用夸克 APP 扫码即可。
扫码这一步是**你本人**的动作，CLI 不代替、也不绕过任何人机校验。
⚠️ 扫码得到的是 **APP 会话**：可以浏览/转存，但**不能下载**。

## 方式 C · 从已运行的 Chrome 调试端口抓（不关那个实例）

如果已经有一个**已登录的网页版** Chrome 在跑（带 `--remote-debugging-port`）：

```bash
quark login --cdp --port 9528
```

**只读**抓取，**不关闭**那个实例（网页会话在里面）。

### 专用 Chrome 的运行口径（重要）

| 项 | 口径 |
|:-----|:-----|
| 是什么 | 一份**独立 profile** 的 Chrome（`--user-data-dir=.secrets\web-profile`），**落 D 盘**，与用户平时的浏览器互不干扰 |
| 端口 | **9528**（可用 `QUARK_CDP_PORT` 改） |
| 里面存着什么 | **网页版登录会话**（`__pus` + `__puus`）—— 下载直链的鉴权回调只认它 |
| 需不需要一直开着 | **需要**。它没在运行时：① 直链下载会退到"浏览器腿"并尝试**自行拉起**一个（慢，且可能撞上风控）；② 续会话要用它 |
| CLI 会不会关掉它 | **不会**。复用时**只读**（CDP `Network.getAllCookies`），**不关闭那个实例** |
| 怎么续会话 | 手动用同一个 profile 拉起它（`--remote-debugging-port=9528 --user-data-dir=.secrets\web-profile`），再跑 `quark login --cdp --port 9528` —— profile 还在磁盘上，会话通常仍在 |
| profile 丢了怎么办 | 重新用方式 B 登录一次（profile 是本机状态，不入库） |

> ⚠️ **不要删 `.secrets\web-profile`** —— 它是网页版会话的载体，删了就得重新登录。
> 同理 **`.secrets\config.json` / `.secrets\web-cookie.txt` 是 CLI 登录态，也不要删**。
> 这三项**只在本机、不入库**。

## 配置文件位置

- 默认：`%USERPROFILE%\.quark-cli\config.json`
- 可用环境变量 `QUARK_CONFIG_DIR` / `QUARK_HOME` 改（本项目要求落 D 盘 ⇒ 设成 D 盘路径）
- 写盘时收紧 ACL（同机其他用户读不到明文 Cookie）

```bash
export QUARK_CONFIG_DIR="<仓库路径>/.secrets"
export QUARK_HOME="<仓库路径>/.secrets"
```

## 关键 cookie 字段

`__pus` / `__puus`（会话）、`__kp`（登录标志）、`__uid` / `__kps`（账号标识）、`__chkey`。
前端退出登录时会清 `__pus,__puus,__kp,__kps,__uid,__ktd`。

## 纪律

- **绝不**输出/记录 `config.json` 里的 Cookie 值。`quark config` / `quark whoami` 已脱敏（`***set***`）。
- **关于扫码 / 验证码**：本 CLI **不做**扫码自动化，也**绝不绕过**任何人机校验。
  若接口返回需要人工介入，CLI 会以 `errno=8`（HUMAN_INTERACTION_REQUIRED）停下并说明原因。
- 分享**提取码**同理：只在运行时内存里过一手，不落盘、不进日志、不回显。
  可用 `QUARK_PWD` 环境变量（命令行参数会进进程列表与 shell 历史）。
