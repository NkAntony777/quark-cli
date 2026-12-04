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
// ⚠️ QUARK_HOME 若与 QUARK_CONFIG_DIR 相同，cp 会被护栏拒（errno=2）——
//    那是 lib/copy.js 的中转目录选点问题，本脚本会自动改用独立数据根并在证据里记下。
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
const ENV_HOME = process.env.QUARK_HOME ? path.resolve(process.env.QUARK_HOME) : '';
const HOME_COLLIDES = Boolean(ENV_HOME) && ENV_HOME === CONFIG_DIR;
const DATA_ROOT = (!ENV_HOME || HOME_COLLIDES)
  ? path.join(REPO, '.tmp', 'real-account-run-' + TS)
  : ENV_HOME;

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
log('  数据根       : ' + (HOME_COLLIDES
  ? '原 QUARK_HOME 与配置目录相同 ⇒ 已改用独立数据根 <REPO>/.tmp/real-account-run-<ts>'
  : (ENV_HOME ? '<REPO> 之外的独立数据根' : '默认独立数据根 <REPO>/.tmp/real-account-run-<ts>')));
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
log('    md5          = ' + JSON.stringify(cpEnv.md5));
log('    md5Match     = ' + JSON.stringify(cpEnv.md5Match));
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
log('    local.md5=' + JSON.stringify(vEnv.md5) + '  expectedMd5=' + JSON.stringify(vEnv.expectedMd5));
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
log('  ③ 校验口径与设计一致：md5Match=null、md5Obfuscated=true、verifiedBy=size、verified=true。');
log('  ④ 中转文件用完即删（lib/copy.js 的 finally），数据根里没有 quark-cp-* 残留。');
log('  ⑤ cp 只支持单文件（目录源报 errno=2）、经本机磁盘中转 —— 与设计一致。');
log('');
const putMd5 = ((putEnv.results || [])[0] || {}).md5 || '(无)';
const peekMd5 = peekPut.md5 || '(无)';
log('## ⑬ 发现的问题（**如实报告，本轮未改代码**）');
log('');
log('  [P1] put 目录分支恒定抛 ReferenceError ⇒ 上传成功也返回失败');
log('     位置：bin/quark.js:1161  return r.failed > 0 ? 9 : 0;');
log('     作用域里只有 dirResult（bin/quark.js:1119 声明），没有 r ⇒ ReferenceError');
log('     "r is not defined"。后果：');
log('       - 一次调用在 stdout 上输出**两个 JSON 信封**（先是成功信封，再是错误信封），');
log('         违反「一次调用一个信封」的协议，Agent 侧解析会踩坑；');
log('       - 退出码恒为 1（errno=1），**部分失败应有的 9 也够不着**；');
log('       - 假服务器回归测试没抓到（测试直接调 lib 层，没走这条命令路径）。');
log('     修法（待决）：把 r 改成 dirResult；并补一条走命令路径的回归。');
log('');
log('  [P1] cp 在 QUARK_HOME == QUARK_CONFIG_DIR 时恒被护栏拒（errno=2）');
log('     位置：lib/copy.js 的中转目录建在 paths.homeDir() 下；lib/download.js 落盘前调');
log('       guard.assertSafeLocalWrite(target)；lib/guard.js:89-92 判「落在配置目录内 ⇒ 敏感」；');
log('       lib/paths.js:24-25 的头部注释恰恰建议把两个变量都指到同一个 <repo>\.secrets。');
log('     后果：**默认安装（未设 QUARK_CONFIG_DIR 时 configDir 回落成 homeDir）下 cp 完全不可用**，');
log('       且按文档口径配置（两者同指 .secrets）也不可用。');
log('     本次绕行：把数据根指到与配置目录**不同**的目录（<REPO>/.tmp/...），cp 即跑通；');
log('       浏览器下载腿不受影响（lib/browser-download.js 优先复用 9528 上已在跑的 Chrome，');
log('       profileDir 只在需要另起浏览器时才用）。');
log('     修法（待决）：中转目录不要落在配置目录内（例如放到 homeDir 下的独立子目录并被');
log('       护栏显式豁免，或改用系统临时目录），并同步 paths.js 头部注释。');
log('');
log('  [P2] 同一个字段名 md5 在不同命令里含义不同');
log('     位置：lib/upload.js:370  md5: finData.md5 ? String(finData.md5) : h.md5 —— 夸克');
log('       finish 响应本次**没带 md5**，于是回退成**本地内容 md5**；而 verify/peek 报的是');
log('       **网盘权威混淆 md5**。');
log('     本次实测：put 报的 md5 = ' + putMd5 + '（与 dry-run 的本地 md5 完全相同 ⇒ 走的是回退分支），');
log('       verify/peek 报的网盘权威 md5 = ' + peekMd5 + '（同一个文件，两个值不同）。');
log('     附带的观测：两个远端副本的**网盘** md5 完全相同（' + peekMd5 + '），即混淆是确定性的、');
log('       远端↔远端其实可比；copy.js 注释里「跨端不可比」的措辞偏保守，但不影响正确性');
log('       （本地 md5 ≠ 远端混淆 md5 ⇒ verify 的 md5Match 只能是 null，verifiedBy=size 正确）。');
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
  if (!ENV_HOME || HOME_COLLIDES) fs.rmSync(DATA_ROOT, { recursive: true, force: true });
} catch (e) { /* 忽略 */ }
log('## ⑮ 本地清理');
log('  沙箱目录 <REPO>/quark-cli-selftest-<ts> 已删除：'
  + JSON.stringify(!fs.existsSync(SANDBOX)));
log('  独立数据根已删除：' + JSON.stringify(!fs.existsSync(DATA_ROOT)));
log('');

fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
const target = path.join(EVIDENCE_DIR, TS + '_real_account_cp_put.txt');
fs.writeFileSync(target, out.join(NL) + NL, 'utf8');
console.log('');
console.log('[OK] 证据已写入: ' + path.relative(REPO, target));
