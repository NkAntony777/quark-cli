// lib/dedup.js — 网盘重复文件检测（**只检测，不删除**）
//
// 这是什么：
//   扫网盘，把「内容相同」的文件聚成簇，报告能回收多少字节。
//   **本模块不下载文件、不删除任何东西** —— 只用列表接口 + 元数据判定。
//
// 为什么这么设计：
//   ① **两阶段**：阶段 1（粗筛）只按 size 分组，**零额外请求**；
//      只有 size 相同的候选才进阶段 2（精算）去取元数据。
//      大盘上绝大多数文件 size 不同 ⇒ 精算只覆盖很小一部分。
//   ② **不下载字节**：判定"同内容"只需要元数据里的 md5，不需要读文件内容。
//
// ⚠️ **网盘 md5 的真相（2026-12-04 真实账号实测 7 个文件）**：
//   - 网盘声明的 md5 **不是文件内容的明文 MD5**：实测 7 个文件全部
//     declared_md5 !== computed_md5（本地重算），
//     且 md5(md5_hex) 与 md5(md5_raw) 也都不等于真实值。
//   - 但它**是内容派生的、且跨路径稳定**：两个**内容相同、名字不同**的文件
//     （dup-a.txt / dup-b.txt，上传到不同目录）声明的 md5 **完全相同**；
//     同一文件连续两次取下载元数据，md5 也相同。
//   ⇒ **可以用它做「同内容分组」的判据**（同内容 ⇒ 同 md5）；
//     **不能**用它验证「下载到的字节是否与网盘声明一致」
//     （那是混淆值 vs 明文 MD5 的比较，必然不等）。
//   ⇒ 本模块只用它**分组**，绝不用它**校验字节**；也不下载文件。
//
// ⚠️ **默认保留策略只是启发式，不保证符合用户意图**：
//   pickKeepers 默认按「路径最短」保留一份 —— 但**短路径可能是**自动整理产生的
//   副本，**长路径才可能是**用户手动归档的原件。
//   删之前必须先 dry-run 确认「保留的是哪一份」。

"use strict";

const filesLib = require("./files");
const { REMOTE_MD5_OBFUSCATED } = require("./api");

const DEFAULT_ROOT = "/";
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_FILES = 20000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
/** 取元数据时的批量大小（file/download 的 fids 一次传多个）。 */
const MD5_BATCH = 50;

/**
// 构造带 errno 的错误。
// @param {number} errno
// @param {string} message
// @returns {Error}
 */
function err(errno, message) {
  const e = new Error(message);
  e.errno = errno;
  return e;
}

/**
// 遍历目录树，收集所有文件。
// @param {object} client
// @param {object} rootResolved filesLib.resolvePath 的结果
// @param {object} opts {maxDepth, maxFiles, concurrency}
// @returns {Promise<{files: object[], scannedDirs: number, failedDirs: object[], partial: boolean}>}
 */
async function walkTree(client, rootResolved, opts) {
  const maxDepth = opts.maxDepth;
  const maxFiles = opts.maxFiles;
  const concurrency = Math.max(1, opts.concurrency);
  const files = [];
  const failedDirs = [];
  let scannedDirs = 0;
  let partial = false;

  let queue = [
    { fid: rootResolved.fid, path: filesLib.joinPath(rootResolved.segments), depth: 0 },
  ];
  while (queue.length) {
    const batch = queue.splice(0, concurrency);
    const results = await Promise.all(
      batch.map(async (d) => {
        try {
          const listing = await filesLib.listByFid(client, d.fid, {});
          return { dir: d, listing };
        } catch (e) {
          return { dir: d, error: e };
        }
      })
    );
    for (const r of results) {
      if (r.error) {
        // 目录读不到 ⇒ 这一支没扫完，必须如实标 partial（否则用户以为扫干净了）
        failedDirs.push({
          path: r.dir.path,
          error: r.error && r.error.message ? String(r.error.message) : String(r.error),
          errno: r.error && r.error.errno !== undefined ? Number(r.error.errno) : null,
        });
        partial = true;
        continue;
      }
      scannedDirs += 1;
      for (const e of r.listing.entries) {
        const full = r.dir.path === "/" ? "/" + e.name : r.dir.path + "/" + e.name;
        if (e.dir) {
          if (r.dir.depth + 1 > maxDepth) {
            partial = true;
            continue;
          }
          queue.push({ fid: e.fid, path: full, depth: r.dir.depth + 1 });
        } else {
          files.push({
            path: full,
            name: e.name,
            size: Number.isFinite(Number(e.size)) ? Number(e.size) : null,
            mtime: e.updatedAt === undefined ? null : e.updatedAt,
            fid: e.fid,
          });
          if (files.length >= maxFiles) partial = true;
        }
      }
    }
    if (files.length >= maxFiles) {
      partial = true;
      break;
    }
  }
  return { files, scannedDirs, failedDirs, partial };
}

/**
// 取候选文件的声明 md5（**只取元数据，不下载内容**）。
// @param {object} client
// @param {object[]} files
// @returns {Promise<{map: Map<string,string>, failed: number}>}
 */
async function fetchMd5s(client, files) {
  const map = new Map();
  let failed = 0;
  for (let i = 0; i < files.length; i += MD5_BATCH) {
    const chunk = files.slice(i, i + MD5_BATCH);
    let list = [];
    try {
      list = await client.fileDownload({ fids: chunk.map((f) => f.fid) });
    } catch {
      // 取不到元数据 ⇒ 这一批无法精确分组，如实计数（不假装判定过）
      failed += chunk.length;
      continue;
    }
    for (const d of Array.isArray(list) ? list : []) {
      if (!d) continue;
      const fid = d.fid === undefined || d.fid === null ? "" : String(d.fid);
      const md5 = d.md5 ? String(d.md5) : "";
      if (fid && md5) map.set(fid, md5);
    }
  }
  return { map, failed };
}

/**
// 扫描网盘，找重复文件（**只检测，不删除**）。
//
// opts:
//   root {string}            扫描根目录（默认 "/"）
//   maxDepth {number}        最大目录深度（默认 12）
//   maxFiles {number}        最大文件数（默认 20000）
//   concurrency {number}     列目录并发（默认 4）
//   maxDownloadBytes {number} 字节级校验的字节上限（默认 32 MiB；本模块不下载，故不消耗）
//
// @param {object} client
// @param {object} opts
// @returns {Promise<object>} {root, scannedFiles, scannedDirs, failedDirs, partial,
//                             clusters, clusterCount, duplicateFiles, wastedBytes,
//                             sizeOnlyWastedBytes, obfFacts}
 */
async function scanDuplicates(client, opts = {}) {
  const root = opts.root ? String(opts.root) : DEFAULT_ROOT;
  const maxDepth =
    Number.isFinite(Number(opts.maxDepth)) && Number(opts.maxDepth) >= 0
      ? Math.floor(Number(opts.maxDepth))
      : DEFAULT_MAX_DEPTH;
  const maxFiles =
    Number.isFinite(Number(opts.maxFiles)) && Number(opts.maxFiles) > 0
      ? Math.floor(Number(opts.maxFiles))
      : DEFAULT_MAX_FILES;
  const concurrency =
    Number.isFinite(Number(opts.concurrency)) && Number(opts.concurrency) > 0
      ? Math.floor(Number(opts.concurrency))
      : DEFAULT_CONCURRENCY;
  const maxDownloadBytes =
    Number.isFinite(Number(opts.maxDownloadBytes)) && Number(opts.maxDownloadBytes) > 0
      ? Math.floor(Number(opts.maxDownloadBytes))
      : DEFAULT_MAX_DOWNLOAD_BYTES;

  const rootResolved = await filesLib.resolvePath(client, root, {});
  if (!rootResolved.isDir) {
    throw err(2, "扫描根路径必须是目录：" + filesLib.joinPath(rootResolved.segments));
  }
  const walk = await walkTree(client, rootResolved, { maxDepth, maxFiles, concurrency });

  // 阶段 1（粗筛）：按 size 分组，**零额外请求**
  const bySize = new Map();
  for (const f of walk.files) {
    if (f.size === null || !Number.isFinite(f.size)) continue;
    const key = String(f.size);
    if (!bySize.has(key)) bySize.set(key, []);
    bySize.get(key).push(f);
  }

  // 阶段 2（精算）：只有 size 相同的候选才去取元数据（md5）
  const candidates = [];
  let sizeOnlyWastedBytes = 0;
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    candidates.push.apply(candidates, group);
    sizeOnlyWastedBytes += (group.length - 1) * group[0].size;
  }
  const md5s = await fetchMd5s(client, candidates);

  // 同 size + 同 md5 ⇒ 同内容（依据见模块头注释）
  const clusterMap = new Map();
  for (const f of candidates) {
    const md5 = md5s.map.get(f.fid) || "";
    if (!md5) continue; // 没有 md5 就无法判定内容相同 —— 不聚簇，也不假装相同
    const key = String(f.size) + ":" + md5;
    if (!clusterMap.has(key)) {
      clusterMap.set(key, { size: f.size, md5, files: [] });
    }
    clusterMap.get(key).files.push(f);
  }

  const clusters = [];
  let duplicateFiles = 0;
  let wastedBytes = 0;
  for (const g of clusterMap.values()) {
    if (g.files.length < 2) continue;
    const wasted = (g.files.length - 1) * g.size;
    duplicateFiles += g.files.length - 1;
    wastedBytes += wasted;
    clusters.push({ size: g.size, md5: g.md5, files: g.files, wasted });
  }
  clusters.sort((a, b) => b.wasted - a.wasted || (a.md5 < b.md5 ? -1 : (a.md5 > b.md5 ? 1 : 0)));

  return {
    root: filesLib.joinPath(rootResolved.segments),
    scannedFiles: walk.files.length,
    scannedDirs: walk.scannedDirs,
    failedDirs: walk.failedDirs,
    partial: walk.partial || md5s.failed > 0,
    clusters,
    clusterCount: clusters.length,
    duplicateFiles,
    wastedBytes,
    sizeOnlyWastedBytes,
    obfFacts: {
      remoteMd5Obfuscated: REMOTE_MD5_OBFUSCATED === true,
      usedFor: "同内容分组（同内容 ⇒ 同 md5，且跨路径稳定）",
      notFor: "校验下载字节（网盘声明的 md5 是混淆值，不是明文 MD5）",
      bytesDownloaded: 0,
      maxDownloadBytes,
      note:
        "2026-12-04 真实账号实测 7 个文件：declared_md5 !== computed_md5；" +
        "但两个内容相同、名字不同的文件声明的 md5 完全相同。",
    },
  };
}

/**
// 归一化策略参数。
// @param {object} opts
// @returns {{kind: string, path: string}}
 */
function normalizeStrategy(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const raw = typeof o.strategy === "string" ? o.strategy : "";
  if (raw && raw.charAt(0) === "/") return { kind: "path", path: raw };
  if (typeof o.path === "string" && o.path.charAt(0) === "/") {
    return { kind: "path", path: o.path };
  }
  if (raw === "oldest" || raw === "newest" || raw === "shortest") {
    return { kind: raw, path: "" };
  }
  return { kind: "shortest", path: "" };
}

/**
// 选一个「保留哪一份」。
// @param {object[]} files
// @param {object} strategy {kind, path}
// @returns {object|null}
 */
function chooseKeep(files, strategy) {
  if (!files.length) return null;
  const byPath = (a, b) => (a.path.length - b.path.length) || (a.path < b.path ? -1 : (a.path > b.path ? 1 : 0));
  if (strategy.kind === "path") {
    const hit = files.find((f) => f.path === strategy.path);
    // 指定路径不在簇内 ⇒ 回退 shortest（并让调用方知道没命中）
    return hit || files.slice().sort(byPath)[0];
  }
  if (strategy.kind === "oldest") {
    const withTime = files.filter((f) => f.mtime !== null && f.mtime !== undefined);
    if (withTime.length) {
      return withTime.slice().sort((a, b) => (Number(a.mtime) - Number(b.mtime)) || byPath(a, b))[0];
    }
    return files.slice().sort(byPath)[0];
  }
  if (strategy.kind === "newest") {
    const withTime = files.filter((f) => f.mtime !== null && f.mtime !== undefined);
    if (withTime.length) {
      return withTime.slice().sort((a, b) => (Number(b.mtime) - Number(a.mtime)) || byPath(a, b))[0];
    }
    return files.slice().sort(byPath)[0];
  }
  return files.slice().sort(byPath)[0];
}

/**
// 给每一簇挑出「保留哪一份、哪些可以删」（**只算，不删**）。
//
// 策略：
//   shortest（默认）保留路径最短的；
//   oldest 保留时间最早的；newest 保留时间最新的；
//   显式路径（以 "/" 开头）保留那一份 —— 不在簇内时回退 shortest。
//
// ⚠️ 默认策略只是启发式，**不保证符合用户意图**
//   （短路径可能是自动整理产生的副本，长路径才可能是用户手动归档的原件）。
//   删之前必须先 dry-run 确认保留的是哪一份。
//
// @param {object[]} clusters
// @param {object} opts {strategy, path}
// @returns {object[]} 每簇加上 {keep, keepPath, removable, removableCount, strategy}
 */
function pickKeepers(clusters, opts = {}) {
  const strategy = normalizeStrategy(opts);
  const list = Array.isArray(clusters) ? clusters : [];
  return list.map((c) => {
    const files = Array.isArray(c.files) ? c.files.slice() : [];
    const keep = chooseKeep(files, strategy);
    const removable = keep ? files.filter((f) => f !== keep) : files.slice();
    return Object.assign({}, c, {
      keep,
      keepPath: keep ? keep.path : null,
      removable,
      removableCount: removable.length,
      strategy: strategy.kind,
    });
  });
}

module.exports = {
  DEFAULT_ROOT,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_FILES,
  DEFAULT_CONCURRENCY,
  DEFAULT_MAX_DOWNLOAD_BYTES,
  scanDuplicates,
  pickKeepers,
};
