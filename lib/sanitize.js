// lib/sanitize.js — 输出与日志的脱敏闸门
//
// 硬要求（来自 netdisk-search docs/architecture.md §12.5）：
//   提取码只在运行时内存里过一手 —— **不回显**（成功与失败的输出里都不得出现）；
//   凭据（cookie 等）一律掩码。
//
// 本模块是那道闸：任何要进 stdout/stderr/落盘文件的内容都要先过这里。
// 双保险策略：
//   ① **注册式**：把本次运行的秘密（提取码、cookie）登记进来，按值精确替换；
//   ② **模式式**：即便没登记，凡是长得像 cookie / 提取码的片段也一并打码
//      （防止秘密从第三方响应里原样透传出去）。

"use strict";

const MASK = "***";

/** 已登记的秘密值（进程内）。 */
const registered = new Set();

/**
 * 登记一个秘密值（提取码 / cookie 片段）。**只在内存里**。
 * @param {string} value
 */
function registerSecret(value) {
  if (typeof value !== "string") return;
  const v = value.trim();
  if (v.length >= 2) registered.add(v);
}

/** 清空登记（测试用）。 */
function clearSecrets() {
  registered.clear();
}

/**
 * cookie 赋值片段（name=value）、query 里的 pwd / passcode 参数，
 * 以及**命令行形态**（--pwd XXXX / --pwd=XXXX / --passcode XXXX）。
 *
 * 模式有意保守：宁可多打码，也不要漏。
 * CLI 形态是曾经的盲区：只打 query 形态 → 命令行形态的码会原样进日志/输出。
 * 值字符类排除 "<" 与 "[" —— 这样掩码形态（--pwd <REDACTED>）不会被误伤。
 */
const SECRET_PATTERNS = [
  /(__pus|_UPUS4_[0-9A-Za-z_]+|__puus_t|__pus|__puus|__pus_s|__pus_i|tfstk|__tfstk__|kps|__kps|__kps_s)[=:\s]+([^\s;"',\\]+)/gi,
  /([?&](?:pwd|passcode|code|passwd|password)=)([^&#\s"'<\[\]]+)/gi,
  /(--(?:pwd|passcode|passwd|password)[=\s]+)([^\s"'`,;<\[\]]+)/gi,
];

/**
 * 把一段文本里的秘密打码。
 * @param {string} text
 * @returns {string}
 */
function scrubText(text) {
  if (typeof text !== "string" || text === "") return text;
  let out = text;
  for (const secret of registered) {
    if (!secret) continue;
    out = out.split(secret).join(MASK);
  }
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (m, head, tail) => head + MASK);
  }
  return out;
}

/**
 * 深拷贝并脱敏任意结构（对象 / 数组 / 字符串）。
 * @param {*} value
 * @param {number} [depth]
 * @returns {*}
 */
function redactSecrets(value, depth = 0) {
  if (depth > 12) return value;
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  if (value && typeof value === "object") {
    const out = Object.create(null);
    for (const k of Object.keys(value)) {
      if (k === "__proto__") continue;
      out[k] = redactSecrets(value[k], depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * 把"看起来像凭据"的字段值替换成掩码（字段名驱动）。
 * @param {*} value
 * @param {number} [depth]
 * @returns {*}
 */
function maskCredentialFields(value, depth = 0) {
  if (depth > 12) return value;
  const CRED = /^(cookie|cookies|authorization|token|access[_-]?token|refresh[_-]?token|stoken|bduss|passcode|pwd|password|passwd|secret|sessionid|session_id)$/i;
  if (Array.isArray(value)) return value.map((v) => maskCredentialFields(v, depth + 1));
  if (value && typeof value === "object") {
    const out = Object.create(null);
    for (const k of Object.keys(value)) {
      if (k === "__proto__") continue;
      if (CRED.test(k)) {
        const raw = value[k];
        out[k] = typeof raw === "string" ? (raw ? "***set***" : "") : raw ? "***set***" : raw;
      } else {
        out[k] = maskCredentialFields(value[k], depth + 1);
      }
    }
    return out;
  }
  if (typeof value === "string") return scrubText(value);
  return value;
}

module.exports = { registerSecret, clearSecrets, scrubText, redactSecrets, maskCredentialFields, MASK };
