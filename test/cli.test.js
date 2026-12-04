// test/cli.test.js — CLI 端到端（假 API 服务器 + 假文件服务器）
//
// 注意：这里用**异步** spawn（test/helpers/run-cli.js）——
// spawnSync 会阻塞父进程事件循环，同进程的假服务器就没法应答了。

"use strict";

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { startFakeServer, ok } = require("./helpers/fake-server");
const { runCli } = require("./helpers/run-cli");

const CODE = "Zq7x"; // 合成提取码夹具

function startFileServer(buffer) {
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    const total = buffer.length;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : total - 1;
      if (start >= total) {
        res.writeHead(416);
        res.end();
        return;
      }
      const slice = buffer.subarray(start, Math.min(end + 1, total));
      res.writeHead(206, {
        "content-length": String(slice.length),
        "content-range": "bytes " + start + "-" + (start + slice.length - 1) + "/" + total,
        connection: "close",
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { "content-length": String(total), connection: "close" });
    res.end(buffer);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: "http://127.0.0.1:" + server.address().port + "/blob",
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          }),
      });
    });
  });
}

test("transfer 全链路（token → detail → save → task）：成功并给出落地名字", async () => {
  const seen = [];
  const server = await startFakeServer((req, body, url) => {
    seen.push(url.pathname);
    if (url.pathname === "/1/clouddrive/share/sharepage/token") return ok({ stoken: "ST" });
    if (url.pathname === "/1/clouddrive/share/sharepage/detail") {
      return ok({ list: [{ fid: "f1", file_name: "我的资料", dir: true, size: 0 }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/share/sharepage/save") return ok({ task_id: "T1" });
    if (url.pathname === "/1/clouddrive/task") return ok({ status: 2 });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(
      ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--pwd", CODE, "--yes", "--json"],
      { QUARK_API_BASE: server.url, QUARK_COOKIE: "dummy=1" }
    );
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, true);
    assert.strictEqual(j.savedName, "我的资料");
    assert.deepStrictEqual(j.savedNames, ["我的资料"]);
    assert.strictEqual(j.savedPath, "/我的资料");
    assert.strictEqual(j.url, "https://pan.quark.cn/s/AbCdEf12");
    assert.ok(j.meta && j.meta.command === "transfer");
    assert.ok(!r.stdout.includes(CODE), "输出不得包含提取码");
    assert.ok(seen.includes("/1/clouddrive/share/sharepage/token"));
    assert.ok(seen.includes("/1/clouddrive/share/sharepage/save"));
    assert.ok(seen.includes("/1/clouddrive/task"));
  } finally {
    await server.close();
  }
});

test("transfer 缺 --yes 时拒绝写入（退出码 2）", async () => {
  const r = await runCli(
    ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--pwd", CODE, "--json"],
    { QUARK_COOKIE: "dummy=1" }
  );
  assert.strictEqual(r.status, 2);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 2);
  assert.ok(/--yes/.test(j.error));
});

test("transfer 无码：errno=7", async () => {
  const r = await runCli(
    ["transfer", "https://pan.quark.cn/s/AbCdEf12", "--yes", "--json"],
    { QUARK_COOKIE: "dummy=1" }
  );
  assert.strictEqual(r.status, 7);
  const j = JSON.parse(r.stdout);
  assert.strictEqual(j.errno, 7);
  assert.strictEqual(j.errorCode.name, "EXTRACTION_CODE_ERROR");
});

test("ls 单文件路径：返回的条目可直接喂给 get", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      const fid = url.searchParams.get("pdir_fid");
      if (fid === "0") return ok({ list: [{ fid: "f1", file_name: "a.mp4", dir: false, size: 7 }], metadata: { total: 1 } });
      return ok({ list: [], metadata: { total: 0 } });
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["ls", "/a.mp4", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.type, "file");
    assert.strictEqual(j.entries[0].fid, "f1");
    assert.strictEqual(j.entries[0].path, "/a.mp4");
  } finally {
    await server.close();
  }
});

test("get 全链路：下载 + 校验落盘，输出 size/verified/md5/localMd5/md5Match", async () => {
  const buf = crypto.randomBytes(12345);
  const fileServer = await startFileServer(buf);
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/file/sort") {
      return ok({ list: [{ fid: "f1", file_name: "movie.bin", dir: false, size: buf.length }], metadata: { total: 1 } });
    }
    if (url.pathname === "/1/clouddrive/file/download") {
      // ⚠️ 网盘声明的 md5 是**混淆值**（≠ 明文 MD5）—— 真实账号实测
      return ok([{ fid: "f1", file_name: "movie.bin", size: buf.length, md5: "0".repeat(32), download_url: fileServer.url }]);
    }
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "quark-get-"));
  try {
    const r = await runCli(["get", "/movie.bin", "-o", outDir, "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.size, buf.length);
    assert.strictEqual(j.verified, true);
    // md5 口径（2026-12-04 P2 修复 · 全仓统一）：
    //   md5 = 网盘声明的混淆值；localMd5 = 本地落盘文件的明文 MD5
    assert.strictEqual(j.md5, "0".repeat(32), "md5 应是网盘声明值");
    assert.strictEqual(j.localMd5, crypto.createHash("md5").update(buf).digest("hex"), "localMd5 应是本地明文 MD5");
    assert.strictEqual(j.md5Match, null);
    assert.ok(fs.existsSync(j.localPath), "落盘文件应存在");
    assert.ok(fs.readFileSync(j.localPath).equals(buf), "落盘内容应与源一致");
  } finally {
    await fileServer.close();
    await server.close();
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("doctor 已登录且接口可达：ok=true、退出码 0", async () => {
  const server = await startFakeServer((req, body, url) => {
    if (url.pathname === "/1/clouddrive/config") return ok({ cloudDriveHost: "https://drive-pc.quark.cn" });
    if (url.pathname === "/1/clouddrive/member") return ok({ nickname: "tester", level: "vip" });
    return { status: 404, body: { status: 404, code: 404, message: "nope" } };
  });
  try {
    const r = await runCli(["doctor", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 0, r.stdout);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, true);
    assert.strictEqual(j.login.ok, true);
    assert.strictEqual(j.member.nickname, "tester");
  } finally {
    await server.close();
  }
});

test("doctor 登录态失效：ok=false、退出码 3", async () => {
  const server = await startFakeServer(() => ({ status: 401, body: { status: 401, code: 31001, message: "require login [guest]" } }));
  try {
    const r = await runCli(["doctor", "--json"], {
      QUARK_API_BASE: server.url,
      QUARK_COOKIE: "dummy=1",
    });
    assert.strictEqual(r.status, 3);
    const j = JSON.parse(r.stdout);
    assert.strictEqual(j.ok, false);
  } finally {
    await server.close();
  }
});
