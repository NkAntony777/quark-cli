// TEMP SCRIPT (batch3) - 列出本轮沙箱目录里的实物（交用户决定删留）。
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const REPO = path.join(__dirname, '..', '..');
const MAIN = path.join(__dirname, '..', '..');
const CLI = path.join(REPO, 'bin', 'quark.js');

function runCli(args) {
  const r = spawnSync(process.execPath, [CLI].concat(args), {
    encoding: 'utf8', windowsHide: true,
    env: Object.assign({}, process.env, {
      QUARK_CONFIG_DIR: path.join(MAIN, '.secrets'),
      QUARK_HOME: path.join(MAIN, '.secrets'),
    }),
  });
  try { return JSON.parse(r.stdout || '{}'); } catch (e) { return {}; }
}

const lines = [];
lines.push('# 本批在网盘产生的实物（脚本**不删除**，交用户决定）');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('');
for (const dir of ['/quark-cli-selftest-batch3', '/quark-cli-selftest-batch3/moved']) {
  const j = runCli(['ls', dir, '--json']);
  lines.push('## ' + dir + '  (' + (j.count === undefined ? 'n/a' : j.count) + ' 项)');
  for (const e of (j.entries || [])) {
    lines.push('  - ' + e.name + '  (' + e.type + ', ' + e.size + ' B)  fid=' + e.fid);
  }
  lines.push('');
}
console.log(lines.join('\n'));
