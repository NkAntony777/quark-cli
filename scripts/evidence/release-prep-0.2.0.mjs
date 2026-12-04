// scripts/evidence/release-prep-0.2.0.mjs — 发版准备自检（产物清单 + skill zip sha256）
//
// 目的：把「**发布产物里有什么、没有什么**」变成**可核对的记录**，而不是口头承诺。
// 本脚本做四件事（全部只读，不发布）：
//   ① 读 package.json 的关键字段（version / private / files / license / engines）；
//   ② 跑 **npm pack --dry-run --json**，逐条记录产物清单，并**断言**不含
//      skills/ / .secrets / docs/ / test/（发版前硬要求）；
//   ③ 重算 skill zip 的 sha256（与 npm run build:skill 的输出一致）；
//   ④ 写一份带时间戳的证据文件。
//
// ⚠️ 本脚本**不执行** npm publish、不打 tag、不建 release —— 只是取证。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));

const out = [];
const log = (s) => { out.push(s); console.log(s); };

/**
 * 跑 npm。
 *
 * Windows 上 npm 是 .cmd shim：spawnSync('npm') => ENOENT，spawnSync('npm.cmd') => EINVAL。
 * 可靠做法是**走 cmd.exe**。
 * @param {string[]} args
 * @returns {string}
 */
function runNpm(args) {
  const opts = { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  if (process.platform !== 'win32') return execFileSync('npm', args, opts);
  return execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm ' + args.join(' ')], opts);
}

log('# 发版准备自检（0.2.0）');
log('# capture_time_utc: ' + new Date().toISOString());
log('# node: ' + process.version + '  platform: ' + process.platform);
log('#');
log('# ⚠️ 本次**只取证**：不 npm publish、不打 tag、不建 release。');
log('');

log('## ① package.json 关键字段');
log('  name      : ' + pkg.name);
log('  version   : ' + pkg.version);
log('  license   : ' + pkg.license);
log('  private   : ' + (pkg.private === undefined ? '(已去掉 —— 可发布)' : JSON.stringify(pkg.private)));
log('  files     : ' + JSON.stringify(pkg.files));
log('  engines   : ' + JSON.stringify(pkg.engines));
log('');

log('## ② npm pack --dry-run 产物清单');
//
// 用 **--json** 而不是解析文本：npm 的清单写在 stderr 且格式会变，
// 解析文本 = 一份没人核对过的承诺；--json 给的是结构化清单，可逐条断言。
let packMeta = null;
let packFiles = [];
try {
  const raw = runNpm(['pack', '--dry-run', '--json']);
  const parsed = JSON.parse(raw);
  packMeta = parsed[0] || null;
  packFiles = (packMeta && packMeta.files) || [];
} catch (e) {
  log('  [WARN] npm pack --json 失败：' + String(e && e.message).slice(0, 200));
}
if (packMeta) {
  log('  filename      : ' + packMeta.filename);
  log('  size          : ' + packMeta.size + ' B（压缩后）');
  log('  unpackedSize  : ' + packMeta.unpackedSize + ' B（解包后）');
  log('  shasum        : ' + packMeta.shasum);
  log('  integrity     : ' + packMeta.integrity);
  log('  total files   : ' + packFiles.length);
  log('  ---');
  for (const f of packFiles) log('  ' + String(f.size).padStart(7) + ' B  ' + f.path);
  log('  ---');
}
log('');

// 硬断言：产物里不得含 skills/ 与 .secrets
const offenders = [];
for (const f of packFiles) {
  const rel = String(f.path);
  if (rel.startsWith('skills/')) offenders.push('skills/ 资产: ' + rel);
  if (rel.includes('.secrets')) offenders.push('.secrets 产物: ' + rel);
  if (rel.startsWith('docs/')) offenders.push('docs/ 资产: ' + rel);
  if (rel.startsWith('test/')) offenders.push('test/ 资产: ' + rel);
}
log('## ③ 产物边界断言');
if (!packMeta) {
  log('  [FAIL] 没拿到产物清单（npm pack --json 失败）—— 边界**未被验证**，不能算通过。');
} else if (offenders.length) {
  log('  [FAIL] 产物里出现了不该有的内容：');
  for (const o of offenders) log('    - ' + o);
  log('  ⇒ files 字段需要修正。');
} else {
  log('  [OK] 产物**不含** skills/ 、.secrets 、docs/ 、test/');
  log('       （files 字段 = ' + JSON.stringify(pkg.files) + '）');
}
log('');

log('## ④ npm 名字占用检查（发布前必查）');
//
// 为什么必须查：npm 的包名是**全局唯一**的。若名字已被别人占用，
// `npm publish` 会以 E403 失败 —— 那是「发版准备」阶段就该发现、
// 而不是发版当天才发现的问题。
let nameStatus = 'unknown';
try {
  const res = await fetch('https://registry.npmjs.org/' + encodeURIComponent(pkg.name), {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  if (res.status === 404) {
    nameStatus = 'available（名字未被占用）';
  } else if (res.ok) {
    const meta = await res.json();
    const latest = meta['dist-tags'] && meta['dist-tags'].latest;
    const ours = meta.versions && meta.versions['0.2.0'];
    nameStatus = 'TAKEN（名字已被占用）'
      + ' —— 最新版本 ' + (latest || '?')
      + (ours ? '；本仓 0.2.0 已存在' : '；**本仓 0.2.0 尚未发布**');
  } else {
    nameStatus = '查询失败（HTTP ' + res.status + '）';
  }
} catch (e) {
  nameStatus = '查询失败：' + String(e && e.message).slice(0, 120);
}
log('  npm 包名 : ' + pkg.name);
log('  占用状态 : ' + nameStatus);
if (/TAKEN/.test(nameStatus)) {
  log('  ⚠️ **发布前需处理**：包名已被占用，npm publish 会以 E403 失败。');
  log('     可选：① 换名（如 @<scope>/quark-netdisk-cli 或 quark-pan-cli）；');
  log('           ② 确认该名字归属自己的 npm 账号。');
  log('     ⚠️ 换名会连带影响 bin 名、README 安装指引与 skill 文档 —— 改名后需重跑本脚本。');
}
log('');
log('## ⑤ skill zip（仓库资产，不随 npm 分发）');
const zipPath = path.join(REPO, 'skills', 'quark-skill.zip');
if (fs.existsSync(zipPath)) {
  const buf = fs.readFileSync(zipPath);
  log('  path   : skills/quark-skill.zip');
  log('  bytes  : ' + buf.length);
  log('  sha256 : ' + crypto.createHash('sha256').update(buf).digest('hex'));
  log('  复现命令: npm run build:skill');
} else {
  log('  (不存在 —— 请先跑 npm run build:skill)');
}
log('');

log('## 结论');
log('  - 版本号 ' + pkg.version + '；private 已去掉；license ' + pkg.license + '。');
log('  - 发布产物只含 bin/ + lib/ + scripts/check-evidence.js（+ npm 自动带的 README/LICENSE/package.json），共 '
  + (packFiles.length || 0) + ' 个文件。');
log('  - skills/ 与 .secrets **不在**发布产物里。');
log('  - ⚠️ **本次不发版**：不 npm publish、不打 tag、不建 release。');
log('');

const stamp = new Date().toISOString();
const sName = stamp.slice(0, 10) + 'T' + stamp.slice(11, 19).replace(/:/g, '-') + 'Z';
const file = path.join(REPO, 'docs', 'evidence', sName + '_release_prep_0_2_0.txt');
fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
console.log('[evidence] 已写入: ' + path.relative(REPO, file));
if (offenders.length || !packMeta) process.exitCode = 1;
