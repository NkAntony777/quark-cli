// test/batch7-p1-fixes.test.js — 第 5 批复核发现的 3 个真实缺陷的回归测试
//
// 覆盖：
//   P1-1 · bin/quark.js 的 put 目录分支恒抛 ReferenceError（r 未定义）
//         ⇒ 必须**走命令路径**（子进程调 node bin/quark.js），
//           断言 stdout 只有**一个** JSON 信封、退出码 0/9。
//   P1-2 · cp 在默认配置下恒被护栏拒（errno=2）
//         ⇒ 中转区与配置目录分离 + 护栏按文件/子目录级细化。
//   P2   · md5 字段在不同命令里含义不同（put 回退成本地内容 md5）
//         ⇒ md5 只放远端权威混淆值（拿不到就 null），本地内容 md5 归 localMd5。
//
// 口径：全部用假服务器（test/helpers/fake-server.js），不碰真实账号。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

/**
 * 把 stdout 切成若干 JSON 文档（一次调用**应只输出一个**信封）。
 * @param {string} text
 * @returns {object[]}
 */
function splitJsonDocs(text) {
  const docs = [];
  const s = String(text || "");
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf("{", i);
    if (start < 0) break;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = start; j < s.length; j++) {
      const ch = s.charAt(j);
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch.charCodeAt(0) === 92) { esc = true; continue; }
        if (ch === "\"") inStr = false;
        continue;
      }
      if (ch === "\"") { inStr = true; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end < 0) break;
    const raw = s.slice(start, end + 1);
    try { docs.push(JSON.parse(raw)); } catch (e) { docs.push({ __unparsable: raw.slice(0, 400) }); }
    i = end + 1;
  }
  return docs;
}

/** 建一个一次性临时目录。 */
function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 递归删临时目录。 */
function rmDir(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

/**
 * 假服务器：支持 put 目录递归需要的三个写端点 + file/sort。
 * @param {object} opts { failFile: string } 指定哪个文件名上传失败（测部分失败）
 */
async function putDrive(opts = {}) {
  return startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [], metadata: { total: 0 } });
    }
    if (url.pathname === "/1/clouddrive/file" && req.method === "POST") {
      // 建目录
      return ok({ fid: "dir-" + String(body.file_name || "d"), pdir_fid: String(body.pdir_fid || "0"), file_name: body.file_name });
    }
    if (url.pathname === "/1/clouddrive/file/formupload/pre") {
      if (opts.failFile && body.file_name === opts.failFile) {
        return { status: 500, body: { status: 500, code: 500, message: "synthetic upload failure" } };
      }
      return ok({ task_id: "t-" + String(body.file_name || "x"), upload_id: "rapid-t", obj_key: "obj-" + String(body.file_name || "x") });
    }
    if (url.pathname === "/1/clouddrive/file/upload/finish") {
      return ok({ fid: "fid-" + String(body.obj_key || "o"), pdir_fid: "0", size: 7, finish: true });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
}

// ── P1-1：put 目录分支（**走命令路径**）─────────────────────────────────

test("P1-1 put 目录（命令路径）：上传成功 ⇒ 退出码 0、stdout 只有一个 JSON 信封", async () => {
  const dir = tmpDir("quark-b7-put-");
  fs.mkdirSync(path.join(dir, "nested"), { recursive: true });
  fs.writeFileSync(path.join(dir, "a.txt"), "alpha");
  fs.writeFileSync(path.join(dir, "nested", "b.txt"), "beta");
  const server = await putDrive();
  try {
    const r = await runCli(["put", dir, "/目标目录", "--yes", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    const docs = splitJsonDocs(r.stdout);
    assert.strictEqual(docs.length, 1, "stdout 应只有一个 JSON 信封，实际 " + docs.length + "\n" + r.stdout + r.stderr);
    assert.strictEqual(r.status, 0, "上传成功应退出码 0，实际 " + r.status + "\n" + r.stdout + r.stderr);
    assert.strictEqual(docs[0].ok, true);
    assert.strictEqual(docs[0].succeeded, 2);
    assert.strictEqual(docs[0].failed, 0);
    assert.strictEqual(docs[0].total, 2);
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("P1-1 put 目录 --dry-run（命令路径）：退出码 0、stdout 只有一个 JSON 信封", async () => {
  const dir = tmpDir("quark-b7-putdry-");
  fs.writeFileSync(path.join(dir, "a.txt"), "alpha");
  const server = await putDrive();
  try {
    const r = await runCli(["put", dir, "/目标目录", "--dry-run", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    const docs = splitJsonDocs(r.stdout);
    assert.strictEqual(docs.length, 1, "stdout 应只有一个 JSON 信封，实际 " + docs.length + "\n" + r.stdout + r.stderr);
    assert.strictEqual(r.status, 0, "dry-run 应退出码 0，实际 " + r.status);
    assert.strictEqual(docs[0].dryRun, true);
    // dry-run 不该发任何写请求
    const writes = server.requests.filter((q) =>
      q.method === "POST" && (q.path.includes("formupload") || q.path.includes("upload/finish") || q.path === "/1/clouddrive/file"));
    assert.strictEqual(writes.length, 0, "dry-run 不应发写请求");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("P1-1 put 目录部分失败（命令路径）：退出码 9、stdout 仍只有一个 JSON 信封", async () => {
  const dir = tmpDir("quark-b7-putfail-");
  fs.writeFileSync(path.join(dir, "ok.txt"), "alpha");
  fs.writeFileSync(path.join(dir, "bad.txt"), "beta");
  const server = await putDrive({ failFile: "bad.txt" });
  try {
    const r = await runCli(["put", dir, "/目标目录", "--yes", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    const docs = splitJsonDocs(r.stdout);
    assert.strictEqual(docs.length, 1, "stdout 应只有一个 JSON 信封，实际 " + docs.length + "\n" + r.stdout + r.stderr);
    assert.strictEqual(r.status, 9, "部分失败应退出码 9（PARTIAL_FAILURE），实际 " + r.status + "\n" + r.stdout + r.stderr);
    assert.strictEqual(docs[0].failed, 1);
    assert.strictEqual(docs[0].succeeded, 1);
  } finally {
    await server.close();
    rmDir(dir);
  }
});

// ── P1-2：cp 在默认配置下不再被护栏拒 ──────────────────────────────

test("P1-2 cp：默认配置（HOME 指向临时目录）下不再被 errno=2 拒", async () => {
  const guard = require("../lib/guard");
  const pathsLib = require("../lib/paths");
  // 默认安装：两个环境变量都不设 ⇒ configDir === homeDir === <HOME>/.quark-cli
  const home = tmpDir("quark-b7-home-");
  const env = { HOME: home, USERPROFILE: home };
  const staging = pathsLib.stagingDir(env);
  const stageFile = path.join(staging, "quark-cp-xyz", "a.txt");
  // 内部中转（allowStaging）⇒ 放行
  const c1 = guard.classifyLocalPath(stageFile, env, { allowStaging: true });
  assert.strictEqual(c1.sensitive, false, "staging 区的中转文件应放行: " + c1.reason);
  // 但**用户可见**的下载目标（不走 allowStaging）⇒ 仍被拒
  const c2 = guard.classifyLocalPath(stageFile, env);
  assert.strictEqual(c2.sensitive, true, "用户可见目标不该被放行");
  rmDir(home);
});

test("P1-2 护栏：配置目录里的凭据/用户文件仍然被拒（细化后不放松）", () => {
  const guard = require("../lib/guard");
  const env = { QUARK_CONFIG_DIR: "D:/cfg", QUARK_HOME: "D:/home" };
  // ① 凭据文件
  assert.strictEqual(guard.classifyLocalPath("D:/cfg/config.json", env).sensitive, true);
  assert.strictEqual(guard.classifyLocalPath("D:/cfg/.env", env).sensitive, true);
  // ② 用户放在配置目录里的其它文件
  assert.strictEqual(guard.classifyLocalPath("D:/cfg/notes.txt", env).sensitive, true);
  // ③ 浏览器会话目录
  assert.strictEqual(guard.classifyLocalPath("D:/home/web-profile/Default/Cookies", env).sensitive, true);
  assert.strictEqual(guard.classifyLocalPath("D:/home/browser-profile/x", env).sensitive, true);
  // ④ staging 区**只**在 allowStaging 时放行
  assert.strictEqual(guard.classifyLocalPath("D:/home/staging/quark-cp-1/a.txt", env, { allowStaging: true }).sensitive, false);
  // staging 在 **数据根**下（不是配置目录）⇒ 默认就不敏感；只有当它落在配置目录里时，
  //    才需要 allowStaging 豁免（默认安装下 home===configDir 的情形）。
  assert.strictEqual(guard.classifyLocalPath("D:/home/staging/quark-cp-1/a.txt", env).sensitive, false);
});

test("P1-2 cp：中转目录落在 staging 区（不是配置目录）", () => {
  const pathsLib = require("../lib/paths");
  const env = { QUARK_CONFIG_DIR: "D:/cfg", QUARK_HOME: "D:/home" };
  assert.strictEqual(pathsLib.stagingDir(env), path.join("D:/home", "staging"));
  // staging 与 configDir **不同**（即使 home===configDir 时也在其下但被精确豁免）
  assert.strictEqual(pathsLib.stagingDir({}), path.join(pathsLib.homeDir({}), "staging"));
});

// ── P2：md5 字段口径统一 ────────────────────────────────────────────

// ⚠️ 口径事实（2026-12-04 真实账号实测，见 docs/evidence/ 下同日证据）：
//   `upload/finish` 响应里的 md5 **只是回显**我们送上去的**本地明文 MD5**，
//   **不是**网盘权威值；网盘权威（混淆）md5 **只在 /file/download 的条目里**。
//   ⇒ put 的 md5 必须**上传后按 fid 再查一次 file/download**，查不到就是 null。
test("P2 put 输出：md5 取自 file/download 的网盘权威值（不是 finish 的回显），本地明文在 localMd5", async () => {
  const uploadLib = require("../lib/upload");
  const dir = tmpDir("quark-b7-md5-");
  const f = path.join(dir, "a.txt");
  fs.writeFileSync(f, "alpha");
  const contentMd5 = crypto.createHash("md5").update("alpha").digest("hex");
  const REMOTE = "0123456789abcdef0123456789abcdef";
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") return ok({ list: [{ fid: "d1", file_name: "d", dir: true, size: 0 }], metadata: { total: 1 } });
    if (url.pathname === "/1/clouddrive/file/formupload/pre") {
      return ok({ task_id: "t1", upload_id: "rapid-t", obj_key: "obj1" });
    }
    if (url.pathname === "/1/clouddrive/file/upload/finish") {
      // ⚠️ finish 回显的 md5 **就是本地明文 md5**（真实账号实测）⇒ 不能用它当权威值
      return ok({ fid: "f1", pdir_fid: "0", size: 5, md5: contentMd5, finish: true });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      return ok([{ fid: "f1", file_name: "a.txt", size: 5, md5: REMOTE }]);
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({ cookie: "dummy=1", apiBase: server.url });
    const r = await uploadLib.uploadFile({
      client, localPath: f, remoteDir: "/d", confirm: true,
      stateDir: path.join(dir, "state"),
    });
    assert.strictEqual(r.md5, REMOTE, "md5 应是 file/download 给的网盘权威混淆值");
    assert.notStrictEqual(r.md5, contentMd5, "md5 不能是 finish 回显的本地明文值");
    assert.strictEqual(r.localMd5, contentMd5, "localMd5 应是本地内容 md5");
    assert.notStrictEqual(r.md5, r.localMd5, "md5 与 localMd5 不能是同一个东西");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("P2 put 输出：拿不到权威 md5 时显式为 null（不回退成本地明文）", async () => {
  const uploadLib = require("../lib/upload");
  const dir = tmpDir("quark-b7-md5b-");
  const f = path.join(dir, "a.txt");
  fs.writeFileSync(f, "alpha");
  const contentMd5 = crypto.createHash("md5").update("alpha").digest("hex");
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") return ok({ list: [{ fid: "d1", file_name: "d", dir: true, size: 0 }], metadata: { total: 1 } });
    if (url.pathname === "/1/clouddrive/file/formupload/pre") {
      return ok({ task_id: "t1", upload_id: "rapid-t", obj_key: "obj1" });
    }
    if (url.pathname === "/1/clouddrive/file/upload/finish") {
      return ok({ fid: "f1", pdir_fid: "0", size: 5, finish: true }); // 不带 md5
    }
    // file/download 查不到 ⇒ md5 只能是 null（未知），不得回退成本地明文
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({ cookie: "dummy=1", apiBase: server.url });
    const r = await uploadLib.uploadFile({
      client, localPath: f, remoteDir: "/d", confirm: true,
      stateDir: path.join(dir, "state"),
    });
    assert.strictEqual(r.md5, null, "拿不到权威 md5 ⇒ md5 应显式为 null");
    assert.strictEqual(r.localMd5, contentMd5, "localMd5 应是本地内容 md5");
    assert.notStrictEqual(r.md5, r.localMd5, "md5 与 localMd5 不能是同一个东西");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("P2 口径自证：md5 在所有命令里只装一种东西（网盘声明值），本地明文一律叫 localMd5", () => {
  const fsx = require("node:fs");
  const read = (rel) => fsx.readFileSync(path.join(__dirname, "..", rel), "utf8");
  // ① put/download/verify 的 result 块里，md5 必须来自**网盘侧**，本地明文必须是 localMd5
  const up = read("lib/upload.js");
  assert.ok(/md5: remoteMd5/.test(up), "upload.js 应把网盘权威值放进 md5");
  assert.ok(/localMd5: h\.md5/.test(up), "upload.js 应把本地明文放进 localMd5");
  assert.ok(
    !/md5: finData\.md5/.test(up),
    "upload.js 不得把 upload/finish 的 md5（= 本地明文回显）当网盘权威值"
  );
  const dl = read("lib/download.js");
  assert.ok(/md5: serverMd5 \? serverMd5 : null/.test(dl), "download.js 应把网盘声明值放进 md5");
  assert.ok(/localMd5,/.test(dl), "download.js 应把本地明文放进 localMd5");
  const vf = read("lib/verify.js");
  assert.ok(/md5: expectedMd5 \? expectedMd5 : null/.test(vf), "verify.js 应把网盘声明值放进 md5");
  assert.ok(/localMd5: md5/.test(vf), "verify.js 应把本地明文放进 localMd5");
  // ② 输出对象里不得再出现「md5 字段 = 本地明文」的旧式回退
  //    ⚠️ **只查返回给调用方的输出对象**：
  //    - "md5: h.md5" 出现在 formUploadPre 请求体里是**对的**（上传协议要送本地 md5）；
  //    - "md5: h.md5" 出现在 checkpoint 里也是**对的**（记录本地内容以支持续传）；
  //    ⇒ 全文正则会误伤这两处，必须逐个看输出对象的字面量。
  //    做法：把源码里**返回给调用方**的 result/return 块抠出来再查。
  const NL = String.fromCharCode(10);
  const OUTPUT_BLOCKS = [
    // [文件, 块起始标记, 块结束标记]
    ["lib/upload.js", "  const result = {", "\n  };"],
    ["lib/upload.js", "      results.push({", "\n      });"],
    ["lib/download.js", "  return {" + NL + "    localPath: target,", NL + "  };"],
    ["lib/verify.js", "  return {" + NL + "    localPath,", NL + "  };"],
    ["lib/copy.js", "  return {" + NL + "    src: filesLib.joinPath(resolved.segments),", NL + "  };"],
  ];
  for (const [rel, startMark, endMark] of OUTPUT_BLOCKS) {
    // ⚠️ 仓库文本文件是 CRLF ⇒ 标记按 LF 写，读取后必须归一化再匹配
    const src = read(rel).replace(/\r\n/g, NL);
    const si = src.indexOf(startMark);
    assert.ok(si >= 0, rel + " 找不到输出块起点: " + startMark);
    const ei = src.indexOf(endMark, si);
    assert.ok(ei > si, rel + " 找不到输出块终点: " + endMark);
    const block = src.slice(si, ei + endMark.length);
    // 键名恰好是 md5（前面不能有别的标识符字符）且值是本地明文 ⇒ 违规
    assert.ok(
      !/(^|[^\w])md5:\s*h\.md5\b/.test(block),
      rel + " 的输出块把本地明文 h.md5 装进了 md5 字段"
    );
    assert.ok(
      !/(^|[^\w])md5:\s*md5\b/.test(block),
      rel + " 的输出块把本地明文 md5 装进了 md5 字段"
    );
    // upload/finish 的回显 md5 绝不能被当作权威值
    assert.ok(
      !/(^|[^\w])md5:\s*finData\.md5/.test(block),
      rel + " 的输出块把 upload/finish 的回显 md5 当成网盘权威值"
    );
  }
  // ③ upload.js 必须**真的**去查 file/download（否则 md5 永远拿不到权威值）
  assert.ok(/fileDownload/.test(read("lib/upload.js")), "upload.js 应按 fid 查 file/download 取权威 md5");
  assert.ok(
    !/(^|[^\w])md5:\s*finData\.md5/.test(read("lib/upload.js")),
    "upload.js 不得把 upload/finish 的回显 md5 当成网盘权威值"
  );
});

test("P2 cp 的 md5 注释与字段：md5=远端口径、localMd5=本地内容口径", () => {
  const copySrc = require("node:fs").readFileSync(path.join(__dirname, "..", "lib", "copy.js"), "utf8");
  // ⚠️ 注释里「远端 ↔ 远端」中间有空格（中文排版）⇒ 匹配要容忍空格
  assert.ok(/远端\s*↔\s*远端/.test(copySrc), "copy.js 应写明「远端↔远端」可比");
  assert.ok(/localMd5/.test(copySrc), "copy.js 应给出 localMd5");
  assert.ok(/srcMd5/.test(copySrc), "copy.js 应给出源端的网盘权威 md5（srcMd5）");
  assert.ok(/md5Match/.test(copySrc), "copy.js 应给出 md5Match");
});
