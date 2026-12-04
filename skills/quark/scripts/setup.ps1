# quark skill setup (Windows PowerShell)
# 安装 quark-netdisk-cli 并检查登录态。
# 用法: powershell -ExecutionPolicy Bypass -File scripts/setup.ps1

$ErrorActionPreference = 'Stop'

Write-Host '== quark skill setup =='

# 1) 检查 Node 版本（FTS5 需要 >= 22.16.0 的 22.x，或 24+；23.x 整条线没有 FTS5）
try {
  $nodeVer = (node --version)
} catch {
  Write-Error 'Node.js not found. Install Node.js 22.16+ (22.x) or 24+ first.'
  exit 1
}
Write-Host ('node: ' + $nodeVer)
$major = [int]($nodeVer.TrimStart('v').Split('.')[0])
$minor = [int]($nodeVer.TrimStart('v').Split('.')[1])
if ($major -eq 23) {
  Write-Warning 'Node 23.x NEVER had FTS5 built in -> quark index / quark ask will not work.'
  Write-Warning 'Please use 22.16+ (22.x) or 24+.'
} elseif (($major -eq 22 -and $minor -lt 16) -or ($major -lt 22)) {
  Write-Warning 'Node < 22.16 has no FTS5 -> quark index / quark ask will not work.'
}

# 2) 安装 quark-netdisk-cli（零运行时依赖，不会往 C 盘拉东西；npm cache 请指到 D 盘）
#
# ⚠️ 包名是 **quark-netdisk-cli**，不是 "quark-cli" ——
#    npm 上的 "quark-cli" 是**别人**的包（一个 React 组件生成器），
#    它的 bin 也叫 "quark" ⇒ 装错会在 PATH 上留一个**同名但完全无关**的 quark 命令。
$npm = Get-Command npm -ErrorAction SilentlyContinue
if ($npm) {
  Write-Host 'installing quark-netdisk-cli globally...'
  & npm install -g quark-netdisk-cli
} else {
  Write-Warning 'npm not found. Install quark-netdisk-cli manually: npm install -g quark-netdisk-cli'
}

# 3) 登录态检查
$quark = Get-Command quark -ErrorAction SilentlyContinue
if (-not $quark) {
  Write-Host ''
  Write-Host 'quark command not found yet. Install it, then run:'
  Write-Host '  quark login            # or set QUARK_COOKIE'
  Write-Host '  quark login --qr       # QR code login (APP session: browse/transfer, NO download)'
  Write-Host '  quark whoami           # verify'
  exit 0
}

Write-Host ''
Write-Host 'checking login state...'
& quark whoami
Write-Host ''
Write-Host 'Setup done. See reference/authentication.md for login details.'
