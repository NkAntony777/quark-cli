// lib/file-perm.js — Windows 上的文件 ACL 收紧
//
// 为什么需要：Windows 上 fs 的 mode:0o600 **只影响只读位，不收紧 ACL** ——
// 同机其他用户仍能读到明文 cookie。本 CLI 会把登录态落到配置文件里，
// 因此必须显式 icacls 去掉继承、只保留当前用户。

"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("fs");

/**
 * 收紧单个文件的 ACL：去掉继承，只留当前用户完全控制。
 * 尽力而为：失败抛错，由调用方决定要不要告警。
 * @param {string} target
 */
function hardenFileMode(target) {
  if (process.platform !== "win32") {
    try { fs.chmodSync(target, 0o600); } catch { /* 尽力而为 */ }
    return;
  }
  const user = process.env.USERDOMAIN
    ? process.env.USERDOMAIN + "\\" + (process.env.USERNAME || "")
    : (process.env.USERNAME || "");
  if (!user) throw new Error("拿不到当前用户名，无法收紧 ACL");
  execFileSync(
    "icacls",
    [target, "/inheritance:r", "/grant:r", user + ":(F)"],
    { windowsHide: true, stdio: "ignore" }
  );
}

module.exports = { hardenFileMode };
