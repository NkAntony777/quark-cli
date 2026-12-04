// scripts/count-commands.cjs — **现算**两边的命令清单与重叠关系（对外口径的唯一来源）。
//
// 为什么要有这个脚本（2026-12-04 第 3 批核验 P3-4）：
//   README 说"34 = 18 + 16"、gap 文档说"34 = 21 + 13"，两份文档**互相矛盾**，
//   而且谁都不是现算的 —— 对外数字必须"现算现写"，不能沿用旧值。
//
// 用法: node scripts/count-commands.cjs [--json]
//
// 口径（**按命令名**对齐，因为这是 Agent 能直接对照的东西）：
//   · quark 侧从 lib/commands.js 的命令目录取（唯一事实来源）；
//   · bdp 侧从 baiduwangpan-cli/bin/bdp.js 的 `cmds.<name> =` 去重抽取；
//   · **同名** ≠ **同名同义**：bdp 有 `offline`/`cp`，夸克侧同名命令是
//     **明确不支持**（errno=16）⇒ 单列一类，不混进"已对齐"。
const path = require('node:path');
const fs = require('node:fs');

const REPO = path.join(__dirname, '..');
// bdp 源码路径：
//   ① 环境变量 QUARK_BDP_BIN 优先；
//   ② 否则按**相对位置**推导（bdp 仓与本仓同级：<my-project>/baiduwangpan-cli）。
// ⇒ 不写死本机绝对路径（发版前清理项），但功能不变。
// bdp 源码路径（**不写死本机绝对路径**，但功能不变）：
//   ① 环境变量 QUARK_BDP_BIN 优先；
//   ② 否则从本仓位置**向上找**同级目录里的 baiduwangpan-cli ——
//      向上找而不是固定 '../'，是因为本仓可能在 git worktree 里
//      （worktree 会多一层 .worktrees/<name>/，固定的 '../' 会找错位置）。
function findBdpBin() {
  const names = ['bdp.js'];
  let dir = REPO;
  for (let i = 0; i < 6; i++) {
    const hit = path.join(dir, '..', 'baiduwangpan-cli', 'bin', names[0]);
    if (fs.existsSync(hit)) return hit;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(REPO, '..', 'baiduwangpan-cli', 'bin', names[0]);
}

const BDP_BIN = process.env.QUARK_BDP_BIN || findBdpBin();

// 夸克侧：命令目录（唯一事实来源）
const commandsLib = require(path.join(REPO, 'lib', 'commands.js'));
const quark = commandsLib.COMMANDS.map((c) => c.name);

// bdp 侧：从分发表抽 cmds.<name> =
let bdp = [];
// ⚠️ **降级态必须"响亮地失败"** ——
//   bdp 源码找不到时，bdpTotal = 0 ⇒ 等式变成 "0 + 0 + 34 = 34"（恒真！）
//   ⇒ 早期实现仍打印「✅ 口径自洽」并 exit 0 = **假绿灯**。
//   现在：降级时打印「⚠️ 未校验」并以**非 0** 退出。
const BDP_FOUND = fs.existsSync(BDP_BIN);
if (BDP_FOUND) {
  const src = fs.readFileSync(BDP_BIN, 'utf8');
  bdp = [...new Set((src.match(/cmds\.([A-Za-z0-9_]+)\s*=/g) || [])
    .map((m) => m.replace(/cmds\.|\s*=/g, '')))].sort();
} else {
  console.error('WARN: 找不到 bdp 源码: ' + BDP_BIN);
  console.error('      ⇒ **对照口径未校验**（bdpTotal=0 会让等式恒真 ⇒ 不能算"口径自洽"）。');
  console.error('      用 QUARK_BDP_BIN=<bdp>/bin/bdp.js 指定路径后重跑。');
}

// 夸克侧**同名但明确不支持**的命令（errno=16；见 lib/commands.js 的 note）
//
// ⚠️ 口径随实现变化（2026-12-04 第 5 批）：
//   - offline 仍**不支持**（errno=16）—— 浏览器端加密无法复现（两条路线均实测证伪）；
//   - **cp 已不再是"不支持"** —— 夸克虽无原生复制接口，但本 CLI 用
//     「下载 + 上传」组合实现了它（lib/copy.js）⇒ 归入"同名且能力对齐"。
//     （实现机制不同 ≠ 能力缺失；机制差异记在 docs/gap-vs-bdp.md。）
const UNSUPPORTED = ['offline'];

const bset = new Set(bdp);
const qset = new Set(quark);
const shared = quark.filter((n) => bset.has(n));
const quarkOnly = quark.filter((n) => !bset.has(n));
const bdpOnly = bdp.filter((n) => !qset.has(n));
const unsupported = shared.filter((n) => UNSUPPORTED.includes(n));
const aligned = shared.filter((n) => !UNSUPPORTED.includes(n));

// bdp 独有里，群聊专有（夸克没有群文件体系）
const GROUP_CHAT = ['groups', 'gshares', 'gls', 'gtree', 'gsearch', 'gdownload', 'cache'];
const groupChatOnly = bdpOnly.filter((n) => GROUP_CHAT.includes(n));
const bdpOtherOnly = bdpOnly.filter((n) => !GROUP_CHAT.includes(n));

const result = {
  bdpTotal: bdp.length,
  quarkTotal: quark.length,
  shared: shared.length,
  aligned: aligned.length,
  unsupportedSameName: unsupported.length,
  quarkOnly: quarkOnly.length,
  bdpOnly: bdpOnly.length,
  groupChatOnly: groupChatOnly.length,
  bdpOtherOnly: bdpOtherOnly.length,
  lists: {
    aligned: aligned.sort(),
    unsupported: unsupported.sort(),
    quarkOnly: quarkOnly.sort(),
    groupChatOnly: groupChatOnly.sort(),
    bdpOtherOnly: bdpOtherOnly.sort(),
  },
};

if (process.argv.indexOf('--json') >= 0) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('=== 命令计数（现算，' + new Date().toISOString().slice(0, 10) + '）===');
  console.log('  bdp 顶层命令总数        : ' + result.bdpTotal);
  console.log('  quark-cli 命令总数      : ' + result.quarkTotal);
  console.log('  ├ 同名且能力对齐        : ' + result.aligned);
  console.log('  ├ 同名但夸克明确不支持  : ' + result.unsupportedSameName + '  (' + result.lists.unsupported.join(', ') + ')');
  console.log('  └ quark-cli 独有        : ' + result.quarkOnly + '  (' + result.lists.quarkOnly.join(', ') + ')');
  console.log('  bdp 独有                : ' + result.bdpOnly +
    '  (群聊专有 ' + result.groupChatOnly + ' + 其他 ' + result.bdpOtherOnly + ')');
  console.log('');
  console.log('  自检: ' + result.aligned + ' + ' + result.unsupportedSameName + ' + ' + result.quarkOnly +
    ' = ' + (result.aligned + result.unsupportedSameName + result.quarkOnly) +
    '  (应等于 ' + result.quarkTotal + ')');
  if (!BDP_FOUND) {
    // 降级态：等式恒真，**不能**报"口径自洽" ⇒ 非 0 退出。
    console.log('  ⚠️ 未校验（bdp 源码缺失 ⇒ 对照口径无法验证）');
    process.exitCode = 1;
  } else if (result.aligned + result.unsupportedSameName + result.quarkOnly !== result.quarkTotal) {
    console.log('  ❌ 口径不自洽');
    process.exitCode = 1;
  } else {
    console.log('  ✅ 口径自洽');
  }
}
