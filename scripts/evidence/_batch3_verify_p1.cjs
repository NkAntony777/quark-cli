// TEMP SCRIPT (batch3) - P1 验证：正则护栏是否真的接进了 search --regex 的命令路径。
//
// 验证两件事：
//   ① 静态护栏：(a|a)*b 必须在**编译前**被拒（errno=2, reason=regex-redos）
//   ② 命令路径：quark search "(a|a)*b" --regex 必须 exit 2 且给出可判定原因
//
// 纪律：不打印任何凭据。
const path = require('node:path');
const REPO = path.join(__dirname, '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(REPO, '.tmp', 'p1-cfg');
process.env.QUARK_HOME = path.join(REPO, '.tmp', 'p1-home');

const guard = require(path.join(REPO, 'lib', 'guard.js'));

const lines = [];
lines.push('# P1 验证：正则 ReDoS 护栏是否接入命令路径');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('');

lines.push('### ① 静态护栏直接调用');
for (const pat of ['(a|a)*b', '(.+)+', '(a*)*', 'a{1,3}', '.*\\.pdf$']) {
  try {
    guard.safeUserRegExp(pat, 'i');
    lines.push('  ' + JSON.stringify(pat) + ' -> 通过（未拦）');
  } catch (e) {
    lines.push('  ' + JSON.stringify(pat) + ' -> 拒绝 errno=' + e.errno + ' reason=' + e.reason);
  }
}

lines.push('');
lines.push('### ② 批量 worker 匹配器');
(async () => {
  try {
    const r = await guard.testUserRegExpBatchSync('probe', ['probe-a.txt', 'other.txt'], { flags: 'i' });
    lines.push('  batch match -> ' + JSON.stringify(r));
  } catch (e) {
    lines.push('  batch match FAILED errno=' + e.errno + ' reason=' + e.reason);
  }

  lines.push('');
  lines.push('### ③ 命令路径（quark search --regex）');
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, [path.join(REPO, 'bin', 'quark.js'), 'search', '(a|a)*b', '--regex', '--json'], {
    env: Object.assign({}, process.env),
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => {
    lines.push('  exit_code: ' + code);
    lines.push('  stdout: ' + stdout.slice(0, 600).replace(/\n/g, ' '));
    if (stderr) lines.push('  stderr: ' + stderr.slice(0, 300).replace(/\n/g, ' '));
    lines.push('  => ' + (code === 2 ? 'PASS：exit 2（护栏生效）' : 'FAIL：期望 exit 2，实际 ' + code));
    console.log(lines.join('\n'));
  });
})();
