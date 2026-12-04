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
const BDP_BIN = 'D:\\coding\\my-project\\baiduwangpan-cli\\bin\\bdp.js';

// 夸克侧：命令目录（唯一事实来源）
const commandsLib = require(path.join(REPO, 'lib', 'commands.js'));
const quark = commandsLib.COMMANDS.map((c) => c.name);

// bdp 侧：从分发表抽 cmds.<name> =
let bdp = [];
if (fs.existsSync(BDP_BIN)) {
  const src = fs.readFileSync(BDP_BIN, 'utf8');
  bdp = [...new Set((src.match(/cmds\.([A-Za-z0-9_]+)\s*=/g) || [])
    .map((m) => m.replace(/cmds\.|\s*=/g, '')))].sort();
} else {
  console.error('WARN: 找不到 bdp 源码: ' + BDP_BIN);
}

// 夸克侧**同名但明确不支持**的命令（errno=16；见 lib/commands.js 的 note）
const UNSUPPORTED = ['offline', 'cp'];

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
  if (result.aligned + result.unsupportedSameName + result.quarkOnly !== result.quarkTotal) {
    console.log('  ❌ 口径不自洽');
    process.exitCode = 1;
  } else {
    console.log('  ✅ 口径自洽');
  }
}
