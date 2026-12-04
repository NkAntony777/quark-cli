// TEMP SCRIPT (evidence spec generator) - writes <stamp>_endpoint_spec.txt
// Snippets are extracted VERBATIM from the downloaded bundles at the recorded byte offsets.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const B = {};
for (const n of ['share.js','index.js','vendor.js']) B[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);

const BEFORE = 520, AFTER = 520;
function snip(bundle, off) {
  const buf = B[bundle];
  const s = Math.max(0, off - BEFORE), e = Math.min(buf.length, off + AFTER);
  return 'window ' + s + '..' + e + ' bytes of ' + bundle + ' (path literal at byte offset ' + off + ')\n' +
         '----- verbatim begin -----\n' + buf.subarray(s, e).toString('utf8') + '\n----- verbatim end -----';
}

const E = [];
const add = (o) => E.push(o);

// ---- 1 token
add({ id:'1', title:'POST /1/clouddrive/share/sharepage/token',
  host:'https://drive-h.quark.cn  (config.cloudDriveConfig.shareCloudDriveHost; prod= drive-h.quark.cn, pre= pre-share-drive.quark.cn)',
  method:'POST', path:'/1/clouddrive/share/sharepage/token',
  query:'pr=ucpro&fr=pc&uc_param_str=   (appended automatically to every clouddrive URL by the request layer)',
  body:'JSON (Content-Type: application/json): pwd_id (string, the /s/<pwd_id> token from the share URL), passcode (string; taken from localStorage cache when the cached entry is <864e5 ms old, else the user-typed code), support_visit_limit_private_share (bool, always true)',
  headers:'Content-Type: application/json; optional x-clouddrive-st: <st> (H5 mode only); ignoreLogout=true so a 401 does not trigger the logout flow',
  resp:'raw envelope {status, code, message, data, metadata?}; stoken is at data.stoken; also data.url_type, data.author{avatar_url,nick_name}, data.ch_key',
  ev:[['share.js',471160],['share.js',362068]] });

// ---- 2 detail
add({ id:'2', title:'GET /1/clouddrive/share/sharepage/detail',
  host:'https://drive-h.quark.cn (shareCloudDriveHost)',
  method:'GET', path:'/1/clouddrive/share/sharepage/detail',
  query:'ver=2, pwd_id, stoken, pdir_fid (default "0"), force=0, _page (default 1), _size (default 50), _fetch_banner (1 when pdir_fid=="0" else 0), _fetch_share (same rule), fetch_relate_conversation (same rule), _fetch_total=1, _sort (array joined with ","), update_read_pos (1|undefined), fetch_current_share_read_pos (1|undefined), fetch_share_full_path (1|undefined) + common pr/fr/uc_param_str',
  body:'- (GET, no body)',
  headers:'x-clouddrive-st when H5; isH5 flag when running inside the H5 shell',
  resp:'the wrapper merges body.data with body.metadata => {list:[file], full_path:[{fid,file_name}], metadata:{_page,_size,_total}}; raw envelope {status,code,message,data,metadata}',
  ev:[['share.js',472257],['index.js',269993]] });

// ---- 3 save
add({ id:'3', title:'POST /1/clouddrive/share/sharepage/save',
  host:'https://drive-h.quark.cn (shareCloudDriveHost)',
  method:'POST', path:'/1/clouddrive/share/sharepage/save',
  query:'pr/fr/uc_param_str only',
  body:'JSON: pwd_id, pdir_fid (current share dir fid, "0" at root), to_pdir_fid (target folder fid, "" if unset), scene ("link" default | "search" | "album_share"), fid_list[], fid_token_list[], pdir_save_all (bool), exclude_fids[], exclude_fid_token_list[], save_all (bool, album scene)',
  headers:'Content-Type: application/json; H5 variant additionally sends x-clouddrive-st: <st> and isH5:true',
  resp:'task id at data.task_id; poll interval at metadata.tq_gap; body is otherwise the task envelope {status,code,message,data,metadata}',
  ev:[['share.js',472992],['share.js',473555],['share.js',223595],['share.js',309835]] });

// ---- 4 task
add({ id:'4', title:'GET /1/clouddrive/task  (+ POST /1/clouddrive/task/status, GET /1/clouddrive/task/list, GET /1/clouddrive/task/current/single)',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'GET  /1/clouddrive/task?task_id=<id>   |   POST /1/clouddrive/task/status   |   GET /1/clouddrive/task/list   |   GET /1/clouddrive/task/current/single',
  query:'task: task_id (and optional retry_index). task/status: body only. task/list: size(5), pos(1), mode("CREATE_DESC"), task_status(optional). task/current/single: _size, task_type (csv, default ["6"=cloudSave]), status (csv), _start_time, exclude_types(csv), include_types(csv), filter_date',
  body:'task/status: JSON {task_ids:[...], op_type: 1} (op_type default 1 when omitted)',
  headers:'Content-Type: application/json on the POST variants',
  resp:'data.status (task state enum: 0 todo, 1 running, 2 finish, 3 fail, 4 pause), data.task_id, data.progress; metadata.tq_gap = recommended poll interval (ms)',
  ev:[['share.js',806085],['share.js',805703],['share.js',473961],['share.js',820259]] });

// ---- 5 file/sort
add({ id:'5', title:'GET /1/clouddrive/file/sort',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'GET', path:'/1/clouddrive/file/sort',
  query:'pdir_fid (parent fid, 0 for root), _page (default 1), _size (default 100), _fetch_total (default 0), _fetch_sub_dirs (default 0), _sort (csv of "field:order", e.g. file_type:asc,file_name:asc or updated_at:desc), fetch_all_file=1, fetch_risk_file_name=1 + common pr/fr/uc_param_str',
  body:'- (GET)',
  headers:'- (no extra headers)',
  resp:'data.list = array of file objects (fid, file_name, dir, size, format_type, updated_at, share_fid_token ...); metadata._page, metadata._size, metadata._total = total count',
  ev:[['share.js',812887],['share.js',733505],['share.js',725816]] });

// ---- 6 file/search
add({ id:'6', title:'GET /1/clouddrive/file/search',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'GET', path:'/1/clouddrive/file/search',
  query:'q (search keyword), _page (default 1), _size (default 100), _fetch_total (default 1), _sort (csv "field:order"), _is_hl (default 1) + common pr/fr/uc_param_str',
  body:'- (GET)',
  headers:'-',
  resp:'same shape as file/sort: data.list[] + metadata.{_page,_size,_total}',
  ev:[['share.js',814026],['index.js',271793]] });

// ---- 7 file/download
add({ id:'7', title:'POST /1/clouddrive/file/download   (NOT GET, and there is no file_id parameter)',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'POST', path:'/1/clouddrive/file/download',
  query:'pr/fr/uc_param_str only',
  body:'JSON: {fids: [<fid>, ...]} plus optional pwd_id + stoken (share context) and fids_token (array of share fid tokens). NOTE: the bundle sends fid ARRAYS; a single file is fids:[fid].',
  headers:'- (axios default content-type application/json for object body)',
  resp:'data[] items: {download_url (direct link), file_name, size, fid, format_type, file_source}. For folder batches the frontend first calls POST /1/clouddrive/download/list {include_fids, pwd_id, stoken, include_fids_token} -> data.task_id, then polls the task, then GET /1/clouddrive/download/list/export?task_id=.. (text/plain, "fid:url1,url2;..." pairs).',
  ev:[['share.js',829020],['share.js',831736],['share.js',830505]] });

// ---- 8 file/info family
add({ id:'8', title:'GET /1/clouddrive/file/info   (+ POST /1/clouddrive/file/info/path_list, POST /1/clouddrive/file/system_path)',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'GET /1/clouddrive/file/info | POST /1/clouddrive/file/info/path_list | POST /1/clouddrive/file/system_path',
  query:'file/info: fid, _fetch_full_path (0|1), need_profile_tags=1',
  body:'file/info/path_list: JSON body is passed through opaquely by the wrapper (data:<object>); no call site in the 4.6.9 web bundle constructs it -> field names UNRESOLVED. file/system_path: JSON {scene, upload_mode, init} - this is the UPLOAD path-initialisation API, not a lookup API.',
  headers:'file/info & v2/info/list add X-U-Drive-Secret-Auth: <secretAuthToken> when the page URL carries secretAuthToken=',
  resp:'file/info: data = file object; with _fetch_full_path=1 it also carries full_path:[{fid,file_name}] (ancestor chain, root first). file/system_path: data = upload target path. path_list: data = array (field names unresolved).',
  ev:[['share.js',825231],['share.js',480052],['share.js',136427],['index.js',802704]] });

// ---- 9 config
add({ id:'9', title:'GET /1/clouddrive/config   (+ GET /1/clouddrive/member on drive-member-h.quark.cn)',
  host:'config: https://drive-pc.quark.cn (cloudDriveHost) | member: https://drive-member-h.quark.cn (memberCloudDriveHost)',
  method:'GET', path:'/1/clouddrive/config  |  /1/clouddrive/member',
  query:'config: pr=ucpro&fr=pc&uc_param_str= only. member: fetch_subscribe=true, _ch=home, fetch_identity=true (+ pr/fr/uc_param_str)',
  body:'- (GET)',
  headers:'member adds x-clouddrive-st + isH5 in the H5 shell',
  resp:'config: data = app configuration object. member: data = {member_type, is_real_name, total_capacity, use_capacity, identity:[...], nickname, avatarUri}. LOGIN STATE: an unauthenticated call returns HTTP 401 with body {"status":401,"code":31001,"message":"require login [guest]"} (code 31001 = NOT_LOGIN); the bundle treats 401 + code in [31001, 31004] as "logout".',
  ev:[['share.js',832408],['share.js',820966],['share.js',771924]] });

// ---- 10 hash
add({ id:'10', title:'POST /1/clouddrive/file/update/hash   (+ POST /1/clouddrive/file/v2/info/list)',
  host:'https://drive-pc.quark.cn (cloudDriveHost)',
  method:'POST', path:'/1/clouddrive/file/update/hash  |  /1/clouddrive/file/v2/info/list',
  query:'pr/fr/uc_param_str only',
  body:'update/hash: JSON {task_id, md5, sha1}. v2/info/list: JSON {fids:[...], fetch_pdir_name:1, filter_secret_check_fail:1}',
  headers:'Content-Type: application/json; v2/info/list additionally X-U-Drive-Secret-Auth when present',
  resp:'update/hash: data.data (upload-side hash registration, NOT a download checksum API). v2/info/list: data.data = array of file info objects (per-fid detail, e.g. fid/file_name/pdir_name/size).',
  ev:[['share.js',811302],['share.js',817896],['index.js',954023]] });

// ---- common layer
add({ id:'11', title:'COMMON: request layer (headers, pr/fr, response envelope, login cookies, QR login)',
  host:'-', method:'-', path:'-',
  query:'-', body:'-', headers:'-', resp:'-',
  ev:[['share.js',771924],['share.js',805084],['share.js',367295],['share.js',414333],['share.js',79130],['index.js',2581258],['index.js',2582188]] });

const L = [];
L.push('# Quark Web API endpoint specification (extracted from real 4.6.9 front-end bundles)');
L.push('# capture_utc: ' + STAMP);
L.push('# bundles: ' + STAMP + '_share.js, ' + STAMP + '_index.js, ' + STAMP + '_vendor.js (sha256 in ' + STAMP + '_fetch_log.txt)');
L.push('# method: static reading of the minified bundle at the quoted byte offsets; snippets are verbatim.');
L.push('');
L.push('=== COMMON REQUEST LAYER (read this first) ===');
L.push('hosts: cloudDriveHost=https://drive-pc.quark.cn | memberCloudDriveHost=https://drive-member-h.quark.cn | shareCloudDriveHost=https://drive-h.quark.cn | albumCloudDriveHost=https://api-album.quark.cn');
L.push('common query: every URL whose host is one of the above gets "?pr=ucpro&fr=pc&uc_param_str=" appended by the axios layer.');
L.push('  - pr and fr come from config.cloudDriveConfig.paramInfo = {pr:"ucpro", fr:<module 252>, uc_param_str:""}');
L.push('  - module 252: fr = window.qkPrivate.QK_CONTAINER ? (windows? "win":"mac") : "pc"  -> on the web build fr=pc');
L.push('common headers: Content-Type: application/json on POST bodies; axios sets withCredentials=true (cookies are sent);');
L.push('  optional x-clouddrive-st: <st> (H5 shell only, value = Object(f.d)().st);');
L.push('  optional X-U-Drive-Secret-Auth: <secretAuthToken> (when the URL contains secretAuthToken=);');
L.push('  the bundle itself does NOT set origin/referer/user-agent (the browser does). Live probe shows the server answers');
L.push('  without them but echoes access-control-allow-origin: https://pan.quark.cn only when Origin: https://pan.quark.cn is sent.');
L.push('success test (verbatim): (!j||0!==j.code&&"OK"!==j.code&&"OK"!==j.Status)&&"blob"!==I&&"text"!==I  -> error');
L.push('  i.e. HTTP 200 + body.code === 0 (or code === "OK" / body.Status === "OK") = success;');
L.push('  otherwise the layer throws {code: body.code || httpStatus || "net_error", data:{...}, response: raw}.');
L.push('error body shape (live probe): {"status":401,"code":31001,"message":"require login [guest]","req_id":"...","timestamp":...}');
L.push('  plus "metadata" on share APIs (e.g. {"_t_group":"0:_s_vp:1","_g_group":"..."}).');
L.push('login state: cookie __kp on .quark.cn is the "logged in" marker (isLogin = !!cookie __kp); uid = cookie __uid or __kps;');
L.push('  __chkey cookie (maxAge 86400, domain=document.domain); logout clears __pus, __puus, __kp, __kps, __uid, __ktd.');
L.push('QR login: GET https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin -> body.data.members.token;');
L.push('  build https://su.quark.cn/4_eMHBJ?token=<token>&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0;');
L.push('  poll GET https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?token=<token> -> body.status===2000000 then body.data.members.service_ticket.');
L.push('  No Authorization/Bearer header is used anywhere in the bundle - authentication is cookie based.');
L.push('');

for (const e of E) {
  L.push('================================================================================');
  L.push('[' + e.id + '] ' + e.title);
  L.push('  HTTP method : ' + e.method);
  L.push('  Host        : ' + e.host);
  L.push('  Path        : ' + e.path);
  L.push('  Query       : ' + e.query);
  L.push('  Body        : ' + e.body);
  L.push('  Headers     : ' + e.headers);
  L.push('  Response    : ' + e.resp);
  L.push('  Evidence    :');
  for (const [b, off] of e.ev) {
    L.push('    --- ' + b + ' @ byte offset ' + off + ' ---');
    L.push('    ' + snip(b, off).split('\n').join('\n    '));
  }
  L.push('');
}
L.push('================================================================================');
L.push('END OF SPEC');
const outFile = EV + '\\' + STAMP + '_endpoint_spec.txt';
fs.writeFileSync(outFile, L.join('\n'));
console.log('wrote ' + outFile + ' bytes=' + fs.statSync(outFile).size);
