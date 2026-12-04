// test/write-ops.test.js — 盘内写操作（mkdir / rm / mv / rename）
//
// 关键断言：
//   ① **确认闸在任何网络请求之前** —— 缺 --yes 时一个请求都不该发；
//   ② 请求形状（方法 / 路径 / body）钉死；
//   ③ mkdir 用 dir_init_lock=false（true 是上传占位符，不出现在列表里）；
//   ④ delete 是异步任务：必须轮询 /task 到终态才算删完。

"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

/** 假的目录列表（file/sort）：按 pdir_fid 返回不同内容。 */
function sortHandler(state) {
  return (req, body, url) => {
    const fid = url.searchParams.get("pdir_fid");
    if (fid === "0") {
      return ok({ list: state.root || [], metadata: { total: (state.root || []).length } });
    }
    if (state.dirs && state.dirs[fid]) {
      return ok({ list: state.dirs[fid], metadata: { total: state.dirs[fid].length } });
    }
    return ok({ list: [], metadata: { total: 0 } });
  };
}

test("mkdir：POST /file + dir_init_lock=false；已存在时幂等", async () => {
  const state = { root: [{ fid: "f1", file_name: "已有目录", dir: true, size: 0 }] };
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") return sortHandler(state)(req, body, url);
    if (url.pathname === "/1/clouddrive/file") return ok({ finish: true, fid: "NEWFID" });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    // 已存在 → 幂等
    const r1 = await runCli(["mkdir", "/已有目录", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.strictEqual(j1.created, false);
    assert.strictEqual(j1.exists, true);
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/file" && q.method === "POST"),
      "已存在时不该发建目录请求");

    // 新建
    const r2 = await runCli(["mkdir", "/新目录", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.strictEqual(j2.created, true);
    assert.strictEqual(j2.exists, false);
    assert.strictEqual(j2.path, "/新目录");

    const post = server.requests.find((q) => q.path === "/1/clouddrive/file" && q.method === "POST");
    assert.ok(post, "应请求 POST /1/clouddrive/file");
    assert.strictEqual(post.body.pdir_fid, "0");
    assert.strictEqual(post.body.file_name, "新目录");
    // ⚠️ true 会建出"上传暂存用的锁定占位目录"，不出现在列表里
    assert.strictEqual(post.body.dir_init_lock, false);
  } finally {
    await server.close();
  }
});

test("mkdir 缺 --yes：errno=2，且**一个请求都不发**", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["mkdir", "/新目录", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.ok(/--yes/.test(j.error));
    assert.strictEqual(server.requests.length, 0, "确认闸必须在任何网络请求之前");
  } finally {
    await server.close();
  }
});

test("rm：POST /file/delete（action_type=2）+ 轮询 task 到终态", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 3 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/delete") {
      return ok({ task_id: "T1", finish: false });
    }
    if (url.pathname === "/1/clouddrive/task") {
      return ok({ task_id: "T1", status: 2, affected_file_num: 1, affected_file_size: 3 });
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
    assert.strictEqual(j.failed, 0);
    assert.strictEqual(j.results[0].ok, true);
    assert.strictEqual(j.results[0].affectedFileNum, 1);

    const del = server.requests.find((q) => q.path === "/1/clouddrive/file/delete");
    assert.ok(del, "应请求 POST /1/clouddrive/file/delete");
    assert.strictEqual(del.body.action_type, 2);
    assert.deepStrictEqual(del.body.filelist, ["f1"]);
    // 删除是异步的：必须查过 task
    assert.ok(server.requests.some((q) => q.path === "/1/clouddrive/task"), "应轮询 task");
  } finally {
    await server.close();
  }
});

test("rm 缺 --yes：默认 dry-run（只打印计划），且不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["rm", "/a.txt", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    // 语义（第 1+2 批调整）：删除不可逆 ⇒ **默认只给计划**，显式 --yes 才真删。
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.dryRun, true);
    assert.deepStrictEqual(j.paths, ["/a.txt"]);
    assert.strictEqual(server.requests.length, 0, "确认闸必须在任何网络请求之前");
  } finally {
    await server.close();
  }
});

test("rm --dry-run：只打印计划，退出码 0，不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["rm", "/a.txt", "/b.txt", "--dry-run", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.dryRun, true);
    assert.deepStrictEqual(j.paths, ["/a.txt", "/b.txt"]);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test("rm 批量部分失败：ok=false + reason=partial-failure + 退出码 9", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 3 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/delete") {
      return { status: 404, body: { status: 404, code: 404, message: "nope" } };
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["rm", "/a.txt", "/missing.txt", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 9, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, false);
    assert.strictEqual(j.reason, "partial-failure");
    assert.strictEqual(j.deleted, 0);
    assert.strictEqual(j.failed, 2);
    assert.ok(j.error);
  } finally {
    await server.close();
  }
});

test("rm 拒绝删网盘根目录：errno=2，不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["rm", "/", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test("mv：POST /file/move（action_type=1 SYNC）+ 顶层 src/dst/op/renamed", async () => {
  // 根目录下有源文件与目标目录（目标目录的 fid 是 d1）
  const state = {
    root: [
      { fid: "f1", file_name: "a.txt", dir: false, size: 3 },
      { fid: "d1", file_name: "目标目录", dir: true, size: 0 },
    ],
  };
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid");
      if (fid === "0") return ok({ list: state.root, metadata: { total: state.root.length } });
      if (fid === "d1") return ok({ list: [], metadata: { total: 0 } });
      return ok({ list: [], metadata: { total: 0 } });
    }
    if (url.pathname === "/1/clouddrive/file/move") return ok({ task_id: "T2", finish: true });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["mv", "/a.txt", "/目标目录", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.src, "/a.txt");
    assert.strictEqual(j.dst, "/目标目录");
    assert.strictEqual(j.op, "move");
    assert.strictEqual(j.renamed, false);

    const mv = server.requests.find((q) => q.path === "/1/clouddrive/file/move");
    assert.ok(mv, "应请求 POST /1/clouddrive/file/move");
    assert.strictEqual(mv.body.action_type, 1);
    assert.strictEqual(mv.body.to_pdir_fid, "d1");
    assert.deepStrictEqual(mv.body.filelist, ["f1"]);
  } finally {
    await server.close();
  }
});

test("mv 缺 --yes：errno=2，不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["mv", "/a.txt", "/b", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test("rename：默认只预览（dryRun=true），加 --yes 才真改", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.txt", dir: false, size: 3 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/rename") return ok({});
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    // 预览
    const r1 = await runCli(["rename", "/a.txt", "b.txt", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
    const j1 = JSON.parse(r1.stdout);
    assert.strictEqual(j1.dryRun, true);
    assert.strictEqual(j1.total, 1);
    assert.strictEqual(j1.succeeded, 0);
    assert.strictEqual(j1.results[0].dryRun, true);
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/file/rename"),
      "预览不该发改名请求");

    // 真改
    const r2 = await runCli(["rename", "/a.txt", "b.txt", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
    const j2 = JSON.parse(r2.stdout);
    assert.strictEqual(j2.dryRun, false);
    assert.strictEqual(j2.succeeded, 1);
    const rn = server.requests.find((q) => q.path === "/1/clouddrive/file/rename");
    assert.ok(rn, "应请求 POST /1/clouddrive/file/rename");
    assert.strictEqual(rn.body.fid, "f1");
    assert.strictEqual(rn.body.file_name, "b.txt");
  } finally {
    await server.close();
  }
});

test("rename 新名字含路径分隔符：errno=2，不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["rename", "/a.txt", "sub/b.txt", "--yes", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});
