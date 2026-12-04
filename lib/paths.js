// lib/paths.js — quark-cli 的目录布局（**唯一事实来源**）
//
// 为什么单独成文件：配置、缓存、数据根如果各由一个环境变量管，语义会打架
// （"指到 D 盘" 并不会把全部数据带走）。口径与 bdp 的 lib/paths.js 同构：
//
//   ① QUARK_CONFIG_DIR —— 配置目录（config.json 等**凭据**）
//   ② QUARK_HOME       —— 数据根（缓存、下载临时文件等派生数据）
//   ③ QUARK_CACHE_DIR  —— 缓存目录
//   ④ QUARK_STAGING_DIR —— 中转区（cp 的「下载 → 上传」中转文件；默认 <数据根>/staging）
//
// 优先级：CONFIG_DIR > HOME > ~/.quark-cli；未设置的各自回落到上一级。
// 全部函数**动态求值**（每次读 process.env），避免测试里改了环境变量却读到旧值。
//
// ⚠️ **配置目录与数据根建议指到「不同的目录」**：
//   - QUARK_CONFIG_DIR 放**凭据**（config.json、cookie、浏览器会话目录）
//   - QUARK_HOME 放**派生数据**（缓存、索引、staging/ 中转区）
//
// 为什么强调「不同目录」：护栏把**配置目录整体**判为敏感（里面有凭据），
// 而**默认安装下（两个变量都不设）configDir 与 homeDir 本来就回落到同一个目录**
// ~/.quark-cli ⇒ 若中转文件直接建在那个目录里，`quark cp` 会被**自己的护栏**拒。
// ⇒ 本 CLI 把中转文件放进**专属子目录** <数据根>/staging（见 stagingDir），
//   护栏只对**那一个子目录**单独放行，配置目录里的其它文件仍然一律拒绝。
//
// 若你确实要把两个变量指到同一目录：中转区会落在 <该目录>/staging
// （护栏已对该子目录单独放行），但**凭据与派生数据混在一处**不如分开清晰。

"use strict";

const os = require("os");
const path = require("path");

/**
 * 默认数据根（三个环境变量都没设时的落点）。
 *
 * ⚠️ 注意：**默认落在用户主目录**（Windows 上通常是 C 盘的用户目录）。
 * 本项目要求"一切落 D 盘"，所以跑之前请显式指定：
 *
 *   $env:QUARK_CONFIG_DIR = "<仓库路径>\.secrets"
 *   $env:QUARK_HOME      = "<仓库路径>\.secrets"
 *
 * （doctor 的 config.file 字段会显示实际生效的路径，漏设时一眼能看出来。）
 */
function defaultHomeDir() {
  return path.join(os.homedir(), ".quark-cli");
}

/**
 * 配置目录：QUARK_CONFIG_DIR > QUARK_HOME > ~/.quark-cli
 * @param {object} [env] 默认 process.env
 * @returns {string}
 */
function configDir(env) {
  const e = env || process.env;
  const v = String(e.QUARK_CONFIG_DIR || "").trim();
  if (v) return path.resolve(v);
  const home = String(e.QUARK_HOME || "").trim();
  if (home) return path.resolve(home);
  return defaultHomeDir();
}

/**
 * 数据根：QUARK_HOME > QUARK_CONFIG_DIR > ~/.quark-cli
 * @param {object} [env]
 * @returns {string}
 */
function homeDir(env) {
  const e = env || process.env;
  const v = String(e.QUARK_HOME || "").trim();
  if (v) return path.resolve(v);
  const cfg = String(e.QUARK_CONFIG_DIR || "").trim();
  if (cfg) return path.resolve(cfg);
  return defaultHomeDir();
}

/**
 * 缓存目录：QUARK_CACHE_DIR > <数据根>/cache
 * @param {object} [env]
 * @returns {string}
 */
function cacheDir(env) {
  const e = env || process.env;
  const v = String(e.QUARK_CACHE_DIR || "").trim();
  if (v) return path.resolve(v);
  return path.join(homeDir(e), "cache");
}

/**
 * 配置文件路径：<配置目录>/config.json
 * @param {object} [env]
 * @returns {string}
 */
function configFile(env) {
  return path.join(configDir(env), "config.json");
}

/**
 * 中转区（CLI 自己的临时工作区）：`quark cp` 的「下载 → 上传」中转文件落在这里。
 *
 * 为什么单独划一块（2026-12-04 P1-2 修复）：
 *   护栏把**配置目录整体**判为敏感（里面有 cookie 等凭据）——
 *   而 `cp` 原先把中转目录建在 `paths.homeDir()` 下，**默认安装下它就等于配置目录**
 *   ⇒ `cp` 被自己的护栏拒（errno=2），功能形同不可用。
 * ⇒ 中转文件只落在这个**专属子目录**里；护栏只对它单独放行（且仅对 CLI 内部调用放行），
 *   配置目录里的其它文件（config.json / cookie / 浏览器会话 / 用户自己放的）仍一律拒绝。
 *
 * 优先级：QUARK_STAGING_DIR > <数据根>/staging
 *
 * @param {object} [env] 默认 process.env
 * @returns {string}
 */
function stagingDir(env) {
  const e = env || process.env;
  const v = String(e.QUARK_STAGING_DIR || "").trim();
  if (v) return path.resolve(v);
  return path.join(homeDir(e), "staging");
}

/**
 * 索引库目录：<配置目录>/index
 *
 * 为什么索引落**配置目录**（而不是仓库、也不是当前工作目录）：
 *   - 索引里是**网盘的文件名与路径** —— 属于用户数据，绝不能进仓库；
 *   - 配置目录已被本项目指到 D 盘（QUARK_CONFIG_DIR），索引跟着走，不往 C 盘写；
 *   - 与 bdp 同构（bdp 落在 ~/.bdp/index/）。
 *
 * @param {object} [env] 默认 process.env
 * @returns {string}
 */
function indexDir(env) {
  return path.join(configDir(env), "index");
}

module.exports = { defaultHomeDir, configDir, homeDir, cacheDir, configFile, stagingDir, indexDir };
