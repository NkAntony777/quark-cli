// TEMP SCRIPT (batch3 forensics) - **沙箱内**的写操作取证。
//
// 只在本轮自建的沙箱目录 /quark-cli-selftest-batch3 内活动；绝不碰用户目录。
// 回答三个问题：
//   ① file/move 的 filelist 数组能否**批量**移动（organize 的执行路径）？
//   ② archive/preview_tree 能否在**不下载**压缩包的前提下列出成员？
//   ③ 同内容不同名的两个文件，网盘声明 md5 是否相同（dedup 判定依据的边界）？
//
// 纪律：脚本**不删除**任何东西（沙箱也留给用户自己决定）；所有产物路径都会打印出来。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(REPO, '.secrets');
process.env.QUARK_HOME = path.join(REPO, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));
const filesLib = require(path.join(REPO, 'lib', 'files.js'));
const writeOps = require(path.join(REPO, 'lib', 'write-ops.js'));
const uploadLib = require(path.join(REPO, 'lib', 'upload.js'));

const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });

const SANDBOX = '/quark-cli-selftest-batch3';
const TMP = path.join(REPO, '.tmp', 'batch3');
fs.mkdirSync(TMP, { recursive: true });

const lines = [];
lines.push('# batch3 沙箱写操作取证（真实账号 · 只在自建沙箱目录内）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version);
lines.push('# 沙箱目录: ' + SANDBOX + '（本轮自建；脚本**不删除**任何对象，产物路径见文末）');
lines.push('# 纪律：不碰 /来自：分享、来自：云收藏、夸克网盘使用指南.*、夸克精选壁纸等用户目录。');
lines.push('');

/** 造一个最小 ZIP（store 方式，无压缩）—— 只为验证 archive/preview_tree。 */
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data, 'utf8');
    const crc = zlib.crc32 ? zlib.crc32(data) : crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, end]);
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

// ── 准备沙箱 ─────────────────────────────────────────────────────
lines.push('### 步骤 0  建沙箱目录');
try {
  const d = await writeOps.makeDir(client, { path: SANDBOX, confirm: true, waitVisible: true });
  lines.push('  mkdir: ' + JSON.stringify(d));
} catch (e) {
  lines.push('  mkdir FAILED: ' + (e && e.message));
}
lines.push('');

// ── 造测试文件并上传 ─────────────────────────────────────────────
const dupContent = 'quark-cli batch3 duplicate-probe content\n'.repeat(40);
const localA = path.join(TMP, 'dup-a.txt');
const localB = path.join(TMP, 'dup-b.txt');
const localZip = path.join(TMP, 'probe-archive.zip');
fs.writeFileSync(localA, dupContent, 'utf8');
fs.writeFileSync(localB, dupContent, 'utf8');   // 内容完全相同、名字不同
fs.writeFileSync(localZip, makeZip([
  { name: 'readme.txt', data: 'hello from zip\n' },
  { name: 'dir/nested.txt', data: 'nested\n' },
]), 'binary');
lines.push('### 步骤 1  上传测试文件（同内容不同名 + 一个 zip）');
const uploaded = [];
for (const [local, name] of [[localA, 'dup-a.txt'], [localB, 'dup-b.txt'], [localZip, 'probe-archive.zip']]) {
  try {
    const r = await uploadLib.uploadFile({
      client, localPath: local, remoteDir: SANDBOX,
      confirm: true, resume: false, stateDir: path.join(REPO, '.tmp', 'batch3-state'),
    });
    uploaded.push(r.remoteName);
    lines.push('  put ' + path.basename(local) + ' -> ' + r.remoteDir + '/' + r.remoteName +
      '  size=' + r.size + '  md5=' + (r.md5 || '(none)'));
  } catch (e) {
    lines.push('  put ' + path.basename(local) + ' FAILED: ' + (e && e.message));
  }
}
lines.push('');

// ── ① 批量移动 ──────────────────────────────────────────────────
lines.push('### ①  POST /1/clouddrive/file/move 批量（filelist 多元素）');
try {
  // 先把两个 dup 文件都解析成 fid
  const fids = [];
  for (const n of uploaded.filter((x) => x && x.startsWith('dup-'))) {
    const res = await filesLib.resolvePath(client, SANDBOX + '/' + n, {});
    fids.push({ name: n, fid: res.fid });
  }
  lines.push('  源文件: ' + JSON.stringify(fids));
  if (fids.length >= 2) {
    // 目标目录先建出来
    const target = SANDBOX + '/moved';
    await writeOps.makeDir(client, { path: target, confirm: true, waitVisible: true });
    const dst = await filesLib.resolvePath(client, target, {});
    const r = await client.request({
      method: 'POST',
      path: '/1/clouddrive/file/move',
      body: {
        action_type: 1,
        to_pdir_fid: dst.fid,
        filelist: fids.map((x) => x.fid),
        exclude_fids: [],
      },
    });
    lines.push('  批量 move 响应: ' + JSON.stringify(r.data || {}));
    const after = await filesLib.listByFid(client, dst.fid, {});
    lines.push('  目标目录现有条目: ' + JSON.stringify(after.entries.map((e) => e.name)));
  }
} catch (e) {
  lines.push('  批量 move FAILED: errno=' + (e && e.errno) + ' ' + (e && e.message));
}
lines.push('');

// ── ② archive/preview_tree ──────────────────────────────────────
lines.push('### ②  POST /1/clouddrive/archive/preview_tree（不下载压缩包列成员）');
try {
  const zipName = uploaded.find((x) => x && x.endsWith('.zip'));
  if (zipName) {
    const res = await filesLib.resolvePath(client, SANDBOX + '/' + zipName, {});
    const r = await client.request({
      method: 'POST',
      path: '/1/clouddrive/archive/preview_tree',
      body: { fid: res.fid, path_no: 0, pwd: '', remember_pwd: false, _page: 1, _size: 50 },
    });
    const d = r.data || {};
    lines.push('  data_keys: ' + JSON.stringify(Object.keys(d)));
    const list = Array.isArray(d.list) ? d.list : (Array.isArray(d.files) ? d.files : []);
    lines.push('  成员数: ' + list.length);
    for (const it of list.slice(0, 10)) {
      lines.push('    member: ' + JSON.stringify({
        name: it.file_name || it.name, size: it.size, dir: it.dir, path_no: it.path_no,
      }));
    }
    if (d.metadata) lines.push('  metadata: ' + JSON.stringify(d.metadata));
  } else {
    lines.push('  （zip 上传失败，跳过）');
  }
} catch (e) {
  lines.push('  preview_tree FAILED: errno=' + (e && e.errno) + ' remoteCode=' + (e && e.remoteCode) + ' ' + (e && e.message));
}
lines.push('');

// ── ③ 同内容不同名的 md5 ────────────────────────────────────────
lines.push('### ③  同内容不同名 → 网盘声明 md5 是否相同（dedup 判定边界）');
try {
  const rows = [];
  for (const n of uploaded.filter((x) => x && x.startsWith('dup-'))) {
    const res = await filesLib.resolvePath(client, SANDBOX + '/' + n, {});
    const list = await client.fileDownload({ fids: [res.fid] });
    const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
    rows.push({ name: n, size: hit ? Number(hit.size) : null, md5: hit && hit.md5 ? String(hit.md5) : null });
  }
  for (const r of rows) lines.push('  ' + r.name + ' size=' + r.size + ' md5=' + r.md5);
  if (rows.length === 2) {
    lines.push('  md5_equal: ' + (rows[0].md5 === rows[1].md5));
    lines.push('  => ' + (rows[0].md5 === rows[1].md5
      ? '同内容 → 同 md5（本次样本）。**但它不是明文 MD5**（见前一份取证），' +
        '因此本 CLI 仍**不把它当去重依据**（无法区分"同内容"与"同 md5 但内容不同"）。'
      : '同内容 → 不同 md5（路径相关混淆，与百度同款）⇒ 更不能当去重依据。'));
  }
} catch (e) {
  lines.push('  FAILED ' + (e && e.message));
}
lines.push('');

lines.push('### 产物路径清单（本脚本**不删除**，交用户决定）');
lines.push('  网盘沙箱目录: ' + SANDBOX);
lines.push('  本地临时目录: ' + TMP);
lines.push('  本地上传状态: ' + path.join(REPO, '.tmp', 'batch3-state'));

console.log(lines.join('\n'));
