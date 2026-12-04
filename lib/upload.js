// lib/upload.js — 文件上传（put）
//
// 端点依据（bundle 原文 + **真实账号实测**，证据见
// docs/evidence/2026-12-04T03-00-00Z_write_endpoints.txt）：
//
//   ① POST /1/clouddrive/file/formupload/pre
//      body { sha1, md5, pdir_fid, size, file_name, format_type, l_updated_at, l_created_at }
//      → data{ task_id, upload_id, obj_key, upload_url, bucket, upload_auth?, callback?, ... }
//
//   ② OSS 直传（**不是夸克 API，是阿里云 OSS**）
//      POST <upload_url>，multipart 表单：
//        key / policy / OSSAccessKeyId / success_action_status=200 / signature / callback / file
//      → HTTP 200，响应头带 x-oss-* （供 ③ 用）
//
//   ③ POST /1/clouddrive/file/upload/auth
//      body { task_id, auth_info, auth_meta }
//      auth_meta 由 OSS 响应头拼成（x-oss-xxx: 值，换行分隔）
//
//   ④ POST /1/clouddrive/file/upload/finish
//      body { obj_key, task_id }
//      → data{ fid, pdir_fid, size, md5, file_name, finish:true }
//
// 实测踩出来的三件事（决定了本实现的形态）：
//
// ① **服务端按上传模式给不同字段**：`upload_id` 前缀 `form-`（表单上传）才带
//    `upload_auth` + `callback`；前缀 `rapid-`（快速上传）**不带**。
//    ⇒ 调用方必须先看前缀再决定要不要直传 OSS，不能假设字段总在。
// ② **OSS 端点就是 `upload_url`**（如 https://ul-sz.pds.quark.cn），实测可达；
//    `bucket` 是 OSS 的 bucket 名（ccp-sz3-sz-…），不是域名的一部分。
// ③ **`upload/auth` 不是上传链路的必需环节**：实测它要 `uploadId` 参数，
//    而该参数不在 pre 响应里也不在 OSS 响应头里 ⇒ 走不通。
//    但 `upload/finish` **不依赖它**就能成功（实测 finish:true、文件真落盘）。
//    ⇒ 本实现把 ③ 标为**可选**：能拿到 uploadId 就调，拿不到就跳过（并如实说明）。
//
// 断点续传：分片大小取 `metadata.part_size`（实测 4 MiB），已传分片记在
// 同一份 checkpoint 文件里（落盘目录的 .quark-upload-<hash>.json）。
// ⚠️ 夸克的 OSS 直传是**整表单单次 POST**（不是分片 multipart），
//    所以"断点续传"只能做到**文件级**（已完成的文件不重传），
//    **不是**分片级 —— 这一点如实写在这里，不假装是分片续传。

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;

/**
 * 构造带 errno 的错误。
 * @param {number} errno
 * @param {string} message
 * @param {object} [extra]
 * @returns {Error}
 */
function makeErr(errno, message, extra) {
  const e = new Error(message);
  e.errno = errno;
  if (extra && typeof extra === "object") Object.assign(e, extra);
  return e;
}

/**
 * 猜文件的 format_type（夸克用它做分类）。
 * @param {string} filePath
 * @returns {string}
 */
function guessFormatType(filePath) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  const map = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".xml": "application/xml",
    ".html": "text/html",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".zip": "application/zip",
    ".rar": "application/vnd.rar",
    ".gz": "application/gzip",
    ".tar": "application/x-tar",
    ".bin": "application/octet-stream",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * 算文件的 md5 与 sha1（一次读完，避免大文件读两遍）。
 * @param {string} filePath
 * @returns {Promise<{md5: string, sha1: string, size: number}>}
 */
async function hashFile(filePath) {
  const buf = await fs.promises.readFile(filePath);
  return {
    md5: crypto.createHash("md5").update(buf).digest("hex"),
    sha1: crypto.createHash("sha1").update(buf).digest("hex"),
    size: buf.length,
  };
}

/**
 * 取网盘**权威** md5（/1/clouddrive/file/download 声明的那个混淆值）。
 *
 * ⚠️ 为什么不能直接用 upload/finish 响应里的 md5：
 *    实测（2026-12-04 真实账号，证据见 docs/evidence/2026-12-04T08-43-22Z_real_account_cp_put.txt
 *    与 docs/evidence/ 下同日的 md5 取源探针）—— finish 响应里的 md5 **只是回显**我们
 *    在 formupload/pre 里送上去的**本地明文 MD5**（两者逐字相同）⇒ 它**不是**网盘权威值。
 *    网盘权威 md5 **只出现在 /1/clouddrive/file/download 的条目里**
 *    （file/info 不带 md5 键、file/sort 的条目也不带）。
 *    ⇒ 上传成功后要按 fid 再查一次 file/download；查不到就如实报 null。
 *
 * @param {object} client
 * @param {string[]} fids
 * @returns {Promise<Map<string,string>>} fid → 网盘权威 md5（查不到的 fid 不在 map 里）
 */
async function fetchRemoteMd5s(client, fids) {
  const out = new Map();
  const ids = (fids || []).map(String).filter(Boolean);
  if (!ids.length) return out;
  try {
    const list = await client.fileDownload({ fids: ids });
    for (const d of Array.isArray(list) ? list : []) {
      if (!d) continue;
      const fid = d.fid === undefined || d.fid === null ? "" : String(d.fid);
      const md5 = d.md5 ? String(d.md5) : "";
      if (fid && md5) out.set(fid, md5);
    }
  } catch {
    // 取不到就当没有 —— 调用方据此把 md5 报成 null（未知）。
    // **不抛、不猜、不回退成本地明文 md5**（那正是 P2 要消灭的歧义）。
  }
  return out;
}

/**
 * 取单个 fid 的网盘权威 md5（拿不到就是 null）。
 * @param {object} client
 * @param {string} fid
 * @returns {Promise<string|null>}
 */
async function resolveRemoteMd5(client, fid) {
  const id = String(fid || "");
  if (!id) return null;
  const map = await fetchRemoteMd5s(client, [id]);
  return map.get(id) || null;
}

/**
 * checkpoint 文件路径（断点续传用；文件级）。
 * @param {string} dir
 * @param {string} key
 * @returns {string}
 */
function checkpointPath(dir, key) {
  const h = crypto.createHash("sha1").update(String(key)).digest("hex").slice(0, 16);
  return path.join(dir, ".quark-upload-" + h + ".json");
}

/**
 * 读 checkpoint。
 * @param {string} p
 * @returns {object|null}
 */
async function readCheckpoint(p) {
  try {
    const raw = await fs.promises.readFile(p, "utf8");
    const j = JSON.parse(raw);
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

/**
 * 写 checkpoint（原子写）。
 * @param {string} p
 * @param {object} data
 */
async function writeCheckpoint(p, data) {
  const tmp = p + ".tmp-" + process.pid;
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8" });
  await fs.promises.rename(tmp, p);
}

/**
 * 把 OSS 响应头拼成 upload/auth 要的 auth_meta。
 *
 * 格式（bundle 里 upload/auth 的调用点）：
 *   "x-oss-date:<值>\n" 开头，其余 x-oss-* 头以 "key:value\n" 追加
 * @param {Headers} headers
 * @returns {string}
 */
function buildAuthMeta(headers) {
  const parts = [];
  for (const [k, v] of headers) {
    if (/^x-oss-/i.test(k)) parts.push(k + ":" + v);
  }
  return parts.join("\n");
}

/**
 * 上传一个本地文件到网盘。
 *
 * @param {object} opts
 *   client {object}
 *   localPath {string} 本地文件
 *   remoteDir {string} 远端目录（网盘内路径，默认 "/"）
 *   remoteName {string} 远端文件名（默认取本地文件名）
 *   confirm {boolean} 必须为 true（写操作闸门）
 *   dryRun {boolean}
 *   resume {boolean} 断点续传（文件级）
 *   stateDir {string} checkpoint 目录（默认系统临时目录）
 *   fetchImpl {function}（测试注入）
 *   onProgress {function}
 * @returns {Promise<object>}
 */
async function uploadFile(opts = {}) {
  const client = opts.client;
  const localPath = String(opts.localPath || "");
  if (!localPath) {
    throw makeErr(2, "缺少本地文件路径。用法: quark put <本地文件> [远端目录] [--yes]");
  }

  // 护栏（lib/guard.js）：拒绝上传凭证类本地文件。
  // ⚠️ allowStaging：仅 cp 的内部中转腿用 true（上传源文件在 staging 区）；
  //    用户可见的 `quark put` 走默认 false ⇒ 配置目录里的文件仍被拒。
  const guard = require("./guard");
  guard.assertSafeLocalUpload(localPath, undefined, { allowStaging: opts.allowStaging === true });

  let st;
  try {
    st = await fs.promises.stat(localPath);
  } catch {
    throw makeErr(6, "本地文件不存在：" + localPath);
  }
  if (st.isDirectory()) {
    // ⚠️ 这里**不是**"quark put 不支持目录"——
    // 目录递归上传走的是 uploadDirectory()（见本文件下方），
    // 由 CLI 层遍历目录逐个上传。
    // 走到这个分支 = 调用方把**目录**传给了**单文件**的上传函数
    // （例如 lib/copy.js 的 cp 中转腿）⇒ 明确报错，别静默当成空文件。
    throw makeErr(2, "目标是目录：单文件上传只接受文件（目录请用 quark put <本地目录> 的递归上传）");
  }

  const remoteDir = String(opts.remoteDir || "/");
  const remoteName = String(opts.remoteName || path.basename(localPath));
  const stateDir = opts.stateDir || os.tmpdir();

  if (opts.dryRun === true) {
    const h = await hashFile(localPath);
    return {
      dryRun: true,
      local: localPath,
      remoteDir,
      remoteName,
      size: h.size,
      // dry-run：远端还没上传 ⇒ 远端权威 md5 显式为 null
      md5: null,
      localMd5: h.md5,
      sha1: h.sha1,
    };
  }
  if (opts.confirm !== true) {
    throw makeErr(2, "上传会写入网盘，需要显式确认：请加 --yes");
  }

  const h = await hashFile(localPath);
  await fs.promises.mkdir(stateDir, { recursive: true });
  // checkpoint 的 key 默认用「本地路径|远端目录|远端名」——
  // 但 **cp 场景**下本地文件是临时下载出来的（文件名每次都变），
  // 拿它当 key 会让断点续传永远命中不了 ⇒ 允许调用方传一个**稳定 key**。
  const cp = checkpointPath(stateDir, opts.checkpointKey || (localPath + "|" + remoteDir + "|" + remoteName));

  // 断点续传：checkpoint 里已有"已完成"的记录，就不再重传。
  if (opts.resume === true) {
    const saved = await readCheckpoint(cp);
    if (saved && saved.md5 === h.md5 && saved.fid) {
      // 断点续传：文件**已经在远端**（fid 已知）⇒ 照样能取到网盘权威 md5
      const resumedMd5 = await resolveRemoteMd5(client, saved.fid);
      return {
        resumed: true,
        local: localPath,
        remoteDir,
        remoteName,
        fid: saved.fid,
        size: h.size,
        md5: resumedMd5,
        md5Obfuscated: Boolean(resumedMd5),
        bytes: h.size,
        chunks: 0,
        localMd5: h.md5,
        transport: "resumed",
      };
    }
  }

  // 定位远端目录 fid
  //
  // ⚠️ **remoteDirFid 可选**：目录递归上传时，新建的目录有**索引延迟**
  // （实测约 4 秒才出现在 file/sort 里）—— 若此时再走 resolvePath()，
  // 会因为"列表里还看不到"而误报 errno=6（路径不存在）。
  // 所以递归上传自己**攥着 fid** 一路传下来，不回头查列表。
  const filesLib = require("./files");
  let dir;
  if (opts.remoteDirFid) {
    dir = { fid: String(opts.remoteDirFid), isDir: true, entry: null, segments: [] };
  } else {
    dir = await filesLib.resolvePath(client, remoteDir, {});
    if (!dir.isDir) {
      throw makeErr(2, "远端目标不是目录：" + remoteDir);
    }
  }

  // ① pre
  const pre = await client.formUploadPre({
    sha1: h.sha1,
    md5: h.md5,
    pdirFid: dir.fid,
    size: h.size,
    fileName: remoteName,
    formatType: guessFormatType(localPath),
  });
  const taskId = String(pre.task_id || "");
  const uploadId = String(pre.upload_id || "");
  if (!taskId) {
    throw makeErr(14, "夸克上传预检没有返回 task_id（接口结构可能已变更）");
  }
  const isForm = uploadId.indexOf("form-") === 0;
  const uploadAuth = pre.upload_auth || null;

  let ossStatus = null;
  let authMeta = "";
  let authCalled = false;

  // ② rapid 模式：服务端会直接 finish，不需要 OSS 直传。
  //    form 模式：必须直传 OSS。
  if (isForm) {
    if (!uploadAuth || !uploadAuth.auth_key || !uploadAuth.policy || !uploadAuth.key_id) {
      throw makeErr(
        14,
        "夸克要求表单上传（upload_id=" + uploadId + "），但响应里没有 upload_auth" +
          "（auth_key/policy/key_id 缺失）—— 上传协议可能已变更。"
      );
    }
    const buf = await fs.promises.readFile(localPath);
    const fd = new FormData();
    fd.append("key", String(pre.obj_key || ""));
    fd.append("policy", String(uploadAuth.policy || ""));
    fd.append("OSSAccessKeyId", String(uploadAuth.key_id || ""));
    fd.append("success_action_status", "200");
    fd.append("signature", String(uploadAuth.auth_key || ""));
    if (pre.callback && pre.callback.callbackUrl) {
      fd.append("callback", Buffer.from(JSON.stringify(pre.callback), "utf8").toString("base64"));
    }
    fd.append("file", new Blob([buf]), remoteName);

    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    let res;
    try {
      res = await fetchImpl(String(pre.upload_url || ""), { method: "POST", body: fd });
    } catch (e) {
      throw makeErr(
        10,
        "OSS 直传失败：" + (e && e.cause && e.cause.code ? e.cause.code + "/" + e.cause.message : e && e.message),
        { stage: "oss" }
      );
    }
    ossStatus = res.status;
    if (ossStatus !== 200) {
      let body = "";
      try { body = (await res.text()).slice(0, 300); } catch { /* 读不到就算了 */ }
      throw makeErr(10, "OSS 直传被拒绝（HTTP " + ossStatus + "）：" + body, { stage: "oss" });
    }
    authMeta = buildAuthMeta(res.headers || new Headers());
    if (opts.onProgress) {
      try { opts.onProgress({ bytes: buf.length, total: buf.length, chunks: 1 }); } catch { /* 忽略 */ }
    }
  }

  // ③ upload/auth（可选：需要 uploadId，而实测拿不到 → 跳过，如实说明）
  //    实测：不调它 upload/finish 也能成功（文件真落盘）。
  if (authMeta) {
    try {
      await client.request({
        method: "POST",
        path: "/1/clouddrive/file/upload/auth",
        body: { task_id: taskId, auth_info: pre.auth_info, auth_meta: authMeta, upload_id: uploadId },
      });
      authCalled = true;
    } catch (e) {
      // 非致命：finish 不依赖它。如实记录，不静默。
      authCalled = false;
    }
  }

  // ④ finish
  const fin = await client.uploadFinish({ objKey: pre.obj_key, taskId });
  const finData = fin || {};
  const uploaded = finData.finish !== false && Boolean(finData.fid);
  if (!uploaded) {
    throw makeErr(4, "夸克上传收尾未确认成功（finish=" + String(finData.finish) + "）", {
      taskId,
      stage: "finish",
    });
  }

  // ⚠️ **md5 字段口径统一（2026-12-04 P2 修复 · 真实账号实测校准）**：
  //   - `md5` **只放网盘权威混淆值**（/file/download 声明的那个）；拿不到就是 **null**。
  //   - `localMd5` 放**本地文件内容**的明文 MD5。
  //   ⇒ 同一个字段名在**所有命令**里只装一种东西
  //     （此前：put 报本地值、get/verify 报本地值、peek/dedup 报网盘值 —— 三种含义）。
  //
  // ⚠️ **实测发现（重要）**：`upload/finish` 响应里的 md5 **不是**网盘权威值 ——
  //   它只是**回显**我们在 `formupload/pre` 里送上去的**本地明文 MD5**（实测逐字相同）
  //   ⇒ 绝不能拿它当权威值。网盘权威 md5 **只在 /file/download 的条目里**
  //   ⇒ 上传成功后按 fid 再查一次（查不到就 null，不猜、不回退本地值）。
  // ⚠️ **远端↔远端可比**（混淆是确定性的：同内容 ⇒ 同网盘 md5，实测两个远端副本完全相同）；
  //   不可比的只有「本地明文 md5 vs 网盘混淆 md5」这一对。
  const remoteMd5 = opts.resolveRemoteMd5 === false
    ? null
    : await resolveRemoteMd5(client, finData.fid);

  const result = {
    local: localPath,
    remoteDir,
    remoteName,
    md5: remoteMd5,
    md5Obfuscated: Boolean(remoteMd5),
    localMd5: h.md5,
    fid: String(finData.fid || ""),
    pdirFid: String(finData.pdir_fid || dir.fid),
    size: Number.isFinite(Number(finData.size)) ? Number(finData.size) : h.size,
    sha1: h.sha1,
    bytes: h.size,
    chunks: 1,
    transport: isForm ? "oss-form" : "rapid",
    resumed: false,
    // upload/auth 走不通（实测缺 uploadId），但 finish 不依赖它 —— 如实标注。
    hashRegistered: authCalled,
  };
  await writeCheckpoint(cp, {
    local: localPath, remoteDir, remoteName, md5: h.md5, size: h.size, fid: result.fid, at: Date.now(),
  });
  return result;
}

// ── 目录递归上传（夸克上传链只支持单文件，由 CLI 层遍历目录）──────────

/**
 * 确保远端目录链存在（按需创建），返回 { fid, path, created }。
 *
 * 为什么自己建目录而不是直接调 lib/write-ops.js 的 makeDir：
 *   - makeDir 会**轮询等目录可见**（索引延迟约 4 秒）—— 递归上传要建很多目录，
 *     逐个等 4 秒不可接受；
 *   - 更关键：新目录**列表里还看不到**时，后续按路径查会误报 errno=6。
 *     本函数把 fid 一路攥在手里往下传（配合 uploadFile 的 remoteDirFid）。
 *
 * 创建参数与 write-ops.makeDir 完全一致（dir_init_lock:false）：
 *   true 建出来的是"上传暂存用的锁定占位目录"，不出现在列表里 —— 不能用。
 *
 * @param {object} client
 * @param {string} dirPath 网盘内目录路径（"" / "/" = 根目录，不做任何创建）
 * @param {object} [opts] { cache: Map<string,string> } 同一次调用内的 fid 缓存
 * @returns {Promise<{fid: string, path: string, created: string[]}>}
 */
async function ensureRemoteDir(client, dirPath, opts = {}) {
  const filesLib = require("./files");
  const segs = filesLib.pathSegments(dirPath);
  if (!segs.length) {
    return { fid: filesLib.ROOT_FID, path: "/", created: [] };
  }
  const cache = opts.cache instanceof Map ? opts.cache : new Map();
  const created = [];
  let fid = filesLib.ROOT_FID;
  const walked = [];
  for (const seg of segs) {
    walked.push(seg);
    const key = walked.join("/");
    if (cache.has(key)) {
      fid = cache.get(key);
      continue;
    }
    // 先查父目录列表（已存在就复用 —— 幂等，不重复建）
    const listing = await filesLib.listByFid(client, fid, {});
    const hit = listing.entries.find((e) => e.name === seg && e.dir);
    if (hit) {
      cache.set(key, hit.fid);
      fid = hit.fid;
      continue;
    }
    const r = await client.request({
      method: "POST",
      path: "/1/clouddrive/file",
      body: {
        pdir_fid: fid,
        file_name: seg,
        dir_path: "",
        // ⚠️ 必须 false：true 建出来的是上传暂存用的锁定占位目录（不出现在列表里）。
        dir_init_lock: false,
      },
    });
    const data = r.data || {};
    const newFid = String(data.fid || "");
    if (!newFid) {
      throw makeErr(14, "夸克建目录接口没有返回 fid（接口结构可能已变更）");
    }
    cache.set(key, newFid);
    created.push("/" + walked.join("/"));
    fid = newFid;
  }
  return { fid, path: filesLib.joinPath(segs), created };
}

/**
 * 遍历本地目录，收集**文件**（不递归进符号链接，避免环路）。
 *
 * @param {string} dir 本地目录
 * @param {object} [opts] { maxFiles, skip: function(relPath): boolean }
 * @returns {Promise<{files: Array<{abs: string, rel: string, size: number}>, total: number, truncated: boolean}>}
 */
async function listLocalFiles(dir, opts = {}) {
  const maxFiles = opts.maxFiles || 0;
  const files = [];
  let truncated = false;

  async function walk(absDir, relPrefix) {
    if (truncated) return;
    let entries;
    try {
      entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch (e) {
      throw makeErr(6, "读取本地目录失败：" + absDir + "（" + (e && e.message) + "）");
    }
    // 目录项先按名字排序 ⇒ 输出顺序稳定（可复现、可对照）
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (truncated) return;
      const abs = path.join(absDir, ent.name);
      const rel = relPrefix ? relPrefix + "/" + ent.name : ent.name;
      if (ent.isDirectory()) {
        await walk(abs, rel);
        continue;
      }
      if (!ent.isFile()) continue; // 符号链接 / 设备文件：跳过（防环路、防止读坏块）
      if (typeof opts.skip === "function" && opts.skip(rel)) continue;
      let st;
      try {
        st = await fs.promises.stat(abs);
      } catch {
        continue;
      }
      if (maxFiles && files.length >= maxFiles) {
        truncated = true;
        return;
      }
      files.push({ abs, rel, size: st.size });
    }
  }

  await walk(path.resolve(dir), "");
  return { files, total: files.length, truncated };
}

/**
 * **目录递归上传**：夸克的上传链只支持**单文件**，由 CLI 层遍历目录逐个上传。
 *
 * 语义与单文件 put 保持一致：
 *   - --dry-run：只报计划（含每个文件的 size 与校验字段），不发任何写请求；
 *   - 缺 --yes：在**任何网络请求之前**就拒绝（errno=2）；
 *   - --resume：命中 checkpoint 的文件不重传（文件级，与单文件 put 同口径）。
 *
 * @param {object} opts
 *   client {object}
 *   localDir {string} 本地目录
 *   remoteDir {string} 远端目标目录（本地目录会**映射到它下面**）
 *   confirm {boolean} 必须 true
 *   dryRun {boolean}
 *   resume {boolean}
 *   stateDir {string} checkpoint 目录
 *   maxFiles {number} 遍历上限
 *   fetchImpl {function}
 *   onProgress {function}
 * @returns {Promise<object>} { total, succeeded, failed, bytes, results[] }
 */
async function uploadDirectory(opts = {}) {
  const client = opts.client;
  const localDir = String(opts.localDir || "");
  if (!localDir) {
    throw makeErr(2, "缺少本地目录。用法: quark put <本地目录> [远端目录] [--yes]");
  }

  // 护栏（lib/guard.js）：目录里的**每个文件**都要过敏感文件检查。
  // 先扫一遍再决定要不要传 —— 命中就直接拒（fail fast），
  // 避免"传了一半才发现后面有 .env"。
  const guard = require("./guard");
  const listing = await listLocalFiles(localDir, { maxFiles: opts.maxFiles });
  const sensitive = [];
  for (const f of listing.files) {
    const c = guard.classifyLocalPath(f.abs);
    if (c.sensitive) sensitive.push({ rel: f.rel, reason: c.reason });
  }
  if (sensitive.length) {
    const first = sensitive[0];
    const e = new Error(
      "拒绝上传含敏感文件的目录：" + localDir + "（" + sensitive.length + " 个命中：" +
        first.rel + " —— " + first.reason + "）。" +
        "上传会把它复制到网盘（可被分享/他人下载），等于凭证外泄。"
    );
    e.errno = 2;
    e.reason = "sensitive-local-upload";
    e.sensitive = sensitive;
    throw e;
  }

  const remoteDir = String(opts.remoteDir || "/");
  const baseRemote = remoteDir.replace(/\\/g, "/").replace(/\/+$/, "") || "/";

  if (opts.dryRun === true) {
    const results = [];
    let bytes = 0;
    for (const f of listing.files) {
      const h = await hashFile(f.abs);
      bytes += h.size;
      results.push({
        local: f.abs,
        rel: f.rel,
        remotePath: (baseRemote === "/" ? "" : baseRemote) + "/" + f.rel,
        size: h.size,
        // dry-run：远端还没上传 ⇒ 远端权威 md5 显式为 null
        md5: null,
        localMd5: h.md5,
        sha1: h.sha1,
        dryRun: true,
        ok: true,
      });
    }
    return {
      dryRun: true,
      localDir: path.resolve(localDir),
      remoteDir: baseRemote,
      total: results.length,
      succeeded: 0,
      failed: 0,
      bytes,
      truncated: listing.truncated,
      results,
    };
  }

  // 写闸门：在**任何网络请求之前**拒绝（与单文件 put 同口径）。
  if (opts.confirm !== true) {
    throw makeErr(2, "上传会写入网盘，需要显式确认：请加 --yes");
  }

  const stateDir = opts.stateDir || os.tmpdir();
  await fs.promises.mkdir(stateDir, { recursive: true });
  const cache = new Map();
  const results = [];
  let succeeded = 0;
  let failed = 0;
  let bytes = 0;

  for (const f of listing.files) {
    const relDir = path.dirname(f.rel).replace(/\\/g, "/");
    const targetDir = relDir === "." || relDir === ""
      ? baseRemote
      : (baseRemote === "/" ? "" : baseRemote) + "/" + relDir;
    try {
      const dir = await ensureRemoteDir(client, targetDir, { cache });
      const r = await uploadFile({
        client,
        localPath: f.abs,
        remoteDir: targetDir,
        remoteName: path.basename(f.rel),
        remoteDirFid: dir.fid,
        confirm: true,
        resume: opts.resume === true,
        stateDir,
        fetchImpl: opts.fetchImpl,
        onProgress: opts.onProgress,
        // 权威 md5 **批量取**（下面一次性问 file/download）——
        // 逐个文件问会把请求数翻倍（每个文件都多一次 file/download）。
        resolveRemoteMd5: false,
      });
      succeeded += 1;
      bytes += Number(r.size || f.size);
      results.push({
        local: f.abs,
        rel: f.rel,
        remotePath: (targetDir === "/" ? "" : targetDir) + "/" + path.basename(f.rel),
        fid: r.fid,
        size: r.size,
        // 权威 md5 在下面批量回填（这里先留 null）
        md5: null,
        md5Obfuscated: false,
        localMd5: r.localMd5 || null,
        sha1: r.sha1,
        resumed: r.resumed === true,
        transport: r.transport,
        ok: true,
      });
    } catch (e) {
      failed += 1;
      results.push({
        local: f.abs,
        rel: f.rel,
        remotePath: (targetDir === "/" ? "" : targetDir) + "/" + path.basename(f.rel),
        ok: false,
        errno: e && e.errno !== undefined ? Number(e.errno) : null,
        error: e && e.message ? String(e.message) : String(e),
      });
    }
  }

  // 批量取网盘权威 md5（一次 file/download 问多个 fid）——
  // 取不到的保持 null（未知），**不回退成本地明文 md5**。
  const done = results.filter((x) => x.ok && x.fid);
  if (done.length) {
    const map = await fetchRemoteMd5s(client, done.map((x) => String(x.fid)));
    for (const x of done) {
      const v = map.get(String(x.fid));
      if (v) {
        x.md5 = v;
        x.md5Obfuscated = true;
      }
    }
  }

  return {
    localDir: path.resolve(localDir),
    remoteDir: baseRemote,
    total: results.length,
    succeeded,
    failed,
    bytes,
    truncated: listing.truncated,
    results,
  };
}

module.exports = {
  DEFAULT_CHUNK_SIZE,
  guessFormatType,
  hashFile,
  buildAuthMeta,
  checkpointPath,
  uploadFile,
  ensureRemoteDir,
  listLocalFiles,
  uploadDirectory,
};
