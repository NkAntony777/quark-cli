// lib/config.js — 本地配置与登录态（凭据）
//
// 凭据来源（优先级从高到低）：
//   ① 环境变量 QUARK_COOKIE（或 QUARK_COOKIE_<PROFILE 大写>）
//   ② 配置目录 <configDir>/config.json 里的 profiles[<profile>].cookie
//
// 纪律：
//   - 凭据**只**从环境变量或本地配置读，不入仓库、不进日志、不进任何输出；
//   - 输出里一律掩码（"***set***"）；
//   - 配置文件写盘时收紧 ACL（Windows 上 mode:0o600 不收紧 ACL，必须 icacls）。

"use strict";

const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const CONFIG_DIR = paths.configDir();
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

/** profile 名白名单：首字符必须是字母或数字，挡掉 __proto__ / 含路径分隔符的名字。 */
const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED_PROFILE_NAMES = new Set([
  "__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty",
]);

let lastLoadError = null;

function defaultProfile(env) {
  const e = env || process.env;
  const v = String(e.QUARK_PROFILE || "").trim();
  return PROFILE_NAME_RE.test(v) && !RESERVED_PROFILE_NAMES.has(v) ? v : "default";
}

/** 读取配置。文件不存在 → 空配置（正常）；JSON 损坏 → 记错并返回空配置（不抛）。 */
function load() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("根节点必须是 JSON 对象");
    }
    lastLoadError = null;
    return parsed;
  } catch (err) {
    if (err && err.code === "ENOENT") {
      lastLoadError = null;
      return {};
    }
    lastLoadError = err;
    return {};
  }
}

/** 配置健康状态（供 doctor）。 */
function configHealth() {
  load();
  if (!lastLoadError) return { ok: true, file: CONFIG_FILE };
  return {
    ok: false,
    file: CONFIG_FILE,
    error: lastLoadError && lastLoadError.message ? lastLoadError.message : String(lastLoadError),
  };
}

/** 原子写配置：先写同目录临时文件再 rename，避免写一半掉电把文件写坏。 */
function save(cfg, opts = {}) {
  if (!opts.force && fs.existsSync(CONFIG_FILE)) {
    const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
    try {
      JSON.parse(raw);
    } catch {
      const err = new Error(
        "配置文件已损坏（JSON 解析失败），为避免覆盖你的登录态已拒绝写入：" + CONFIG_FILE +
          "。请先手动备份并修复该文件；若要强制重置，请先删除该文件再重试。"
      );
      err.code = "EQUARK_CONFIG_CORRUPT";
      throw err;
    }
  }
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const tmp = CONFIG_FILE + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { encoding: "utf-8", mode: 0o600 });
  hardenOrWarn(tmp);
  try {
    fs.renameSync(tmp, CONFIG_FILE);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    throw e;
  }
  hardenOrWarn(CONFIG_FILE);
}

/** ACL 收紧失败必须**可见**（同机其他用户可能读到明文 cookie）。 */
function hardenOrWarn(target) {
  try {
    require("./file-perm").hardenFileMode(target);
  } catch (e) {
    try {
      process.stderr.write(
        "[WARN] ACL 收紧调用失败（" + ((e && e.message) || e) + "）：" + target +
          "\n       同机其他用户可能读到该文件内容（Windows 上 mode:0o600 不收紧 ACL）。\n"
      );
    } catch { /* 忽略 */ }
  }
}

/**
 * 取某个 profile 的配置（合并全局默认）。
 * @param {string} [profile]
 * @param {object} [env]
 * @returns {object}
 */
function get(profile, env) {
  const e = env || process.env;
  const name = profile || defaultProfile(e);
  const all = load();
  const profiles = (all && typeof all.profiles === "object" && all.profiles) || {};
  const entry = (profiles[name] && typeof profiles[name] === "object") ? profiles[name] : {};
  return {
    profile: name,
    cookie: String(entry.cookie || ""),
    userAgent: String(entry.userAgent || all.userAgent || ""),
    apiBase: String(entry.apiBase || all.apiBase || ""),
    source: "config",
  };
}

/**
 * 解析**生效**的登录态：环境变量优先于配置文件。
 * @param {string} [profile]
 * @param {object} [env]
 * @returns {{profile: string, cookie: string, userAgent: string, apiBase: string, source: string}}
 */
function resolveCredentials(profile, env) {
  const e = env || process.env;
  const name = profile || defaultProfile(e);
  const fromFile = get(name, e);
  const envKey = "QUARK_COOKIE_" + String(name).toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const envCookie = String(e[envKey] || e.QUARK_COOKIE || "").trim();
  if (envCookie) {
    return {
      profile: name,
      cookie: envCookie,
      userAgent: fromFile.userAgent,
      apiBase: fromFile.apiBase || String(e.QUARK_API_BASE || "").trim(),
      source: "env",
    };
  }
  return {
    profile: name,
    cookie: fromFile.cookie,
    userAgent: fromFile.userAgent,
    apiBase: fromFile.apiBase || String(e.QUARK_API_BASE || "").trim(),
    source: fromFile.cookie ? "config" : "none",
  };
}

/** 写入某个 profile 的登录态（cookie 由调用方从环境变量/标准输入取得）。 */
function setCookie(profile, cookie, env) {
  const e = env || process.env;
  const name = profile || defaultProfile(e);
  if (!PROFILE_NAME_RE.test(name) || RESERVED_PROFILE_NAMES.has(name)) {
    const err = new Error("profile 名非法（只允许字母数字开头，含 . _ -，最长 64 字符）");
    err.errno = 2;
    throw err;
  }
  const all = load();
  if (!all || typeof all !== "object" || Array.isArray(all)) all = {};
  if (!all.profiles || typeof all.profiles !== "object" || Array.isArray(all.profiles)) all.profiles = {};
  all.profiles[name] = Object.assign({}, all.profiles[name] || {}, { cookie: String(cookie || "") });
  all.activeProfile = name;
  save(all, { force: true });
  return name;
}

/** 列出 profile（**绝不输出 cookie 明文**，只给掩码与来源）。 */
function listProfiles(env) {
  const e = env || process.env;
  const all = load();
  const profiles = (all && typeof all.profiles === "object" && all.profiles) || {};
  const rows = [];
  for (const name of Object.keys(profiles)) {
    const entry = profiles[name] || {};
    const envKey = "QUARK_COOKIE_" + String(name).toUpperCase().replace(/[^A-Z0-9]/g, "_");
    const hasEnv = Boolean(String(e[envKey] || "").trim());
    rows.push({
      profile: name,
      cookie: entry.cookie ? "***set***" : "",
      cookieSource: hasEnv ? "env" : entry.cookie ? "config" : "none",
      active: name === (all.activeProfile || defaultProfile(e)),
    });
  }
  if (!rows.length) {
    rows.push({
      profile: defaultProfile(e),
      cookie: "",
      cookieSource: String(e.QUARK_COOKIE || "").trim() ? "env" : "none",
      active: true,
    });
  }
  return rows;
}

/**
 * 当前激活的 profile 名（没有 activeProfile 时返回 null = 用全局/default）。
 * @param {object} [env]
 * @returns {string|null}
 */
function getProfile(env) {
  const e = env || process.env;
  const all = load();
  const name = all && all.activeProfile;
  return typeof name === "string" && name !== "" ? name : null;
}

/**
 * 切换当前 profile 并持久化。
 *
 * ⚠️ 语义：**不存在的 profile 报错**，不静默新建一个空的并激活 ——
 * 那会让用户以为切到了另一个账号，实际所有命令还在用原账号
 * （写操作打到**错误的账号**）。要新建请走 `quark --profile <名> login`。
 *
 * @param {string} name
 * @returns {string} 生效的 profile 名
 */
function useProfile(name) {
  const raw = String(name == null ? "" : name).trim();
  if (!raw) return unsetProfile();
  if (!PROFILE_NAME_RE.test(raw) || RESERVED_PROFILE_NAMES.has(raw)) {
    const e = new Error(
      "profile 名非法：" + JSON.stringify(raw) +
        "（只允许字母/数字开头，含 . _ -，最长 64 字符）"
    );
    e.errno = 2;
    throw e;
  }
  const all = load();
  const profiles = (all && typeof all.profiles === "object" && all.profiles) || {};
  // 必须用 hasOwnProperty 判断：profiles["constructor"] 会命中原型上的成员。
  const existing = Object.prototype.hasOwnProperty.call(profiles, raw) ? profiles[raw] : undefined;
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    const e = new Error(
      "profile 不存在：" + raw +
        "（用 quark profile list 查看已有 profile；" +
        "要新建请用 quark --profile " + raw + " login）"
    );
    e.errno = 2;
    throw e;
  }
  all.profiles = profiles;
  all.activeProfile = raw;
  save(all, { force: true });
  return raw;
}

/**
 * 切回默认（删除 activeProfile）；未激活时不做任何写操作。
 * @returns {null}
 */
function unsetProfile() {
  const all = load();
  if (!("activeProfile" in all)) return null;
  delete all.activeProfile;
  save(all, { force: true });
  return null;
}

/** 掩码后的配置视图（供 doctor / profile show）。 */
function maskedConfig(profile, env) {
  const cred = resolveCredentials(profile, env);
  return {
    profile: cred.profile,
    cookie: cred.cookie ? "***set***" : "",
    cookieSource: cred.source,
    apiBase: cred.apiBase || "",
    configFile: CONFIG_FILE,
  };
}

module.exports = {
  CONFIG_DIR,
  CONFIG_FILE,
  PROFILE_NAME_RE,
  defaultProfile,
  load,
  save,
  configHealth,
  get,
  resolveCredentials,
  setCookie,
  listProfiles,
  maskedConfig,
  getProfile,
  useProfile,
  unsetProfile,
};
