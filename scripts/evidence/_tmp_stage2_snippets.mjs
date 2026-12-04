// TEMP SCRIPT (evidence extraction stage 2): dump raw code windows at known byte offsets + scan key markers
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const EV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'evidence');
const STAMP = '2026-12-03T16-27-08Z';
const files = {};
for (const n of ['share.js', 'index.js', 'vendor.js']) files[n] = fs.readFileSync(EV + '\\' + STAMP + '_' + n);

const TARGETS = [
 ['share.js', 471160, 'A1_sharepage_token'],
 ['share.js', 472257, 'A2_sharepage_detail'],
 ['share.js', 472992, 'A3_sharepage_save_z'],
 ['share.js', 473555, 'A4_sharepage_save_F'],
 ['share.js', 473239, 'A5_params_stash'],
 ['share.js', 474880, 'A6_sharepage_dir'],
 ['share.js', 473961, 'A7_task_poll_after_save'],
 ['share.js', 476891, 'A8_sharepage_report'],
 ['share.js', 479729, 'A9_sharepage_file_info'],
 ['share.js', 480052, 'B1_file_info_path_list'],
 ['share.js', 481985, 'B2_select_file_stat'],
 ['share.js', 805703, 'C1_task_status'],
 ['share.js', 806085, 'C2_task_get_taskid'],
 ['share.js', 811302, 'C3_file_update_hash'],
 ['share.js', 812887, 'D1_file_sort'],
 ['share.js', 814026, 'D2_file_search'],
 ['share.js', 817896, 'D3_file_v2_info_list'],
 ['share.js', 820966, 'D4_member'],
 ['share.js', 822848, 'D5_download_list'],
 ['share.js', 825231, 'D6_file_info'],
 ['share.js', 829020, 'D7_file_download'],
 ['share.js', 830505, 'D8_download_list_post'],
 ['share.js', 832408, 'D9_config'],
 ['share.js', 836611, 'E1_auth_pc_flush'],
 ['share.js', 839498, 'E2_task_list'],
 ['share.js', 1026760, 'E3_task_current_single'],
 ['share.js', 136427, 'E4_file_system_path'],
 ['index.js', 30871, 'F1_index_file_sort'],
 ['index.js', 47004, 'F2_index_file_download'],
 ['index.js', 50392, 'F3_index_config'],
 ['index.js', 43215, 'F4_index_file_info'],
 ['index.js', 534387, 'F5_index_file_system_path'],
];

const BEFORE = 520, AFTER = 520;
const parts = [];
parts.push('# raw code windows around endpoint call sites (bundle byte offsets)');
parts.push('# bundle files: ' + STAMP + '_{share.js,index.js,vendor.js}');
parts.push('# window = ' + BEFORE + ' bytes before .. ' + AFTER + ' bytes after the endpoint literal');
for (const [b, off, label] of TARGETS) {
  const buf = files[b];
  const s = Math.max(0, off - BEFORE);
  const e = Math.min(buf.length, off + AFTER);
  const win = buf.subarray(s, e).toString('utf8');
  parts.push('');
  parts.push('===== ' + label + ' | bundle=' + b + ' | endpoint_byte_offset=' + off + ' | window_start=' + s + ' window_end=' + e + ' =====');
  parts.push(win);
}
fs.writeFileSync(EV + '\\' + STAMP + '_stage2_snippets.txt', parts.join('\n'));

// stage3 marker scan
const MARKERS = ['pr=ucpro','fr=pc','withCredentials','credentials','Authorization','Bearer ','x-clouddrive-st','__puus','__pus','tfstk','getTokenForQrcodeLogin','getServiceTicketByQrcodeToken','uop.quark.cn','cas/ajax','drive-pc.quark.cn','shareCloudDriveHost','memberCloudDriveHost','cloudDriveHost','token_id','stoken'];
const s3 = [];
for (const [n, buf] of Object.entries(files)) {
  for (const m of MARKERS) {
    const nb = Buffer.from(m);
    let i = buf.indexOf(nb), c = 0, samples = [];
    while (i !== -1 && c < 400) { c++; if (samples.length < 3) samples.push(buf.toString('utf8', Math.max(0,i-110), Math.min(buf.length, i+m.length+110)).replace(/\s+/g,' ')); i = buf.indexOf(nb, i+1); }
    if (c) { s3.push('### ' + m + ' @ ' + n + ' count=' + c); for (const x of samples) s3.push('   ' + x); }
  }
}
fs.writeFileSync(EV + '\\' + STAMP + '_stage3_marker_scan.txt', s3.join('\n'));
console.log('stage2 snippets bytes: ' + fs.statSync(EV + '\\' + STAMP + '_stage2_snippets.txt').size);
console.log('stage3 markers bytes: ' + fs.statSync(EV + '\\' + STAMP + '_stage3_marker_scan.txt').size);
