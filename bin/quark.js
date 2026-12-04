#!/usr/bin/env node
// bin/quark.js — 夸克网盘 CLI 入口
//
// 信封口径（与 bdp 对齐，契约见 netdisk-search docs/architecture.md §12.5）：
//   成功：{ ok: true, <命令自有字段>, meta{command, version, profile, elapsedMs} }
//   失败：{ ok: false, error, errno, errorCode{name,description,severity,retryable,action}, meta }
//
// 退出码：0 = 成功；非 0 = 失败（语义可判定，见 lib/error-codes.js 的 EXIT_CODES）。
//
// 提取码纪律：--pwd 的值在**解析参数的那一刻**就登记进脱敏闸（lib/sanitize.js），
// 因此即便后续报错，输出里也不会出现码；码本身不落盘、不进日志。

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { ensureUtf8Console, withMeta } = require("../lib/console");
const { toBool } = require("../lib/flags");
const errorCodes = require("../lib/error-codes");
const sanitize = require("../lib/sanitize");
const config = require("../lib/config");
const paths = require("../lib/paths");
const { createClient } = require("../lib/api");
const shareLib = require("../lib/share");
const shareManage = require("../lib/share-manage");
const writeOps = require("../lib/write-ops");
const statsLib = require("../lib/stats");
const uploadLib = require("../lib/upload");
// cp：夸克无复制接口 ⇒ 用「下载 + 上传」组合实现（见 lib/copy.js 的说明）。
const copyLib = require("../lib/copy");
const recycleLib = require("../lib/recycle");
// 正则护栏（P1 修复）：search --regex 的输入是用户给的，必须过静态检测 + 执行超时两层。
const guard = require("../lib/guard");
// 第 3 批：本地索引 / 内容级读取 / 内容整理 / MCP
const indexStore = require("../lib/index-store");
const indexBuilder = require("../lib/index-builder");
const contentLib = require("../lib/content");
const organizeLib = require("../lib/organize");
const dedupLib = require("../lib/dedup");
const scanLib = require("../lib/scan");
const mcpLib = require("../lib/mcp");
const commandsLib = require("../lib/commands");
const filesLib = require("../lib/files");
const downloadLib = require("../lib/download");
const doctorLib = require("../lib/doctor");

const VERSION = require("../package.json").version;

/** 全局选项（可放命令前后）。 */
const GLOBAL_FLAGS = new Set([
  "json", "no-meta", "verbose", "quiet", "help", "version",
  // profile 必须在全局：原来它只在 login 的选项表里，
  // 于是 `quark doctor --profile work` 的 profile 被当成未知选项丢掉。
  "profile", "json-file",
]);

/**
 * 各命令自己的选项。
 *
 * 口径：**从命令目录派生**（lib/commands.js 是唯一事实来源），
 * 避免"USAGE 里写了、代码里没有"的漂移（历史上出现过 --target-dir）。
 */
const COMMAND_FLAGS = commandsLib.commandFlags();

const BOOLEAN_FLAGS = new Set([
  "json", "no-meta", "verbose", "quiet", "help", "version",
  "dry-run", "yes", "regex", "resume", "force",
]);

// 命令总览文本**不在这里写死**：由 lib/commands.js 的命令目录生成，
// 保证"帮助里写的"与"代码里支持的"是同一份来源。

/**
 * 解析命令行参数。
 * @param {string[]} argv
 * @returns {{command: string, positional: string[], flags: object}}
 */
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  let command = null;
  let i = 0;

  const knownFor = (cmd) => {
    const set = new Set(GLOBAL_FLAGS);
    if (cmd && COMMAND_FLAGS[cmd]) for (const f of COMMAND_FLAGS[cmd]) set.add(f);
    return set;
  };

  while (i < argv.length) {
    const arg = String(argv[i]);
    if (arg === "--") {
      positional.push(...argv.slice(i + 1).map(String));
      break;
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      const name = eq >= 0 ? body.slice(0, eq) : body;
      let value = eq >= 0 ? body.slice(eq + 1) : null;
      if (name === "help" || name === "version") {
        flags[name] = true;
        i += 1;
        continue;
      }
      if (value === null) {
        if (BOOLEAN_FLAGS.has(name)) {
          value = true;
        } else {
          const next = argv[i + 1];
          if (next === undefined || String(next).startsWith("--")) {
            flags[name] = true;
            i += 1;
            continue;
          }
          value = String(next);
          i += 1;
        }
      }
      if (name === "pwd") {
        // 提取码：立刻登记进脱敏闸，后续任何输出都不会带上它
        sanitize.registerSecret(String(value));
      }
      flags[name] = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1 && arg !== "-") {
      const short = arg.slice(1);
      const map = { o: "output", h: "help", v: "version", p: "profile" };
      const name = map[short] || short;
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        i += 1;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || String(next).startsWith("--")) {
        flags[name] = true;
        i += 1;
        continue;
      }
      flags[name] = String(next);
      i += 1;
      continue;
    }
    if (command === null) command = arg;
    else positional.push(arg);
    i += 1;
  }

  // 命令名确定后，**未知选项要报错**（不再静默丢弃）。
  //
  // 为什么：静默丢弃是"假绿灯" —— 用户以为 `--output x` 生效了，实际被丢掉，
  // 于是命令按默认行为跑（可能写到错误的目录 / 跳过了预期的开关）。
  // bdp 同样把未知选项判为错误（bin/bdp.js 的 validateFlags）。
  const known = knownFor(command);
  const unknown = Object.keys(flags).filter((key) => !known.has(key));
  if (unknown.length) {
    const e = new Error(
      "未知选项：" + unknown.map((k) => "--" + k).join("、") +
        "（本命令支持的选项：" +
        Array.from(known).sort().map((k) => "--" + k).join("、") + "）"
    );
    e.errno = 2;
    e.extra = { unknownOptions: unknown };
    throw e;
  }
  return { command, positional, flags };
}

/**
 * **宽松**解析：只抽 flag，不校验未知选项。
 *
 * 用途：未知选项已经让 parseArgs 抛错了，但失败信封里仍要带上
 * 用户实际用的 --json / --profile / --json-file —— 否则错误输出
 * 会用错通道（该给 JSON 的给了文本），调用方更难判定。
 *
 * @param {string[]} argv
 * @returns {object} flags（含 __command）
 */
function parseArgsLenient(argv) {
  const flags = {};
  const list = Array.isArray(argv) ? argv.map(String) : [];
  let command = null;
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      const name = eq >= 0 ? body.slice(0, eq) : body;
      let value = eq >= 0 ? body.slice(eq + 1) : null;
      if (name === "help" || name === "version") {
        flags[name] = true;
        continue;
      }
      if (value === null) {
        if (BOOLEAN_FLAGS.has(name)) {
          value = true;
        } else {
          const next = list[i + 1];
          if (next === undefined || String(next).startsWith("--")) {
            value = true;
          } else {
            value = String(next);
            i += 1;
          }
        }
      }
      flags[name] = value;
      continue;
    }
    if (command === null && !arg.startsWith("-")) command = arg;
  }
  flags.__command = command;
  return flags;
}

/**
 * 输出信封。
 * @param {object} payload
 * @param {object} opts { json, noMeta, jsonCtx, jsonFile }
 */
function emit(payload, opts = {}) {
  // 出口顺序有讲究：
  //   ① redactSecrets       —— 凭证**值**打码（注册式 + 模式式）
  //   ② maskCredentialFields —— 凭证**字段名**打码（cookie/passcode/token…）
  //   ③ redactEnvelopePaths  —— 本地绝对路径脱敏（网盘路径**不受影响**）
  //   ④ sanitizeRemoteFields —— 远端可控文本（文件名等）去控制字符
  //   ⑤ markUntrustedContent —— **正文类**字段包 <untrusted_…> 边界标记（防间接提示注入）
  //
  //   ⑤ 为什么放在**出口**统一做（P2c 修复，2026-12-04）：
  //   此前 lib/sanitize.js 的 sanitizeUntrusted **定义了但没有任何调用点**（死代码）——
  //   "远端文件名/正文 → 间接提示注入"这一半风险实际**没被缓解**，
  //   而文档把它写成已有防护 ⇒ 假绿灯。
  //   放在出口 = **默认生效**：新命令忘了显式标记也不会漏。
  //   标识符字段（name/path/fid）**不**包标记 —— 包了 Agent 就无法回传路径寻址。
  //   详见 lib/sanitize.js 的 UNTRUSTED_CONTENT_FIELDS 注释。
  // 顺序：先打码再脱敏，避免脱敏过程把已打码的内容还原出来。
  const safe = sanitize.maskCredentialFields(
    sanitize.redactEnvelopePaths(
      sanitize.sanitizeRemoteFields(
        sanitize.markUntrustedContent(
          sanitize.redactSecrets(payload)
        )
      )
    )
  );
  const withOk = Object.assign({ ok: !safe.error }, safe);
  const final = withMeta(withOk, Object.assign({}, opts.jsonCtx, { noMeta: opts.noMeta }));
  const json = JSON.stringify(final, null, 2);
  if (opts.jsonFile) {
    // --json-file：写 UTF-8 文件（绕开控制台编码），0600 + ACL 收紧
    fs.writeFileSync(opts.jsonFile, json, { encoding: "utf-8", mode: 0o600 });
    try {
      require("../lib/file-perm").hardenFileMode(opts.jsonFile);
    } catch (e) {
      try {
        process.stderr.write(
          "[WARN] 无法收紧文件 ACL（" + ((e && e.message) || e) + "）：" + opts.jsonFile +
            "\n       同机其他用户可能读到该文件内容（Windows 上 mode:0o600 不收紧 ACL）。\n"
        );
      } catch { /* 忽略 */ }
    }
    console.log(opts.jsonFile);
    return;
  }
  if (opts.json) {
    console.log(json);
    return;
  }
  if (opts.text) {
    opts.text(safe);
  }
}

/**
 * 失败出口：结构化错误信封 + 非 0 退出码。
 * @param {Error} err
 * @param {object} ctx { json, noMeta, jsonCtx, jsonFile, verbose }
 * @returns {number} 退出码
 */
function fail(err, ctx) {
  const errno = Number.isFinite(Number(err && err.errno)) && err.errno !== undefined
    ? Number(err.errno)
    : 1;
  const code = errorCodes.describeError(errno, { verbose: ctx.verbose === true });
  const message = err && err.message ? sanitize.scrubText(String(err.message)) : "未知错误";
  const payload = {
    error: message,
    errno,
    errorCode: code,
  };
  if (err && err.remoteCode !== undefined) payload.remoteCode = err.remoteCode;
  // 错误对象可以带"补充字段"（如 help 未知命令时的 available 列表）——
  // 这些字段同样要过脱敏闸（emit 里统一处理）。
  if (err && err.extra && typeof err.extra === "object") {
    for (const k of Object.keys(err.extra)) payload[k] = err.extra[k];
  }
  emit(payload, ctx);
  if (!ctx.json) {
    console.error("[ERROR] " + message);
  }
  return errorCodes.exitCodeFor(errno);
}

/** 构造客户端（凭据来自环境变量或本地配置）。 */
function makeClient(flags) {
  const cred = config.resolveCredentials(flags.profile);
  if (cred.cookie) sanitize.registerSecret(cred.cookie);
  return {
    client: createClient({
      cookie: cred.cookie,
      userAgent: cred.userAgent,
      apiBase: cred.apiBase,
    }),
    cred,
  };
}

/** 未登录时的统一报错（带可判定的 errno=3）。 */
function assertLoggedIn(cred) {
  if (!cred.cookie) {
    const e = new Error(
      "未登录：没有找到夸克登录态。请先在浏览器登录 https://pan.quark.cn/ ，" +
        "把 Cookie 放进环境变量 QUARK_COOKIE，或执行 quark login 写入本地配置。"
    );
    e.errno = 3;
    throw e;
  }
}

// ── 各命令实现 ───────────────────────────────────────────────────────

async function cmdTransfer(args, ctx) {
  const url = args.positional[0];
  if (!url) {
    const e = new Error("缺少分享链接。用法: quark transfer <url> [--pwd CODE] [--dry-run] [--yes]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  const dryRun = toBool(args.flags["dry-run"]);
  const confirm = toBool(args.flags.yes);

  if (!dryRun) assertLoggedIn(cred);

  // 提取码来源：--pwd（命令行）优先；否则读环境变量 QUARK_PWD。
  //
  // 为什么加环境变量入口：命令行参数会进**进程列表与 shell 历史**，
  // 提取码是分享访问凭证，不该留在那儿。环境变量只在当次进程内存里，
  // 用完即弃（且不会进入任何落盘文件）。
  const pwdFromEnv = typeof process.env.QUARK_PWD === "string" ? process.env.QUARK_PWD : undefined;
  const password = typeof args.flags.pwd === "string" ? args.flags.pwd : pwdFromEnv;
  if (password) sanitize.registerSecret(password);

  const result = await shareLib.transferShare(client, url, {
    password,
    dryRun,
    confirm,
  });

  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      if (r.dryRun) {
        console.log("[dry-run] 将把 " + r.url + " 转存到网盘根目录（未实际写入）");
        return;
      }
      console.log("转存成功：" + (r.savedNames && r.savedNames.length ? r.savedNames.join(", ") : "(未取到落地名)"));
      if (r.savedPath) console.log("落地路径：" + r.savedPath);
    },
  }));
  return 0;
}

async function cmdSearch(args, ctx) {
  const keyword = args.positional.join(" ").trim();
  if (!keyword) {
    const e = new Error("缺少搜索关键词。用法: quark search <keyword> [--regex]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  // ⚠️ **正则护栏在登录检查之前**（P1 修复，2026-12-04）。
  //
  // 为什么要放在这里：参数错误必须**先于**任何远端副作用被报出来。
  // 此前 `quark search "(a|a)*b" --regex` 会先过登录检查、再进 searchFiles ——
  // 而 searchFiles 里**原本没有任何正则护栏调用**，于是危险正则能跑通（实测 exit 0、18 条结果），
  // 文档却把它写成"既有防护" ⇒ 假绿灯。
  //
  // 现在两层都在：静态检测（秒回，errno=2 / reason=regex-redos）+ 执行超时（worker 硬截止）。
  // 校验点放在 CLI 层，是为了让"正则非法"与"未登录"的判定顺序可预期：
  // 参数错 → 报 errno=2，不去打扰远端。
  if (toBool(args.flags.regex)) {
    try {
      guard.safeUserRegExp(keyword, "i");
    } catch (e) {
      const err = new Error(e && e.message ? e.message : String(e));
      err.errno = e && e.errno !== undefined ? e.errno : 2;
      if (e && e.reason) err.reason = e.reason;
      throw err;
    }
  }
  assertLoggedIn(cred);
  const limit = Number(args.flags.limit || 100);
  // --fields：只保留指定字段（Agent 侧按需裁剪，减少上下文体积）。
  // ⚠️ 校验必须在**发请求之前** —— 参数错就别去打扰远端。
  const fields = typeof args.flags.fields === "string"
    ? args.flags.fields.split(",").map((x) => x.trim()).filter(Boolean)
    : [];
  const ALL_FIELDS = ["name", "path", "fid", "type", "size"];
  const keep = fields.length ? fields : ALL_FIELDS;
  for (const f of keep) {
    if (!ALL_FIELDS.includes(f)) {
      const e = new Error(
        "未知的 --fields 字段：" + f + "（可用：" + ALL_FIELDS.join(", ") + "）"
      );
      e.errno = 2;
      throw e;
    }
  }
  const result = await filesLib.searchFiles(client, keyword, {
    regex: toBool(args.flags.regex),
    glob: toBool(args.flags.glob),
    limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
    maxFiles: Number(args.flags["max-files"]) || undefined,
    maxDepth: Number(args.flags["max-depth"]) || undefined,
  });
  const entries = result.entries.map((e) => {
    const row = {
      name: e.name,
      path: e.path || null,
      fid: e.fid,
      type: e.type,
      size: e.size,
    };
    const out = {};
    for (const f of keep) out[f] = row[f];
    return out;
  });
  emit({
    keyword,
    mode: result.mode,
    count: entries.length,
    limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
    truncated: result.truncated === true,
    fields: keep,
    entries,
  }, Object.assign({}, ctx, {
    text: (r) => {
      if (!r.entries.length) {
        console.log("没有匹配项。");
        return;
      }
      for (const e of r.entries) {
        console.log((e.type === "dir" ? "[D] " : "    ") + (e.path || e.name) + (e.size !== null && e.size !== undefined ? "\t" + e.size : ""));
      }
      console.log("共 " + r.count + " 项。");
    },
  }));
  return 0;
}

async function cmdLs(args, ctx) {
  const p = args.positional[0] || "/";
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await filesLib.listPath(client, p, {});
  emit({
    path: result.path,
    type: result.type,
    fid: result.fid,
    count: result.count,
    total: result.total === undefined ? null : result.total,
    entries: result.entries.map((e) => ({
      name: e.name,
      path: result.type === "file" ? result.path : (result.path === "/" ? "/" + e.name : result.path + "/" + e.name),
      fid: e.fid,
      type: e.type,
      size: e.size,
    })),
  }, Object.assign({}, ctx, {
    text: (r) => {
      for (const e of r.entries) {
        console.log((e.type === "dir" ? "[D] " : "    ") + e.path + (e.size !== null && e.size !== undefined ? "\t" + e.size : ""));
      }
      console.log("共 " + r.count + " 项（" + r.path + "）。");
    },
  }));
  return 0;
}

async function cmdGet(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark get <path> [-o dir] [--resume] [--force]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  // 默认落盘目录：**当前工作目录**（显式写进输出，Agent 才知道文件落哪了）
  const destDir = typeof args.flags.output === "string" ? args.flags.output : process.cwd();
  const resolved = await filesLib.resolvePath(client, p, {});
  if (resolved.isDir) {
    const e = new Error("目标是目录，不能直接下载：" + filesLib.joinPath(resolved.segments));
    e.errno = 2;
    throw e;
  }
  const fileName = downloadLib.safeFileName(resolved.entry.name);
  const targetPath = path.join(path.resolve(destDir), fileName);
  // --dry-run：只报将要下什么、落哪，不发下载请求。
  if (toBool(args.flags["dry-run"])) {
    const info = await downloadLib.resolveDownloadInfo(client, resolved.entry);
    emit({
      dryRun: true,
      path: filesLib.joinPath(resolved.segments),
      fid: resolved.fid,
      name: resolved.entry.name,
      size: info.size,
      md5: info.md5 || null,
      localPath: targetPath,
      destDir: path.resolve(destDir),
      transport: "http",
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("[dry-run] 将下载 " + r.path + " → " + r.localPath);
        console.log("  size=" + r.size + "（未实际下载）");
      },
    }));
    return 0;
  }
  const result = await downloadLib.downloadFile({
    client,
    entry: resolved.entry,
    destDir,
    resume: toBool(args.flags.resume),
    force: toBool(args.flags.force),
    chunkSize: Number(args.flags["chunk-size"]) || undefined,
    // 并发分片数（默认 1 = 顺序下载；夸克直链对并发没保证，保守默认）
    concurrency: Number(args.flags.concurrency) || undefined,
    // 进度回调（写到 stderr，不污染 JSON 信封）
    onProgress: toBool(args.flags.progress)
      ? (p) => {
          try {
            process.stderr.write(
              "[get] " + (p.bytes || 0) + "/" + (p.total || "?") + " B" +
              (p.chunks ? "  分片 " + p.chunks : "") + "\n"
            );
          } catch { /* 忽略 */ }
        }
      : undefined,
    profileDir: path.join(paths.homeDir(), "web-profile"),
    // 浏览器腿优先**复用**已在跑的网页登录态实例（默认 9528）；
    // 没有就自己起一个（带 web-profile）。
    cdpPort: Number(process.env.QUARK_CDP_PORT) || 9528,
  });
  emit(Object.assign({
    path: filesLib.joinPath(resolved.segments),
    fid: resolved.fid,
    name: resolved.entry.name,
  }, result), Object.assign({}, ctx, {
    text: (r) => {
      // 文本通道脱敏本地路径（JSON 信封保留原值 —— 那是 Agent 要用的产物路径）
      console.log("已下载：" + sanitize.redactLocalPaths(r.localPath));
      console.log("size=" + r.size + " verified=" + r.verified
        + " md5=" + r.md5 + "（网盘声明的混淆值）"
        + " localMd5=" + r.localMd5 + "（本地明文）md5Match=" + r.md5Match);
    },
  }));
  return 0;
}

async function cmdVerify(args, ctx) {
  const local = args.positional[0];
  if (!local) {
    const e = new Error("缺少本地文件路径。用法: quark verify <本地文件> [--path <网盘路径>]");
    e.errno = 2;
    throw e;
  }
  const remotePath = typeof args.flags.path === "string" ? args.flags.path : "";
  let expected = {};
  let remote = null;
  if (remotePath) {
    const { client, cred } = makeClient(args.flags);
    assertLoggedIn(cred);
    const resolved = await filesLib.resolvePath(client, remotePath, {});
    if (resolved.isDir) {
      const e = new Error("网盘路径是目录，无法与单个文件比对：" + remotePath);
      e.errno = 2;
      throw e;
    }
    // 直链响应里带权威的 size / md5
    const { resolveDownloadInfo } = require("../lib/download");
    const info = await resolveDownloadInfo(client, resolved.entry);
    expected = { size: info.size, md5: info.md5 };
    remote = {
      path: filesLib.joinPath(resolved.segments),
      fid: resolved.fid,
      size: info.size,
      md5: info.md5 || null,
    };
  }
  const { verifyLocalFile } = require("../lib/verify");
  const result = await verifyLocalFile({ localPath: local, expected });
  emit(Object.assign({}, result, { remote }), Object.assign({}, ctx, {
    text: (r) => {
      console.log("本地文件: " + r.localPath);
      console.log("size=" + r.size + (r.expectedSize !== null ? "（网盘声明 " + r.expectedSize + "，一致=" + r.sizeMatch + "）" : ""));
      console.log("md5=" + r.md5 + (r.expectedMd5 ? "（网盘声明的混淆值）" : ""));
      console.log("localMd5=" + r.localMd5 + "（本地明文）"
        + (r.expectedMd5 ? "（与网盘声明一致=" + r.md5Match + "）" : ""));
      console.log("文件头: " + r.headType + " (" + r.head.slice(0, 32) + ")");
      console.log("verified=" + r.verified);
    },
  }));
  return 0;
}

async function cmdDoctor(args, ctx) {
  const result = await doctorLib.doctor({ profile: args.flags.profile });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      console.log("总体: " + (r.ok ? "正常" : "异常"));
      console.log("登录态: " + (r.login.detail || (r.login.ok ? "已登录" : "未登录")) + "（来源 " + r.login.source + "）");
      console.log("接口:   " + r.api.detail);
      console.log("账号:   " + r.member.detail);
      for (const w of r.warnings || []) console.log("[WARN] " + w);
    },
  }));
  return r_ok(result);
}

function r_ok(result) {
  return result && result.ok ? 0 : 3;
}

async function cmdError(args, ctx) {
  const verbose = toBool(args.flags.verbose);
  // --list：离线列出全部已登记的错误码（不查任何码）。
  if (toBool(args.flags.list)) {
    const list = errorCodes.listErrors({ verbose });
    emit({ count: list.length, errors: list }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("已知错误码 " + r.count + " 条：");
        for (const e of r.errors) {
          console.log("  " + String(e.code).padStart(7) + "  " + e.severity.padEnd(11) + "  " + e.name);
        }
      },
    }));
    return 0;
  }
  const code = args.positional[0];
  if (!code) {
    const e = new Error("缺少错误码。用法: quark error <code> | quark error --list");
    e.errno = 2;
    throw e;
  }
  const found = errorCodes.lookupError(code);
  const described = errorCodes.describeError(code, { verbose: toBool(args.flags.verbose) });
  emit(
    Object.assign({ code: String(code), found: Boolean(found) }, described),
    Object.assign({}, ctx, {
      text: (r) => {
        console.log(r.name + "（errno " + r.errno + "，severity " + r.severity + "，retryable " + r.retryable + "）");
        console.log(r.description);
        console.log("下一步: " + r.action);
        if (r.internalDetail) console.log("细节: " + r.internalDetail);
        if (!r.found) console.log("（该码不在本 CLI 的错误码表里）");
      },
    })
  );
  return found ? 0 : 1;
}

async function cmdLogin(args, ctx) {
  // ── 方式 A2：从已在运行的 Chrome 抓**网页版**会话（CDP）────────
  //
  // 为什么要有它：网页版登录会话是 `get` 直连下载的**硬前提**（APP 扫码会话过不了
  // 夸克下载 CDN 的鉴权回调）。此前取得它的方式只存在于一次性脚本里，
  // 现在固化成命令面的一条路径。
  //
  // 边界：**只读**（读 cookie，不导航不点击）、**不关闭**那个 Chrome 实例
  //（它是用户的登录会话，后续还要续用）。
  if (toBool(args.flags.cdp)) {
    const { captureFromCdp } = require("../lib/browser-login");
    const captured = await captureFromCdp({
      port: Number(args.flags.port) || 9528,
      timeoutMs: Number(args.flags.timeout) || 15000,
    });
    if (!captured.cookie) {
      const e = new Error(
        "CDP 端口上没抓到 quark.cn 的 cookie（可能该实例还没登录过 pan.quark.cn）"
      );
      e.errno = 3;
      throw e;
    }
    sanitize.registerSecret(captured.cookie);
    const profile = config.setCookie(args.flags.profile, captured.cookie);
    emit({
      profile,
      cookie: "***set***",
      source: "cdp",
      cdpPort: captured.port,
      cookieNames: captured.cookieNames,
      cookieCount: captured.cookieNames.length,
      sessionType: captured.sessionType,
      canDownload: captured.canDownload,
      configFile: config.CONFIG_FILE,
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("已从 CDP 端口 " + r.cdpPort + " 抓取会话，写入 profile " + r.profile + "（掩码，不回显）");
        console.log("  cookie 名字（" + r.cookieCount + " 个）：" + r.cookieNames.join(", "));
        console.log("  会话类型: " + r.sessionType +
          (r.canDownload === true ? "（网页版会话，可用于下载）" :
            r.canDownload === false ? "（APP 会话，**不能下载**）" : ""));
        console.log("  配置文件: " + r.configFile);
      },
    }));
    return 0;
  }

  // ── 方式 A：扫码登录（浏览器辅助）────────────────────────────
  // 夸克的关键会话 cookie（__pus/__puus）是 HttpOnly，页面里读不到，
  // 所以起一个**专用** Chrome 实例，通过 CDP 读全部 cookie（Chrome 自己解密）。
  // 扫码这一步是**用户本人**的动作，CLI 不代替、不绕过。
  if (toBool(args.flags.qr)) {
    const { browserQrLogin } = require("../lib/browser-login");
    const result = await browserQrLogin({
      profileDir: path.join(paths.homeDir(), "browser-profile"),
      port: Number(args.flags.port) || 9527,
      timeoutMs: Number(args.flags.timeout) || 180000,
      onQr: (info) => {
        console.log("已打开一个**临时 Chrome 窗口**，请用夸克 APP 扫码登录 " + info.url);
        console.log("（这是独立实例，登录完自动关闭，不影响你正在用的浏览器）");
      },
    });
    sanitize.registerSecret(result.cookie);
    const profile = config.setCookie(args.flags.profile, result.cookie);
    const { classifySession } = require("../lib/browser-login");
    const cls = classifySession(result.cookies);
    emit({
      profile,
      cookie: "***set***",
      source: "qr",
      cookieCount: result.cookies.length,
      sessionType: cls.sessionType,
      canDownload: cls.canDownload,
      configFile: config.CONFIG_FILE,
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("扫码登录成功，profile " + r.profile + " 已写入（cookie 掩码，不回显）");
        console.log("配置文件: " + r.configFile);
        console.log("⚠️ 扫码得到的是 **APP 会话**：可以浏览/转存，但**不能下载**");
        console.log("   （夸克下载 CDN 的鉴权回调只认网页版登录会话 —— 夸克侧机制，非本 CLI 缺陷）");
        console.log("   要下载请用：quark login --cdp --port 9528（从已登录的网页版 Chrome 抓会话）");
      },
    }));
    return 0;
  }

  // ── 方式 B：环境变量 / 标准输入 ─────────────────────────────
  // 登录态只从环境变量或标准输入读 —— **不接受命令行明文**（会进进程列表）。
  let cookie = String(process.env.QUARK_COOKIE || "").trim();
  let source = "env";
  if (!cookie && !process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    cookie = Buffer.concat(chunks).toString("utf8").trim();
    source = "stdin";
  }
  if (!cookie) {
    const e = new Error(
      "没有拿到登录态。请设置环境变量 QUARK_COOKIE，或把 Cookie 管道进来：" +
        "Get-Content cookie.txt | quark login"
    );
    e.errno = 2;
    throw e;
  }
  sanitize.registerSecret(cookie);
  const profile = config.setCookie(args.flags.profile || args.positional[0], cookie);
  emit({
    profile,
    cookie: "***set***",
    source,
    configFile: config.CONFIG_FILE,
  }, Object.assign({}, ctx, {
    text: (r) => {
      console.log("已写入 profile " + r.profile + "（cookie 已掩码，不回显）");
      console.log("配置文件: " + r.configFile);
    },
  }));
  return 0;
}

async function cmdProfile(args, ctx) {
  // 顶层命令 + 三动作（list / use / unset），缺省动作 = list（与 bdp 同口径）。
  const action = args.positional[0] || "list";
  if (action === "use") {
    const name = args.positional[1];
    if (!name) {
      const e = new Error("缺少 profile 名。用法: quark profile use <name>");
      e.errno = 2;
      throw e;
    }
    const active = config.useProfile(name);
    emit({ profile: active }, Object.assign({}, ctx, {
      text: (r) => console.log("已切换到 profile: " + r.profile),
    }));
    return 0;
  }
  if (action === "unset") {
    config.unsetProfile();
    emit({ profile: null }, Object.assign({}, ctx, {
      text: () => console.log("已切回默认 profile"),
    }));
    return 0;
  }
  if (action !== "list") {
    const e = new Error("未知 profile 动作：" + action + "（可用：list / use / unset）");
    e.errno = 2;
    throw e;
  }
  const rows = config.listProfiles();
  emit({ profiles: rows, count: rows.length, active: config.getProfile() }, Object.assign({}, ctx, {
    text: (r) => {
      for (const p of r.profiles) {
        console.log((p.active ? "* " : "  ") + p.profile + "  cookie=" + (p.cookie || "(未设置)") + "  来源=" + p.cookieSource);
      }
    },
  }));
  return 0;
}


// ── share：分享管理（建 / 取消 / 列）────────────────────────────────────
//
// 口径对齐 bdp 的 `bdp share`：顶层命令 + 子动作 set / cancel / list，
// **缺省动作是 list**。bdp 的 share set 走 --yes 闸门；本 CLI 同样要求 --yes。
async function cmdShare(args, ctx) {
  const action = args.positional[0] || "list";
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);

  if (action === "list") {
    const result = await shareManage.listShares(client, {
      page: Number(args.flags.page) || 1,
      size: Number(args.flags.limit) || 50,
    });
    emit(result, Object.assign({}, ctx, {
      text: (r) => {
        if (!r.shares.length) {
          console.log("没有分享。");
          return;
        }
        for (const s of r.shares) {
          console.log(
            "[" + s.index + "] " + (s.title || "(无标题)") +
            "  shareId:" + s.shareId +
            "  " + (s.expiredLabel || "") +
            (s.hasPasscode ? "  提取码: (已设置，不回显)" : "")
          );
          if (s.link) console.log("      " + s.link);
        }
        console.log("共 " + r.count + " 个分享（本页，总共 " + r.total + "）。");
      },
    }));
    return 0;
  }

  if (action === "password") {
    // 重设提取码：POST /1/clouddrive/share/password body { share_id }
    // ⚠️ 实测：服务端会**重新生成**一个 4 位码（不是"设成我指定的码"）。
    const sid = args.positional[1];
    if (!sid) {
      const e = new Error("缺少 shareId。用法: quark share password <shareId> [--yes]");
      e.errno = 2;
      throw e;
    }
    if (!toBool(args.flags.yes)) {
      // 缺 --yes：只预览，不改。
      emit({
        dryRun: true,
        shareId: String(sid),
        requiresConfirmation: true,
      }, Object.assign({}, ctx, {
        text: (r) => console.log("[dry-run] 将重设分享 " + r.shareId + " 的提取码（加 --yes 才真改）"),
      }));
      return 0;
    }
    const data = await client.sharePassword({ shareId: sid });
    // 提取码**不回显**（脱敏闸兜底），只报"已重设"与链接。
    emit({
      shareId: String(sid),
      link: String(data.share_url || ""),
      urlType: Number(data.url_type) === 2 ? "private" : "public",
      passcodeChanged: true,
      expiredAt: data.expired_at ? new Date(Number(data.expired_at)).toISOString() : null,
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("已重设分享的提取码: " + r.shareId);
        if (r.link) console.log("  链接: " + r.link);
        console.log("  （新提取码不回显 —— 用 quark share list 可看是否已带码）");
      },
    }));
    return 0;
  }

  if (action === "cancel") {
    const ids = args.positional.slice(1);
    if (!ids.length) {
      const e = new Error("缺少 shareId。用法: quark share cancel <shareId>...");
      e.errno = 2;
      throw e;
    }
    const result = await shareManage.cancelShares(client, ids);
    emit(result, Object.assign({}, ctx, {
      text: (r) => {
        for (const id of r.cancelled) console.log("已取消分享 " + id);
        console.log("共取消 " + r.count + " 个。");
      },
    }));
    return 0;
  }

  if (action === "set") {
    const target = args.positional[1];
    if (!target) {
      const e = new Error(
        "缺少网盘内路径。用法: quark share set <path> [--pwd CODE] [--expire-days N] [--yes]"
      );
      e.errno = 2;
      throw e;
    }
    // 提取码来源：--pwd 优先；否则环境变量 QUARK_PWD（与 transfer 同款）。
    // 不给码 = 公开分享；给了码 = 带码分享（url_type=private）。
    const pwdFromEnv = typeof process.env.QUARK_PWD === "string" ? process.env.QUARK_PWD : undefined;
    const passcode = typeof args.flags.pwd === "string" ? args.flags.pwd : pwdFromEnv;
    if (passcode) sanitize.registerSecret(String(passcode));

    const days = args.flags["expire-days"] === undefined ? 1 : Number(args.flags["expire-days"]);
    const result = await shareManage.createShare(client, {
      path: target,
      passcode,
      expireDays: Number.isFinite(days) ? days : 1,
      dryRun: toBool(args.flags["dry-run"]),
      confirm: toBool(args.flags.yes),
    });
    emit(result, Object.assign({}, ctx, {
      text: (r) => {
        if (r.dryRun) {
          console.log("[dry-run] 将创建分享：" + r.path + "（" + r.expiredLabel + "，" +
            (r.hasPasscode ? "带码" : "公开") + "）未实际创建");
          return;
        }
        console.log("分享创建成功：" + (r.link || "(链接需用 share list 复核)"));
        console.log("  shareId:" + r.shareId);
        console.log("  标题:" + r.title);
        console.log("  有效期:" + r.expiredLabel);
        if (r.hasPasscode) console.log("  提取码: (已设置，不回显)");
      },
    }));
    return 0;
  }

  const e = new Error("未知 share 动作：" + action + "（可用：set / cancel / list / password）");
  e.errno = 2;
  throw e;
}


// ── mkdir / rm / mv / rename：盘内写操作 ───────────────────────────────
async function cmdMkdir(args, ctx) {
  const target = args.positional[0];
  if (!target) {
    const e = new Error("缺少目标路径。用法: quark mkdir <网盘内路径> [--yes]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await writeOps.makeDir(client, {
    path: target,
    confirm: toBool(args.flags.yes),
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      if (r.exists) {
        console.log("目录已存在: " + r.path);
        return;
      }
      console.log("目录已创建: " + r.path);
      if (r.visible === false) {
        console.log("（提示：夸克的列表有索引延迟，约几秒后 ls 才能看到）");
      }
    },
  }));
  return 0;
}

async function cmdRm(args, ctx) {
  const paths = args.positional.slice();
  if (!paths.length) {
    const e = new Error("缺少要删除的路径。用法: quark rm <路径> [...] [--yes]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const dryRun = toBool(args.flags["dry-run"]);
  const result = await writeOps.deletePaths(client, {
    paths,
    dryRun,
    confirm: toBool(args.flags.yes),
  });
  if (result.dryRun) {
    emit(result, Object.assign({}, ctx, {
      text: (r) => {
        console.log("[dry-run] 将删除以下路径（未实际删除；加 --yes 才真删）：");
        for (const p of r.paths) console.log("  " + p);
      },
    }));
    return 0;
  }
  // 部分失败：顶层 ok=false + error + reason=partial-failure（与 bdp 同口径）
  const payload = Object.assign({}, result);
  if (result.failed > 0) {
    payload.error = result.failed + " 个路径删除失败";
    payload.reason = "partial-failure";
  }
  emit(payload, Object.assign({}, ctx, {
    text: (r) => {
      for (const it of r.results) {
        if (it.ok) console.log("已删除 " + it.path);
        else console.error("[ERROR] 删除失败 " + it.path + ": " + it.error);
      }
      console.log("共删除 " + r.deleted + " 个，失败 " + r.failed + " 个。");
    },
  }));
  // 部分失败 → 非 0 退出码（errno=9 批量部分失败）
  return result.failed > 0 ? 9 : 0;
}

async function cmdMv(args, ctx) {
  const src = args.positional[0];
  const dst = args.positional[1];
  if (!src || !dst) {
    const e = new Error("用法: quark mv <源路径> <目标目录> [--yes]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await writeOps.moveEntry(client, {
    src,
    dst,
    confirm: toBool(args.flags.yes),
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => console.log("已移动: " + r.src + " → " + r.dst),
  }));
  return 0;
}

async function cmdRename(args, ctx) {
  const target = args.positional[0];
  const newName = args.positional[1];
  if (!target || !newName) {
    const e = new Error("用法: quark rename <网盘内路径> <新名字> [--yes]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const confirm = toBool(args.flags.yes);
  const result = await writeOps.renameEntry(client, {
    path: target,
    newName,
    dryRun: !confirm,
    confirm,
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      for (const it of r.results) {
        if (it.skipped) console.log("名称未变: " + it.from);
        else if (it.dryRun) console.log("[dry-run] " + it.from + " → " + it.to);
        else console.log("已重命名: " + it.from + " → " + it.to);
      }
      if (r.dryRun) console.log("提示：加 --yes 才会真正改名");
    },
  }));
  return 0;
}


// ── put / recycle / offline / cp ───────────────────────────────────────
async function cmdPut(args, ctx) {
  const local = args.positional[0];
  if (!local) {
    const e = new Error("缺少本地文件路径。用法: quark put <本地文件|本地目录> [远端目录] [--yes]");
    e.errno = 2;
    throw e;
  }
  const remoteDir = args.positional[1] || "/";
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);

  // ── 目录递归上传 ──
  // 夸克的上传链只支持**单文件**，所以由 CLI 层遍历目录逐个上传。
  // 语义与单文件 put 一致：--dry-run / --yes / --resume 都照常生效。
  let isDir = false;
  try {
    const st = await require("node:fs").promises.stat(local);
    isDir = st.isDirectory();
  } catch {
    const e = new Error("本地路径不存在：" + local);
    e.errno = 6;
    throw e;
  }
  if (isDir) {
    const dirResult = await uploadLib.uploadDirectory({
      client,
      localDir: local,
      remoteDir,
      dryRun: toBool(args.flags["dry-run"]),
      confirm: toBool(args.flags.yes),
      resume: toBool(args.flags.resume),
      stateDir: paths.homeDir(),
      maxFiles: Number(args.flags["max-files"]) || undefined,
      onProgress: toBool(args.flags.progress)
        ? (p) => {
            try {
              process.stderr.write("[put] " + (p.bytes || 0) + "/" + (p.total || "?") + " B\n");
            } catch { /* 忽略 */ }
          }
        : undefined,
    });
    emit(dirResult, Object.assign({}, ctx, {
      text: (r) => {
        if (r.dryRun) {
          console.log("[dry-run] 将把本地目录 " + r.localDir + " 递归上传到 " + r.remoteDir + "/");
          for (const it of r.results) {
            console.log("  " + it.rel + "  size=" + it.size + "  md5=" + it.md5 + "（未实际上传）");
          }
          console.log("共 " + r.total + " 个文件，合计 " + r.bytes + " 字节。");
          return;
        }
        console.log("已上传到网盘: " + r.remoteDir + "/（共 " + r.total + " 个文件，"
          + r.succeeded + " 成功" + (r.failed ? "，" + r.failed + " 失败" : "") + "）");
        for (const it of r.results) {
          if (it.ok) {
            console.log("  " + it.rel + " → " + it.remotePath
              + "  size=" + it.size + "  md5=" + it.md5 + "（网盘声明的混淆值）"
              + "  localMd5=" + it.localMd5 + "（本地明文）"
              + (it.resumed ? "  （断点续传：命中已完成记录，未重传）" : ""));
          } else {
            console.log("  " + it.rel + "  失败：" + it.error);
          }
        }
        if (r.truncated) console.log("（已达遍历上限，结果被截断）");
      },
    }));
    // 部分失败 ⇒ 非 0 退出码（不能把残缺结果当成功）
    // ⚠️ 这里必须用 **dirResult**（目录分支的结果对象）。
    //    此前写的是 `r.failed` —— 而 `r` 在本作用域**从未定义**（它只是上面
    //    text 回调 `text: (r) => {...}` 的形参，作用域不覆盖到这里）
    //    ⇒ 恒抛 ReferenceError ⇒ stdout 输出**两个 JSON 信封**（成功信封 + 错误信封）、
    //    退出码恒为 1、部分失败应有的 9 也够不着、dry-run 同样中招。
    return dirResult.failed > 0 ? 9 : 0;
  }

  const result = await uploadLib.uploadFile({
    client,
    localPath: local,
    remoteDir,
    dryRun: toBool(args.flags["dry-run"]),
    confirm: toBool(args.flags.yes),
    resume: toBool(args.flags.resume),
    stateDir: paths.homeDir(),
    onProgress: toBool(args.flags.progress)
      ? (p) => {
          try {
            process.stderr.write("[put] " + (p.bytes || 0) + "/" + (p.total || "?") + " B\n");
          } catch { /* 忽略 */ }
        }
      : undefined,
  });
  emit(Object.assign({ remotePath: result.remoteDir + "/" + result.remoteName }, result),
    Object.assign({}, ctx, {
      text: (r) => {
        if (r.dryRun) {
          console.log("[dry-run] 将上传 " + r.local + " → " + r.remoteDir + "/" + r.remoteName);
          console.log("  size=" + r.size + "（未实际上传）");
          return;
        }
        console.log("已上传到网盘: " + r.remoteDir + "/" + r.remoteName);
        console.log("  fid=" + r.fid + "  size=" + r.size
          + "  md5=" + r.md5 + "（网盘声明的混淆值）"
          + "  localMd5=" + r.localMd5 + "（本地明文）");
        if (r.resumed) console.log("  （断点续传：命中已完成记录，未重传）");
      },
    }));
  return 0;
}

async function cmdRecycle(args, ctx) {
  const action = args.positional[0] || "list";
  if (action !== "list") {
    // 清空/还原：夸克侧没有公开端点 —— 显式登记不支持，不做假实现。
    recycleLib.assertNotSupported(action === "clear" ? "清空" : action === "restore" ? "还原" : action);
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await recycleLib.listRecycle(client, {
    page: Number(args.flags.page) || 1,
    size: Number(args.flags.limit) || 50,
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      if (!r.items.length) {
        console.log("回收站是空的。");
        return;
      }
      for (const it of r.items) {
        console.log("[" + it.index + "] " + (it.type === "dir" ? "[D] " : "    ") + it.name +
          (it.size !== null ? "\t" + it.size : "") + "  purgeAt=" + (it.purgeAt || "-"));
      }
      console.log("共 " + r.count + " 项（本页，总共 " + r.total + "；深回收待清 " + r.deepRecycleCount + "）。");
    },
  }));
  return 0;
}

async function cmdOffline(args, ctx) {
  const action = args.positional[0] || "add";
  // `--pwd`（提取码）：**识别它，但不在这里用**。
  // 离线下载是**不支持**的能力（errno=16），提取码对它没有意义 ——
  // 但用户照任务书/文档写 `quark offline add <url> --pwd CODE` 时，
  // 若不认这个选项，会先撞上 errno=2「未知选项：--pwd」，
  // 那等于把「这个能力不支持」的真实原因**掩盖**成一个用法错误。
  // ⇒ 认下它（bin/quark.js 的 parseArgs 已把 --pwd 的值登记进脱敏闸，
  //    只在内存过一手、不回显、不落盘），然后照旧按 errno=16 报不支持。
  const pwdProvided = typeof args.flags.pwd === "string" && args.flags.pwd !== "";
  const e = new Error(
    "离线下载在本 CLI 不支持（errno=16）。" +
      "夸克的 offline/download/parse 与 submit 端点要求**浏览器端加密体**" +
      "（请求头 X-U-Content-Encoding: wg + 请求体为 window.encryption(...) 的密文）。" +
      "两条路线均已实测证伪（2026-12-04，证据见 docs/evidence/" +
      "2026-12-04T06-39-43Z_offline_encryption_probe.txt" +
      " —— **该文件自带服务端原始响应**：parse/submit × 明文体/带 wg 头 共 4 次探测，" +
      "全部 HTTP 401 + code 31007 + decrypt_fail）：" +
      "① 页面上下文路线 —— 真实网页版登录会话（pan.quark.cn）的页面里 window.encryption " +
      "**既无静态定义、也无运行期注入**（document-start 陷阱 0 命中）⇒ 拿不到密文；" +
      "② CLI 侧复刻路线 —— index/share/vendor 及各 chunk 里 window.encryption 只有" +
      "**调用点、0 个定义点** ⇒ 算法不在可下载的客户端资产里。" +
      "服务端侧同样确认：明文体与带 wg 头的明文体一律 HTTP 401 + code 31007 + decrypt_fail。" +
      "替代路径：离线下载请用夸克官方客户端 / App；" +
      "若只是要「把某个链接的文件存进网盘」，可先用 quark get 下载，再 quark put 上传。"
  );
  e.errno = 16;
  e.reason = "unsupported-offline";
  e.extra = {
    action,
    // 是否给了提取码（**只报"给了/没给"，绝不回显值**）
    pwdProvided,
    evidence: "docs/evidence/2026-12-04T06-39-43Z_offline_encryption_probe.txt",
    alternatives: [
      "用夸克官方客户端 / App 提交离线下载任务",
      "quark get <网盘路径> 下载 + quark put <本地文件> <远端目录> 上传（已有文件的搬运）",
    ],
  };
  throw e;
}

async function cmdCp(args, ctx) {
  const src = args.positional[0];
  const dst = args.positional[1];
  if (!src || !dst) {
    const e = new Error("用法: quark cp <源路径> <目标目录> [--yes] [--dry-run]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  // 夸克 Web 端**没有复制接口**（bundle 里 /1/clouddrive/file/copy 与 copy_file 均 0 命中）
  // ⇒ cp 是「下载 + 上传」的组合实现，**经本机磁盘中转**。
  const result = await copyLib.copyPath({
    client,
    src,
    dst,
    dryRun: toBool(args.flags["dry-run"]),
    confirm: toBool(args.flags.yes),
    resume: toBool(args.flags.resume),
    stateDir: paths.homeDir(),
    onProgress: toBool(args.flags.progress)
      ? (p) => {
          try {
            process.stderr.write("[cp] " + (p.bytes || 0) + "/" + (p.total || "?") + " B\n");
          } catch { /* 忽略 */ }
        }
      : undefined,
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      if (r.dryRun) {
        console.log("[dry-run] 将复制 " + r.src + " → " + r.remotePath);
        console.log("  size=" + r.size + "（未实际复制）");
        return;
      }
      console.log("已复制: " + r.src + " → " + r.remotePath);
      console.log("  fid=" + r.fid + "  size=" + r.size + "  verified=" + r.verified
        + "（" + r.verifiedBy + "）");
      console.log("  说明：夸克无复制接口，本次经本机中转（下载 + 上传）完成；"
        + "md5 是网盘声明的混淆值（源端与目标端**同口径**，实测两个远端副本完全相同"
        + "⇒ 可比），localMd5 是本地明文；校验以 size 为准。");
    },
  }));
  return 0;
}
// ── quota / du：容量统计 ───────────────────────────────────────────────
async function cmdQuota(args, ctx) {
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await statsLib.quota(client);
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      console.log("总空间: " + r.total + " B");
      console.log("已用:   " + r.used + " B (" + r.ratio + "%)");
      console.log("剩余:   " + r.free + " B");
      if (r.memberType) console.log("会员:   " + r.memberType);
    },
  }));
  return 0;
}

async function cmdDu(args, ctx) {
  const p = args.positional[0] || "/";
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const result = await statsLib.du(client, {
    path: p,
    depth: Number(args.flags.depth) || undefined,
    top: Number(args.flags.top) || 0,
    maxFiles: Number(args.flags["max-files"]) || undefined,
  });
  emit(result, Object.assign({}, ctx, {
    text: (r) => {
      console.log(r.path + "  共 " + r.files + " 个文件 / " + r.dirs + " 个目录 / " + r.bytes + " B");
      for (const c of r.top || []) {
        console.log("  " + c.bytes + " B	" + c.path);
      }
      if (r.truncated) console.log("（已到遍历上限，结果不完整）");
    },
  }));
  return 0;
}

// ── 第 3 批：本地索引（文件名级）与问答 ──────────────────────────────────
//
// 索引的硬口径：
//   · 只索引**文件名与元数据**，**不下载正文**（建索引零正文流量、快）；
//   · 索引落在**配置目录**的 index/ 下，按 profile 隔离，**不进仓库**；
//   · 新鲜度 7 天，**index status / ask / doctor 走同一个判定**（indexHealth）。
async function cmdIndex(args, ctx) {
  const action = args.positional[0] || "status";

  // ⚠️ `index status` 是**纯本地**读（只打开本地索引库），**不要求登录** ——
  //   要求登录会把"本地索引状态"和"网盘登录态"耦在一起，
  //   未登录时用户反而看不到自己已有的索引是什么状态。
  //   build / prune 要访问网盘，才需要登录态。
  if (action === "status") {
    const handle0 = indexStore.openIndex();
    try {
      const st0 = indexStore.status(handle0);
      const h0 = indexStore.indexHealth(handle0);
      const n0 = indexStore.healthNote(h0);
      emit({
        indexPath: st0.path,
        files: st0.files,
        indexedBytes: st0.indexedBytes,
        dbBytes: st0.dbBytes,
        state: h0.state,
        fresh: h0.fresh,
        stale: h0.stale,
        partial: h0.partial,
        // scoped 构建痕迹（只扫了子目录 ⇒ 整库新鲜度不均匀）
        scoped: h0.scoped,
        scopedRoot: h0.scopedRoot,
        builtAt: h0.builtAt,
        ageHours: h0.ageHours,
        maxAgeHours: Math.round(h0.maxAgeMs / 3600000),
        level: "文件名级（不含正文）",
        note: n0 || "",
      }, Object.assign({}, ctx, {
        text: (r) => {
          console.log("索引状态: " + r.state + (r.fresh ? "（新鲜）" : ""));
          console.log("已索引:   " + r.files + " 个文件");
          console.log("类型:     " + r.level);
          if (r.builtAt) console.log("构建于:   " + r.ageHours + " 小时前（上限 " + r.maxAgeHours + " 小时）");
          console.log("索引库:   " + r.indexPath);
          if (r.scoped) console.log("最近构建: 只扫了 " + r.scopedRoot + "（子目录）⇒ 整库新鲜度不均匀");
          if (r.note) console.log("注意:     " + r.note);
        },
      }));
      return 0;
    } finally {
      handle0.close();
    }
  }

  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);

  if (action === "build") {
    const root = args.positional[1] || "/";
    const result = await indexBuilder.buildIndex(client, {
      root: root,
      maxDepth: Number(args.flags.depth) || undefined,
      maxFiles: Number(args.flags["max-files"]) || undefined,
      concurrency: Number(args.flags.concurrency) || undefined,
      incremental: true,
    });
    // ⚠️ **失败不得被包装成成功**（与 bdp 同款口径）：
    //   failed（所有目录都扫失败 ⇒ 本次**什么都没索引**）→ ok:false + 退出码非 0；
    //   partial → ok:false + reason:partial-failure（但**不是**失败退出码 9，而是 1）。
    if (result.status === "failed") {
      const e = new Error(
        "索引构建失败：所有目录都列举失败，本次**没有索引任何文件**（索引与它的新鲜度保持原样）。"
      );
      e.errno = 10;
      e.reason = "index-build-failed";
      e.extra = result;
      throw e;
    }
    const payload = Object.assign({ ok: result.status !== "partial" }, result);
    if (result.status === "partial") payload.reason = "partial-failure";
    emit(payload, Object.assign({}, ctx, {
      text: (r) => {
        console.log("索引构建: " + r.status);
        console.log("  扫到 " + r.scannedFiles + " 个文件 / " + r.scannedDirs + " 个目录（失败 " + r.failedDirs + " 个）");
        console.log("  写入 " + r.indexed + " 条，跳过 " + r.skipped + " 条（未变化）");
        console.log("  索引库: " + r.indexPath);
        if (r.scoped) {
          console.log("  ⚠️ 本次是 **scoped 构建**（只扫了 " + r.scopedRoot + "）");
          console.log("     ⇒ 只更新了这一部分；**整库新鲜度未被刷新**（仍按上次全量构建算）");
          console.log("     要整库新鲜请不带路径运行：quark index build");
        }
        if (r.scanIncomplete) console.log("  ⚠️ 部分目录扫描失败 ⇒ 索引**不完整**（不等于 complete）");
      },
    }));
    // scoped 构建与扫描不完整的对外状态都是 partial（整库不是本次的完整产物）⇒ 退出码非 0，
    // 免得调用方把"只更新了一部分"当成"全部更新完"。
    return result.status === "partial" ? 1 : 0;
  }

  if (action === "prune") {
    const root = args.positional[1] || "/";
    const result = await indexBuilder.pruneIndex(client, {
      root: root,
      maxDepth: Number(args.flags.depth) || undefined,
      maxFiles: Number(args.flags["max-files"]) || undefined,
      concurrency: Number(args.flags.concurrency) || undefined,
    });
    emit(result, Object.assign({}, ctx, {
      text: (r) => {
        console.log("清理索引: 删除 " + r.removed + " 条");
        if (r.partial) console.log("  ⚠️ " + r.reason);
      },
    }));
    return 0;
  }

  const e = new Error("未知 index 动作：" + action + "（可用：build / status / prune）");
  e.errno = 2;
  throw e;
}

async function cmdAsk(args, ctx) {
  const query = args.positional.join(" ").trim();
  if (!query) {
    const e = new Error("缺少查询词。用法: quark ask <关键词> [--limit N]");
    e.errno = 2;
    throw e;
  }
  const handle = indexStore.openIndex();
  try {
    // 索引健康状态与查询结果**分开**建模（与 bdp 同口径）：
    //   missing / empty → 没得查（输入降级），不是「查了没有」
    //   stale          → 查得了，但来源已降级 —— 结果照给，必须标出来
    const health = indexStore.indexHealth(handle);
    if (health.state === "missing" || health.state === "empty") {
      const err = new Error(
        health.state === "missing"
          ? "索引尚未建立，请先运行 quark index build"
          : "索引已建立但没有可检索的内容（网盘为空或全部被过滤），请先运行 quark index build"
      );
      err.errno = 6;
      err.indexState = health.state;
      throw err;
    }
    const hits = indexStore.search(handle, query, {
      limit: Number(args.flags.limit) || 20,
      dirPrefix: args.flags.path ? String(args.flags.path) : undefined,
    });
    const out = {
      query: query,
      indexFiles: health.files,
      indexState: health.state,
      indexAgeHours: health.ageHours,
      level: "文件名级（只按名字/路径匹配，不搜正文）",
      total: hits.length,
      hits: hits,
    };
    const note = indexStore.healthNote(health);
    if (note) out.note = note;
    emit(out, Object.assign({}, ctx, {
      text: (r) => {
        if (!r.hits.length) {
          console.log("没有匹配项。");
          return;
        }
        for (const h of r.hits) console.log(h.path);
        console.log("共 " + r.total + " 条（索引状态 " + r.indexState + "）");
      },
    }));
    return 0;
  } finally {
    handle.close();
  }
}

// ── 第 3 批：内容级读取 ──────────────────────────────────────────────────
async function cmdCat(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark cat <网盘内路径>");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.cat(client, {
    path: p,
    maxBytes: Number(args.flags["max-bytes"]) || undefined,
  });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      console.log(x.content);
      if (x.truncated && x.marker) console.log(x.marker);
    },
  }));
  return 0;
}

async function cmdHead(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark head <网盘内路径> [-n N]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.head(client, {
    path: p,
    lines: Number(args.flags.n) || undefined,
    maxBytes: Number(args.flags["max-bytes"]) || undefined,
  });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      for (const line of x.lines) console.log(line);
      if (x.truncated) console.log("[truncated] 只读了前一部分");
    },
  }));
  return 0;
}

async function cmdTail(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark tail <网盘内路径> [-n N]");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.tail(client, {
    path: p,
    lines: Number(args.flags.n) || undefined,
    maxBytes: Number(args.flags["max-bytes"]) || undefined,
  });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      for (const line of x.lines) console.log(line);
      if (x.truncated) console.log("[truncated] 只读了尾部的一部分");
    },
  }));
  return 0;
}

async function cmdGrep(args, ctx) {
  const pattern = args.positional[0];
  const p = args.positional[1];
  if (!pattern || !p) {
    const e = new Error("缺少参数。用法: quark grep <模式> <网盘内路径> [--regex]");
    e.errno = 2;
    throw e;
  }
  // ⚠️ **正则护栏在登录检查之前**（与 search --regex 同款口径，P1 修复）：
  //   参数错误必须**先于**任何远端副作用被报出来 —— 危险正则报 errno=2，
  //   而不是先撞上"未登录"（errno=3）把真正的原因盖住。
  if (toBool(args.flags.regex)) {
    try {
      guard.safeUserRegExp(pattern, "i");
    } catch (e) {
      const err = new Error(e && e.message ? e.message : String(e));
      err.errno = e && e.errno !== undefined ? e.errno : 2;
      if (e && e.reason) err.reason = e.reason;
      throw err;
    }
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.grep(client, {
    path: p,
    pattern: pattern,
    regex: toBool(args.flags.regex),
    ignoreCase: toBool(args.flags["ignore-case"]),
    maxBytes: Number(args.flags["max-bytes"]) || undefined,
  });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      if (!x.matches.length) {
        console.log("没有匹配行。");
        return;
      }
      for (const m of x.matches) console.log(m.line + ": " + m.content);
      if (x.truncated) console.log("[truncated] 只读了前一部分");
    },
  }));
  return 0;
}

async function cmdPeek(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark peek <网盘内路径>");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.peek(client, { path: p });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      console.log("路径:   " + x.path);
      console.log("大小:   " + x.size + " B");
      console.log("类型:   " + x.type + "（魔数判定：" + x.headType + "）");
      console.log("编码:   " + x.encoding);
      console.log("网盘md5: " + (x.md5 || "(无)") + (x.md5Obfuscated ? "（混淆值，不可用于校验字节）" : ""));
      for (const line of x.preview || []) console.log("  | " + line);
    },
  }));
  return 0;
}

async function cmdPreview(args, ctx) {
  const p = args.positional[0];
  if (!p) {
    const e = new Error("缺少网盘内路径。用法: quark preview <网盘内路径>");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await contentLib.preview(client, {
    path: p,
    maxBytes: Number(args.flags["max-bytes"]) || undefined,
  });
  emit(r, Object.assign({}, ctx, {
    text: (x) => {
      console.log("类型: " + x.kind);
      if (x.note) console.log("说明: " + x.note);
      if (x.text) console.log(x.text);
      if (Array.isArray(x.members)) {
        for (const m of x.members) console.log("  " + m.name + (m.size ? "\t" + m.size : ""));
      }
      if (x.pages) console.log("页数: " + x.pages);
    },
  }));
  return 0;
}

// ── 第 3 批：内容整理 ────────────────────────────────────────────────────
async function cmdOrganize(args, ctx) {
  const root = args.positional[0] || "/";
  const byRaw = String(args.flags.by || "type");
  const bys = byRaw.split(",").map((s) => s.trim()).filter(Boolean);
  const known = ["type", "year", "source"];
  for (const b of bys) {
    if (!known.includes(b)) {
      const e = new Error("未知的 --by 维度：" + b + "（可用：" + known.join(" / ") + "）");
      e.errno = 2;
      throw e;
    }
  }
  const layout = String(args.flags.layout || "type-year");
  if (!organizeLib.LAYOUTS.includes(layout)) {
    const e = new Error("未知的 --layout：" + layout + "（可用：" + organizeLib.LAYOUTS.join(" / ") + "）");
    e.errno = 2;
    throw e;
  }
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);

  const scan = await scanLib.scanTree(client, {
    root: root,
    maxDepth: Number(args.flags.depth) || undefined,
    maxFiles: Number(args.flags["max-files"]) || undefined,
  });
  const rules = {
    byType: bys.includes("type"),
    byYear: bys.includes("year"),
    bySource: bys.includes("source"),
    sourceRoot: root,
    targetRoot: String(args.flags.target || "/归档"),
    layout: layout,
  };
  const planned = organizeLib.buildPlan(scan.files, rules);
  const apply = toBool(args.flags.apply);
  const confirm = toBool(args.flags.yes);

  if (!apply) {
    emit({
      dryRun: true,
      root: root,
      rules: rules,
      scannedFiles: scan.files.length,
      scannedDirs: scan.dirs,
      partial: scan.partial,
      summary: planned.summary,
      plan: planned.plan.slice(0, 50),
      planTruncated: planned.plan.length > 50,
      skipped: planned.skipped.slice(0, 20),
      warnings: planned.warnings,
      note: "这是计划，尚未移动任何文件。执行需 --apply 且 --yes。",
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("[dry-run] 计划移动 " + r.summary.toMove + " 个文件（扫描到 " + r.scannedFiles + " 个）");
        for (const it of r.plan) console.log("  " + it.from + " → " + it.to);
        if (r.partial) console.log("⚠️ 扫描不完整 —— 计划只覆盖已扫到的文件");
        console.log("提示：加 --apply --yes 才会真正移动");
      },
    }));
    return 0;
  }

  if (!confirm) {
    const e = new Error("执行整理会真实移动网盘文件，需要显式确认：请加 --yes（与 --apply 一起给）");
    e.errno = 2;
    throw e;
  }

  const applied = await organizeLib.applyPlan(client, planned.plan, { confirm: true });
  emit(Object.assign({ dryRun: false, root: root, partial: scan.partial }, applied), Object.assign({}, ctx, {
    text: (r) => {
      console.log("已移动 " + r.moved + " 个，失败 " + r.failed + " 个");
      for (const it of r.results || []) {
        if (it.ok) console.log("  ✓ " + it.from + " → " + it.to);
        else console.log("  ✗ " + it.from + "：" + (it.error || "失败"));
      }
    },
  }));
  return applied.failed > 0 ? 9 : 0;
}

async function cmdDedup(args, ctx) {
  const root = args.positional[0] || "/";
  const { client, cred } = makeClient(args.flags);
  assertLoggedIn(cred);
  const r = await dedupLib.scanDuplicates(client, {
    root: root,
    maxDepth: Number(args.flags.depth) || undefined,
    maxFiles: Number(args.flags["max-files"]) || undefined,
  });
  const keep = String(args.flags.keep || "shortest");
  const clusters = dedupLib.pickKeepers(r.clusters, { keep: keep });
  const top = Number(args.flags.top) || 20;
  emit(Object.assign({}, r, {
    clusters: clusters.slice(0, top),
    clustersTruncated: clusters.length > top,
    keepStrategy: keep,
    note: "本命令只检测，**不下载、不删除**任何东西。",
  }), Object.assign({}, ctx, {
    text: (x) => {
      console.log("扫描 " + x.scannedFiles + " 个文件，发现 " + x.clusterCount + " 组重复");
      for (const c of x.clusters) {
        console.log("  [" + c.size + " B ×" + c.files.length + "] 保留 " + c.keep);
        for (const f of c.files) console.log("      " + f.path);
      }
      console.log("可释放: " + x.wastedBytes + " B");
      if (x.partial) console.log("⚠️ 扫描不完整 —— 结果只覆盖已扫到的文件");
    },
  }));
  return 0;
}

// ── 第 3 批：MCP 服务端（stdio + HTTP）────────────────────────────────────
async function cmdServe(args, ctx) {
  const wantHttp = toBool(args.flags.http);
  const httpPort = Number(args.flags.port) || 0;
  const host = String(args.flags.host || "127.0.0.1");

  let httpHandle = null;
  if (wantHttp) {
    const opts = {
      port: httpPort,
      host: host,
      tokenFile: args.flags["token-file"] ? String(args.flags["token-file"]) : undefined,
    };
    httpHandle = await mcpLib.startHttpServer(opts);
    // ⚠️ **令牌本体绝不回显** —— 只报路径与端口。
    //   令牌等于网盘访问权，回显到 stdout 就是把它送进日志/Agent 上下文。
    console.error("[quark serve] HTTP 已启动: http://" + httpHandle.host + ":" + httpHandle.port + "/mcp");
    console.error("[quark serve] 令牌文件: " + (httpHandle.tokenFile || "(未落盘)") + "（令牌本体不打印，请从该文件读取）");
    console.error("[quark serve] 健康检查: http://" + httpHandle.host + ":" + httpHandle.port + "/health");
  }

  const server = mcpLib.startServer({ input: process.stdin, output: process.stdout });
  console.error("[quark serve] MCP stdio 已启动（JSON-RPC 2.0，每行一条消息）");

  // stdio 是长驻服务：等到 stdin 结束才退出。
  await new Promise((resolve) => {
    process.stdin.on("end", resolve);
    process.stdin.on("close", resolve);
  });
  if (httpHandle) await httpHandle.close();
  return 0;
}

// ── whoami：当前登录态 / profile / 账号信息 ─────────────────────────────
async function cmdWhoami(args, ctx) {
  const cred = config.resolveCredentials(args.flags.profile);
  const out = {
    loggedIn: Boolean(cred.cookie),
    cookie: cred.cookie ? "***set***" : "",
    cookieSource: cred.source,
    profile: cred.profile,
    configFile: config.CONFIG_FILE,
    apiBase: cred.apiBase || "",
  };
  if (cred.cookie) {
    sanitize.registerSecret(cred.cookie);
    const { client } = makeClient(args.flags);
    try {
      const m = await client.member();
      out.account = {
        memberType: m && m.member_type ? String(m.member_type) : "",
        accStatus: m && m.acc_status !== undefined ? Number(m.acc_status) : null,
        useCapacity: m && m.use_capacity !== undefined ? Number(m.use_capacity) : null,
        totalCapacity: m && m.total_capacity !== undefined ? Number(m.total_capacity) : null,
      };
    } catch (e) {
      // 账号信息读不到不影响"我是谁"的结论（登录态由 cookie 决定），
      // 但要如实说明，不能假装读到了。
      out.account = { error: e && e.message ? String(e.message) : String(e) };
    }
  }
  emit(out, Object.assign({}, ctx, {
    text: (r) => {
      console.log("登录态: " + (r.loggedIn ? "已登录" : "未登录") + "（来源 " + r.cookieSource + "）");
      console.log("Cookie: " + (r.cookie || "(未设置)"));
      console.log("Profile: " + r.profile);
      console.log("配置:   " + r.configFile);
      if (r.account && !r.account.error) {
        console.log("账号:   " + (r.account.memberType || "(未知)") +
          "  容量 " + (r.account.useCapacity === null ? "?" : r.account.useCapacity) + "/" +
          (r.account.totalCapacity === null ? "?" : r.account.totalCapacity));
      } else if (r.account && r.account.error) {
        console.log("账号:   读取失败：" + r.account.error);
      }
    },
  }));
  return 0;
}

// ── config：查看配置 / 改可写项 ────────────────────────────────────────
//
// 可写项白名单（凭据类一律拒绝，必须走 quark login）：
//   userAgent / apiBase / activeProfile
const CONFIG_WRITABLE = {
  userAgent: { scope: "profile", validate: (v) => (v.length > 0 && v.length <= 512 ? null : "userAgent 必须是 1..512 字符") },
  apiBase: { scope: "profile", validate: (v) => (/^https?:\/\//i.test(v) ? null : "apiBase 必须以 http:// 或 https:// 开头") },
  activeProfile: { scope: "global", validate: (v) => (config.PROFILE_NAME_RE.test(v) ? null : "profile 名非法（只允许字母数字开头，含 . _ -，最长 64 字符）") },
};
const CONFIG_CREDENTIAL_KEYS = new Set(["cookie", "cookies", "stoken", "token", "passcode", "pwd", "password", "secret"]);

async function cmdConfig(args, ctx) {
  const setKey = args.flags.set;
  if (setKey !== undefined && setKey !== true) {
    const key = String(setKey);
    const value = args.positional[0] === undefined ? "" : String(args.positional[0]);
    if (!value) {
      const e = new Error("缺少要写入的值。用法: quark config --set <key> <value>");
      e.errno = 2;
      throw e;
    }
    if (CONFIG_CREDENTIAL_KEYS.has(key.toLowerCase())) {
      const e = new Error(
        "凭据类配置项（" + key + "）不能用 --set 改：请用 quark login 写入登录态。"
      );
      e.errno = 2;
      throw e;
    }
    const spec = CONFIG_WRITABLE[key];
    if (!spec) {
      const e = new Error(
        "不可写的配置项：" + key + "（可写：" + Object.keys(CONFIG_WRITABLE).join(" / ") + "）"
      );
      e.errno = 2;
      throw e;
    }
    const problem = spec.validate(value);
    if (problem) {
      const e = new Error("配置项 " + key + " 的值不合法：" + problem);
      e.errno = 2;
      throw e;
    }

    const all = config.load();
    const prev = key === "activeProfile"
      ? String(all.activeProfile || "")
      : String((all.profiles && all.profiles[config.defaultProfile()] && all.profiles[config.defaultProfile()][key]) || "");
    if (key === "activeProfile") {
      all.activeProfile = value;
    } else {
      const pname = config.defaultProfile();
      if (!all.profiles || typeof all.profiles !== "object") all.profiles = {};
      if (!all.profiles[pname] || typeof all.profiles[pname] !== "object") all.profiles[pname] = {};
      all.profiles[pname][key] = value;
    }
    config.save(all, { force: true });
    emit({
      updated: key,
      value,
      previous: prev,
      scope: key === "activeProfile" ? "global" : "profile:" + config.defaultProfile(),
      file: config.CONFIG_FILE,
    }, Object.assign({}, ctx, {
      text: (r) => console.log("已更新 " + r.updated + "（scope " + r.scope + "）→ " + r.value),
    }));
    return 0;
  }

  // 查看模式
  const cred = config.resolveCredentials(args.flags.profile);
  const all = config.load();
  const profiles = (all && typeof all.profiles === "object" && all.profiles) || {};
  const rows = Object.keys(profiles).map((name) => {
    const entry = profiles[name] || {};
    return {
      profile: name,
      cookie: entry.cookie ? "***set***" : "",
      userAgent: entry.userAgent ? String(entry.userAgent) : "",
      apiBase: entry.apiBase ? String(entry.apiBase) : "",
    };
  });
  emit({
    configFile: config.CONFIG_FILE,
    activeProfile: String(all.activeProfile || ""),
    profile: cred.profile,
    cookie: cred.cookie ? "***set***" : "",
    cookieSource: cred.source,
    apiBase: cred.apiBase || "",
    userAgent: cred.userAgent || "",
    profiles: rows,
  }, Object.assign({}, ctx, {
    text: (r) => {
      console.log("配置文件: " + r.configFile);
      console.log("当前 profile: " + r.profile + "（来源 " + r.cookieSource + "）");
      console.log("Cookie: " + (r.cookie || "(未设置)"));
      console.log("apiBase: " + (r.apiBase || "(默认)"));
      for (const p of r.profiles) {
        console.log("  - " + p.profile + "  cookie=" + (p.cookie || "(未设置)"));
      }
    },
  }));
  return 0;
}

// ── help：总览 / 单命令详情页 ──────────────────────────────────────────
async function cmdHelp(args, ctx) {
  const name = args.positional[0];
  if (!name) {
    const overview = commandsLib.buildOverview(VERSION);
    emit(overview, Object.assign({}, ctx, {
      text: (r) => console.log(r.usage),
    }));
    return 0;
  }
  const cmd = commandsLib.getCommand(name);
  if (!cmd) {
    const e = new Error("未知命令：" + name);
    e.errno = 2;
    e.extra = { available: commandsLib.listCommands() };
    throw e;
  }
  const detail = commandsLib.toJson(cmd);
  emit(detail, Object.assign({}, ctx, {
    text: (r) => console.log(commandsLib.buildCommandText(cmd)),
  }));
  return 0;
}

// ── 主流程 ───────────────────────────────────────────────────────────

async function main(argv) {
  // parseArgs 可能因**未知选项**抛错（errno=2）。
  // 它必须走与其它用法错误**同一条**失败出口（结构化信封 + 退出码 2），
  // 而不是变成未捕获异常（那样进程会以 1 退出、输出是 Node 的堆栈）。
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const flags = parseArgsLenient(argv);
    const json = toBool(flags.json);
    const ctx = {
      json,
      noMeta: toBool(flags["no-meta"]),
      verbose: toBool(flags.verbose),
      jsonCtx: {
        command: flags.__command || null,
        profile: flags.profile || config.defaultProfile(),
        startedAt: startedAtRef,
      },
      jsonFile: typeof flags["json-file"] === "string" ? flags["json-file"] : null,
    };
    return fail(err, ctx);
  }
  const flags = args.flags;
  const json = toBool(flags.json);
  const noMeta = toBool(flags["no-meta"]);
  const verbose = toBool(flags.verbose);
  const startedAt = Date.now();
  startedAtRef = startedAt;
  const jsonCtx = { command: args.command || null, profile: flags.profile || config.defaultProfile(), startedAt };

  const ctx = { json, noMeta, jsonCtx, verbose, jsonFile: typeof flags["json-file"] === "string" ? flags["json-file"] : null };

  // 失败路径也要用**同一个** jsonCtx：早期实现在 catch 里重建 ctx，
  // 结果失败输出的 meta.elapsedMs 恒为 0（看着像"没干活"）。

  if (flags.version) {
    console.log(VERSION);
    return 0;
  }
  if (!args.command || toBool(flags.help)) {
    // `quark --help` → 总览；`quark <cmd> --help` → 该命令的详情页。
    // 两者都从命令目录生成（lib/commands.js 是唯一事实来源）。
    if (args.command && toBool(flags.help)) {
      return cmdHelp({ positional: [args.command], flags }, ctx);
    }
    if (json) {
      emit(commandsLib.buildOverview(VERSION), ctx);
    } else {
      console.log(commandsLib.buildUsage(VERSION));
    }
    return toBool(flags.help) ? 0 : 1;
  }

  switch (args.command) {
    case "transfer": return cmdTransfer(args, ctx);
    case "search": return cmdSearch(args, ctx);
    case "ls": return cmdLs(args, ctx);
    case "get": return cmdGet(args, ctx);
    case "doctor": return cmdDoctor(args, ctx);
    case "verify": return cmdVerify(args, ctx);
    case "error": return cmdError(args, ctx);
    case "login": return cmdLogin(args, ctx);
    case "profile": return cmdProfile(args, ctx);
    case "share": return cmdShare(args, ctx);
    case "mkdir": return cmdMkdir(args, ctx);
    case "rm": return cmdRm(args, ctx);
    case "mv": return cmdMv(args, ctx);
    case "rename": return cmdRename(args, ctx);
    case "quota": return cmdQuota(args, ctx);
    case "put": return cmdPut(args, ctx);
    case "recycle": return cmdRecycle(args, ctx);
    case "offline": return cmdOffline(args, ctx);
    case "cp": return cmdCp(args, ctx);
    case "du": return cmdDu(args, ctx);
    case "index": return cmdIndex(args, ctx);
    case "ask": return cmdAsk(args, ctx);
    case "cat": return cmdCat(args, ctx);
    case "head": return cmdHead(args, ctx);
    case "tail": return cmdTail(args, ctx);
    case "grep": return cmdGrep(args, ctx);
    case "peek": return cmdPeek(args, ctx);
    case "preview": return cmdPreview(args, ctx);
    case "organize": return cmdOrganize(args, ctx);
    case "dedup": return cmdDedup(args, ctx);
    case "serve": return cmdServe(args, ctx);
    case "whoami": return cmdWhoami(args, ctx);
    case "config": return cmdConfig(args, ctx);
    case "help": return cmdHelp(args, ctx);
    default: {
      const e = new Error("未知命令：" + args.command + "（用 quark --help 看用法）");
      e.errno = 2;
      throw e;
    }
  }
}

ensureUtf8Console();

/**
 * 本次运行的起始时刻（模块级）。
 * 为什么放模块级：失败路径在 main() 的 catch 里，会**重新**构造一份 ctx；
 * 早期实现在那里重置了 startedAt，导致失败输出的 meta.elapsedMs 恒为 0。
 */
let startedAtRef = Date.now();

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = typeof code === "number" ? code : 0;
  })
  .catch((err) => {
    const args = parseArgs(process.argv.slice(2));
    const ctx = {
      json: toBool(args.flags.json),
      noMeta: toBool(args.flags["no-meta"]),
      verbose: toBool(args.flags.verbose),
      jsonCtx: {
        command: args.command || null,
        profile: args.flags.profile || config.defaultProfile(),
        startedAt: startedAtRef,
      },
      jsonFile: typeof args.flags["json-file"] === "string" ? args.flags["json-file"] : null,
    };
    const code = fail(err, ctx);
    process.exitCode = code;
  });
