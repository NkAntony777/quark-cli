// lib/index.js — 程序化入口（给 MCP / 其它脚本用）
//
// 与 CLI 走**同一套**实现与同一套错误码表 ——
// Agent 无论走命令行还是走库，判定口径完全一致。

"use strict";

const api = require("./api");
const config = require("./config");
const console_ = require("./console");
const download = require("./download");
const doctor = require("./doctor");
const errorCodes = require("./error-codes");
const files = require("./files");
const flags = require("./flags");
const http = require("./http");
const md5 = require("./md5");
const paths = require("./paths");
const sanitize = require("./sanitize");
const share = require("./share");

module.exports = {
  api,
  config,
  console: console_,
  download,
  doctor,
  errorCodes,
  files,
  flags,
  http,
  md5,
  paths,
  sanitize,
  share,
  // 常用快捷入口
  createClient: api.createClient,
  transferShare: share.transferShare,
  listPath: files.listPath,
  searchFiles: files.searchFiles,
  downloadFile: download.downloadFile,
  doctor: doctor.doctor,
};
