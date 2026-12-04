// test/stats.test.js — quota / du
//
// 口径对齐 bdp：quota 顶层 {total, used, free, ratio, username}；
// du 递归统计并可返回最大的 N 个子目录。

"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

test("quota：GET member → total/used/free/ratio", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/member") {
      return ok({
        member_type: "SUPER_VIP",
        acc_status: 0,
        total_capacity: 1000,
        use_capacity: 250,
      });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["quota", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.total, 1000);
    assert.strictEqual(j.used, 250);
    assert.strictEqual(j.free, 750);
    assert.strictEqual(j.ratio, 25);
    assert.strictEqual(j.memberType, "SUPER_VIP");
    // 夸克不返回昵称 → username 恒为空串（不编造）
    assert.strictEqual(j.username, "");
    const q = server.requests.find((x) => x.path === "/1/clouddrive/member");
    assert.ok(q);
    assert.strictEqual(q.method, "GET");
  } finally {
    await server.close();
  }
});

test("quota 未登录：errno=3，不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["quota", "--json"], { QUARK_API_BASE: server.url });
    assert.strictEqual(r.status, 3);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 3);
    assert.strictEqual(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test("du：递归累加各文件 size，目录 size 记 0", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid");
      if (fid === "0") {
        return ok({
          list: [
            { fid: "d1", file_name: "子目录", dir: true, size: 0 },
            { fid: "f1", file_name: "a.bin", dir: false, size: 100 },
          ],
          metadata: { total: 2 },
        });
      }
      if (fid === "d1") {
        return ok({
          list: [
            { fid: "f2", file_name: "b.bin", dir: false, size: 250 },
            { fid: "d2", file_name: "更深", dir: true, size: 0 },
          ],
          metadata: { total: 2 },
        });
      }
      if (fid === "d2") {
        return ok({ list: [{ fid: "f3", file_name: "c.bin", dir: false, size: 7 }], metadata: { total: 1 } });
      }
      return ok({ list: [], metadata: { total: 0 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["du", "/", "--top", "3", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.files, 3);
    assert.strictEqual(j.dirs, 2);
    assert.strictEqual(j.bytes, 357); // 100 + 250 + 7
    assert.ok(Array.isArray(j.top));
    // 最大的子目录排在前面
    assert.strictEqual(j.top[0].path, "/子目录");
    assert.strictEqual(j.top[0].bytes, 257); // 250 + 7
  } finally {
    await server.close();
  }
});

test("du 单文件路径：统计该文件自身", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "a.bin", dir: false, size: 42 }], metadata: { total: 1 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["du", "/a.bin", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.bytes, 42);
    assert.strictEqual(j.files, 1);
  } finally {
    await server.close();
  }
});

test("du 路径不存在：errno=6", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [], metadata: { total: 0 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["du", "/不存在", "--json"], {
      QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 6);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 6);
  } finally {
    await server.close();
  }
});
