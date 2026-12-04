// lib/verify.js — 落盘校验
//
// 用途：把**本地已下载的文件**与网盘侧的权威元数据（size + md5）逐项比对，
// 给出 verified / md5Match / 文件头。
//
// 为什么需要它（2026-12-04 实测）：
//   夸克的下载直链在 CDN（dl-pc.quark.cn）上是签名 URL，**只接受浏览器导航请求**，
//   纯 HTTP 客户端（fetch / XHR）一律 412 Precondition Failed；
//   而能在浏览器里下下来的文件，需要一个**能校验它的 CLI 口径** —— 就是本模块。
//
// md5 口径：夸克接口（/1/clouddrive/file/download 的响应）**确实返回文件 md5**，
// 所以这里是权威比对，不是"未知"。

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { md5File } = require("./md5");

/** 读取文件头（默认前 16 字节）。 */
function readHead(filePath, len = 16) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 人类可读的文件头摘要（按常见魔数判定）。
 * @param {Buffer} head
 * @returns {string}
 */
function describeHead(head) {
  const h = Buffer.isBuffer(head) ? head : Buffer.from(head || []);
  if (h.length >= 5 && h.subarray(0, 5).toString("latin1") === "%PDF-") return "PDF";
  // UTF-8 BOM：后面跟 '"' 或 ',' 的多半是 CSV/TSV
  if (h.length >= 6 && h[0] === 0xef && h[1] === 0xbb && h[2] === 0xbf) {
    const c = String.fromCharCode(h[3]);
    return c === '"' || c === "," ? "CSV/TSV (UTF-8 BOM)" : "TEXT (UTF-8 BOM)";
  }
  if (h.length >= 8 && h.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "PNG";
  if (h.length >= 3 && h.subarray(0, 3).toString("hex") === "ffd8ff") return "JPEG";
  if (h.length >= 12 && h.subarray(4, 8).toString("latin1") === "ftyp") return "MP4/ISO-BMFF";
  if (h.length >= 3 && h.subarray(0, 3).toString("latin1") === "ID3") return "MP3(ID3)";
  if (h.length >= 4 && h.subarray(0, 4).toString("hex") === "52494646") return "RIFF/WAV/AVI";
  if (h.length >= 2 && h.subarray(0, 2).toString("hex") === "1f8b") return "GZIP";
  if (h.length >= 2 && h.subarray(0, 2).toString("hex") === "504b") return "ZIP";
  if (h.length >= 2 && h.subarray(0, 2).toString("latin1") === "PK") return "ZIP";
  return h.subarray(0, 8).toString("hex");
}

/**
 * 校验本地文件。
 *
 * @param {object} opts
 *   localPath {string} 本地文件路径
 *   expected {object} 权威元数据（可选）：{ size, md5 }
 * @returns {Promise<object>} { localPath, size, md5, localMd5, head, headType, expectedSize, expectedMd5, sizeMatch, md5Match, md5Obfuscated, verified, verifiedBy }
 */
async function verifyLocalFile(opts) {
  const localPath = path.resolve(opts.localPath);
  if (!fs.existsSync(localPath)) {
    const e = new Error("本地文件不存在：" + localPath);
    e.errno = 6;
    throw e;
  }
  const st = fs.statSync(localPath);
  if (!st.isFile()) {
    const e = new Error("不是文件，无法校验：" + localPath);
    e.errno = 2;
    throw e;
  }
  const md5 = await md5File(localPath);
  const head = readHead(localPath, 16);

  const expected = opts.expected || {};
  const expectedSize = Number.isFinite(Number(expected.size)) ? Number(expected.size) : null;
  const expectedMd5 = expected.md5 ? String(expected.md5) : "";
  const sizeMatch = expectedSize === null ? null : st.size === expectedSize;

  // md5 口径：夸克返回的是混淆值（见 lib/api.js 的 REMOTE_MD5_OBFUSCATED 与实测记录），
  // 不能拿它跟明文 MD5 直接比 —— 否则会把"内容完好"误报成"校验失败"。
  // 因此 md5Match = null（未知），verified 以 size 校验为准；两个 md5 都如实给出。
  const { REMOTE_MD5_OBFUSCATED } = require("./api");
  const md5Obfuscated = Boolean(expectedMd5) && REMOTE_MD5_OBFUSCATED;
  const md5Match = expectedMd5
    ? (md5Obfuscated ? null : md5.toLowerCase() === expectedMd5.toLowerCase())
    : null;

  const checks = [];
  if (sizeMatch !== null) checks.push(sizeMatch);
  if (md5Match !== null) checks.push(md5Match);
  const verified = checks.length ? checks.every(Boolean) : null;

  return {
    localPath,
    size: st.size,
    // md5 口径（2026-12-04 P2 修复 · 全仓统一）：
    //   `md5` = **网盘声明的 md5**（/file/download 给的混淆值；没有远程参照就是 null）
    //   `localMd5` = **本地文件的明文 MD5**
    //   ⇒ 同一个字段名在**所有命令**里只装一种东西。
    // expectedMd5 保留（= 网盘声明值的历史别名，verify 专有语义：期望值）。
    md5: expectedMd5 ? expectedMd5 : null,
    localMd5: md5,
    head: head.toString("hex"),
    headType: describeHead(head),
    expectedSize,
    expectedMd5: expectedMd5 ? expectedMd5 : null,
    sizeMatch,
    md5Match,
    md5Obfuscated,
    verified,
    verifiedBy: checks.length === 2 ? "size+md5" : checks.length === 1 ? "size" : "none",
  };
}

module.exports = { verifyLocalFile, readHead, describeHead };
