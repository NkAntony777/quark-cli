#!/usr/bin/env bash
# quark skill setup (macOS / Linux)
# 安装 quark-netdisk-cli 并检查登录态。
# 用法: bash scripts/setup.sh

set -euo pipefail

echo "== quark skill setup =="

# 1) 检查 Node 版本（FTS5 需要 >= 22.16.0 的 22.x，或 24+；23.x 整条线没有 FTS5）
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js not found. Install Node.js 22.16+ (22.x) or 24+ first." >&2
  exit 1
fi
node_ver="$(node --version)"
echo "node: $node_ver"
major="$(echo "$node_ver" | sed 's/^v//' | cut -d. -f1)"
minor="$(echo "$node_ver" | sed 's/^v//' | cut -d. -f2)"
if [ "$major" = "23" ]; then
  echo "WARN: Node 23.x NEVER had FTS5 built in -> quark index / quark ask will not work." >&2
  echo "WARN: Please use 22.16+ (22.x) or 24+." >&2
elif { [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 16 ]; }; }; then
  echo "WARN: Node < 22.16 has no FTS5 -> quark index / quark ask will not work." >&2
fi

# 2) 安装 quark-netdisk-cli（零运行时依赖）
#
# ⚠️ 包名是 **quark-netdisk-cli**，不是 "quark-cli" ——
#    npm 上的 "quark-cli" 是**别人**的包（一个 React 组件生成器），
#    它的 bin 也叫 "quark" ⇒ 装错会在 PATH 上留一个**同名但完全无关**的 quark 命令。
if command -v npm >/dev/null 2>&1; then
  echo "installing quark-netdisk-cli globally..."
  npm install -g quark-netdisk-cli
else
  echo "WARN: npm not found. Install quark-netdisk-cli manually: npm install -g quark-netdisk-cli" >&2
fi

# 3) 登录态检查
echo ""
echo "checking login state..."
if command -v quark >/dev/null 2>&1; then
  quark whoami
  echo ""
  echo "Setup done. See reference/authentication.md for login details."
else
  echo "quark command not found yet. Install it, then run:"
  echo "  quark login            # or set QUARK_COOKIE"
  echo "  quark login --qr       # QR code login (APP session: browse/transfer, NO download)"
  echo "  quark whoami           # verify"
fi
