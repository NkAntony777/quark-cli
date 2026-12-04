// TEMP SCRIPT (batch4) - 实测当前网盘现状（root 与 /来自：分享 的项数）。
// 只读；不打印任何凭据。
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
  try { return JSON.parse(r.stdout || '{}'); } catch (e) { return { error: String(e.message) }; }
}

const lines = [];
lines.push('# 网盘现状实测');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('');
for (const dir of ['/', '/来自：分享']) {
  const j = runCli(['ls', dir, '--json']);
  lines.push('## ' + dir + '  → ' + (j.count === undefined ? ('ERR ' + (j.error || '')) : j.count + ' 项'));
  for (const e of (j.entries || [])) {
    lines.push('  - ' + e.name + '  (' + e.type + (e.size ? ', ' + e.size + ' B' : '') + ')');
  }
  lines.push('');
}
console.log(lines.join('\n'));
