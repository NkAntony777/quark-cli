// lib/console.js — 统一响应信封（meta）与 Windows 控制台编码
//
// 信封口径与 bdp 一致：
//   成功 = 命令自有字段 + meta{command, version, profile, elapsedMs}
//   失败 = error（+ errno / errorCode）+ meta
//
// 为什么统一：Agent 判断一次调用是否成功，目前只能靠「顶层字段名各不相同」去猜；
// 有了统一信封，就能程序化地问「跑的是哪条命令、什么版本、哪个账号、耗时多久」。

"use strict";

const { spawnSync, execSync } = require("node:child_process");

/**
 * 解析 `cmd /c chcp` 的输出, 提取代码页数字。
 * @param {string} output
 * @returns {number|null}
 */
function parseChcp(output) {
  if (typeof output !== "string" || output.trim() === "") return null;
  const m = output.match(/(?:code\s*page|代码页)\s*[:：]?\s*(\d+)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * 确保 Windows 控制台使用 UTF-8 代码页, 避免中文乱码。
 * 仅在 win32 + TTY + 代码页不是 65001 时切换; 失败静默。
 */
function ensureUtf8Console() {
  if (process.platform !== "win32" || !process.stdout.isTTY) return;
  let current = null;
  try {
    const r = spawnSync("cmd", ["/c", "chcp"], { encoding: "buffer", windowsHide: true });
    if (r.status !== 0 || !r.stdout || r.stdout.length === 0) return;
    const txt = r.stdout.toString("utf8");
    current = parseChcp(txt);
    if (current === null) {
      try { current = parseChcp(new TextDecoder("gbk").decode(r.stdout)); } catch { /* 跳过 */ }
    }
    if (current === null) {
      const m = r.stdout.toString("latin1").match(/(\d{3,5})/);
      current = m ? Number(m[1]) : null;
    }
  } catch {
    return;
  }
  if (current === null || current === 65001) return;
  try {
    execSync("cmd /c chcp 65001 >nul", { stdio: "ignore" });
  } catch {
    /* 静默失败 */
  }
}

/**
 * 构造 meta 字段。
 * @param {object} ctx { command, profile, startedAt }
 * @returns {{command: string|null, version: string, profile: string|null, elapsedMs: number}}
 */
function buildMeta(ctx) {
  const c = ctx || {};
  return {
    command: c.command || null,
    version: require("../package.json").version,
    profile: c.profile || null,
    elapsedMs: c.startedAt ? Date.now() - c.startedAt : 0,
  };
}

/**
 * 给 JSON 输出追加 meta。数组与已有 meta 的对象原样返回（不改变既有结构）。
 * @param {*} data
 * @param {object} ctx
 * @returns {*}
 */
function withMeta(data, ctx) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  if (data.meta) return data;
  if (ctx && ctx.noMeta) return data;
  // 无原型对象 + 跳过 __proto__ 键：否则 Object.assign 会把数据里的 __proto__
  // 当成原型处理（原型污染）。
  const out = Object.create(null);
  for (const k of Object.keys(data)) {
    if (k === "__proto__") continue;
    out[k] = data[k];
  }
  out.meta = buildMeta(ctx);
  return out;
}

module.exports = { parseChcp, ensureUtf8Console, buildMeta, withMeta };
