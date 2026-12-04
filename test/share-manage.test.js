// test/share-manage.test.js — 分享管理（share set / cancel / list）
//
// 断言的是**请求形态**（方法 / 路径 / query / body）——接口变了测试立刻红。
// 提取码用**合成夹具**（Zq7x），并断言输出里没有它。

"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const CODE = "Zq7x"; // 合成提取码夹具

/** 假的建分享响应：注意它是**异步任务信封**，不是分享对象。 */
function createResp(shareId) {
  return ok({
    task_id: "TASK1",
    task_sync: true,
    task_resp: {
      status: 200,
      code: 0,
      message: "ok",
      data: {
        task_id: "TASK1",
        status: 2,
        share_id: shareId,
        creation_snapshot: { success_count: 1, failed_count: 0 },
      },
    },
  });
}

/** 假的列表条目（字段名按实测：mypage/detail 的 list 元素）。 */
function listItem(over) {
  return Object.assign(
    {
      title: "资料.txt",
      share_type: 0,
      share_id: "SID1",
      pwd_id: "PWDID1",
      share_url: "https://pan.quark.cn/s/PWDID1",
      url_type: 1,
      passcode: "",
      first_fid: "f1",
      expired_type: 2,
      file_num: 1,
      created_at: 1700000000000,
      updated_at: 1700000000000,
      expired_at: 1700086400000,
      expired_days: 1,
      expired_left: 86400000,
      audit_status: 0,
      status: 1,
      click_pv: 0,
      save_pv: 0,
      download_pv: 0,
      visit_user_count: 0,
      size: 12,
      partial_violation: false,
      violation_cnt: 0,
    },
    over || {}
  );
}

test("share set：走 POST /share（异步任务信封）→ 按 share_id 回查列表取链接", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "资料.txt", dir: false, size: 12 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/share") return createResp("SID1");
    if (url.pathname === "/1/clouddrive/share/mypage/detail") {
      return ok({ list: [listItem({})] });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["share", "set", "/资料.txt", "--yes", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, true);
    assert.strictEqual(j.shareId, "SID1");
    assert.strictEqual(j.link, "https://pan.quark.cn/s/PWDID1");
    assert.strictEqual(j.title, "资料.txt");
    assert.strictEqual(j.urlType, "public");
    assert.strictEqual(j.hasPasscode, false);
    assert.strictEqual(j.expiredType, 2);

    // 请求形态断言
    const create = server.requests.find((q) => q.path === "/1/clouddrive/share");
    assert.ok(create, "应请求 POST /1/clouddrive/share");
    assert.strictEqual(create.method, "POST");
    assert.deepStrictEqual(create.body.fid_list, ["f1"]);
    assert.strictEqual(create.body.url_type, 1);
    assert.strictEqual(create.body.expired_type, 2);
    assert.strictEqual(create.body.passcode, "");
    assert.deepStrictEqual(create.body.support_error_code, ["41060"]);

    // 回查必须发生（分享链接不在创建响应里）
    const list = server.requests.find((q) => q.path === "/1/clouddrive/share/mypage/detail");
    assert.ok(list, "应回查 mypage/detail 取链接");
    assert.strictEqual(list.query._page, "1");
    assert.strictEqual(list.query._share_type, "0,1");
  } finally {
    await server.close();
  }
});

test("share set 带 --pwd：url_type=2（带码），输出不含提取码", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "资料.txt", dir: false, size: 12 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/share") return createResp("SID1");
    if (url.pathname === "/1/clouddrive/share/mypage/detail") {
      return ok({ list: [listItem({ url_type: 2, passcode: CODE })] });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["share", "set", "/资料.txt", "--pwd", CODE, "--yes", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.urlType, "private");
    assert.strictEqual(j.hasPasscode, true);
    // 码进了请求体，但**不得**出现在输出里
    const create = server.requests.find((q) => q.path === "/1/clouddrive/share");
    assert.strictEqual(create.body.passcode, CODE);
    assert.strictEqual(create.body.url_type, 2);
    assert.ok(!r.stdout.includes(CODE), "输出不得包含提取码");
    assert.ok(!r.stderr.includes(CODE), "stderr 不得包含提取码");
  } finally {
    await server.close();
  }
});

test("share set 缺 --yes：拒绝创建（退出码 2），不发写请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["share", "set", "/资料.txt", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.ok(/--yes/.test(j.error));
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/share"), "不得发出建分享请求");
  } finally {
    await server.close();
  }
});

test("share set --expire-days 非法值：用法错误（errno=2）", async () => {
  const r = await runCli(["share", "set", "/资料.txt", "--expire-days", "5", "--yes", "--json"], {
    QUARK_COOKIE: "dummy=1",
  });
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
  assert.ok(/expire-days/.test(j.error));
});

test("share set --pwd 码格式非法：用法错误（errno=2）", async () => {
  const r = await runCli(["share", "set", "/资料.txt", "--pwd", "ab", "--yes", "--json"], {
    QUARK_COOKIE: "dummy=1",
  });
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
});

test("share list：GET mypage/detail，字段规整成 shares[]", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/share/mypage/detail") {
      return {
        status: 200,
        body: {
          status: 200,
          code: 0,
          message: "ok",
          data: {
            notify_follow: {},
            list: [
              listItem({ share_id: "SID1", title: "A" }),
              listItem({ share_id: "SID2", title: "B", url_type: 2, passcode: CODE, expired_type: 1 }),
            ],
          },
          metadata: { _total: 2, _page: 1, _size: 50 },
        },
      };
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["share", "list", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.count, 2);
    assert.strictEqual(j.total, 2);
    assert.strictEqual(j.page, 1);
    assert.strictEqual(j.hasMore, false);
    assert.strictEqual(j.shares[0].shareId, "SID1");
    assert.strictEqual(j.shares[0].index, 1);
    assert.strictEqual(j.shares[1].hasPasscode, true);
    assert.strictEqual(j.shares[1].expiredLabel, "永久有效");
    // 列表里的提取码不得回显
    assert.ok(!r.stdout.includes(CODE), "输出不得包含提取码");
    const q = server.requests.find((x) => x.path === "/1/clouddrive/share/mypage/detail");
    assert.strictEqual(q.method, "GET");
    assert.strictEqual(q.query._order_field, "created_at");
    assert.strictEqual(q.query._order_type, "desc");
  } finally {
    await server.close();
  }
});

test("share list 缺省动作就是 list（不写子动作也能列）", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/share/mypage/detail") {
      return { status: 200, body: { status: 200, code: 0, message: "ok", data: { list: [] }, metadata: { _total: 0 } } };
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["share", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.count, 0);
    assert.strictEqual(j.source, "quark-web-api");
  } finally {
    await server.close();
  }
});

test("share cancel：POST /share/delete，body 是 share_ids 数组", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/share/delete") {
      return { status: 200, body: { status: 200, code: 0, message: "ok", data: {} } };
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["share", "cancel", "SID1", "SID2", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepStrictEqual(j.cancelled, ["SID1", "SID2"]);
    assert.strictEqual(j.count, 2);
    const q = server.requests.find((x) => x.path === "/1/clouddrive/share/delete");
    assert.strictEqual(q.method, "POST");
    assert.deepStrictEqual(q.body.share_ids, ["SID1", "SID2"]);
  } finally {
    await server.close();
  }
});

test("share cancel 缺 shareId：用法错误（errno=2），不发请求", async () => {
  const server = await startFakeServer(() => ({ status: 404, body: { status: 404, code: 404, message: "nope" } }));
  try {
    const r = await runCli(["share", "cancel", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 2);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.errno, 2);
    assert.ok(!server.requests.some((q) => q.path === "/1/clouddrive/share/delete"));
  } finally {
    await server.close();
  }
});

test("share 未知动作：用法错误（errno=2）", async () => {
  const r = await runCli(["share", "frobnicate", "--json"], { QUARK_COOKIE: "dummy=1" });
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
});
