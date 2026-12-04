// test/batch5-copy-upload.test.js — 第 5 批回归：cp（get+put 组合）、put 目录递归、offline 登记
//
// 口径：全部用**假服务器**（test/helpers/fake-server.js），不碰真实账号。
// 每个用例都钉死**请求形态**（方法/路径/请求体/请求头）——接口变了测试立刻红。
//
// 本文件含**故意**的提取码形态样例（用于验证扫描器仍判红），
// 已在 scripts/check-evidence.js 的合成夹具豁免名单里登记。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { startFakeServer, ok, failEnvelope } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const uploadLib = require("../lib/upload");
const copyLib = require("../lib/copy");
const commandsLib = require("../lib/commands");

/** 建一个一次性临时目录（测试结束即删）。 */
function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 递归删临时目录。 */
function rmDir(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

/**
 * 造一个能吃 formupload/pre + upload/finish 的假服务器。
 * @param {object} opts { onPre, onFinish }
 */
function uploadServer(opts = {}) {
  let dirSeq = 0;
  return startFakeServer((req, body, url) => {
    if (req.method === "GET" && url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: opts.list || [] });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file") {
      // 建目录：返回新 fid（真实接口会回 fid，见 lib/write-ops.js）
      dirSeq += 1;
      return ok({ fid: "dir-fid-" + dirSeq, pdir_fid: body && body.pdir_fid, file_name: body && body.file_name });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/formupload/pre") {
      if (typeof opts.onPre === "function") {
        const custom = opts.onPre(body);
        if (custom) return custom;
      }
      return ok({
        task_id: "task-1",
        upload_id: "rapid-test",
        obj_key: "obj-1",
      });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/upload/finish") {
      if (typeof opts.onFinish === "function") {
        const custom = opts.onFinish(body);
        if (custom) return custom;
      }
      // ⚠️ finish 的 md5 **只是回显我们送上去的本地明文 MD5**（真实账号实测）
      //    ⇒ 不是网盘权威值；权威值在 file/download 里（见下方分支）。
      return ok({
        fid: "fid-new-1",
        pdir_fid: "0",
        size: (body && body.obj_key && opts.sizes && opts.sizes[body.obj_key]) || 7,
        md5: "echo-of-local-md5",
        finish: true,
      });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/download") {
      // 网盘权威（混淆）md5 —— 按请求的 fid 逐个回
      const fids = Array.isArray(body && body.fids) ? body.fids : [];
      return ok(fids.map((fid) => ({ fid: String(fid), file_name: "f", size: 7, md5: "obfuscated-md5" })));
    }
    return ok({});
  });
}

// ── put：目录递归上传 ────────────────────────────────────────────────

test("put 目录：递归上传多个文件，并输出每个文件的 size 与校验字段", async () => {
  const dir = tmpDir("quark-cli-b5-put-");
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(dir, "a.txt"), "hello-a");
  fs.writeFileSync(path.join(dir, "sub", "b.txt"), "hello-b");

  const server = await uploadServer();
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    const stateDir = tmpDir("quark-cli-b5-state-");
    const r = await uploadLib.uploadDirectory({
      client,
      localDir: dir,
      remoteDir: "/目标",
      confirm: true,
      stateDir,
    });

    assert.strictEqual(r.total, 2, "应上传 2 个文件");
    assert.strictEqual(r.succeeded, 2, "两个文件都应成功");
    assert.strictEqual(r.failed, 0);

    // 每个文件都要有 size 与校验字段
    for (const it of r.results) {
      assert.strictEqual(it.ok, true, it.rel + " 应成功");
      assert.strictEqual(typeof it.size, "number", it.rel + " 应有 size");
      assert.ok(it.size > 0, it.rel + " size 应大于 0");
      // ⚠️ md5 口径（2026-12-04 P2 修复 · 全仓统一）：
      //   md5 = **网盘声明的混淆值**（file/download 给的）；localMd5 = **本地明文 MD5**。
      //   两个字段语义不能混：md5 ≠ localMd5。
      assert.strictEqual(it.md5, "obfuscated-md5", it.rel + " 的 md5 应是网盘权威混淆值");
      assert.match(String(it.localMd5), /^[0-9a-f]{32}$/, it.rel + " 应有本地明文 md5");
      assert.notStrictEqual(it.md5, it.localMd5, it.rel + " 的 md5 与 localMd5 不能相同");
      assert.match(String(it.sha1), /^[0-9a-f]{40}$/, it.rel + " 应有 sha1");
    }
    // 子目录应映射到远端子路径
    const sub = r.results.find((x) => x.rel === "sub/b.txt");
    assert.ok(sub, "应有 sub/b.txt");
    assert.strictEqual(sub.remotePath, "/目标/sub/b.txt");
    const top = r.results.find((x) => x.rel === "a.txt");
    assert.strictEqual(top.remotePath, "/目标/a.txt");

    rmDir(stateDir);
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("put 目录：--dry-run 不发任何写请求，但报出每个文件的 size", async () => {
  const dir = tmpDir("quark-cli-b5-put-dry-");
  fs.writeFileSync(path.join(dir, "a.txt"), "hello-a");
  const server = await uploadServer();
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    const r = await uploadLib.uploadDirectory({
      client,
      localDir: dir,
      remoteDir: "/目标",
      dryRun: true,
      confirm: true,
    });
    assert.strictEqual(r.dryRun, true);
    assert.strictEqual(r.total, 1);
    assert.strictEqual(r.results[0].size, 7);
    // ⚠️ md5 口径（2026-12-04 P2 修复）：md5 **只放远端权威混淆值**，
    //    dry-run 时还没上传 ⇒ 远端值不存在 ⇒ 显式为 null；
    //    本地内容 md5 在 localMd5。
    assert.strictEqual(r.results[0].md5, null, "dry-run 的 md5 应为 null（远端权威值还没产生）");
    assert.match(String(r.results[0].localMd5), /^[0-9a-f]{32}$/, "localMd5 应是本地内容 md5");
    // **不能**发出任何写请求（formupload/pre / upload/finish）
    const writes = server.requests.filter(
      (q) => q.path.includes("formupload") || q.path.includes("upload/finish")
    );
    assert.strictEqual(writes.length, 0, "dry-run 不应发写请求");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("put 目录：缺 --yes 时在**任何网络请求之前**就拒绝（errno=2）", async () => {
  const dir = tmpDir("quark-cli-b5-put-yes-");
  fs.writeFileSync(path.join(dir, "a.txt"), "hello-a");
  const server = await uploadServer();
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    await assert.rejects(
      () => uploadLib.uploadDirectory({ client, localDir: dir, remoteDir: "/目标" }),
      (e) => {
        assert.strictEqual(e.errno, 2, "应是 errno=2（用法/参数类）");
        return true;
      }
    );
    assert.strictEqual(server.requests.length, 0, "缺 --yes 时不应发任何请求");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("put 目录：目录里含敏感文件（.env）时**整体拒绝**（护栏真正接线）", async () => {
  const dir = tmpDir("quark-cli-b5-put-guard-");
  fs.writeFileSync(path.join(dir, "ok.txt"), "fine");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET=1");
  const server = await uploadServer();
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    await assert.rejects(
      () => uploadLib.uploadDirectory({ client, localDir: dir, remoteDir: "/目标", confirm: true }),
      (e) => {
        assert.strictEqual(e.reason, "sensitive-local-upload");
        assert.ok(Array.isArray(e.sensitive) && e.sensitive.length >= 1);
        return true;
      }
    );
    // fail fast：一个文件都不该传
    const writes = server.requests.filter((q) => q.path.includes("formupload"));
    assert.strictEqual(writes.length, 0, "命中护栏时不应上传任何文件");
  } finally {
    await server.close();
    rmDir(dir);
  }
});

test("put 目录：ensureRemoteDir 会为子目录创建远端目录（dir_init_lock=false）", async () => {
  const server = await uploadServer();
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    const r = await uploadLib.ensureRemoteDir(client, "/a/b");
    assert.strictEqual(r.path, "/a/b");
    assert.deepStrictEqual(r.created, ["/a", "/a/b"]);
    const mk = server.requests.filter((q) => q.path === "/1/clouddrive/file" && q.method === "POST");
    assert.strictEqual(mk.length, 2, "应建 2 个目录");
    // ⚠️ dir_init_lock 必须 false —— true 建出来的是锁定的占位目录（列表里看不到）
    for (const q of mk) {
      assert.strictEqual(q.body.dir_init_lock, false, "建目录必须 dir_init_lock=false");
    }
  } finally {
    await server.close();
  }
});

// ── cp：get + put 组合 ────────────────────────────────────────────────

test("cp：组合实现 —— 先下载（file/download 取直链）再上传（formupload/finish）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (req.method === "GET" && url.pathname === "/1/clouddrive/file/sort") {
      // 根目录里同时有源文件与目标目录（resolvePath 逐段下钻，两次都查根目录）
      return ok({
        list: [
          { fid: "f1", file_name: "a.txt", size: 7, dir: false },
          { fid: "d-backup", file_name: "备份", dir: true, size: 0 },
        ],
      });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/download") {
      // 网盘权威 md5 按 fid 分派：源端 f1 与目标端 fid-cp 各给各的
      // （真实账号实测：同内容 ⇒ 同混淆值 ⇒ 两端应相同）
      const fids = Array.isArray(body && body.fids) ? body.fids : [];
      return ok(fids.map((fid) => ({
        fid: String(fid),
        file_name: "a.txt",
        size: 7,
        md5: "obfuscated-md5",
        download_url: serverRef.url + "/blob/a.txt",
      })));
    }
    if (req.method === "GET" && url.pathname === "/blob/a.txt") {
      return { status: 200, body: "hello-a" };
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/formupload/pre") {
      return ok({ task_id: "t-cp", upload_id: "rapid-cp", obj_key: "obj-cp" });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/upload/finish") {
      // ⚠️ finish 回显的是本地明文 md5（真实账号实测）⇒ 不是权威值
      return ok({ fid: "fid-cp", pdir_fid: "0", size: 7, md5: "echo-of-local-md5", finish: true });
    }
    return ok({});
  });
  let serverRef = server;
  const stateDir = tmpDir("quark-cli-b5-cp-state-");
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    const r = await copyLib.copyPath({
      client,
      src: "/a.txt",
      dst: "/备份",
      confirm: true,
      stateDir,
      fetchImpl: globalThis.fetch,
    });
    assert.strictEqual(r.transport, "get+put");
    assert.strictEqual(r.fid, "fid-cp");
    assert.strictEqual(r.size, 7);
    assert.strictEqual(r.verified, true);
    assert.strictEqual(r.verifiedBy, "size");
    // ⚠️ md5 口径（2026-12-04 P2 修复 · 全仓统一）：
    //   md5 = **网盘声明的混淆值**；srcMd5 = 源端网盘声明值（**同口径** ⇒ 可比）；
    //   localMd5 = **本地明文 MD5**。
    //   ⇒ 源端↔目标端是**远端↔远端**比较（混淆确定性 ⇒ 同内容同值）⇒ 可判 true。
    assert.strictEqual(r.md5, "obfuscated-md5", "md5 应是目标端的网盘权威混淆值");
    assert.strictEqual(r.srcMd5, "obfuscated-md5", "srcMd5 应是源端的网盘权威混淆值");
    assert.strictEqual(r.md5Match, true, "两端都是网盘口径 ⇒ 应能真正比对且相等");
    assert.strictEqual(r.md5Obfuscated, true);
    assert.match(String(r.localMd5), /^[0-9a-f]{32}$/, "localMd5 应是本地明文 MD5");

    // 链路证据：确实走了 download + pre + finish
    const paths = server.requests.map((q) => q.path);
    assert.ok(paths.includes("/1/clouddrive/file/download"), "应调用 file/download");
    assert.ok(paths.includes("/1/clouddrive/file/formupload/pre"), "应调用 formupload/pre");
    assert.ok(paths.includes("/1/clouddrive/file/upload/finish"), "应调用 upload/finish");
  } finally {
    await server.close();
    rmDir(stateDir);
  }
});

test("cp：缺 --yes 时在**任何网络请求之前**就拒绝（errno=2）", async () => {
  const server = await startFakeServer(() => ok({}));
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    await assert.rejects(
      () => copyLib.copyPath({ client, src: "/a.txt", dst: "/备份" }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        return true;
      }
    );
    assert.strictEqual(server.requests.length, 0, "缺 --yes 时不应发任何请求");
  } finally {
    await server.close();
  }
});

test("cp：源是目录时明确报错（不做部分复制的假成功）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (req.method === "GET" && url.pathname === "/1/clouddrive/file/sort") {
      return ok({
        list: [
          { fid: "d1", file_name: "dir", dir: true, size: 0 },
          { fid: "d-backup", file_name: "备份", dir: true, size: 0 },
        ],
      });
    }
    return ok({});
  });
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    await assert.rejects(
      () => copyLib.copyPath({ client, src: "/dir", dst: "/备份", confirm: true }),
      (e) => {
        assert.strictEqual(e.errno, 2);
        assert.match(e.message, /只支持/, "错误信息应说明只支持单文件");
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test("cp：中转文件用完即删（不在用户磁盘上留垃圾）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (req.method === "GET" && url.pathname === "/1/clouddrive/file/sort") {
      return ok({
        list: [
          { fid: "f1", file_name: "a.txt", size: 7, dir: false },
          { fid: "d-backup", file_name: "备份", dir: true, size: 0 },
        ],
      });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/download") {
      return ok([{ fid: "f1", file_name: "a.txt", size: 7, md5: "x", download_url: serverRef.url + "/blob/a.txt" }]);
    }
    if (req.method === "GET" && url.pathname === "/blob/a.txt") {
      return { status: 200, body: "hello-a" };
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/formupload/pre") {
      return ok({ task_id: "t", upload_id: "rapid-cp", obj_key: "obj" });
    }
    if (req.method === "POST" && url.pathname === "/1/clouddrive/file/upload/finish") {
      return ok({ fid: "fid-cp", pdir_fid: "0", size: 7, md5: "y", finish: true });
    }
    return ok({});
  });
  let serverRef = server;
  const stateDir = tmpDir("quark-cli-b5-cp-clean-");
  try {
    const { createClient } = require("../lib/api");
    const client = createClient({
      cookie: "synthetic-cookie",
      apiBase: server.url,
      fetchImpl: globalThis.fetch,
    });
    await copyLib.copyPath({
      client, src: "/a.txt", dst: "/备份", confirm: true, stateDir,
      fetchImpl: globalThis.fetch,
    });
    // stateDir 下不应残留 quark-cp-* 中转目录
    const left = fs.readdirSync(stateDir).filter((n) => n.startsWith("quark-cp-"));
    assert.deepStrictEqual(left, [], "中转目录应已删除");
  } finally {
    await server.close();
    rmDir(stateDir);
  }
});

// ── offline：errno=16 登记 ────────────────────────────────────────────

test("offline：登记为 errno=16（UNSUPPORTED），并给出替代路径与证据指针", async () => {
  const r = await runCli(["offline", "add", "https://example.com/a.zip", "--json"]);
  assert.strictEqual(r.status, 16, "offline 应以退出码 16 失败");
  const env = JSON.parse(r.stdout);
  assert.strictEqual(env.ok, false);
  assert.strictEqual(env.errno, 16);
  assert.strictEqual(env.errorCode.name, "UNSUPPORTED");
  // 错误信息里必须写清替代路径
  assert.match(env.error, /替代路径/, "错误信息应给出替代路径");
  // 并指向证据文件
  assert.ok(env.evidence, "应给出证据文件路径");
  assert.match(env.evidence, /offline_encryption_probe\.txt$/);
  assert.ok(Array.isArray(env.alternatives) && env.alternatives.length >= 1);
});

test("offline：错误码表里 errno=16 是已登记的 UNSUPPORTED", () => {
  const errorCodes = require("../lib/error-codes");
  const d = errorCodes.describeError(16);
  assert.strictEqual(d.name, "UNSUPPORTED");
  assert.strictEqual(d.severity, "user-error");
  assert.strictEqual(d.retryable, false);
  assert.strictEqual(errorCodes.exitCodeFor(16), 16);
});

test("命令目录：cp 已不是「不支持」，offline 仍是（口径与 count-commands 一致）", () => {
  const cp = commandsLib.getCommand("cp");
  const offline = commandsLib.getCommand("offline");
  assert.ok(cp, "cp 应在命令目录里");
  assert.ok(offline, "offline 应在命令目录里");
  assert.match(cp.note, /组合实现/, "cp 的说明应写明是组合实现");
  assert.match(offline.note, /errno=16/, "offline 的说明应写明 errno=16");
  // cp 的选项必须在目录里登记（否则 parseArgs 会报未知选项）
  const cpFlags = (cp.flags || []).map((f) => f.name);
  for (const f of ["yes", "dry-run", "resume", "progress"]) {
    assert.ok(cpFlags.includes(f), "cp 的 flags 应含 " + f);
  }
});
