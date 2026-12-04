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

  // 命令名确定后，剔除不认识的选项（防止 --pwd 写到别的命令上）
  const known = knownFor(command);
  for (const key of Object.keys(flags)) {
    if (!known.has(key)) delete flags[key];
  }
  return { command, positional, flags };
}

/**
 * 输出信封。
 * @param {object} payload
 * @param {object} opts { json, noMeta, jsonCtx, jsonFile }
 */
function emit(payload, opts = {}) {
  const safe = sanitize.maskCredentialFields(sanitize.redactSecrets(payload));
  const withOk = Object.assign({ ok: !safe.error }, safe);
  const final = withMeta(withOk, Object.assign({}, opts.jsonCtx, { noMeta: opts.noMeta }));
  const json = JSON.stringify(final, null, 2);
  if (opts.jsonFile) {
    fs.writeFileSync(opts.jsonFile, json, { encoding: "utf-8", mode: 0o600 });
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
  assertLoggedIn(cred);
  const limit = Number(args.flags.limit || 100);
  const result = await filesLib.searchFiles(client, keyword, {
    regex: toBool(args.flags.regex),
    limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
    maxFiles: Number(args.flags["max-files"]) || undefined,
    maxDepth: Number(args.flags["max-depth"]) || undefined,
  });
  const entries = result.entries.map((e) => ({
    name: e.name,
    path: e.path || null,
    fid: e.fid,
    type: e.type,
    size: e.size,
  }));
  emit({
    keyword,
    mode: result.mode,
    count: entries.length,
    truncated: result.truncated === true,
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
  const destDir = typeof args.flags.output === "string" ? args.flags.output : process.cwd();
  const resolved = await filesLib.resolvePath(client, p, {});
  if (resolved.isDir) {
    const e = new Error("目标是目录，不能直接下载：" + filesLib.joinPath(resolved.segments));
    e.errno = 2;
    throw e;
  }
  const result = await downloadLib.downloadFile({
    client,
    entry: resolved.entry,
    destDir,
    resume: toBool(args.flags.resume),
    force: toBool(args.flags.force),
    chunkSize: Number(args.flags["chunk-size"]) || undefined,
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
      console.log("已下载：" + r.localPath);
      console.log("size=" + r.size + " verified=" + r.verified + " md5=" + r.md5 + " md5Match=" + r.md5Match);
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
      console.log("md5=" + r.md5 + (r.expectedMd5 ? "（网盘声明 " + r.expectedMd5 + "，一致=" + r.md5Match + "）" : ""));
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
  const code = args.positional[0];
  if (!code) {
    const e = new Error("缺少错误码。用法: quark error <code>");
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
    emit({
      profile,
      cookie: "***set***",
      source: "qr",
      cookieCount: result.cookies.length,
      configFile: config.CONFIG_FILE,
    }, Object.assign({}, ctx, {
      text: (r) => {
        console.log("扫码登录成功，profile " + r.profile + " 已写入（cookie 掩码，不回显）");
        console.log("配置文件: " + r.configFile);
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
  const rows = config.listProfiles();
  emit({ profiles: rows, count: rows.length }, Object.assign({}, ctx, {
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

  const e = new Error("未知 share 动作：" + action + "（可用：set / cancel / list）");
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
        console.log("[dry-run] 将删除以下路径（未实际删除）：");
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
  const args = parseArgs(argv);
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
    case "du": return cmdDu(args, ctx);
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
