// TEMP SCRIPT (batch3) - 列根目录，区分「用户自有」与「本项目探测产物」（P3f 数字订正用）。
// 只读；不打印任何凭据。
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const MAIN = path.join(__dirname, '..', '..');
const CLI = path.join(REPO, 'bin', 'quark.js');

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI].concat(args), {
      env: Object.assign({}, process.env, {
        QUARK_CONFIG_DIR: path.join(MAIN, '.secrets'),
        QUARK_HOME: path.join(MAIN, '.secrets'),
      }),
      windowsHide: true,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout }));
  });
}

(async () => {
  const r = await runCli(['ls', '/', '--json']);
  const j = JSON.parse(r.stdout);
  const USER_OWN = ['来自：分享', '来自：云收藏', '夸克精选壁纸',
    '夸克网盘使用指南.png', '夸克网盘能干什么.mp4', '夸克网盘使用指南.pdf'];
  const entries = j.entries || [];
  const user = entries.filter((e) => USER_OWN.includes(e.name));
  const probes = entries.filter((e) => !USER_OWN.includes(e.name));

  const lines = [];
  lines.push('# 根目录清单（2026-12-04 第 3 批实测）');
  lines.push('# time_utc: ' + new Date().toISOString());
  lines.push('');
  lines.push('根目录共 ' + entries.length + ' 项 = 用户自有 ' + user.length + ' 项 + 探测产物 ' + probes.length + ' 项');
  lines.push('');
  lines.push('## 用户自有（' + user.length + ' 项，**全程未触碰**）');
  for (const e of user) lines.push('  - ' + e.name + '  (' + e.type + ')');
  lines.push('');
  lines.push('## 探测产物（' + probes.length + ' 项）');
  for (const e of probes) lines.push('  - ' + e.name + '  (' + e.type + ', ' + e.size + ' B)  fid=' + e.fid);
  console.log(lines.join('\n'));
})();
