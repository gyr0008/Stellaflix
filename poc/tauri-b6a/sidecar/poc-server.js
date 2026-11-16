// Stellaflix Tauri PoC —— Node sidecar 引导脚本（Batch 6A，独立实验，不接生产）。
//
// 作用：把仓库现有的 server.js 作为 HTTP 服务拉起，并注入 PoC 专用的本地文件授权根。
//   - 服务端口：env PORT（默认 3000）
//   - 本地文件令牌：env STELLAFLIX_LOCAL_FILE_TOKEN（与壳侧常量一致）
//   - 授权根：env POC_MUSIC_ROOTS（分号分隔；未设置时授权门 Fail-Closed，一律 403）
//   - 目标服务：env POC_TARGET_SERVER（默认 <repo>/server.js）
//
// 安全边界说明：生产环境的授权根由主进程按「已授权曲库根」动态注入；本 PoC 用环境变量
// 固定授权根，只做同功能对比，不构成生产实现的替代品。未授权路径一律拒绝（Fail-Closed）。

'use strict';

const path = require('path');

const target = process.env.POC_TARGET_SERVER || path.join(process.cwd(), 'server.js');
const roots = String(process.env.POC_MUSIC_ROOTS || '')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

function normalize(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

function authorize(targetPath) {
  const normalized = normalize(targetPath);
  const ok = roots.some((root) => {
    const rootNorm = normalize(root);
    return normalized === rootNorm || normalized.startsWith(rootNorm + path.sep);
  });
  if (!ok) throw new Error('UNAUTHORIZED_LOCAL_FILE');
  return normalized;
}

let server;
try {
  server = require(target);
} catch (err) {
  console.error('[poc-server] require target server failed:', err && err.message ? err.message : err);
  process.exit(1);
}

if (server && typeof server.setLocalFileAuthorizer === 'function') {
  server.setLocalFileAuthorizer(authorize);
} else {
  console.error('[poc-server] target server did not expose setLocalFileAuthorizer');
  process.exit(1);
}

console.log('[poc-server] sidecar ready', JSON.stringify({ port: process.env.PORT || '3000', roots }));
