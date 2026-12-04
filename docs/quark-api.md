# 夸克网盘 Web API 规格（从真实前端 bundle 提取）

> 来源：`https://g.alicdn.com/uc-cloud-drive-web-system/cloud-drive-web/4.6.9/` 的 `share.js`（1,111,469 B）、`index.js`（5,886,808 B）、`vendor.js`（3,604,481 B）
> 抓取时间：2026-12-03T16:27:08Z（UTC），sha256 与完整响应头见 `docs/evidence/2026-12-03T16-27-08Z_fetch_log.txt`
> 逐端点原始代码片段与字节偏移：`docs/evidence/2026-12-03T16-27-08Z_endpoint_spec.txt`
> 方法：只做静态阅读（minify 代码 + 字节偏移）+ 7 个匿名只读探针（无账号、无 Cookie、无写操作）。

---

## 0. 通用层（先读这一节）

### 0.1 主机（来自 bundle 内嵌 config）

| config key | 值 | 用途 |
|---|---|---|
| `cloudDriveConfig.cloudDriveHost` | `https://drive-pc.quark.cn` | 主网盘 API（file/task/config/download…） |
| `cloudDriveConfig.memberCloudDriveHost` | `https://drive-member-h.quark.cn` | 会员/身份 API（member） |
| `cloudDriveConfig.shareCloudDriveHost` | `https://drive-h.quark.cn` | **分享页 API（token/detail/save 都在这里，不是 drive-pc）** |
| `cloudDriveConfig.albumCloudDriveHost` | `https://api-album.quark.cn` | 相册分享 |

### 0.2 公共 query 参数（位置：URL query，不是 body）

请求层对命中上述 host 的 URL 统一追加 `?pr=ucpro&fr=pc&uc_param_str=`（若已有 `?` 则用 `&` 追加）。

- `pr = "ucpro"`（常量）
- `fr = "pc"`：来自 bundle 内 `module 252` → `window.qkPrivate.QK_CONTAINER ? (windows?"win":"mac") : "pc"`，Web 构建恒为 `pc`
- `uc_param_str = ""`（仅 QK_CONTAINER 环境非空，Web 为空串）
- `ucid` 被显式剔除（`Object(r.f)(n,["ucid"])`）

证据：`share.js` 偏移 805084（query 拼接函数）、367295（`fr` 定义）、771924（axios 拦截器）。

### 0.3 必需请求头

| 头 | 来源 | 必需性 |
|---|---|---|
| `Content-Type: application/json` | bundle 显式设置（POST）或 axios 默认 | POST 必需 |
| `Cookie`（`__kp` 等） | 浏览器自动带（axios `withCredentials=true`） | **登录态必需**；bundle 里没有任何 `Authorization`/`Bearer`（唯一 `Authorization` 出现在 OSS 上传握手，属另一套 SDK） |
| `Origin: https://pan.quark.cn` / `Referer: https://pan.quark.cn/` | 浏览器自动带，bundle 未设置 | 服务端会回 `access-control-allow-origin: https://pan.quark.cn`；**匿名探测不带也能拿到正常响应**（见 §5 P2） |
| `User-Agent` | 浏览器 | 服务端未强制 |
| `x-clouddrive-st: <st>` | 仅 H5 分支（`Object(f.d)().st`） | Web CLI 不需要 |
| `X-U-Drive-Secret-Auth: <secretAuthToken>` | 仅当 URL 含 `secretAuthToken=` | 特殊文件才需要 |
| `uab`/`umid`/`et` | baxia 风控模块（`window.baxiaCommon.init`） | Web 端未启用则无需 |

### 0.4 统一响应信封

原始响应体形如：

```json
{"status":200,"code":0,"message":"","req_id":"...","timestamp":1796315490,
 "data":{ ... },
 "metadata":{"_page":1,"_size":50,"_total":123, "_t_group":"0:_s_vp:1"}}
```

- **成功判定**（bundle 原文，`share.js` 偏移 771924 附近）：
  `(!j||0!==j.code&&"OK"!==j.code&&"OK"!==j.Status)&&"blob"!==I&&"text"!==I` → 不满足即视为失败。
  即 **HTTP 200 且 `code === 0`**（或 `code==="OK"` / `Status==="OK"`）才算成功。
- **失败判定**：抛出 `{code: body.code || httpStatus || "net_error", data:{...}, response: raw}`；
  `401` 且 `code ∈ [31001, 31004]` → 触发登出流程（`D=[31001,31004]`）。
- 已知错误码：`31001` NOT_LOGIN、`41006` SHARE_NOT_EXISTS、`41008` NEED_PASSCODE、`41007` PASSCODE_ERROR、`41016` STOKEN_EXPIRED、`45058` VISIT_LIMIT、`14001` Bad Parameter。
- `metadata` 是**分页/AB/风控元数据**，列表类接口的 `metadata._page/_size/_total` 是分页信息。

### 0.5 登录态形态

| 项 | 值 | 证据 |
|---|---|---|
| 登录判定 | Cookie `__kp` 存在即视为已登录（`isLogin = !!cookie __kp`） | `share.js` 偏移 414333 |
| uid | Cookie `__uid`，回退 `__kps` | 同上 |
| 其他 Cookie | `__chkey`（maxAge 86400, domain=document.domain）、`b-user-id`、`__pus`/`__puus`（UC passport）、`__ktd` | 同上 / 79130 |
| 登出清理 | 删 `__pus, __puus, __kp, __kps, __uid, __ktd`（domain=`.quark.cn`） | `share.js` 偏移 79130 |
| 是否有 Bearer | **没有**。全部走 Cookie | 全文检索 `Authorization`/`Bearer` 仅命中 OSS 上传 SDK |
| 二维码登录 1 | `GET https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin` → `data.members.token` | `index.js` 偏移 2581258 |
| 二维码登录 2 | 扫码页 `https://su.quark.cn/4_eMHBJ?token=<token>&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0` | 同上 |
| 二维码登录 3 | 轮询 `GET https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?token=<token>`；当 `status === 2000000` 取 `data.members.service_ticket` | `index.js` 偏移 2582188 |
| 其它登录入口 | `https://uop.quark.cn/cas/custom/login?custom_login_type=mobile&client_id=532&display=pc`、`...custom_login_type=common&client_id=532&display=pc`（密码）、`client_id=503&display=mobile`（H5）；另有 `appTokenForQuark=https://uop.quark.cn/cas/ajax/acquireAppToken?client_id=386&v=1.2` | `share.js` 偏移 580366(scanLoginPage)/580516(passwordLoginPage)/583761(appTokenForQuark) |

---

## 1. `POST /1/clouddrive/share/sharepage/token` — 分享取 token

**主机** `https://drive-h.quark.cn`　**方法** POST　**Content-Type** `application/json`　**query** `pr/fr/uc_param_str`

### 请求体

| 字段 | 类型 | 说明 |
|---|---|---|
| `pwd_id` | string | 分享 URL `/s/<pwd_id>` 里的那串 token |
| `passcode` | string | 提取码；命中 localStorage 缓存（≤864e5 ms）时用缓存值，否则用用户输入 |
| `support_visit_limit_private_share` | bool | 恒为 `true` |

> 特殊：请求带 `ignoreLogout: true`（401 不触发登出），H5 分支额外带 `x-clouddrive-st`。

### 响应

| 字段 | 位置 | 说明 |
|---|---|---|
| `stoken` | `data.stoken` | 后续 detail/save 必带 |
| `url_type` | `data.url_type` | 被写回 baseParam |
| `author` | `data.author` | 含 `avatar_url`、`nick_name` |
| `ch_key` | `data.ch_key` | 缺失时前端补 `""` |

**证据**：`share.js` 偏移 **471160**（请求构造）、362068（调用方 `a=i.stoken`）；完整片段见 `..._endpoint_spec.txt` §1。

---

## 2. `GET /1/clouddrive/share/sharepage/detail` — 分享目录详情

**主机** `https://drive-h.quark.cn`　**方法** GET　**query**

| 参数 | 默认 | 说明 |
|---|---|---|
| `ver` | 2 | 版本号，固定 2 |
| `pwd_id` | — | 分享 id |
| `stoken` | — | §1 拿到的 token |
| `pdir_fid` | `"0"` | 当前分享目录 fid，根目录为 `"0"` |
| `force` | 0 | 固定 0 |
| `_page` | 1 | 页码 |
| `_size` | 50 | 每页条数 |
| `_fetch_banner` | `pdir_fid=="0"?1:0` | 仅根目录拉 banner |
| `_fetch_share` | 同上 | 拉分享者信息 |
| `fetch_relate_conversation` | 同上 | 关联会话 |
| `_fetch_total` | 1 | 取总数 |
| `_sort` | `[]` | 数组 join(",")，如 `file_type:asc,file_name:asc` |
| `update_read_pos` | undefined | 1 或不传 |
| `fetch_current_share_read_pos` | undefined | 1 或不传 |
| `fetch_share_full_path` | undefined | 1 或不传（要 full_path 时传 1） |

### 响应

| 字段 | 位置 | 说明 |
|---|---|---|
| `list` | `data.list` | 文件数组（`fid`、`file_name`、`dir`、`size`、`share_fid_token`…） |
| `full_path` | `data.full_path` | `[{fid, file_name}]`，祖先链 |
| `_page`/`_size`/`_total` | `metadata.*` | 分页 |

（bundle 的封装把 `body.data` 与 `body.metadata` 合并返回，所以前端拿到的是 `{list, full_path, metadata:{_page,_size,_total}}`。）

**证据**：`share.js` 偏移 **472257**；消费侧 `index.js` 偏移 269993（`v=g.list`、`b=g.metadata`、`g.full_path`）。

---

## 3. `POST /1/clouddrive/share/sharepage/save` — 转存

**主机** `https://drive-h.quark.cn`　**方法** POST　**Content-Type** `application/json`

### 请求体（组装逻辑见 `share.js` 偏移 223595 + 309835）

| 字段 | 类型 | 说明 |
|---|---|---|
| `pwd_id` | string | 分享 id |
| `pdir_fid` | string | 当前分享目录 fid（根为 `"0"`） |
| `to_pdir_fid` | string | **目标**目录 fid（我的网盘里的目录） |
| `scene` | string | `"link"`（默认）|`"search"`|`"album_share"` |
| `fid_list` | string[] | 要转存的 fid 列表 |
| `fid_token_list` | string[] | 与 `fid_list` 对应的分享 token |
| `pdir_save_all` | bool | true=整目录转存 |
| `exclude_fids` | string[] | “全选但排除若干项” |
| `exclude_fid_token_list` | string[] | 同上对应的 token |
| `save_all` | bool | 仅 album 场景 |

> 封装层会强制 `scene: e.scene || "link"`。H5 分支的另一个函数额外加头 `x-clouddrive-st`、`isH5:true`。

### 响应

| 字段 | 位置 | 说明 |
|---|---|---|
| `task_id` | `data.task_id` | 任务 id，接着轮询 §4 |
| `tq_gap` | `metadata.tq_gap` | 建议轮询间隔(ms) |

**证据**：`share.js` 偏移 **472992**（web 版）、**473555**（H5 版，带 `x-clouddrive-st`）、**223595**（body 组装）、**309835**（payload 规则模块）。

---

## 4. 任务查询 — `GET /1/clouddrive/task` / `POST /1/clouddrive/task/status` / `GET /1/clouddrive/task/list` / `GET /1/clouddrive/task/current/single`

**主机** `https://drive-pc.quark.cn`

| 端点 | 方法 | 参数 | 响应 |
|---|---|---|---|
| `/1/clouddrive/task` | GET | query `task_id`（另有可选 `retry_index`）；另有轮询封装 `Object(u.t)(url,{taskId,interval})` | `data.status`、`data.task_id`、`data.progress` |
| `/1/clouddrive/task/status` | POST | JSON `{task_ids:[...], op_type:1}`（`op_type` 缺省 1） | `data` |
| `/1/clouddrive/task/list` | GET | `size=5`、`pos=1`、`mode="CREATE_DESC"`、可选 `task_status` | `data` |
| `/1/clouddrive/task/current/single` | GET | `_size`、`task_type`(csv，默认 `"6"`=cloudSave)、`status`(csv)、`_start_time`、`exclude_types`、`include_types`、`filter_date` | `data` |

**任务状态枚举**（`share.js` 偏移 820259）：`0 todo` / `1 running` / `2 finish` / `3 fail` / `4 pause`；任务类型 `offline="5"`、`cloudSave="6"`。

**证据**：`share.js` 偏移 **806085**（GET task）、**805703**（POST task/status）、**473961**（转存后轮询）、**820259**（枚举）。

---

## 5. `GET /1/clouddrive/file/sort` — 列目录

**主机** `https://drive-pc.quark.cn`　**方法** GET

| 参数 | 默认 | 说明 |
|---|---|---|
| `pdir_fid` | `0` | 父目录 fid，根为 `0` |
| `_page` | 1 | 页码 |
| `_size` | 100 | 每页条数 |
| `_fetch_total` | 0 | 是否取总数 |
| `_fetch_sub_dirs` | 0 | 是否取子目录数 |
| `_sort` | `[]` | **数组 join(",")**，写法 `"字段:方向"`，例如 `file_type:asc,file_name:asc`、`updated_at:desc` |
| `fetch_all_file` | 1 | 固定 1 |
| `fetch_risk_file_name` | 1 | 固定 1 |

### 响应

| 字段 | 位置 | 说明 |
|---|---|---|
| `list` | `data.list` | 文件数组：`fid`、`file_name`、`dir`、`size`、`format_type`、`updated_at`、`share_fid_token`… |
| `_page`/`_size`/`_total` | `metadata.*` | 分页/总数 |

**证据**：`share.js` 偏移 **812887**（请求）、**733505**（`g.data.list` / `g.metadata._total`）、**725816**（排序取值集合）。

---

## 6. `GET /1/clouddrive/file/search` — 按名字搜

**主机** `https://drive-pc.quark.cn`　**方法** GET

| 参数 | 默认 | 说明 |
|---|---|---|
| `q` | — | **关键字参数名是 `q`，不是 `keyword`** |
| `_page` | 1 | 页码 |
| `_size` | 100 | 每页条数 |
| `_fetch_total` | 1 | 取总数 |
| `_sort` | `[]` | `"字段:方向"` csv |
| `_is_hl` | 1 | 高亮开关 |

响应结构与 §5 相同：`data.list[]` + `metadata.{_page,_size,_total}`。

**证据**：`share.js` 偏移 **814026**；消费侧 `index.js` 偏移 271793。

---

## 7. `POST /1/clouddrive/file/download` — 取直链

> ⚠️ **与任务描述不同**：bundle 里是 **POST**，且**没有 `file_id` 参数**，只有 `fids` **数组**。

**主机** `https://drive-pc.quark.cn`　**方法** POST

| 字段 | 类型 | 说明 |
|---|---|---|
| `fids` | string[] | fid 数组（单个文件也用 `[fid]`） |
| `pwd_id` | string? | 分享场景才带 |
| `stoken` | string? | 分享场景才带 |
| `fids_token` | string[]? | 分享 fid token 数组 |

### 响应

| 字段 | 位置 | 说明 |
|---|---|---|
| `download_url` | `data[i].download_url` | **直链字段名** |
| `file_name`、`size`、`fid`、`format_type`、`file_source` | `data[i].*` | 同一条记录的其他字段 |

> bundle 对该响应没有任何自定义 `Referer`/header 要求；下载时直接 `iframe.src = e.download_url`。
> **批量/文件夹下载**走另一条链：`POST /1/clouddrive/download/list`（body `{include_fids, pwd_id, stoken, include_fids_token}` → `data.task_id`）→ 轮询 task → `GET /1/clouddrive/download/list/export?task_id=..`（`responseType:"text"`，内容形如 `fid:url1,url2;fid2:url`）。
> 分享上下文另有 `POST /1/clouddrive/file/share/download`（body 同 `fids`）。

**证据**：`share.js` 偏移 **829020**（请求）、**831736**（`e.download_url`/`e.file_name`/`e.fid` 用法）、**830505**（download/list）、830854（export）。

---

## 8. 路径 → fid（最关键的一条）

### 8.1 现有端点

| 端点 | 方法 | 实情 |
|---|---|---|
| `/1/clouddrive/file/info` | GET | query `fid`、`_fetch_full_path`(0/1)、`need_profile_tags=1`。返回 `data`=文件对象；`_fetch_full_path=1` 时附带 `full_path:[{fid,file_name}]`（祖先链，根在前）。**这是 fid→路径**。 |
| `/1/clouddrive/file/info/path_list` | POST | JSON body，封装层直接 `data:<object>` 透传，返回 `data.data` 数组。**4.6.9 Web bundle 中没有找到构造该 body 的调用点**（仅有 API 封装函数与导出 `p`），字段名**未能确认**。 |
| `/1/clouddrive/file/system_path` | POST | body `{scene, upload_mode, init}`。**这是上传初始化用的“目标路径”API，不是查路径用的**，不能用来由路径反查 fid。 |

### 8.2 前端实际的“按路径定位文件”做法（bundle 里读出来的）

1. **路径 → fid**：逐层调用 `GET /1/clouddrive/file/sort?pdir_fid=<上一层fid>&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc`，在 `data.list` 里按 `file_name` 匹配，命中后取该项 `fid` 作为下一层的 `pdir_fid`；根层 `pdir_fid=0`。这正是 Web 端路由 `#/list/all/{fid}-{file_name}/…` 背后的模型（前端自己用 `fid-file_name` 拼路径段，见 `index.js` 偏移 802704、87225）。
2. **fid → 路径**：`GET /1/clouddrive/file/info?fid=<fid>&_fetch_full_path=1` → `full_path:[{fid,file_name}]`，再 join 成 `/{fid}-{name}/…`（`index.js` 偏移 802704、91414）。
3. bundle 里**没有** `getFidByPath` / `pathToFid` 之类的通用函数（检索 `byPath`、`PathBy` 均无命中），所以 CLI 若要支持“/分隔路径”，只能按 §8.2 第 1 条自建目录遍历。

**证据**：`share.js` 偏移 **825231**（file/info）、**480052**（path_list）、**136427**（system_path）；`index.js` 偏移 **802704**、**91414**（full_path 用法）、87225（路径段解析）。

---

## 9. `GET /1/clouddrive/config` / `GET /1/clouddrive/member` — 登录态

| 端点 | 主机 | 方法 | query |
|---|---|---|---|
| `/1/clouddrive/config` | `drive-pc.quark.cn` | GET | 仅 `pr/fr/uc_param_str` |
| `/1/clouddrive/member` | `drive-member-h.quark.cn` | GET | `fetch_subscribe=true`、`_ch=home`、`fetch_identity=true` + `pr/fr/uc_param_str`；H5 下另带 `x-clouddrive-st` |

**响应字段**

| 端点 | 字段 | 说明 |
|---|---|---|
| config | `data.*` | 应用配置对象（前端不逐字段使用，只当探活/取配置） |
| member | `data.member_type` | 会员等级（`NORMAL/VIP/MINI_VIP/SUPER_VIP/EXP_VIP/EXP_SVIP/Z_VIP`） |
| member | `data.is_real_name` | 是否实名 |
| member | `data.total_capacity` / `data.use_capacity` | 容量 |
| member | `data.identity` | 身份数组（前端 `baseParam({identity: JSON.stringify(...)})`） |
| member | `data.nickname` / `data.avatarUri` | 用户信息 |

**如何判断“是否已登录”**

- 服务端口径：未登录时 **HTTP 401**，body `{"status":401,"code":31001,"message":"require login [guest]"}`。`31001` 在 bundle 的错误枚举里就是 `NOT_LOGIN`。
- 前端口径：`user` store 的 `isLogin` 初始值 = `!!cookie __kp`；且 axios 层把 `401 + code∈[31001,31004]` 当作需要登出。
- 因此 CLI 判定建议：**`config`(或 `member`)返回 401/31001 ⇒ 未登录**；`code==0` ⇒ 已登录。

**证据**：`share.js` 偏移 **832408**（config）、**820966**（member）、**771924**（401 登出判定）；匿名探测结果见 §12。

---

## 10. `POST /1/clouddrive/file/update/hash` 与 `POST /1/clouddrive/file/v2/info/list`

| 端点 | 方法 | body | 说明 |
|---|---|---|---|
| `/1/clouddrive/file/update/hash` | POST | `{task_id, md5, sha1}` | **上传侧**：上传完成后把本地算出的 md5/sha1 登记到任务上（秒传/dedup）。返回 `data.data`。**不是下载校验用的取 hash 接口。** |
| `/1/clouddrive/file/v2/info/list` | POST | `{fids:[...], fetch_pdir_name:1, filter_secret_check_fail:1}` | 批量取文件详情，返回 `data.data` 数组（`fid`、`file_name`、父目录名等） |

**证据**：`share.js` 偏移 **811302**、**817896**；调用链 `index.js` 偏移 954023（`.md5/.sha1` 计算后上报）。

---

## 11. bundle 中另见、但本次未展开的端点

同一份清单里还有（均在 `..._endpoint_spec.txt` 的 inventory 段）：`share/sharepage/dir`、`share/sharepage/file/info`、`share/sharepage/params/stash`、`share/sharepage/report`、`share/sharepage/select_file_stat`、`file/sort/extension`、`download/list`、`download/list/export`、`auth/pc/flush`、`file/v2/play`、`file/category` 等，共 99 个唯一 `/1/clouddrive/` 字面量（见 `..._stage5_inventory_windows.txt`）。

其中与本任务相关且可直接复用的一条：**`GET /1/clouddrive/share/sharepage/select_file_stat`**（POST，body `{stoken, pwd_id, current_dir_fid?, fid_list[], exclude_fids[], fid_token_map?}`）用于分享页统计选中项；**`POST /1/clouddrive/share/sharepage/params/stash`**（body `{save_as}` → `data.stash_id`）用于“另存为”目录暂存。

---

## 12. 匿名只读探测实测（2026-12-03T16:31:28Z，完整响应头见 `..._fetch_log.txt`）

| # | 请求 | 实测 |
|---|---|---|
| P1 | `GET drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc&uc_param_str=` + Origin/Referer | **401** `{"status":401,"code":31001,"message":"require login [guest]","req_id":"95rw5e-…","timestamp":1796315488}`；响应头 `access-control-allow-origin: https://pan.quark.cn` |
| P2 | 同上但**不带** Origin/Referer | 同样 401/31001，但**没有** ACAO 头 → 服务端不强制，但建议带 Origin |
| P3 | `GET drive-member-h.quark.cn/1/clouddrive/member?…` | `fetch failed`（本机到 `drive-member-h.quark.cn` 的连接失败/DNS 不通）→ **member 端点本机未验证成功** |
| P4 | `POST drive-h.quark.cn/1/clouddrive/share/sharepage/token` body `{pwd_id:"000…0",passcode:"",support_visit_limit_private_share:true}` | **404** `{"status":404,"code":41006,"message":"分享不存在","metadata":{"_t_group":"0:_s_vp:1",…}}` → **该接口无需登录**，body 结构被服务端接受 |
| P5 | `GET drive-h.quark.cn/1/clouddrive/share/sharepage/detail?ver=2&pwd_id=000…0&stoken=bogus&pdir_fid=0&_page=1&_size=50&_fetch_total=1` | **400** `{"status":400,"code":14001,"message":"Bad Parameter: [分享链接不存在]"}` → 无需登录 |
| P6 | `GET drive-pc.quark.cn/1/clouddrive/file/sort?pdir_fid=0&_page=1&_size=10&_fetch_total=1&_sort=file_type:asc,file_name:asc` | **401** `code 31001` → file 类接口需登录 |
| P7 | `GET drive-pc.quark.cn/1/clouddrive/task?task_id=0` | **401** `code 31001` |

> 未调用任何 save/delete/move/rename/upload 类写接口；未使用任何账号凭据。

---

## 13. 没找到 / 存疑

| 项 | 状态 |
|---|---|
| `GET /1/clouddrive/file/download` | **不存在该 GET 形态**。bundle 只有 POST，且参数是 `fids[]` 而非 `file_id` |
| `file/info/path_list` 的 body 字段名 | **未找到**：4.6.9 Web bundle 里只有 API 封装（`share.js` 偏移 480052，导出名 `p`），无调用点 |
| `file/system_path` 用于“路径→fid” | **不成立**：它是上传初始化接口（body `{scene, upload_mode, init}`） |
| 建目录端点 | **已找到**（2026-12-04 修正）：`POST /1/clouddrive/file` body `{pdir_fid, file_name, dir_path, dir_init_lock}`，见 §16.1 |
| 通用“路径→fid”函数 | **不存在**（`byPath`/`PathBy` 无命中）；只能用 `file/sort` 逐层遍历 |
| `file/download` 是否需要 Referer | bundle **未设置**任何 referer/header；未实测直链（无登录态，无法取得真实 URL） |
| `file/v2/info/list` 响应里是否有 md5/hash 字段 | **未确认**：bundle 只取 `data.data` 数组，未逐字段读取；`hash_info` 关键字在 bundle 中 0 命中 |
| `drive-member-h.quark.cn` 可达性 | **本机探测失败**（P3），member 端点响应字段只依据静态代码 |
| `uc_param_str` 的非空取值 | 仅 QK_CONTAINER 环境非空，Web 恒为 `""` |
| baxia 风控参数（`uab`/`umid`/`et`） | bundle 有 `window.baxiaCommon.init` 能力，但 Web 构建下是否实际注入未验证 |

---

## 14. 证据文件清单

| 文件 | 内容 |
|---|---|
| `docs/evidence/raw/2026-12-03T16-27-08Z_share.js` / `_index.js` / `_vendor.js` | 原始 bundle（**在 raw/ 下，不入库**；sha256 见 fetch_log） |
| `docs/evidence/2026-12-03T16-27-08Z_fetch_log.txt` | 抓取命令/URL/请求头/全部响应头/sha256/字节数/时间 + 7 个匿名探测的完整请求与响应 |
| `docs/evidence/2026-12-03T16-27-08Z_endpoint_spec.txt` | **逐端点规格**：方法/路径/query/body/响应字段 + 每处调用的字节偏移 + 前后各 520 字符的**原文片段** |
| `docs/evidence/2026-12-03T16-27-08Z_stage1_literal_scan.txt` | 端点字面量全量扫描（offset + 上下文） |
| `docs/evidence/2026-12-03T16-27-08Z_stage2_snippets.txt` | 各端点调用点 ±520 字节原文片段 |
| `docs/evidence/2026-12-03T16-27-08Z_stage3_marker_scan.txt` | 头部/登录/host 关键字扫描 |
| `docs/evidence/2026-12-03T16-27-08Z_stage4_search.txt` | save payload / download_url / _total 等字段检索 |
| `docs/evidence/2026-12-03T16-27-08Z_stage5_inventory_windows.txt` | 99 个唯一 `/1/clouddrive/` 字面量清单 + 宽窗口原文 |
| `docs/evidence/2026-12-03T16-27-08Z_stage6_request_module.txt` | 请求层/参数拼接/响应判定原文 |
| `docs/evidence/2026-12-03T16-27-08Z_stage7_params_pathlist.txt` | paramInfo / baseParam / path_list 检索 |
| `docs/evidence/2026-12-03T16-27-08Z_stage8_shapes.txt` | detail/search 响应字段消费点 |
| `docs/evidence/2026-12-03T16-27-08Z_stage9_login_hash.txt` | 登录态/hash 检索 |
| `docs/evidence/2026-12-03T16-27-08Z_stage10_login_cookies.txt` | Cookie 与 uid 取值原文 |
| `docs/evidence/2026-12-03T16-27-08Z_stage11_download_pathlookup.txt` | 下载字段映射 + 路径检索 |
| `docs/evidence/2026-12-03T16-27-08Z_stage12_task_member.txt` | task 状态枚举 / member 字段 |
| `docs/evidence/2026-12-03T17-50-09Z_stoken_placement.txt` | stoken 放请求体 vs 放请求头的**原始响应**（pwd_id/stoken 全掩码，未用真实提取码） |
| `scripts/evidence/*.mjs` | 可复现上述证据的提取/探测脚本（原 `docs/_tmp_*.mjs`，已移入 scripts/evidence/） |

---

## 17. 盘内写操作四端点（2026-12-04 真实账号实测 + bundle 原文）

> 证据：`docs/evidence/2026-12-04T01-05-00Z_write_endpoints.txt`。

| 端点 | 方法 | body | 实测响应 |
|---|---|---|---|
| `/1/clouddrive/file` | POST | `{pdir_fid, file_name, dir_path, dir_init_lock}` | `{finish:true, fid}` |
| `/1/clouddrive/file/rename` | POST | `{fid, file_name}` | `{}`（**空对象**） |
| `/1/clouddrive/file/move` | POST | `{action_type, to_pdir_fid, filelist, exclude_fids}` | `{task_id, finish:true}`（**同步**） |
| `/1/clouddrive/file/delete` | POST | `{action_type, filelist, exclude_fids}` | `{task_id, finish:false}`（**异步**，需轮询 task） |

`action_type` 枚举（bundle 逐字照搬）：**1=SYNC / 2=ASYNC**。
前端对**删除用 ASYNC(2)**、对**移动用 SYNC(1)** —— 本 CLI 照此设默认值。

### 17.1 四个必须照做的实测结论

1. **`dir_init_lock` 决定建出来的是什么**：
   `true` → **上传链的锁定占位目录**（不出现在 `file/sort`，但 `file/search` 能搜到）；
   `false` → 正常目录。**建真目录必须用 `false`**。
2. **改名接口的响应是空对象** `{}` —— 成功与否要再查一次列表确认，不能看响应体。
3. **删除是异步任务**：必须轮询 `/1/clouddrive/task` 到 `status=2`；任务结果带
   `affected_file_num` / `affected_file_size`。
4. **列表有索引延迟**：新建/移动后约 4~6 秒才在 `file/sort` 里可见。

### 17.2 否定结论：夸克**没有复制端点**

在两个 bundle（共约 7 MB 原文）里检索 `/1/clouddrive/file/copy` 与 `copy_file`：**0 命中**。
⇒ bdp 的 `cp` 在夸克侧**没有对应接口**，不硬凑；现实替代路径是 `get` + `put`（下载再上传）。

### 17.3 上传链（本轮未实测，不写进实现）

`upload/pre` → OSS 直传 → `upload/auth` → `upload/finish`（+ `file/update/hash` 秒传登记）。
比其它端点复杂（要算 md5/sha1、直传 OSS、拼 `auth_meta`），单列为下一批次。

---

## 16. 分享管理三端点（2026-12-04 真实账号实测 + bundle 原文）

> 证据：`docs/evidence/2026-12-04T00-40-00Z_share_endpoints.txt`（含逐字原文与字节偏移）。

| 端点 | 方法 | 请求 | 说明 |
|---|---|---|---|
| `/1/clouddrive/share` | POST | body `{fid_list, title, url_type, passcode, expired_type, support_error_code:["41060"]}` | 建分享；**返回异步任务信封** |
| `/1/clouddrive/share/mypage/detail` | GET | query `_page,_size,_order_field,_order_type,_fetch_total,_fetch_notify_follow,_filter,_share_type` | 列我的分享；`data.list[]` + `metadata._total` |
| `/1/clouddrive/share/delete` | POST | body `{share_ids:[<id>...]}` | 取消分享（可一次多个） |

**枚举**（bundle 逐字照搬）：`url_type` 1=public / 2=private；
`expired_type` 1=forever / 2=oneDay / 3=sevenDay / 4=thirtyDay。

**实测踩出来的三个坑**：

1. **建分享的响应不是分享对象**：是 `{task_id, task_sync, task_resp:{status,code,data:{share_id,...}}}`。
   **分享链接 `share_url` 不在里面** —— 要拿 `share_id` 去 `mypage/detail` 回查。
2. **服务端会用自己的文件名覆盖 body 里的 `title`**（实测传 title 无效）。
3. **带码分享的提取码由前端本地生成**（4 位）再放进 `passcode`；
   ⇒ 本 CLI 改为「使用者自备」，不生成、不回显。

`list[]` 元素的实测字段全集（41 个）见 §16 证据文件；其中 `share_url` 形态是
`https://pan.quark.cn/s/<token>`（**不带码**，码在独立的 `passcode` 字段）。

### 16.1 顺带修正：建目录端点其实**存在**

原先 §13 里"没找到 mkdir 类端点"的判断是错的。bundle 里有：

| 端点 | 方法 | body |
|---|---|---|
| `/1/clouddrive/file` | POST | `{pdir_fid, file_name, dir_path, dir_init_lock}` —— **建目录** |
| `/1/clouddrive/file/rename` | POST | `{fid, file_name}` |
| `/1/clouddrive/file/move` | POST | `{action_type, to_pdir_fid, filelist, exclude_fids}` |
| `/1/clouddrive/file/delete` | POST | `{action_type, filelist, exclude_fids}` |

出处：`index.js` 偏移 33800..36400 窗口（与 §16.1 同一窗口内）。

---

## 15. 实测定补（2026-12-04，真实账号实测后对本文件的修正）

> 下面每条都是**真实账号 + 真实请求**跑出来的，证据在
> `docs/evidence/2026-12-03T17-35-09Z_real_account_run.txt`（链路记录）与
> `docs/evidence/2026-12-03T17-35-09Z_cdn_download_behavior.txt`（CDN 行为明细）。
> 与前面静态提取的结论**冲突时以本节为准**。

### 15.1 `sharepage/save` 的 stoken 在**请求体**，不在 `x-clouddrive-st` 头

§0.3 说「Web CLI 不需要 `x-clouddrive-st` 头」——那是对的，但**stoken 必须进 body**。
**已落证**（`docs/evidence/2026-12-03T17-50-09Z_stoken_placement.txt`，2026-12-03T17:50:09Z 抓取）：
- stoken 只放 `x-clouddrive-st` 头、body 里没有 stoken → `HTTP 400` / `code=14001` / `Bad Parameter: [非法token]`；
- stoken 放 body 的 `stoken` 字段 → 鉴权通过（随后被账号规则 41017 拒绝，说明请求体形态本身是对的）。

该次探测**未使用真实提取码**（用合成占位值取 stoken，文件里 pwd_id 与 stoken 均已掩码）。

最终请求体（自测分享转存）：

```
POST /1/clouddrive/share/sharepage/save?pr=ucpro&fr=pc
  { "pwd_id": "<token>", "pdir_fid": "0", "to_pdir_fid": "", "scene": "link",
    "stoken": "<stoken>", "pdir_save_all": true }
```

或按前端「选中具体条目」的形状：

```
  { "pwd_id": "<token>", "pdir_fid": "0", "to_pdir_fid": "", "scene": "link",
    "stoken": "<stoken>", "fid_list": ["<fid>"], "fid_token_list": ["<share_fid_token>"] }
```

### 15.2 转存有账号规则：**不能转存自己创建的分享**

用本账号创建的分享调 `sharepage/save`，鉴权通过后被业务层拒绝：

```
HTTP 404  {"status":404,"code":41017,"message":"用户禁止转存自己的分享"}
```

前端 bundle 的错误分支证实这是**硬规则**（41017 → `setShowSaveButton(false)` + 文案「无法转存自己分享的文件」），
不是本 CLI 的限制。→ 跑通真实转存需要一个**别的账号**创建的分享。
本 CLI 把它映射为 `errno=17 / CANNOT_SAVE_OWN_SHARE`（user-error，不可重试）。

### 15.3 登录态形态（实测）

- **纯 Cookie，无 Bearer**（与 §0.3 一致）。
- 关键 cookie：`__pus`（会话）、`__puus`、`__kp`（登录标志）、`__uid`、`__kps`、`__ktd`、`ctoken`、`b-user-id`。
- **`__pus` / `__puus` 在 `pan.quark.cn` 页面的 `document.cookie` 里不可见**，但在 CDP 的 `Network.getAllCookies` 里可见。
  ⚠️ **这是观察到的现象，不等于已证明它们是 HttpOnly**：另一种同样成立的解释是它们是
  **主机专属（host-only）cookie**（绑在别的子域上，页面自然读不到）。
  本轮**没有**拿到 HttpOnly 属性的直接证据（bundle 里只看到前端用 cookie 库**删除**这两个名字，
  而 cookie 库删不动 HttpOnly 属性，这反而倾向于「非 HttpOnly」，与上面的观察一致）。
  无论哪种解释，**工程结论不变**：只靠页面可见的那部分 cookie 调 API 会被判 `401 require login`，
  必须拿到**完整** cookie 集（本 CLI 用 CDP `Network.getAllCookies` 取，浏览器自己解密）；
  只用可见的那部分 cookie 调 API 会得到 `401 {code:31001, message:"require login [guest]"}`（实测）。
- 扫码登录链路（人工扫码，CLI 不绕过）：
  `GET uop.quark.cn/cas/ajax/getTokenForQrcodeLogin` → `data.members.token`
  → 扫码页 `su.quark.cn/4_eMHBJ?token=<token>&client_id=532&ssb=weblogin&uc_param_str=`
  → 轮询 `GET uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?token=<token>`，`status===2000000` 时取 `data.members.service_ticket`。
- 本 CLI 的 `quark login --qr` 做法：**起专用 Chrome + CDP**（`Network.getAllCookies`）读全部 cookie
  （Chrome 自己解密，HttpOnly 也拿得到），再按 `domain` 过滤出浏览器真会发给 `drive-pc.quark.cn` 的那些。

### 15.4 接口返回的 md5 是**混淆值**

`/1/clouddrive/file/download` 响应里有 `md5` 字段，但它**不是文件内容的明文 MD5**：

| 值 | md5 |
|---|---|
| 网盘声明 | `933298a4b8c02b52c0d3be0144c6897f` |
| 文件明文 | `c42e3e93098962fd0ac8d945f22491f5` |

（也不等于 `md5(md5_hex)` / `md5(md5_raw)`）。而该文件字节数与接口声明**完全一致**、
文件头 `%PDF-1.4`、尾部 `startxref/%%EOF`、含 `/Type /Catalog` —— 内容完整。
⇒ 与百度侧同款口径：`md5Match = null`（未知）、`md5Obfuscated = true`、`verified` 以 **size** 为准。

### 15.5 下载直链只认**浏览器导航**

直链是 CDN（`dl-pc-sz.drive.quark.cn`）上的签名 URL。**同一份 URL**：

- 浏览器**文档导航**（前端 `Re()` 插 iframe / 点下载按钮）→ 200 并落盘；
- 浏览器 `fetch()` → 412；
- Node `fetch` / `node:http2` / curl（直连与代理）→ 412 `The precondition on the request for the URL evaluated to false`（Tengine）。

细节与全部试过的组合见 `docs/evidence/2026-12-03T17-35-09Z_cdn_download_behavior.txt`。
影响：`quark get` 的直连腿会被 CDN 挡下；CLI 另有浏览器辅助腿（`lib/browser-download.js`），
以及 `quark verify`（把本地已下载文件与网盘 size/md5 逐项比对）让校验链在 CLI 内闭环。

### 15.6 `file/info/path_list` 的请求体字段仍未确认

静态提取只找到封装（`share.js` 偏移 480052），**没有调用点**，请求体字段名无法确定 —— 维持「未确认」结论，
因此实现里改用 `file/sort` 逐段下钻定位路径（每层一次列表请求）。

### 15.7 证据文件清单（补充）

| 文件 | 内容 |
|---|---|
| `docs/evidence/2026-12-03T17-35-09Z_real_account_run.txt` | 真实账号跑 doctor / ls / search / transfer / verify 的命令与输出 + 退出码。**transfer 段的分享 token 与提取码已掩码**（`<TOKEN>` / `<REDACTED>`，这两个值不进仓库、不进 git 历史）；verify 段是修完 `verifiedBy` 语义后复跑的逐字输出 |
| `docs/evidence/2026-12-03T17-35-09Z_cdn_download_behavior.txt` | 下载直链的 CDN 行为实测（412 vs 200 的全部组合与原文） |
| `scripts/evidence/*.mjs` | 可复现上述证据的提取/探测脚本（原 docs/_tmp_*.mjs，已移入 scripts/evidence/） |