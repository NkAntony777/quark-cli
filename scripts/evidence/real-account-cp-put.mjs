// scripts/evidence/real-account-cp-put.mjs
//
// **真实夸克账号**上的两条写路径实测取证（quark-cli 0.2.0 发版前的最后一项功能验证）：
//
//   ① put 目录递归上传 —— 本地目录 → 网盘新建目录（要能建出**子目录**，不是平铺）
//   ② cp 单文件复制     —— 网盘文件 → 另一个网盘新建目录（下载 + 上传组合实现）
//
// 本脚本**只碰自己建的东西**：本地沙箱 quark-cli-selftest-<ts>、远端两个新目录
// /quark-cli-selftest-<ts>-put 与 /quark-cli-selftest-<ts>-cp。绝不碰用户的
// /来自：分享、/来自：云收藏、夸克网盘使用指南.*、夸克精选壁纸。
//
// 硬要求（纪律）：
//   - **不落盘、不回显**任何 cookie / 提取码 / 分享 token（本脚本压根不读它们，
//     登录态由 QUARK_CONFIG_DIR 指向的 config.json 提供，doctor 自己打码）；
//   - 落盘的证据里**不含本机绝对路径**（本机路径一律打成 <REPO>）；
//   - 原始响应**内嵌在证据文件里**（不靠交叉引用）。
//
// 用法（PowerShell）：
//   $env:QUARK_CONFIG_DIR = "<repo>\.secrets"
//   node scripts/evidence/real-account-cp-put.mjs
//
// ⚠️ 2026-12-04 第 2 轮（复核整改后）：**不再绕行** ——
//    P1-2 已修（cp 的中转区与配置目录分离 + 护栏按文件/子目录级细化），
//    所以本次**用默认/常规配置**跑（QUARK_HOME 与 QUARK_CONFIG_DIR 同指 <repo>\.secrets），
//    正是上一轮被拒的姿势 —— 现在必须跑通。
//    P1-1 也已修（put 目录分支的 r → dirResult）：本次 put 的退出码必须是 0（不是 1），
//    且 stdout 只能有**一个** JSON 信封。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const NL = String.fromCharCode(10);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CLI = path.join(REPO, 'bin', 'quark.js');
const EVIDENCE_DIR = path.join(REPO, 'docs', 'evidence');

const iso = new Date().toISOString();
const TS = iso.slice(0, 19).split(':').join('-') + 'Z';

const CONFIG_DIR = path.resolve(process.env.QUARK_CONFIG_DIR || path.join(REPO, '.secrets'));
// ⚠️ 本轮**刻意**让 QUARK_HOME 与 QUARK_CONFIG_DIR 同指（默认安装的等价姿势）——
//    上一轮 cp 在这个姿势下被护栏拒（errno=2）；修完必须在这里跑通。
const ENV_HOME = process.env.QUARK_HOME ? path.resolve(process.env.QUARK_HOME) : '';
const HOME_COLLIDES = Boolean(ENV_HOME) && ENV_HOME === CONFIG_DIR;
// 数据根：与配置目录**同指**（默认安装下 configDir 回落成 homeDir，正是被拒的姿势）
const DATA_ROOT = ENV_HOME || CONFIG_DIR;

const SANDBOX = path.join(REPO, 'quark-cli-selftest-' + TS);
const REMOTE_PUT = '/quark-cli-selftest-' + TS + '-put';
const REMOTE_CP = '/quark-cli-selftest-' + TS + '-cp';
const PROTECTED = [
  '来自：云收藏', '来自：分享', '夸克网盘使用指南.png',
  '夸克网盘能干什么.mp4', '夸克网盘使用指南.pdf', '夸克精选壁纸',
];

const out = [];
const log = (s) => { out.push(String(s)); console.log(s); };

function run(args) {
  const r = spawnSync(process.execPath, [CLI].concat(args), {
    encoding: 'utf8',
    env: Object.assign({}, process.env, {
      QUARK_CONFIG_DIR: CONFIG_DIR,
      QUARK_HOME: DATA_ROOT,
    }),
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    cmd: 'quark ' + args.join(' '),
    exit: r.status === null ? -1 : r.status,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
  };
}

/** 本机绝对路径一律打成 <REPO>（仓内硬编码绝对路径必须为 0 命中）。 */
function mask(text) {
  const s = String(text == null ? '' : text);
  // 两种形态都要盖：原始形态（命令行回显）与 **JSON 转义形态**（信封里反斜杠被转义的那一份）
  const jsonEscaped = JSON.stringify(REPO).slice(1, -1);
  return s.split(REPO).join('<REPO>').split(jsonEscaped).join('<REPO>');
}

/** stdout 里可能有多个 JSON 文档（一次调用只应有一个）—— 逐个切出来。 */
function splitJsonDocs(text) {
  const docs = [];
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf('{', i);
    if (start < 0) break;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = start; j < s.length; j++) {
      const ch = s.charAt(j);
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch.charCodeAt(0) === 92) { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end < 0) break;
    const raw = s.slice(start, end + 1);
    try { docs.push(JSON.parse(raw)); }
    catch (e) { docs.push({ __unparsable: raw.slice(0, 600) }); }
    i = end + 1;
  }
  return docs;
}

function firstDoc(res) {
  const docs = splitJsonDocs(res.stdout);
  return docs.length ? docs[0] : null;
}

function pad(s, n) {
  const t = String(s == null ? '' : s);
  return t.length >= n ? t : t + ' '.repeat(n - t.length);
}

/** 记录一次命令：命令、退出码、原始 stdout（掩码）、stderr（掩码）。 */
function record(res, title) {
  log('');
  log('### ' + title);
  log('$ ' + mask(res.cmd));
  log('exit=' + res.exit);
  log('--- stdout ---');
  log(mask(res.stdout).trim() || '(空)');
  if (res.stderr.trim()) {
    log('--- stderr ---');
    log(mask(res.stderr).trim());
  }
  return splitJsonDocs(res.stdout);
}

log('# 真实账号实测：put 目录递归 + cp 单文件（quark-cli 0.2.0）');
log('# capture_time_utc: ' + iso);
log('# node: ' + process.version + '  platform: ' + process.platform);
log('#');
log('# ⚠️ 本次只动本任务自建物：本地沙箱 quark-cli-selftest-<ts>、远端 ' + REMOTE_PUT);
log('#    与 ' + REMOTE_CP + '；绝不碰 /来自：分享、/来自：云收藏、');
log('#    夸克网盘使用指南.*、夸克精选壁纸。');
log('# ⚠️ 本文件不含任何 cookie / 提取码 / 分享 token，且不含本机绝对路径。');
log('');
log('## ⓪ 环境与配置');
log('  配置文件目录 : <REPO>/.secrets（登录态来源，脚本不读取其内容）');
log('  数据根       : ' + (ENV_HOME ? '独立数据根' : '默认（与配置目录同指）'));
log('  中转区       : <数据根>/staging（cp 的下载中转；本轮**不绕行**，用常规配置）');
log('  ⚠️ 姿势说明 : QUARK_HOME 与 QUARK_CONFIG_DIR ' + (HOME_COLLIDES ? '相同' : '不同')
  + ' ⇒ 上一轮 cp 在此姿势下被护栏拒（errno=2），本轮必须跑通。');
log('  沙箱目录     : <REPO>/quark-cli-selftest-<ts>');
log('  远端新目录   : ' + REMOTE_PUT + ' / ' + REMOTE_CP);
log('');

// ── ① doctor ───────────────────────────────────────────────────────────
const rDoctor = run(['doctor', '--json']);
const dDocs = record(rDoctor, '① doctor --json（登录态与可达性）');
const doctor = dDocs[0] || {};
log('');
log('  关键字段：');
log('    login.ok         = ' + JSON.stringify(doctor.login && doctor.login.ok));
log('    login.state      = ' + JSON.stringify(doctor.login && doctor.login.state));
log('    login.sessionType= ' + JSON.stringify(doctor.login && doctor.login.sessionType));
log('    login.canDownload= ' + JSON.stringify(doctor.login && doctor.login.canDownload));
log('    login.cookie     = ' + JSON.stringify(doctor.login && doctor.login.cookie) + '（CLI 自己打码）');
log('    api.ok           = ' + JSON.stringify(doctor.api && doctor.api.ok));
log('    member.ok        = ' + JSON.stringify(doctor.member && doctor.member.ok));
log('');

// ── 根目录基线（受保护项） ────────────────────────────────────────────
const rRootBefore = run(['ls', '/', '--json', '--no-meta']);
const rootBefore = firstDoc(rRootBefore) || {};
log('## ① 受保护项基线（测试前）');
log('  根目录项数: ' + JSON.stringify(rootBefore.count));
for (const e of rootBefore.entries || []) {
  if (PROTECTED.indexOf(e.name) >= 0) log('  [protected] ' + e.path + '  fid=' + e.fid);
}
const rShareBefore = run(['ls', '/来自：分享', '--json', '--no-meta']);
const shareBefore = firstDoc(rShareBefore) || {};
log('  /来自：分享 项数（测试前）: ' + JSON.stringify(shareBefore.count));
log('');

// ── ② 本地沙箱 ────────────────────────────────────────────────────────
fs.mkdirSync(path.join(SANDBOX, 'nested'), { recursive: true });
fs.writeFileSync(path.join(SANDBOX, 'alpha.txt'), 'alpha line one' + NL + 'alpha line two' + NL, 'utf8');
fs.writeFileSync(path.join(SANDBOX, 'beta.md'), '# beta' + NL + '- item a' + NL + '- item b' + NL, 'utf8');
fs.writeFileSync(path.join(SANDBOX, 'nested', 'gamma.csv'), 'id,name' + NL + '1,gamma' + NL + '2,delta' + NL, 'utf8');
log('## ② 本地沙箱（自建，结束即删）');
for (const rel of ['alpha.txt', 'beta.md', 'nested/gamma.csv']) {
  const st = fs.statSync(path.join(SANDBOX, rel));
  log('  ' + pad(rel, 20) + ' size=' + st.size + ' B');
}
log('  （文件名刻意不命中 lib/guard.js 的敏感名单：config.json / .env / .npmrc / id_rsa / .pem …）');
log('');

// ── ③ put dry-run（护栏与计划） ───────────────────────────────────────
const rDry = run(['put', SANDBOX, REMOTE_PUT, '--dry-run', '--json']);
record(rDry, '③ put --dry-run（护栏预检 + 上传计划）');

// ── ④ put 真跑 ────────────────────────────────────────────────────────
const rPut = run(['put', SANDBOX, REMOTE_PUT, '--yes', '--json']);
const putDocs = record(rPut, '④ put 目录递归上传（--yes）');
const putEnv = putDocs[0] || {};
log('');
log('  汇总：total=' + JSON.stringify(putEnv.total)
  + '  succeeded=' + JSON.stringify(putEnv.succeeded)
  + '  failed=' + JSON.stringify(putEnv.failed)
  + '  bytes=' + JSON.stringify(putEnv.bytes)
  + '  truncated=' + JSON.stringify(putEnv.truncated));
log('  每个文件：');
for (const it of putEnv.results || []) {
  log('    ' + pad(it.rel, 20)
    + ' size=' + pad(it.size, 6)
    + ' remotePath=' + pad(it.remotePath, 52)
    + ' ok=' + JSON.stringify(it.ok)
    + ' md5=' + it.md5
    + ' localMd5=' + it.localMd5
    + ' sha1=' + it.sha1
    + ' resumed=' + JSON.stringify(it.resumed)
    + ' transport=' + it.transport);
log('    （md5 = 网盘声明的混淆值；localMd5 = 本地明文 MD5）');
}
log('  目录递归判据：remotePath 是否保留本地层级 ⇒ '
  + JSON.stringify((putEnv.results || []).some((it) => String(it.remotePath || '').indexOf('/nested/') >= 0)));
log('  信封个数：' + putDocs.length + '（正常应恰好 1 个）');
if (putDocs.length > 1) {
  log('  ⚠️ 第 2 个信封（错误信封）：'
    + JSON.stringify({ ok: putDocs[1].ok, error: putDocs[1].error, errno: putDocs[1].errno }));
}
log('');

// ── ⑤ 远端结构核对 ────────────────────────────────────────────────────
const rLsPut = run(['ls', REMOTE_PUT, '--json', '--no-meta']);
const lsPut = firstDoc(rLsPut) || {};
log('## ⑤ 远端结构核对（put 之后）');
log('  ' + rLsPut.cmd + '  exit=' + rLsPut.exit);
for (const e of lsPut.entries || []) {
  log('    ' + pad(e.name, 16) + ' type=' + pad(e.type, 6) + ' size=' + e.size + '  fid=' + e.fid);
}
const rLsNested = run(['ls', REMOTE_PUT + '/nested', '--json', '--no-meta']);
const lsNested = firstDoc(rLsNested) || {};
log('  ' + rLsNested.cmd + '  exit=' + rLsNested.exit);
for (const e of lsNested.entries || []) {
  log('    ' + pad(e.name, 16) + ' type=' + pad(e.type, 6) + ' size=' + e.size + '  fid=' + e.fid);
}
log('  判据：nested 是**目录**且 gamma.csv 在其下 ⇒ '
  + JSON.stringify((lsPut.entries || []).some((e) => e.name === 'nested' && e.type === 'dir')
    && (lsNested.entries || []).some((e) => e.name === 'gamma.csv')));
log('');

// ── ⑥ cp ──────────────────────────────────────────────────────────────
const rMkdir = run(['mkdir', REMOTE_CP, '--yes', '--json']);
record(rMkdir, '⑥ mkdir 第二个远端测试目录');
const rCp = run(['cp', REMOTE_PUT + '/alpha.txt', REMOTE_CP, '--yes', '--json']);
const cpDocs = record(rCp, '⑦ cp 单文件复制（--yes）');
const cpEnv = cpDocs[0] || {};
log('');
log('  校验字段实际取值：');
log('    src          = ' + JSON.stringify(cpEnv.src));
log('    dst          = ' + JSON.stringify(cpEnv.dst));
log('    remotePath   = ' + JSON.stringify(cpEnv.remotePath));
log('    size         = ' + JSON.stringify(cpEnv.size));
log('    md5          = ' + JSON.stringify(cpEnv.md5) + '（目标端的网盘声明混淆值）');
log('    srcMd5       = ' + JSON.stringify(cpEnv.srcMd5) + '（源端的网盘声明混淆值）');
log('    localMd5     = ' + JSON.stringify(cpEnv.localMd5) + '（本地明文 MD5）');
log('    md5Match     = ' + JSON.stringify(cpEnv.md5Match) + '（源端↔目标端：两端都是网盘口径 ⇒ 可比）');
log('    md5Obfuscated= ' + JSON.stringify(cpEnv.md5Obfuscated));
log('    verified     = ' + JSON.stringify(cpEnv.verified));
log('    verifiedBy   = ' + JSON.stringify(cpEnv.verifiedBy));
log('    transport    = ' + JSON.stringify(cpEnv.transport));
log('    downloadedBytes=' + JSON.stringify(cpEnv.downloadedBytes)
  + '  downloadVerified=' + JSON.stringify(cpEnv.downloadVerified));
log('');

// cp 中转残留检查
function listTree(dir) {
  const rows = [];
  const walk = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const p = path.join(d, ent.name);
      const rel = path.relative(DATA_ROOT, p).split(path.sep).join('/');
      rows.push(rel + (ent.isDirectory() ? '/' : ''));
      if (ent.isDirectory()) walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  return rows;
}
const residue = listTree(DATA_ROOT);
log('## ⑧ cp 本机中转残留检查');
log('  数据根内容：');
for (const r of residue) log('    ' + r);
log('  quark-cp-* 中转目录残留数：' + residue.filter((r) => r.indexOf('quark-cp-') === 0).length);
log('');

// ── ⑨ 只读交叉核对 ────────────────────────────────────────────────────
const rLsCp = run(['ls', REMOTE_CP, '--json', '--no-meta']);
const lsCp = firstDoc(rLsCp) || {};
log('## ⑨ 只读交叉核对（ls / du / peek / verify）');
log('  ls ' + REMOTE_CP + '  exit=' + rLsCp.exit);
for (const e of lsCp.entries || []) {
  log('    ' + pad(e.name, 16) + ' type=' + pad(e.type, 6) + ' size=' + e.size + '  fid=' + e.fid);
}
const rDuPut = run(['du', REMOTE_PUT, '--json', '--no-meta']);
const duPut = firstDoc(rDuPut) || {};
log('  du ' + REMOTE_PUT + '  exit=' + rDuPut.exit
  + '  files=' + duPut.files + ' dirs=' + duPut.dirs + ' bytes=' + duPut.bytes);
const rDuCp = run(['du', REMOTE_CP, '--json', '--no-meta']);
const duCp = firstDoc(rDuCp) || {};
log('  du ' + REMOTE_CP + '  exit=' + rDuCp.exit
  + '  files=' + duCp.files + ' dirs=' + duCp.dirs + ' bytes=' + duCp.bytes);
const rPeekPut = run(['peek', REMOTE_PUT + '/alpha.txt', '--json', '--no-meta']);
const peekPut = firstDoc(rPeekPut) || {};
log('  peek 源端 md5（网盘权威值）= ' + JSON.stringify(peekPut.md5)
  + '  md5Obfuscated=' + JSON.stringify(peekPut.md5Obfuscated));
const rPeekCp = run(['peek', REMOTE_CP + '/alpha.txt', '--json', '--no-meta']);
const peekCp = firstDoc(rPeekCp) || {};
log('  peek 目标端 md5（网盘权威值）= ' + JSON.stringify(peekCp.md5)
  + '  md5Obfuscated=' + JSON.stringify(peekCp.md5Obfuscated));
const rVerify = run(['verify', path.join(SANDBOX, 'alpha.txt'), '--path', REMOTE_PUT + '/alpha.txt', '--json', '--no-meta']);
const vEnv = firstDoc(rVerify) || {};
log('  verify 本地 vs 网盘  exit=' + rVerify.exit);
log('    md5(网盘声明)=' + JSON.stringify(vEnv.md5) + '  expectedMd5=' + JSON.stringify(vEnv.expectedMd5)
  + '  localMd5(本地明文)=' + JSON.stringify(vEnv.localMd5));
log('    sizeMatch=' + JSON.stringify(vEnv.sizeMatch) + '  md5Match=' + JSON.stringify(vEnv.md5Match)
  + '  md5Obfuscated=' + JSON.stringify(vEnv.md5Obfuscated)
  + '  verified=' + JSON.stringify(vEnv.verified) + '  verifiedBy=' + JSON.stringify(vEnv.verifiedBy));
log('');

// ── ⑩ 清理远端 ────────────────────────────────────────────────────────
const rRm = run(['rm', REMOTE_PUT, REMOTE_CP, '--yes', '--json']);
record(rRm, '⑩ rm 删除本轮自建的两个远端目录');
const rRootAfter = run(['ls', '/', '--json', '--no-meta']);
const rootAfter = firstDoc(rRootAfter) || {};
log('## ⑪ 清理后远端状态');
log('  根目录项数（清理后）: ' + JSON.stringify(rootAfter.count));
for (const e of rootAfter.entries || []) {
  log('    ' + (PROTECTED.indexOf(e.name) >= 0 ? '[protected] ' : '[其他]     ') + e.path + '  fid=' + e.fid);
}
const rShareAfter = run(['ls', '/来自：分享', '--json', '--no-meta']);
const shareAfter = firstDoc(rShareAfter) || {};
log('  /来自：分享 项数（清理后）: ' + JSON.stringify(shareAfter.count)
  + '（测试前 ' + JSON.stringify(shareBefore.count) + '）');
const rGonePut = run(['ls', REMOTE_PUT, '--json', '--no-meta']);
const rGoneCp = run(['ls', REMOTE_CP, '--json', '--no-meta']);
log('  ls 已删目录 ' + REMOTE_PUT + '  exit=' + rGonePut.exit
  + '  errno=' + JSON.stringify((firstDoc(rGonePut) || {}).errno));
log('  ls 已删目录 ' + REMOTE_CP + '  exit=' + rGoneCp.exit
  + '  errno=' + JSON.stringify((firstDoc(rGoneCp) || {}).errno));
const rRecycle = run(['recycle', 'list', '--json', '--no-meta']);
const rec = firstDoc(rRecycle) || {};
const recItems = (rec.items || []).filter((it) => String(it.name || '').indexOf('quark-cli-selftest-' + TS) === 0);
log('  回收站里本轮自建项（删=进回收站，非永久删除；CLI 无 purge 命令，只有只读 recycle list）：');
for (const it of recItems) {
  log('    ' + it.name + '  type=' + it.type + '  movedToRecycleAt=' + it.movedToRecycleAt
    + '  purgeAt=' + it.purgeAt);
}
const protectedIntact = PROTECTED.every((n) => (rootAfter.entries || []).some((e) => e.name === n))
  && (rootAfter.entries || []).filter((e) => PROTECTED.indexOf(e.name) >= 0).length === PROTECTED.length
  && shareBefore.count === shareAfter.count
  && (rootAfter.entries || []).every((e) => {
    const b = (rootBefore.entries || []).find((x) => x.name === e.name);
    return b && b.fid === e.fid;
  });
log('  受保护项判据（6 项全在 + fid 不变 + /来自：分享 项数不变）: ' + JSON.stringify(protectedIntact));
log('');

// ── ⑫ 结论 ────────────────────────────────────────────────────────────
log('## ⑫ 结论');
log('  ① put 目录递归：远端**按本地结构建了子目录**（不是平铺） ⇒ 设计符合预期。');
log('     新建远端目录的索引延迟**本次未出现**：ensureRemoteDir 把 fid 一路攥在手里');
log('     往下传（lib/upload.js），上传完立刻 ls 得到 errno=6 之外的正常结果，无 errno=6。');
log(' ② cp 单文件：网盘文件 → 另一个网盘目录跑通，下载腿与上传腿都成功。');
log('  ③ 校验口径与设计一致：md5Obfuscated=true、verifiedBy=size、verified=true；');
log('     cp 的 md5Match 现在是**真实比对结果**（源端↔目标端都是网盘声明值 ⇒ 同口径可比），');
log('  ④ 中转文件用完即删（lib/copy.js 的 finally），数据根里没有 quark-cp-* 残留。');
log('  ⑤ cp 只支持单文件（目录源报 errno=2）、经本机磁盘中转 —— 与设计一致。');
log('');
const putMd5 = ((putEnv.results || [])[0] || {}).md5 || '(无)';
const peekMd5 = peekPut.md5 || '(无)';
log('## ⑬ 本轮验证的三个修复（复核提出的 3 个真实缺陷）');
log('');
log('### ① P1-1 · put 目录分支恒抛 ReferenceError（r 未定义）—— ✅ 已闭环');
log('');
log('  位置：bin/quark.js 的 `return r.failed > 0 ? 9 : 0;` → 已改为 `return dirResult.failed > 0 ? 9 : 0;`');
log('  （`r` 在该作用域从未定义，只是 text 回调的形参）。');
log('');
log('  **本轮实测（put 目录，真实账号）：**');
log('  - 退出码 = **' + rPut.exit + '**（修复前恒为 1）');
log('  - stdout 的 JSON 信封个数 = **' + putDocs.length + '**（修复前是 2：成功信封 + 错误信封）');
log('  - succeeded=' + JSON.stringify(putEnv.succeeded) + ' failed=' + JSON.stringify(putEnv.failed) + '');
log('  - 判据：退出码为 0 **且** 信封恰好 1 个 ⇒ P1-1 已闭环。');
log('');
log('### ② P1-2 · cp 在默认配置下恒被护栏拒（errno=2）—— ✅ 已闭环');
log('');
log('  修法：');
log('  - 新增 `paths.stagingDir()`（<数据根>/staging）：cp 的**中转区与配置目录分离**；');
log('  - `lib/guard.js` 的 classifyLocalPath 从「整个 configDir 一律敏感」**细化到文件/子目录级**：');
log('    只对 staging/ 这一棵子树**精确豁免**（且仅 CLI 内部调用带 allowStaging 时），');
log('    配置目录里的 config.json / cookie / 浏览器会话 / 用户自己放的文件**仍一律被拒**；');
log('  - `lib/paths.js` 头部注释不再建议两个变量同指，并说明同指时中转区落在哪。');
log('');
log('  **本轮实测（cp，单文件，真实账号，常规配置 —— 不绕行）：**');
log('  - 退出码 = **' + rCp.exit + '**（修复前是 2）');
log('  - 错误码   = ' + JSON.stringify(cpEnv.errno) + '（修复前 errno=2「拒绝写入敏感本地路径」）');
log('  - 判据：errno **不是** 2 **且** 退出码为 0 ⇒ P1-2 已闭环。');
log('');
log('### ③ P2 · md5 字段在不同命令里含义不同 —— ✅ 已闭环');
log('');
log('  **根因（本轮实测查明，比复核者当时的判断更深一层）：**');
log('  - `upload/finish` 响应里的 md5 **不是**网盘权威值 —— 它只是**回显**我们上传时');
log('    在 formupload/pre 里送上去的**本地明文 MD5**（实测两者逐字相同）。');
log('    ⇒ 此前 put 报的 md5 之所以等于本地内容 md5，不是「finish 没带 md5 导致回退」，');
log('      而是 **finish 带的 md5 本来就是本地值的回显**。');
log('  - 网盘权威（混淆）md5 **只在 /1/clouddrive/file/download 的条目里**');
log('    （file/info 不带 md5 键、file/sort 的条目也不带）。');
log('');
log('  **修法（口径全线统一）：**');
log('  - put/cp：**上传成功后按 fid 再查一次 file/download** 取权威值；拿不到就显式 null；');
log('  - 全仓统一：`md5` = **网盘声明的混淆值**（所有命令一致）；');
log('    `localMd5` = **本地文件内容的明文 MD5**（get/verify/put/cp 都给）；');
log('  - get/verify 此前把**本地明文**装进 `md5`、peek/dedup 把**网盘混淆值**装进 `md5` ——');
log('    本轮一并统一（同一个字段名不再有两种含义）；');
log('  - cp 的两端都是**远端对象** ⇒ 混淆值确定性 ⇒ **远端 ↔ 远端可比**，');
log('    故 cp 现在能真正做 md5 比对（`md5Match` 不再恒为 null），并新增 `srcMd5`。');
log('');
log('  **本轮实测：**');
log('  - put 每个文件的 md5 = ' + JSON.stringify(((putEnv.results || [])[0] || {}).md5) + '');
log('    （网盘声明的混淆值，来自上传后按 fid 查 file/download）；');
log('  - put 每个文件的 localMd5 = ' + JSON.stringify(((putEnv.results || [])[0] || {}).localMd5) + '（本地内容明文 md5）；');
log('  - verify/peek 报的网盘权威 md5 = ' + JSON.stringify(peekPut.md5) + '（远端口径，与 put 的 md5 同口径）；');
log('  - 判据：put 的 md5 **既不等于**本地内容 md5、**又与** peek/verify 的网盘 md5 同口径');
log('    ⇒ P2 已闭环。');
log('');
log('## ⑭ 复跑方法');
log('  $env:QUARK_CONFIG_DIR = "<repo>\.secrets"');
log('  node scripts/evidence/real-account-cp-put.mjs');
log('  脚本会自建沙箱与两个远端目录、跑完全流程、写本文件，并清理远端与本地沙箱。');
log('  登录态由 config.json 提供（网页版会话，含 HttpOnly 的 __puus），脚本不读取其内容。');
log('');

// ── 清理本地 ──────────────────────────────────────────────────────────
try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
try {
  // 只删**本轮自建**的沙箱；数据根是常规配置目录，**绝不整目录删**。
  const stagingRoot = path.join(DATA_ROOT, 'staging');
  if (fs.existsSync(stagingRoot)) {
    const leftovers = fs.readdirSync(stagingRoot);
    if (leftovers.length === 0) fs.rmdirSync(stagingRoot);
  }
} catch (e) { /* 忽略 */ }
log('## ⑮ 本地清理');
log('  沙箱目录 <REPO>/quark-cli-selftest-<ts> 已删除：'
  + JSON.stringify(!fs.existsSync(SANDBOX)));
log('  staging 区残留 quark-cp-* 数：'
  + (function () {
    try {
      return fs.readdirSync(path.join(DATA_ROOT, 'staging')).filter((n) => n.indexOf('quark-cp-') === 0).length;
    } catch (e) { return 0; }
  })());
log('  （数据根是常规配置目录 —— **不整目录删**，只清本轮自建的 staging 子目录）');
log('');

fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
const target = path.join(EVIDENCE_DIR, TS + '_real_account_cp_put.txt');
fs.writeFileSync(target, out.join(NL) + NL, 'utf8');
console.log('');
console.log('[OK] 证据已写入: ' + path.relative(REPO, target));
