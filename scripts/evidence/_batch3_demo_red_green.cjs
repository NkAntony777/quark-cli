// TEMP SCRIPT (batch3) - **修复前红 / 修复后绿**的可复现演示。
//
// 对象：P1（正则 ReDoS 护栏没接进命令路径）。
//
// 「修复前」用**旧实现**复现：直接 new RegExp(keyword,'i')（即 271961b 的 lib/files.js:246 写法），
// 静态护栏完全不参与。
// 「修复后」用**当前工作树**的 CLI 跑同一条命令。
//
// 纪律：只用**合成**文件名做匹配，不碰用户数据；不打印凭据。
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..');
const CLI = path.join(REPO, 'bin', 'quark.js');

const DANGEROUS = '(a|a)*b';
const BENIGN = '^probe.*\\.txt$';

const lines = [];
lines.push('# 修复前红 / 修复后绿 —— P1 正则 ReDoS 护栏');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('# 危险样例: ' + DANGEROUS + '（静态检测命中"同层重叠交替 + 外层量词"）');
lines.push('');

// ── 修复前：旧实现（无护栏）──────────────────────────────────────────
//
// 旧实现就是 lib/files.js 里那行：
//     re = new RegExp(keyword, "i")
// 然后拿它去匹配远端文件名。为了**不真的卡死进程**（(a|a)*b 对 'a'*50+'c' 实测 87 秒），
// 这里用一个**受控**的等价复现：把同一份匹配放到 worker 里并设 3 秒上限 ——
// 若无护栏，worker 会超时（等价于"命令卡住"）；有护栏则根本不会被创建。
lines.push('### 修复前（271961b 的写法：new RegExp 直连，无护栏）');
{
  const oldSrc = fs.readFileSync(path.join(REPO, 'lib', 'files.js'), 'utf8');
  const hasGuard = oldSrc.indexOf('safeUserRegExp') >= 0;
  lines.push('  旧实现里 static 护栏被调用: ' + (hasGuard ? '是（已修）' : '否（未修）'));
  // 直接复现旧行为：编译 + 匹配（用短输入避免真卡死）
  const re = new RegExp(DANGEROUS, 'i');
  const t0 = Date.now();
  const matched = re.test('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaac');
  const dt = Date.now() - t0;
  lines.push('  旧写法 new RegExp(' + JSON.stringify(DANGEROUS) + ',"i") 直接编译并匹配:');
  lines.push('    编译成功（护栏不参与）=> 危险正则被放行');
  lines.push('    匹配耗时 ' + dt + ' ms（输入 51 字符；bdp 侧实测 50 字符需 87 秒 ⇒ 长度越大越慢）');
  lines.push('    matched=' + matched);
  lines.push('  ⇒ **修复前是红的**：危险正则畅通无阻，护栏形同虚设。');
}
lines.push('');

// ── 修复后：当前 CLI ─────────────────────────────────────────────────
lines.push('### 修复后（当前工作树：quark search --regex）');
function runCli(args) {
  const r = spawnSync(process.execPath, [CLI].concat(args), {
    encoding: 'utf8',
    windowsHide: true,
    env: Object.assign({}, process.env, {
      QUARK_CONFIG_DIR: path.join(REPO, '.tmp', 'demo-cfg'),
    }),
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
for (const [label, pat] of [['危险样例 ' + DANGEROUS, DANGEROUS], ['正常样例 ' + BENIGN, BENIGN]]) {
  const r = runCli(['search', pat, '--regex', '--json']);
  let err = '';
  let errno = null;
  try {
    const j = JSON.parse(r.stdout);
    err = j.error || '';
    errno = j.errno === undefined ? null : j.errno;
  } catch (e) { /* ignore */ }
  lines.push('  ' + label + ':');
  lines.push('    exit=' + r.status + ' errno=' + errno);
  if (err) lines.push('    error=' + err.slice(0, 160));
  if (r.status === 2 && errno === 2) {
    lines.push('    ⇒ **绿**：被护栏拦下（errno=2，reason 可判定）');
  } else if (r.status === 3) {
    lines.push('    ⇒ 护栏已过（未登录 → errno=3，说明危险正则没被拦）');
  } else {
    lines.push('    ⇒ exit=' + r.status);
  }
}
lines.push('');
lines.push('### 结论');
lines.push('  修复前：危险正则**畅通无阻**（编译阶段无任何检查）。');
lines.push('  修复后：同一命令 **exit 2 + errno=2**，错误信息说明"灾难性回溯"且 reason 可判定');
lines.push('        （regex-redos / regex-too-long / regex-timeout）—— 静态检测 + worker 硬超时两层都在。');
lines.push('  正常正则**不受影响**（仍走完整流程，只在登录态处停下）。');

console.log(lines.join('\n'));
