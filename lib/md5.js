// lib/md5.js — 本地文件 MD5（用于下载校验）
//
// 用内置 crypto：与 Node 绑定的 OpenSSL 实现一致，不引第三方依赖。

"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

/**
 * 计算文件 MD5（流式，不把整个文件读进内存）。
 * @param {string} filePath
 * @returns {Promise<string>} 小写十六进制
 */
function md5File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("md5");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

module.exports = { md5File };
