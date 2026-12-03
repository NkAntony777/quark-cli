// test/helpers/fake-server.js — 离线测试用的假夸克 API 服务器
//
// 为什么用假服务器：契约要求"离线可跑的测试不依赖真实账号"，
// 而且能把请求形态（方法/路径/请求体/请求头）**钉死**成断言 ——
// 接口形态变了，测试立刻红。

"use strict";

const http = require("node:http");

/**
 * 启动一个假服务器。
 * @param {function} handler (req, body, url) => { status?: number, body?: any, headers?: object }
 * @returns {Promise<{url: string, requests: object[], close: function}>}
 */
function startFakeServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url, "http://127.0.0.1");
      let parsed = null;
      if (raw) {
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
      }
      requests.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        headers: req.headers,
        body: parsed,
      });
      let out;
      try {
        out = handler(req, parsed, url) || {};
      } catch (e) {
        out = { status: 500, body: { status: 500, code: 999, message: String(e && e.message) } };
      }
      // 容错：handler 若直接返回一个"夸克信封"（有 code/message 但没有 body），
      // 自动包成应答形状 —— 免得测试里少包一层就把业务码丢了。
      if (out && out.body === undefined && (out.code !== undefined || out.data !== undefined)) {
        out = { status: out.status || 200, body: out };
      }
      const status = out.status || 200;
      // connection: close —— 否则 undici 会保持 keep-alive 连接，
      // server.close() 要等到 keepAliveTimeout 才回调，测试会被拖住。
      const headers = Object.assign(
        { "content-type": "application/json;charset=UTF-8", connection: "close" },
        out.headers || {}
      );
      const payload = typeof out.body === "string" ? out.body : JSON.stringify(out.body === undefined ? {} : out.body);
      res.writeHead(status, headers);
      res.end(payload);
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: "http://127.0.0.1:" + addr.port,
        requests,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          }),
      });
    });
  });
}

/**
 * 造一个成功的夸克信封（**返回服务器应答形状**：{ status, body }）。
 * @param {*} data 信封的 data 字段
 * @param {object} [metadata]
 */
function ok(data, metadata) {
  return {
    status: 200,
    body: {
      status: 200,
      code: 0,
      message: "ok",
      data: data === undefined ? {} : data,
      metadata: metadata || {},
    },
  };
}

/**
 * 造一个失败的夸克信封（**返回服务器应答形状**：{ status, body }）。
 * @param {number} status HTTP 状态码
 * @param {number} code 业务码
 * @param {string} message
 */
function failEnvelope(status, code, message) {
  return {
    status,
    body: { status, code, message, req_id: "test-req-id", timestamp: 1700000000 },
  };
}

module.exports = { startFakeServer, ok, failEnvelope };
