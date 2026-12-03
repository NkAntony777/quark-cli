// test/helpers/run-cli.js — 异步跑一次 CLI
//
// 为什么**必须异步**：spawnSync 会**阻塞父进程的事件循环**，
// 于是同进程里那个假 HTTP 服务器无法 accept/应答 —— 子进程会一直等到超时。
// （这个坑真实踩过：CLI 子进程每次等满 30s 超时，一个用例 90s。）
//
// 改成 spawn + 事件回调后，父进程的事件循环保持转动，假服务器能正常应答。

"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

const REPO = path.join(__dirname, "..", "..");
const BIN = path.join(REPO, "bin", "quark.js");

/**
 * 跑一次 CLI 并收集输出。
 * @param {string[]} args
 * @param {object} [env] 追加/覆盖的环境变量
 * @returns {Promise<{status: number, stdout: string, stderr: string}>}
 */
function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN].concat(args), {
      env: Object.assign({}, process.env, {
        QUARK_CONFIG_DIR: path.join(REPO, ".tmp", "test-cfg"),
      }, env || {}),
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

module.exports = { runCli, REPO, BIN };
