# CHANGELOG

本文件记录本 CLI 的 notable changes。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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
