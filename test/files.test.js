// test/files.test.js — 路径定位、ls（单文件路径要能直接被 get 用）、search
"use strict";

const test = require("node:test");
const assert = require("node:assert");

const files = require("../lib/files");
const { createClient } = require("../lib/api");
const { startFakeServer, ok } = require("./helpers/fake-server");

/**
 * 造一台假网盘：root 下有 dir/ 与 a.mp4，dir/ 下有 b.mp4。
 * @returns {Promise<{server: object, client: object}>}
 */
async function fakeDrive() {
  const TREE = {
    "0": [
      { fid: "dir1", file_name: "dir", dir: true, size: 0, pdir_fid: "0" },
      { fid: "file1", file_name: "a.mp4", dir: false, size: 111, pdir_fid: "0" },
    ],
    "dir1": [
      { fid: "file2", file_name: "b.mp4", dir: false, size: 222, pdir_fid: "dir1" },
    ],
  };
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid") || "0";
      const list = TREE[fid] || [];
      return ok({ list, metadata: { total: list.length } });
    }
    if (url.pathname === "/1/clouddrive/file/search") {
      const q = url.searchParams.get("q") || "";
      const all = Object.values(TREE).flat().filter((e) => e.file_name.includes(q));
      return ok({ list: all, metadata: { total: all.length } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "not found" } };
  });
  const client = createClient({ apiBase: server.url, cookie: "x=1", retries: 0 });
  return { server, client };
}

test("pathSegments：多种写法归一成同一组段", () => {
  assert.deepStrictEqual(files.pathSegments("/a/b/c"), ["a", "b", "c"]);
  assert.deepStrictEqual(files.pathSegments("a/b/c"), ["a", "b", "c"]);
  assert.deepStrictEqual(files.pathSegments("a\\b\\c"), ["a", "b", "c"]);
  assert.deepStrictEqual(files.pathSegments("/"), []);
  assert.deepStrictEqual(files.pathSegments(""), []);
});

test("joinPath：根目录是 /", () => {
  assert.strictEqual(files.joinPath([]), "/");
  assert.strictEqual(files.joinPath(["a", "b"]), "/a/b");
});

test("ls 目录：列出条目", async () => {
  const { server, client } = await fakeDrive();
  try {
    const r = await files.listPath(client, "/");
    assert.strictEqual(r.type, "dir");
    assert.strictEqual(r.count, 2);
    assert.deepStrictEqual(r.entries.map((e) => e.name).sort(), ["a.mp4", "dir"]);
  } finally {
    await server.close();
  }
});

test("ls 单文件路径：返回该文件自身（可直接被 get 用）", async () => {
  const { server, client } = await fakeDrive();
  try {
    const r = await files.listPath(client, "/a.mp4");
    assert.strictEqual(r.type, "file");
    assert.strictEqual(r.count, 1);
    assert.strictEqual(r.entries[0].name, "a.mp4");
    assert.strictEqual(r.entries[0].fid, "file1");
    assert.strictEqual(r.entries[0].size, 111);
  } finally {
    await server.close();
  }
});

test("ls 嵌套路径：逐段下钻定位到文件", async () => {
  const { server, client } = await fakeDrive();
  try {
    const r = await files.listPath(client, "/dir/b.mp4");
    assert.strictEqual(r.type, "file");
    assert.strictEqual(r.entries[0].fid, "file2");
    assert.strictEqual(r.entries[0].size, 222);
  } finally {
    await server.close();
  }
});

test("路径不存在：errno=6 并说明在哪一级没找到", async () => {
  const { server, client } = await fakeDrive();
  try {
    await assert.rejects(
      () => files.resolvePath(client, "/dir/nope.mp4"),
      (e) => {
        assert.strictEqual(e.errno, 6);
        assert.ok(/nope\.mp4/.test(e.message));
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test("search 字面量：走原生检索接口", async () => {
  const { server, client } = await fakeDrive();
  try {
    const r = await files.searchFiles(client, "mp4");
    assert.strictEqual(r.mode, "literal");
    assert.strictEqual(r.entries.length, 2);
    assert.ok(server.requests.some((q) => q.path === "/1/clouddrive/file/search"));
  } finally {
    await server.close();
  }
});

test("search --regex：遍历后正则过滤", async () => {
  const { server, client } = await fakeDrive();
  try {
    const r = await files.searchFiles(client, "^b\\.mp4$", { regex: true });
    assert.strictEqual(r.mode, "regex");
    assert.strictEqual(r.entries.length, 1);
    assert.strictEqual(r.entries[0].name, "b.mp4");
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/file/search"), "regex 模式不应走字面量检索");
  } finally {
    await server.close();
  }
});

test("search --regex：非法正则报 errno=2", async () => {
  const { server, client } = await fakeDrive();
  try {
    await assert.rejects(
      () => files.searchFiles(client, "[unclosed", { regex: true }),
      (e) => e.errno === 2
    );
  } finally {
    await server.close();
  }
});
