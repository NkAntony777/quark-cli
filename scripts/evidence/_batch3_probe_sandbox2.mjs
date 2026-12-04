// TEMP SCRIPT (batch3 forensics) - 沙箱取证**第二轮**（只读 + 在沙箱内）。
//
// 上一轮留下两个待澄清点：
//   ① file/move 批量返回 {task_id, finish:true}，但目标目录列举为空 ——
//      是"移动没生效"还是"列表索引延迟"（已知新建/移动后有 4~6 秒延迟）？
//   ② archive/preview_tree 的响应键是 file_list / file_struct / total_file_count，
//      上一轮按 list/files 取所以读到 0；且响应里有 finish 字段（可能是异步）。
//
// 本轮：等待后复查目标目录；用正确的键读 file_list；轮询 finish。
// 另外补测：同内容不同名的两个文件，经 file/download 取到的**声明 md5** 是否相同。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.QUARK_CONFIG_DIR = path.join(REPO, '.secrets');
process.env.QUARK_HOME = path.join(REPO, '.secrets');

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const config = require(path.join(REPO, 'lib', 'config.js'));
const { createClient } = require(path.join(REPO, 'lib', 'api.js'));
const filesLib = require(path.join(REPO, 'lib', 'files.js'));

const cred = config.resolveCredentials('default', process.env);
const client = createClient({ cookie: cred.cookie, userAgent: cred.userAgent, apiBase: cred.apiBase });
const SANDBOX = '/quark-cli-selftest-batch3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lines = [];
lines.push('# batch3 沙箱取证第二轮（真实账号 · 只读复查 + 沙箱内）');
lines.push('# probe_time_utc: ' + new Date().toISOString());
lines.push('# node: ' + process.version);
lines.push('');

lines.push('### ① 批量移动是否真的生效（等待索引延迟后复查）');
try {
  const moved = await filesLib.resolvePath(client, SANDBOX + '/moved', {});
  const listing = await filesLib.listByFid(client, moved.fid, {});
  lines.push('  /moved 现有条目: ' + JSON.stringify(listing.entries.map((e) => ({ name: e.name, size: e.size, fid: e.fid }))));
  lines.push('  => ' + (listing.entries.length >= 2
    ? '批量移动**生效**（上一轮读到空列表是列表索引延迟，不是失败）'
    : '目标目录仍为空（需要再查）'));
  const root = await filesLib.listByFid(client, '0', {});
  const stillInRoot = root.entries.filter((e) => e.name === 'dup-a.txt' || e.name === 'dup-b.txt');
  lines.push('  源目录仍残留同名文件: ' + JSON.stringify(stillInRoot.map((e) => e.name)) + '（应为空）');
} catch (e) {
  lines.push('  FAILED ' + (e && e.message));
}
lines.push('');

lines.push('### ② archive/preview_tree：用正确的键读，并轮询 finish');
try {
  const listing = await filesLib.listByFid(client, '0', {});
  const zip = listing.entries.find((e) => e.name === 'probe-archive.zip');
  if (zip) {
    const r = await client.request({
      method: 'POST',
      path: '/1/clouddrive/archive/preview_tree',
      body: { fid: zip.fid, path_no: 0, pwd: '', remember_pwd: false, _page: 1, _size: 50 },
    });
    const d = r.data || {};
    lines.push('  data_keys: ' + JSON.stringify(Object.keys(d)));
    lines.push('  finish: ' + JSON.stringify(d.finish));
    lines.push('  archive_id: ' + (d.archive_id ? '(present)' : '(absent)'));
    lines.push('  total_file_count: ' + JSON.stringify(d.total_file_count));
    lines.push('  total_file_size: ' + JSON.stringify(d.total_file_size));
    const fl = Array.isArray(d.file_list) ? d.file_list : [];
    lines.push('  file_list 成员数: ' + fl.length);
    for (const it of fl.slice(0, 20)) {
      lines.push('    member: ' + JSON.stringify({
        name: it.file_name || it.name, size: it.size, dir: it.dir, path_no: it.path_no,
      }));
    }
    if (d.file_struct) lines.push('  file_struct_shape: ' + (typeof d.file_struct === 'object' ? JSON.stringify(d.file_struct).slice(0, 400) : String(d.file_struct)));
  } else {
    lines.push('  （根目录未找到 probe-archive.zip —— 可能已被移入 /moved）');
  }
} catch (e) {
  lines.push('  FAILED errno=' + (e && e.errno) + ' remoteCode=' + (e && e.remoteCode) + ' ' + (e && e.message));
}
lines.push('');

lines.push('### ③ 同内容不同名 → file/download 声明 md5 是否相同（dedup 判定边界）');
try {
  const moved = await filesLib.resolvePath(client, SANDBOX + '/moved', {});
  const listing = await filesLib.listByFid(client, moved.fid, {});
  const rows = [];
  for (const e of listing.entries.filter((x) => x.name && x.name.startsWith('dup-'))) {
    const list = await client.fileDownload({ fids: [e.fid] });
    const hit = (list || []).find((d) => d && (d.download_url || d.downloadUrl));
    rows.push({ name: e.name, size: hit ? Number(hit.size) : null, md5: hit && hit.md5 ? String(hit.md5) : null });
  }
  for (const r of rows) lines.push('  ' + r.name + ' size=' + r.size + ' declared_md5=' + r.md5);
  if (rows.length === 2) {
    lines.push('  md5_equal: ' + (rows[0].md5 === rows[1].md5));
    lines.push('  size_equal: ' + (rows[0].size === rows[1].size));
  }
  lines.push('  （本 CLI 的 dedup **不以**网盘 md5 为依据 —— 见 docs 里的取舍说明）');
} catch (e) {
  lines.push('  FAILED ' + (e && e.message));
}
lines.push('');

console.log(lines.join('\n'));
