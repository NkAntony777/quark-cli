// TEMP SCRIPT (batch3) - 真实账号验证：index build / index status / ask / doctor 索引体检。
//
// 这是本批完成标准的核心：**索引可用（文件名级，含中文检索与 7 天新鲜度）**。
// 纪律：只读网盘（index build 只列目录、不下载正文）；不打印任何凭据。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')) + '\\..\\..';
const MAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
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
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const lines = [];
lines.push('# batch3 索引能力真实账号验证');
lines.push('# time_utc: ' + new Date().toISOString());
lines.push('');

lines.push('### ① index status（建之前）');
{
  const r = await runCli(['index', 'status', '--json']);
  const j = JSON.parse(r.stdout);
  lines.push('  exit=' + r.status + ' state=' + j.state + ' files=' + j.files);
  lines.push('  indexPath=' + j.indexPath);
  lines.push('  level=' + j.level);
}

lines.push('');
lines.push('### ② index build（只列目录、不下载正文）');
{
  const t0 = Date.now();
  const r = await runCli(['index', 'build', '--json']);
  const dt = Date.now() - t0;
  const j = JSON.parse(r.stdout);
  lines.push('  exit=' + r.status + ' 耗时=' + dt + 'ms');
  lines.push('  status=' + j.status + ' scannedFiles=' + j.scannedFiles + ' indexed=' + j.indexed +
    ' skipped=' + j.skipped + ' failed=' + j.failed);
  lines.push('  partial=' + j.partial + ' allFailed=' + j.allFailed);
}

lines.push('');
lines.push('### ③ index status（建之后）');
{
  const r = await runCli(['index', 'status', '--json']);
  const j = JSON.parse(r.stdout);
  lines.push('  exit=' + r.status + ' state=' + j.state + ' files=' + j.files +
    ' fresh=' + j.fresh + ' ageHours=' + j.ageHours);
  lines.push('  dbBytes=' + j.dbBytes);
}

lines.push('');
lines.push('### ④ ask（中文检索 + 英文检索）');
for (const q of ['风水', '指南', 'probe', '夸克']) {
  const r = await runCli(['ask', q, '--json']);
  let j = null;
  try { j = JSON.parse(r.stdout); } catch (e) { /* ignore */ }
  if (j && j.hits) {
    lines.push('  ask "' + q + '" → total=' + j.total + ' state=' + j.indexState +
      ' 首条=' + (j.hits[0] ? j.hits[0].path : '(无)'));
  } else {
    lines.push('  ask "' + q + '" → exit=' + r.status + ' ' + (j ? j.error : r.stdout.slice(0, 120)));
  }
}

lines.push('');
lines.push('### ⑤ 索引库里**不含提取码**（硬要求）');
{
  const r = await runCli(['index', 'status', '--json']);
  const j = JSON.parse(r.stdout);
  let raw = '';
  try { raw = fs.readFileSync(j.indexPath); } catch (e) { /* ignore */ }
  const text = raw.toString('latin1');
  // 提取码形态：query 与 CLI 两种
  const q1 = /[?&](pwd|passcode)=([^&#\s"'`<\[\]]{2,})/i.test(text);
  const q2 = /--(pwd|passcode)\s*[=\s]\s*([^\s"'`,;<\[\]]{2,})/i.test(text);
  lines.push('  索引库字节数=' + raw.length);
  lines.push('  含 query 形态提取码: ' + q1);
  lines.push('  含 CLI 形态提取码: ' + q2);
  lines.push('  => ' + (!q1 && !q2 ? 'PASS（索引里没有提取码）' : 'FAIL'));
}

lines.push('');
lines.push('### ⑥ doctor 体检索引');
{
  const r = await runCli(['doctor', '--json']);
  const j = JSON.parse(r.stdout);
  lines.push('  exit=' + r.status + ' index.state=' + (j.index ? j.index.state : '(无)') +
    ' index.files=' + (j.index ? j.index.files : '-') +
    ' index.detail=' + (j.index ? j.index.detail : '-'));
  lines.push('  config.file=' + JSON.stringify(j.config ? j.config.file : null) + '（应为 <local-path>）');
  lines.push('  warnings=' + JSON.stringify(j.warnings));
}

console.log(lines.join('\n'));
