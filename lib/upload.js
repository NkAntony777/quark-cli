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
  const guard = require("./guard");
  guard.assertSafeLocalUpload(localPath);

  let st;
  try {
    st = await fs.promises.stat(localPath);
  } catch {
    throw makeErr(6, "本地文件不存在：" + localPath);
  }
  if (st.isDirectory()) {
    throw makeErr(2, "目标是目录，quark put 只支持**单个文件**（不支持目录递归上传）");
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
      md5: h.md5,
      sha1: h.sha1,
    };
  }
  if (opts.confirm !== true) {
    throw makeErr(2, "上传会写入网盘，需要显式确认：请加 --yes");
  }

  const h = await hashFile(localPath);
  await fs.promises.mkdir(stateDir, { recursive: true });
  const cp = checkpointPath(stateDir, localPath + "|" + remoteDir + "|" + remoteName);

  // 断点续传：checkpoint 里已有"已完成"的记录，就不再重传。
  if (opts.resume === true) {
    const saved = await readCheckpoint(cp);
    if (saved && saved.md5 === h.md5 && saved.fid) {
      return {
        resumed: true,
        local: localPath,
        remoteDir,
        remoteName,
        fid: saved.fid,
        size: h.size,
        md5: h.md5,
        sha1: h.sha1,
        bytes: h.size,
        chunks: 0,
        transport: "resumed",
      };
    }
  }

  // 定位远端目录 fid
  const filesLib = require("./files");
  const dir = await filesLib.resolvePath(client, remoteDir, {});
  if (!dir.isDir) {
    throw makeErr(2, "远端目标不是目录：" + remoteDir);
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

  const result = {
    local: localPath,
    remoteDir,
    remoteName,
    fid: String(finData.fid || ""),
    pdirFid: String(finData.pdir_fid || dir.fid),
    size: Number.isFinite(Number(finData.size)) ? Number(finData.size) : h.size,
    md5: finData.md5 ? String(finData.md5) : h.md5,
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

module.exports = {
  DEFAULT_CHUNK_SIZE,
  guessFormatType,
  hashFile,
  buildAuthMeta,
  checkpointPath,
  uploadFile,
};
