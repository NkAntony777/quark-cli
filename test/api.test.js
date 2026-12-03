// test/api.test.js — 夸克 API 调用链（假服务器，钉死请求形态）
//
// 这些断言就是"接口规格"的可执行版本：方法、路径、query、请求体、请求头
// 任何一处与 docs/quark-api.md 记的实测规格不符，测试立刻红。

"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { createClient } = require("../lib/api");
const { startFakeServer, ok, failEnvelope } = require("./helpers/fake-server");

function clientFor(server, extra = {}) {
  return createClient(Object.assign({ apiBase: server.url, cookie: "dummy=1", retries: 0, sleep: async () => {} }, extra));
}

test("sharepage/token：POST + 请求体字段正确", async () => {
  const server = await startFakeServer(() => ok({ stoken: "STOKEN-1", sourceParam: "x" }));
  try {
    const c = clientFor(server);
    const data = await c.shareToken({ pwdId: "AbCdEf12", passcode: "Zq7x" });
    assert.strictEqual(data.stoken, "STOKEN-1");
    const req = server.requests[0];
    assert.strictEqual(req.method, "POST");
    assert.strictEqual(req.path, "/1/clouddrive/share/sharepage/token");
    assert.strictEqual(req.query.pr, "ucpro");
    assert.strictEqual(req.query.fr, "pc");
    assert.strictEqual(req.body.pwd_id, "AbCdEf12");
    assert.strictEqual(req.body.passcode, "Zq7x");
    assert.strictEqual(req.body.support_visit_limit_private_share, true);
  } finally {
    await server.close();
  }
});

test("sharepage/detail：GET + query 字段齐全", async () => {
  const server = await startFakeServer(() => ok({ list: [{ fid: "f1", file_name: "a.mp4", dir: false, size: 10 }], metadata: { total: 1 } }));
  try {
    const c = clientFor(server);
    const data = await c.shareDetail({ pwdId: "AbCdEf12", stoken: "ST", pdirFid: "0", page: 1, size: 50 });
    assert.strictEqual(data.list.length, 1);
    const q = server.requests[0].query;
    assert.strictEqual(server.requests[0].method, "GET");
    assert.strictEqual(q.ver, "2");
    assert.strictEqual(q.pwd_id, "AbCdEf12");
    assert.strictEqual(q.stoken, "ST");
    assert.strictEqual(q.pdir_fid, "0");
    assert.strictEqual(q._page, "1");
    assert.strictEqual(q._size, "50");
    assert.strictEqual(q._fetch_total, "1");
  } finally {
    await server.close();
  }
});

test("sharepage/save：POST + stoken 必须放**请求体**（放头上服务端报非法token）", async () => {
  const server = await startFakeServer(() => ok({ task_id: "TASK-9" }));
  try {
    const c = clientFor(server);
    const data = await c.shareSave({ pwdId: "AbCdEf12", stoken: "ST", pdirFid: "0", toPdirFid: "" });
    assert.strictEqual(data.task_id, "TASK-9");
    const req = server.requests[0];
    assert.strictEqual(req.method, "POST");
    assert.strictEqual(req.path, "/1/clouddrive/share/sharepage/save");
    // 实测口径（2026-12-04 真实账号）：stoken 在 body 里；放 x-clouddrive-st 头会 400
    assert.strictEqual(req.body.stoken, "ST");
    assert.strictEqual(req.headers["x-clouddrive-st"], undefined, "不应再依赖这个头");
    assert.strictEqual(req.body.pwd_id, "AbCdEf12");
    assert.strictEqual(req.body.pdir_fid, "0");
    assert.strictEqual(req.body.to_pdir_fid, "");
    assert.strictEqual(req.body.scene, "link");
    assert.strictEqual(req.body.pdir_save_all, true);
  } finally {
    await server.close();
  }
});

test("远端 code=41017 映射成 errno=17（禁止转存自己的分享）", async () => {
  const server = await startFakeServer(() => ({
    status: 404,
    body: { status: 404, code: 41017, message: "用户禁止转存自己的分享" },
  }));
  try {
    const c = clientFor(server);
    await assert.rejects(
      () => c.shareSave({ pwdId: "AbCdEf12", stoken: "ST" }),
      (e) => e.errno === 17
    );
  } finally {
    await server.close();
  }
});

test("sharepage/save 带 fid_list 时不再发 pdir_save_all", async () => {
  const server = await startFakeServer(() => ok({ task_id: "TASK-1" }));
  try {
    const c = clientFor(server);
    await c.shareSave({ pwdId: "P", stoken: "ST", fidList: ["f1", "f2"], fidTokenList: ["t1", "t2"] });
    const body = server.requests[0].body;
    assert.deepStrictEqual(body.fid_list, ["f1", "f2"]);
    assert.deepStrictEqual(body.fid_token_list, ["t1", "t2"]);
    assert.strictEqual(body.pdir_save_all, undefined);
  } finally {
    await server.close();
  }
});

test("task 轮询：GET task_id + retry_index，直到 finish", async () => {
  let n = 0;
  const server = await startFakeServer(() => {
    n += 1;
    return ok({ status: n < 3 ? 1 : 2, progress: n < 3 ? "50%" : "100%" });
  });
  try {
    const c = clientFor(server);
    const { pollTask } = require("../lib/share");
    const task = await pollTask(c, "TASK-1", { intervalMs: 0, sleep: async () => {} });
    assert.strictEqual(task.status, 2);
    assert.strictEqual(server.requests.length, 3);
    assert.strictEqual(server.requests[0].query.task_id, "TASK-1");
    assert.strictEqual(server.requests[1].query.retry_index, "1");
  } finally {
    await server.close();
  }
});

test("task 状态 fail 时抛错（errno=4）", async () => {
  const server = await startFakeServer(() => ok({ status: 3 }));
  try {
    const c = clientFor(server);
    const { pollTask } = require("../lib/share");
    await assert.rejects(
      () => pollTask(c, "TASK-1", { intervalMs: 0, sleep: async () => {} }),
      (e) => e.errno === 4
    );
  } finally {
    await server.close();
  }
});

test("file/sort：GET + pdir_fid/_page/_size/_fetch_total", async () => {
  const server = await startFakeServer(() => ok({ list: [{ fid: "d1", file_name: "dir", dir: true, size: 0 }], metadata: { total: 1 } }));
  try {
    const c = clientFor(server);
    const data = await c.fileSort({ pdirFid: "0", page: 1, size: 100 });
    assert.strictEqual(data.list.length, 1);
    const q = server.requests[0].query;
    assert.strictEqual(server.requests[0].path, "/1/clouddrive/file/sort");
    assert.strictEqual(q.pdir_fid, "0");
    assert.strictEqual(q._page, "1");
    assert.strictEqual(q._size, "100");
    assert.strictEqual(q._fetch_total, "1");
    assert.strictEqual(q.fetch_all_file, "1");
  } finally {
    await server.close();
  }
});

test("file/search：GET + q/_page/_size/_is_hl", async () => {
  const server = await startFakeServer(() => ok({ list: [{ fid: "f1", file_name: "movie.mp4", dir: false, size: 42 }] }));
  try {
    const c = clientFor(server);
    const data = await c.fileSearch({ q: "movie" });
    assert.strictEqual(data.list.length, 1);
    const q = server.requests[0].query;
    assert.strictEqual(server.requests[0].path, "/1/clouddrive/file/search");
    assert.strictEqual(q.q, "movie");
    assert.strictEqual(q._is_hl, "1");
  } finally {
    await server.close();
  }
});

test("file/download：POST（GET 会 405）+ fids 请求体", async () => {
  const server = await startFakeServer(() => ok([{ fid: "f1", file_name: "a.bin", size: 5, download_url: "http://x/y" }]));
  try {
    const c = clientFor(server);
    const list = await c.fileDownload({ fids: ["f1"] });
    assert.strictEqual(list[0].download_url, "http://x/y");
    const req = server.requests[0];
    assert.strictEqual(req.method, "POST");
    assert.strictEqual(req.path, "/1/clouddrive/file/download");
    assert.deepStrictEqual(req.body.fids, ["f1"]);
  } finally {
    await server.close();
  }
});

test("远端 code=31001 映射成 errno=3（未登录）", async () => {
  const server = await startFakeServer(() => failEnvelope(401, 31001, "require login [guest]"));
  try {
    const c = clientFor(server);
    await assert.rejects(
      () => c.fileSort({ pdirFid: "0" }),
      (e) => e.errno === 3
    );
  } finally {
    await server.close();
  }
});

test("远端 code=41006 映射成 errno=13（分享失效）", async () => {
  const server = await startFakeServer(() => failEnvelope(404, 41006, "分享不存在"));
  try {
    const c = clientFor(server);
    await assert.rejects(
      () => c.shareToken({ pwdId: "nope", passcode: "Zq7x" }),
      (e) => e.errno === 13
    );
  } finally {
    await server.close();
  }
});

test("HTTP 401 直接映射成 errno=3", async () => {
  const server = await startFakeServer(() => ({ status: 401, body: { status: 401, code: 31001, message: "require login [guest]" } }));
  try {
    const c = clientFor(server);
    await assert.rejects(() => c.member(), (e) => e.errno === 3);
  } finally {
    await server.close();
  }
});

test("返回体不是 JSON 时报 errno=14", async () => {
  const server = await startFakeServer(() => ({ status: 200, body: "<html>login page</html>", headers: { "content-type": "text/html" } }));
  try {
    const c = clientFor(server);
    await assert.rejects(() => c.member(), (e) => e.errno === 14);
  } finally {
    await server.close();
  }
});

test("网络失败重试耗尽后报 errno=10", async () => {
  const c = createClient({ apiBase: "http://127.0.0.1:1", cookie: "x=1", retries: 1, sleep: async () => {} });
  await assert.rejects(() => c.member(), (e) => e.errno === 10);
});
