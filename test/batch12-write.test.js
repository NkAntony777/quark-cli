// test/batch12-write.test.js — 第 1+2 批：写操作与只读补齐
//
// 覆盖：
//   put（上传：formupload/pre → OSS 直传 → upload/finish）
//   recycle（只读列表）+ clear/restore 登记为不支持（errno=16）
//   offline / cp（夸克侧无接口 → errno=16，不做假实现）
//   rm 默认 dry-run（真删要 --yes）
//   mv / rename / mkdir 的护栏（根目录拒绝）

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const BT = String.fromCharCode(96);

// ── put ────────────────────────────────────────────────────────────────
test("put：formupload/pre → OSS 直传 → upload/finish（form 模式）", async () => {
  const buf = Buffer.alloc(1024, 65);
  const localFile = path.join(os.tmpdir(), "quark-put-" + Date.now() + ".bin");
  fs.writeFileSync(localFile, buf);
  const md5 = crypto.createHash("md5").update(buf).digest("hex");
  const sha1 = crypto.createHash("sha1").update(buf).digest("hex");

  // 假的 OSS 服务器
  const oss = await startFakeServer((req, body, url) => ({
    status: 200,
    body: {},
    headers: { "x-oss-hash-value": "abc", "x-oss-request-id": "rid" },
  }));
  try {
    const server = await startFakeServer((req, body, url) => {
      if (url.pathname === "/1/clouddrive/file/sort") {
        return ok({ list: [{ fid: "d1", file_name: "目标", dir: true, size: 0 }], metadata: { total: 1 } });
      }
      if (url.pathname === "/1/clouddrive/file/formupload/pre") {
        return ok({
          task_id: "T1",
          upload_id: "form-abc",
          obj_key: "obj/key",
          upload_url: oss.url,
          bucket: "bkt",
          upload_auth: { auth_key: "AK", policy: "POL", key_id: "KID", headers: [] },
          callback: { callbackUrl: "http://cb", callbackBody: "{}" },
          auth_info: "AI",
          auth_info_expried: 1796347763088,
        });
      }
      if (url.pathname === "/1/clouddrive/file/upload/finish") {
        return ok({ finish: true, fid: "F1", pdir_fid: "d1", size: buf.length, md5, file_name: "x.bin" });
      }
      return { status: 404, body: { status: 404, code: 404, message: "nope" } };
    });
    try {
      const r = await runCli(["put", localFile, "/目标", "--yes", "--json"], {
        QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
      });
      assert.strictEqual(r.status, 0, r.stdout + r.stderr);
      const j = JSON.parse(r.stdout);
      assert.strictEqual(j.ok, true);
      assert.strictEqual(j.fid, "F1");
      assert.strictEqual(j.size, buf.length);
      assert.strictEqual(j.transport, "oss-form");

      // pre 的请求体形状
      const pre = server.requests.find((q) => q.path === "/1/clouddrive/file/formupload/pre");
      assert.ok(pre, "应请求 formupload/pre");
      assert.strictEqual(pre.body.md5, md5);
      assert.strictEqual(pre.body.sha1, sha1);
      assert.strictEqual(pre.body.size, buf.length);
      assert.strictEqual(pre.body.pdir_fid, "d1");
      assert.strictEqual(pre.body.format_type, "application/octet-stream");

      // OSS 直传确实发生了（表单字段）
      const ossReq = oss.requests.find((q) => q.method === "POST");
      assert.ok(ossReq, "应向 OSS 直传");

      // finish 被调用
      const fin = server.requests.find((q) => q.path === "/1/clouddrive/file/upload/finish");
      assert.ok(fin, "应请求 upload/finish");
      assert.strictEqual(fin.body.obj_key, "obj/key");
      assert.strictEqual(fin.body.task_id, "T1");
    } finally {
      await server.close();
    }
  } finally {
    await oss.close();
    fs.rmSync(localFile, { force: true });
  }
});

test("put：缺 --yes 拒绝上传（errno=2），不发任何写请求", async () => {
  const buf = Buffer.alloc(16, 65);
  const localFile = path.join(os.tmpdir(), "quark-put-" + Date.now() + ".bin");
  fs.writeFileSync(localFile, buf);
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["put", localFile, "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.ok(/--yes/.test(j.error));
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/file/formupload/pre"),
      "缺 --yes 时不得发出上传预检请求");
  } finally {
    await server.close();
    fs.rmSync(localFile, { force: true });
  }
});

test("put：拒绝上传凭证类本地文件（lib/guard.js）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-put-guard-"));
  const credFile = path.join(dir, ".env");
  fs.writeFileSync(credFile, "SECRET=1");
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["put", credFile, "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.ok(/拒绝上传敏感本地文件/.test(j.error), j.error);
    assert.strictEqual(server.requests.length, 0, "护栏应在任何请求之前生效");
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── recycle ────────────────────────────────────────────────────────────
test("recycle：只读列表（GET file/recycle/list）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/recycle/list") {
      return {
        status: 200,
        body: {
          status: 200, code: 0, message: "ok",
          data: {
            deep_recycle_stat: { deep_recycle_count: 3 },
            list: [{
              record_id: "R1", fid: "f1", file_name: "被删的.txt", file_type: 1,
              size: 100, status: 1, created_at: 1700000000000,
              move_recycle_at: 1700000000000, move_deep_recycle_at: 1800000000000,
              pdir_fid: "0",
            }],
          },
          metadata: { _total: 1, _page: 1, _size: 50 },
        },
      };
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["recycle", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.count, 1);
    assert.strictEqual(j.total, 1);
    assert.strictEqual(j.deepRecycleCount, 3);
    assert.strictEqual(j.items[0].name, "被删的.txt");
    assert.strictEqual(j.items[0].type, "file");
    // 只读：绝不发任何删除类请求
    assert.ok(server.requests.every((q) => q.method === "GET"), "recycle 只能是 GET");
  } finally {
    await server.close();
  }
});

test("recycle clear/restore：登记为不支持（errno=16），不做假实现", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    for (const act of ["clear", "restore"]) {
      const r = await runCli(["recycle", act, "--json"], {
        QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
      });
      assert.strictEqual(r.status, 16, act + " 应报 errno=16：" + r.stdout);
      const j = JSON.parse(r.stdout);
      assert.strictEqual(j.errno, 16);
      assert.ok(/不支持/.test(j.error));
      assert.strictEqual(server.requests.length, 0, "不支持的操作不得发请求");
    }
  } finally {
    await server.close();
  }
});

// ── offline / cp：明确不支持 ───────────────────────────────────────────
test("offline：errno=16（夸克侧需浏览器端加密），不假实现", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["offline", "add", "https://example.com/a.zip", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 16);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 16);
    assert.strictEqual(j.errorCode.name, "UNSUPPORTED");
    assert.ok(/浏览器端加密/.test(j.error), j.error);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

// ⚠️ 口径变更（2026-12-04 第 5 批）：cp **不再是 errno=16**。
// 夸克虽无原生复制接口，但本 CLI 已用「下载 + 上传」组合实现（lib/copy.js）。
// 本用例改为锁「**缺 --yes 时不写网盘**」这一硬闸门（组合实现的写闸门）。
test("cp：缺 --yes 时不写网盘（组合实现的写闸门）", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["cp", "/a.txt", "/b.txt", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    // 目标路径解析失败（假服务器返回 404 列表）⇒ errno=6；关键是**没写网盘**
    assert.notStrictEqual(r.status, 0, "cp 不该成功");
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, false);
    // 没带 --yes ⇒ 绝不能发出任何**写**请求（读接口可以）
    const writes = server.requests.filter(
      (q) => q.method === "POST" && (
        q.path.includes("formupload") || q.path.includes("upload/finish") ||
        q.path.includes("/file/download")
      )
    );
    assert.strictEqual(writes.length, 0, "缺 --yes 时不应发出写请求");
  } finally {
    await server.close();
  }
});

// ── rm 默认 dry-run ───────────────────────────────────────────────────
test("rm：默认 dry-run（不给 --yes 只打印计划，不发删除请求）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 1 }], metadata: { total: 1 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["rm", "/a.txt", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.dryRun, true);
    assert.deepStrictEqual(j.paths, ["/a.txt"]);
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/file/delete"),
      "默认不得发出删除请求");
  } finally {
    await server.close();
  }
});

test("rm：加 --yes 才真删（走 file/delete + 轮询 task）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 1 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/delete") return ok({ task_id: "T1", finish: false });
    if (url.pathname === "/1/clouddrive/task") {
      return ok({ task_id: "T1", status: 2, affected_file_num: 1, affected_file_size: 1 });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["rm", "/a.txt", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.deleted, 1);
    assert.strictEqual(j.dryRun, undefined);
    const del = server.requests.find((q) => q.path === "/1/clouddrive/file/delete");
    assert.ok(del, "应请求 file/delete");
    assert.strictEqual(del.body.action_type, 2);
  } finally {
    await server.close();
  }
});

test("rm：拒绝删网盘根目录（护栏），任何请求都不发", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["rm", "/", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.ok(/根目录/.test(j.error));
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

// ── share password：重设提取码 ────────────────────────────────────────
test("share password：缺 --yes 只预览；加 --yes 才真改（且不回显码）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/share/password") {
      return ok({
        title: "x.pdf", pwd_id: "PW", share_url: "https://pan.quark.cn/s/PW",
        url_type: 2, passcode: "WXYZ", expired_type: 2, expired_at: 1796486399000,
      });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r1 = await runCli(["share", "password", "SID1", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.strictEqual(j1.dryRun, true);
    assert.strictEqual(j1.requiresConfirmation, true);
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/share/password"),
      "预览不该改提取码");

    const r2 = await runCli(["share", "password", "SID1", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.strictEqual(j2.passcodeChanged, true);
    assert.strictEqual(j2.urlType, "private");
    assert.ok(!r2.stdout.includes("WXYZ"), "输出不得包含提取码");
    const pw = server.requests.find((q) => q.path === "/1/clouddrive/share/password");
    assert.ok(pw, "应请求 share/password");
    assert.strictEqual(pw.body.share_id, "SID1");
  } finally {
    await server.close();
  }
});
