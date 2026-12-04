// lib/stats.js — 容量统计：quota（账号配额）/ du（目录占用）
//
// quota 的依据：`GET /1/clouddrive/member`（**已实测**，见 docs/evidence/）。
// 实测字段语义：
//   total_capacity / use_capacity      → 权威字节数
//   secret_total_capacity / secret_use_capacity → 与上面**同值**的另一个别名
//   member_type                         → 会员等级
//   acc_status                          → 账号状态（0 = 正常）
//   ⚠️ **member 响应里没有 nickname / nick_name 字段** —— 夸克 Web 端不返回昵称，
//      所以本 CLI 的 username **恒为空字符串**（不编造、不从别处猜）。
//
// du 的依据：`GET /1/clouddrive/file/sort` 递归下钻（lib/files.js 的 walkTree）。
// ⚠️ **du 统计的是"目录里各文件的 size 之和"，不是磁盘占用**：
//    夸克的 size 是文件字节数，目录本身 size 为 0；不做块对齐/稀疏文件修正。

"use strict";

const filesLib = require("./files");

/**
 * 构造带 errno 的错误。
 * @param {number} errno
 * @param {string} message
 * @returns {Error}
 */
function makeErr(errno, message) {
  const e = new Error(message);
  e.errno = errno;
  return e;
}

/**
 * 账号配额。
 * @param {object} client
 * @returns {Promise<object>} { total, used, free, ratio, username, memberType }
 */
async function quota(client) {
  const m = await client.member();
  const total = Number(m && m.total_capacity);
  const used = Number(m && m.use_capacity);
  if (!Number.isFinite(total) || !Number.isFinite(used)) {
    throw makeErr(14, "夸克 member 接口没有返回容量字段（接口结构可能已变更）");
  }
  const free = Math.max(0, total - used);
  const ratio = total > 0 ? (used / total) * 100 : 0;
  return {
    total,
    used,
    free,
    ratio: Number(ratio.toFixed(2)),
    // 夸克 member 不返回昵称 —— 如实给空串，不编造
    username: "",
    memberType: m && m.member_type ? String(m.member_type) : "",
  };
}

/**
 * 目录占用统计（递归）。
 *
 * @param {object} client
 * @param {object} opts
 *   path {string} 起始路径（默认 "/"）
 *   depth {number} 最大深度（默认 8）
 *   top {number} 返回最大的 N 个子目录（0 = 不返回明细）
 *   maxFiles {number} 遍历上限（默认 20000）
 * @returns {Promise<object>} { path, files, dirs, bytes, top[], truncated }
 */
async function du(client, opts = {}) {
  const pathArg = String(opts.path || "/");
  const depth = Number(opts.depth) > 0 ? Number(opts.depth) : 8;
  const top = Number(opts.top) > 0 ? Number(opts.top) : 0;
  const maxFiles = Number(opts.maxFiles) > 0 ? Number(opts.maxFiles) : 20000;

  const resolved = await filesLib.resolvePath(client, pathArg, {});
  const startPath = filesLib.joinPath(resolved.segments);

  // 逐层下钻累加：每个目录用 file/sort 列出条目（分页由 listByFid 处理）。
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let truncated = false;
  const children = [];

  async function walk(fid, prefix, level) {
    if (level > depth) {
      truncated = true;
      return 0;
    }
    const listing = await filesLib.listByFid(client, fid, { pageSize: filesLib.DEFAULT_PAGE_SIZE });
    let subBytes = 0;
    for (const e of listing.entries) {
      const full = prefix ? prefix + "/" + e.name : "/" + e.name;
      if (e.dir) {
        dirs += 1;
        const inner = await walk(e.fid, full, level + 1);
        subBytes += inner;
        children.push({ path: full, bytes: inner });
      } else {
        files += 1;
        const size = Number.isFinite(e.size) ? e.size : 0;
        bytes += size;
        subBytes += size;
      }
      if (files >= maxFiles) {
        truncated = true;
        return subBytes;
      }
    }
    return subBytes;
  }

  const selfBytes = await walk(resolved.fid, resolved.segments.length ? startPath : "", 0);

  const result = {
    path: startPath,
    files,
    dirs,
    bytes: selfBytes,
    truncated,
  };
  if (top) {
    children.sort((a, b) => b.bytes - a.bytes);
    result.top = children.slice(0, top).map((c) => ({ path: c.path, bytes: c.bytes }));
  }
  return result;
}

module.exports = { quota, du };
