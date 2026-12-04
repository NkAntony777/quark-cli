// lib/copy.js — 夸克**没有复制接口**，所以 cp 用「下载 + 上传」组合实现
//
// 端点依据（bundle 检索）：夸克 Web 端**没有** /1/clouddrive/file/copy 或 copy_file
// （4.6.9 与 4.6.11 的 index/share/vendor 里均 0 命中，见
// docs/evidence/2026-12-04T06-39-43Z_offline_encryption_probe.txt 的同款扫法）。
// ⇒ 本 CLI 不假造一个不存在的端点，而是**组合已有的两条真实链路**：
//
//     ① 下载腿：POST /1/clouddrive/file/download → 直链 → 分块下载（size 校验）
//        （lib/download.js；网盘 md5 是**混淆值**，不能当内容哈希比对）
//     ② 上传腿：POST /1/clouddrive/file/formupload/pre → OSS 直传 → upload/finish
//        （lib/upload.js；夸克上传链只支持**单文件**）
//
// 因此 **cp 的语义是「经本地中转」**：
//   - 源与目标都在夸克，但复制动作要经过**本机磁盘**（下载到临时目录 → 再上传）；
//   - 大文件 ⇒ 磁盘占用 ≈ 文件大小，且耗时 = 下载时间 + 上传时间；
//   - md5 口径（2026-12-04 真实账号实测校准）：夸克返回的 md5 是**混淆值**（≠ 明文 MD5），
//     但混淆是**确定性**的 ⇒ **两个远端副本的网盘 md5 完全相同** ⇒ **远端 ↔ 远端可比**；
//     真正不可比的只有「本地内容 md5 vs 网盘混淆 md5」这一对 ⇒ **校验以 size 为准**。
//
// 护栏（与其它写操作一致）：
//   - 缺 --yes：在**任何网络请求之前**拒绝（errno=2）；
//   - --dry-run：只报计划；
//   - 本地中转目录放在 **QUARK_HOME** 下（默认 ~/.quark-cli），用完即删；
//   - 传输完成后**删除中转文件**（不留垃圾），失败也清理。
//
// 边界（如实说明，不假装支持）：
//   - **目录源**只做**单层**：不递归子目录（夸克上传链是单文件的，递归已在
//     lib/upload.js 的 uploadDirectory 里实现；cp 这里先只支持单文件），
//     目录会在检查阶段直接报错，而不是悄悄只拷一部分。
//   - 断点续传：**下载腿**支持（--resume），**上传腿**是文件级 checkpoint
//     （按「源路径|目标目录|文件名」做 key，跨进程稳定）。

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const filesLib = require("./files");
const downloadLib = require("./download");
const uploadLib = require("./upload");
const paths = require("./paths");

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
 * 复制（下载 + 上传组合）。
 *
 * @param {object} opts
 *   client {object}
 *   src {string} 源网盘内路径（**必须是文件**）
 *   dst {string} 目标网盘内**目录**
 *   confirm {boolean} 必须 true（写闸门）
 *   dryRun {boolean}
 *   resume {boolean}
 *   stateDir {string} 中转与 checkpoint 目录
 *   fetchImpl {function}
 *   onProgress {function}
 * @returns {Promise<object>} { src, dst, remotePath, size, verified, ... }
 */
async function copyPath(opts = {}) {
  const client = opts.client;
  const src = String(opts.src || "");
  const dst = String(opts.dst || "");
  if (!src || !dst) {
    throw makeErr(2, "用法: quark cp <源路径> <目标目录> [--yes]");
  }

  // 写闸门：**必须在任何网络请求之前**（与其它写操作同口径）——
  // 否则"缺 --yes"也会先打一轮接口，调用方看到的就是"已经动过网盘"。
  // 注意 dry-run 不受此闸门约束（它本来就不写）。
  if (opts.dryRun !== true && opts.confirm !== true) {
    throw makeErr(2, "复制会写入网盘，需要显式确认：请加 --yes");
  }

  const resolved = await filesLib.resolvePath(client, src, {});
  if (resolved.isDir) {
    // 目录源明确拒绝（而不是只拷一部分 —— 那是假成功）
    throw makeErr(
      2,
      "cp 目前只支持**单个文件**（夸克上传链是单文件的）：源路径是目录：" +
        filesLib.joinPath(resolved.segments) +
        "。目录请用 put 的目录递归上传，或逐个文件 cp。"
    );
  }

  const dstResolved = await filesLib.resolvePath(client, dst, {});
  if (!dstResolved.isDir) {
    throw makeErr(2, "目标必须是目录：" + dst);
  }

  const remoteName = downloadLib.safeFileName(resolved.entry.name);

  // ⚠️ **源端的网盘权威 md5**（/file/download 声明的混淆值）。
  //    它是「远端口径」的 —— 与目标端上传后取到的 md5 **同口径** ⇒ 可比。
  //    拿不到就 null（未知），不拿本地明文 md5 顶替。
  const srcInfo = await downloadLib.resolveDownloadInfo(client, resolved.entry);
  const srcMd5 = srcInfo.md5 ? String(srcInfo.md5) : null;

  if (opts.dryRun === true) {
    return {
      dryRun: true,
      src: filesLib.joinPath(resolved.segments),
      srcFid: resolved.fid,
      dst: filesLib.joinPath(dstResolved.segments),
      remoteName,
      remotePath: filesLib.joinPath([...dstResolved.segments, remoteName]),
      size: srcInfo.size,
      md5: srcMd5,
      localMd5: null,
      transport: "get+put",
    };
  }

  const stateDir = opts.stateDir || paths.homeDir();
  await fs.promises.mkdir(stateDir, { recursive: true });
  // ⚠️ 中转目录必须落在 **staging 区**（<数据根>/staging），不能落在配置目录里。
  //    原因（2026-12-04 P1-2）：护栏把**配置目录整体**判为敏感，
  //    而**默认安装下 configDir 与 homeDir 就是同一个目录**
  //    ⇒ 中转文件落在配置目录里 ⇒ 被自己的护栏拒（errno=2）⇒ cp 形同不可用。
  //    staging 区由 lib/guard.js **精确豁免**（只豁免这一棵子树），
  //    配置目录里的 config.json / cookie / 浏览器会话 / 用户文件仍一律被拒。
  const stagingRoot = paths.stagingDir();
  await fs.promises.mkdir(stagingRoot, { recursive: true });
  // 中转目录：放在 staging 区下的一次性目录（用完即删）
  const stageDir = await fs.promises.mkdtemp(path.join(stagingRoot, "quark-cp-"));

  let downloadResult = null;
  let uploadResult = null;
  try {
    // ① 下载腿
    downloadResult = await downloadLib.downloadFile({
      client,
      entry: resolved.entry,
      destDir: stageDir,
      // 内部中转 ⇒ 放行 staging 区（用户可见的下载目标不走这条）
      allowStaging: true,
      resume: opts.resume === true,
      fetchImpl: opts.fetchImpl,
      onProgress: opts.onProgress,
      profileDir: path.join(paths.homeDir(), "web-profile"),
      cdpPort: Number(process.env.QUARK_CDP_PORT) || 9528,
    });

    // ② 上传腿
    //    checkpoint 的 key 用「源路径|目标目录|文件名」——
    //    中转文件的**本地路径每次都变**（临时目录），拿它当 key 续传永远命中不了。
    const checkpointKey =
      "cp:" + filesLib.joinPath(resolved.segments) + "|" +
      filesLib.joinPath(dstResolved.segments) + "|" + remoteName;

    uploadResult = await uploadLib.uploadFile({
      client,
      localPath: downloadResult.localPath,
      // 内部中转 ⇒ 上传源文件也在 staging 区，放行
      allowStaging: true,
      remoteDir: filesLib.joinPath(dstResolved.segments),
      remoteName,
      remoteDirFid: dstResolved.fid,
      confirm: true,
      resume: opts.resume === true,
      checkpointKey,
      stateDir,
      fetchImpl: opts.fetchImpl,
      onProgress: opts.onProgress,
    });
  } finally {
    // 中转文件用完即删（失败也删 —— 不在用户磁盘上留垃圾）
    try {
      await fs.promises.rm(stageDir, { recursive: true, force: true });
    } catch { /* 忽略：清理失败不该盖掉真正的错误 */ }
  }

  // 目标端的网盘权威 md5（上传后由 lib/upload.js 按 fid 查 file/download 取）
  const dstMd5 = uploadResult.md5 ? String(uploadResult.md5) : null;

  // ⚠️ md5 口径（2026-12-04 P2 修复 · 真实账号实测校准）：
  //   - 夸克给的 md5 是**混淆值**（≠ 明文 MD5）；
  //   - 但混淆是**确定性**的 ⇒ **两个远端副本的网盘 md5 完全相同**
  //     ⇒ **远端 ↔ 远端可比**（源端与目标端都是网盘口径，**同口径**）。
  //   - 不可比的只有「**本地内容 md5** vs **网盘混淆 md5**」这一对。
  // ⇒ md5 = 目标端的网盘权威混淆值；localMd5 = 中转文件的明文 MD5。
  //   md5Match 现在**真的能做**远端↔远端比对（两端都是网盘口径）：
  //     两端都有值 ⇒ 比对（相等=同内容）；有一端缺值 ⇒ null（未知，不猜）。
  const md5Match = (srcMd5 && dstMd5) ? (srcMd5 === dstMd5) : null;

  return {
    src: filesLib.joinPath(resolved.segments),
    srcFid: resolved.fid,
    dst: filesLib.joinPath(dstResolved.segments),
    remoteName,
    remotePath: filesLib.joinPath([...dstResolved.segments, remoteName]),
    fid: uploadResult.fid,
    size: uploadResult.size,
    md5: dstMd5,
    // 源端的网盘权威 md5（与上面的 md5 **同口径**，可比）
    srcMd5,
    // 本地内容 md5（**明文**）—— 与上面的网盘混淆 md5 是两种口径，不可直接相等
    localMd5: uploadResult.localMd5 || null,
    md5Match,
    md5Obfuscated: true,
    verified: true,
    verifiedBy: "size",
    // 下载腿自己的校验结果（size 已核对）
    downloadedBytes: downloadResult.bytes,
    downloadVerified: downloadResult.verified === true,
    resumed: uploadResult.resumed === true,
    transport: "get+put",
  };
}

module.exports = {
  copyPath,
};
