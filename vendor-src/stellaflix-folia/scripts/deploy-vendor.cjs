#!/usr/bin/env node
// 把嵌入面构建产物部署到仓库的 public/vendor/folia（部署前请确保已有备份）。
//
// 用法：
//   node deploy-vendor.cjs [--dist <dir>] [--manifest <file>] [--entry <name>]
//                           [--repo <dir>] [--vendor <dir>] [--upstream <dir>]
//                           [--retrieved-from <text>] [--dry-run]
//
// 参数全部可省略，默认按「本脚本位于 <repo>/vendor-src/stellaflix-folia/scripts」推导：
//   repo      仓库根目录（默认 = 脚本目录上三级：scripts/ -> stellaflix-folia/ -> vendor-src/ -> 仓库根）
//   vendor    部署目标（默认 <repo>/public/vendor/folia）
//   dist      构建产物目录（默认 <repo>/_scratch/folia-0802-build/dist-stellaflix）
//   upstream  上游 Folia 源码目录，用于取版本号与许可证文件
//             （默认 C:/Users/Administrator/Desktop/folia-major-0.8.2）
//   manifest  产物清单（默认 <本脚本目录>/generated-modules.json，用 gen-manifest.cjs 生成）
//   entry     产物入口文件名（默认 stellaflix.html，部署后改名 index.html）
//
// 行为：清空目标 assets/ 与 index.html → 拷入新产物 → 覆盖 icon.svg/runtime-config.js
// → 用上游许可文件覆盖 LICENSE/THIRD-PARTY-LICENSES.txt → 写两份出处记录与构建清单。
// 只影响 public/vendor/folia，不触碰仓库其它路径；--dry-run 只打印计划不写盘。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function fail(message) {
  console.error('deploy-vendor: ' + message);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) fail('无法识别的参数：' + arg);
    const key = arg.slice(2);
    if (key === 'dry-run') {
      opts.dryRun = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail('参数 ' + arg + ' 缺少取值');
    opts[key] = value;
    i += 1;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const scriptDir = __dirname;
const repo = path.resolve(opts.repo || path.join(scriptDir, '..', '..', '..'));
const vendor = path.resolve(opts.vendor || path.join(repo, 'public/vendor/folia'));
const dist = path.resolve(opts.dist || path.join(repo, '_scratch/folia-0802-build/dist-stellaflix'));
const upstream = path.resolve(opts.upstream || 'C:/Users/Administrator/Desktop/folia-major-0.8.2');
const manifestFile = path.resolve(opts.manifest || path.join(scriptDir, 'generated-modules.json'));
const entryName = opts.entry || 'stellaflix.html';
const dryRun = Boolean(opts.dryRun);

for (const [label, target] of [['dist', dist], ['manifest', manifestFile], ['vendor', vendor]]) {
  if (!fs.existsSync(target)) fail(label + ' 不存在：' + target);
}
if (!fs.existsSync(path.join(dist, entryName))) fail('产物入口不存在：' + path.join(dist, entryName));

const pkgFile = path.join(upstream, 'package.json');
let version = 'unknown';
if (fs.existsSync(pkgFile)) {
  try {
    version = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version || version;
  } catch (error) {
    console.error('deploy-vendor: 读取上游 package.json 失败，版本记为 unknown（' + error.message + '）');
  }
} else {
  console.error('deploy-vendor: 未找到上游 package.json（' + pkgFile + '），版本记为 unknown');
}

const mods = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const provenance = {
  project: 'Folia',
  repository: 'https://github.com/chthollyphile/folia-major',
  version,
  surface: 'folia-local-player',
  adaptationLayer: 'stellaflix (src/stellaflix/**, AGPL corresponding source distributed with the batch)',
  retrievedFrom: opts['retrieved-from'] || 'user-provided source folder C:/Users/Administrator/Desktop/folia-major-0.8.2',
  retrievedAt: new Date().toISOString(),
};

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function removeIfExists(target, label) {
  if (dryRun) {
    console.log('[dry-run] 删除 ' + label + '：' + target);
    return;
  }
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
}

function copyFile(from, to, label, optional) {
  if (!fs.existsSync(from)) {
    if (optional) return false;
    fail('缺少 ' + label + '：' + from);
  }
  if (dryRun) {
    console.log('[dry-run] 拷贝 ' + label + '：' + from + ' -> ' + to);
    return true;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}

function copyTree(from, to, label) {
  if (!fs.existsSync(from)) fail('缺少 ' + label + '：' + from);
  if (dryRun) {
    console.log('[dry-run] 递归拷贝 ' + label + '：' + from + ' -> ' + to);
    return;
  }
  copyDir(from, to);
}

if (dryRun) console.log('[dry-run] 目标 vendor 目录：' + vendor);

// 1. 清旧产物（assets 整目录 + index.html），文档类文件随后按需覆盖
removeIfExists(path.join(vendor, 'assets'), 'assets');
removeIfExists(path.join(vendor, 'index.html'), 'index.html');

// 2. 拷新产物
copyTree(path.join(dist, 'assets'), path.join(vendor, 'assets'), 'assets');
copyFile(path.join(dist, entryName), path.join(vendor, 'index.html'), 'index.html');
for (const extra of ['icon.svg', 'runtime-config.js']) {
  copyFile(path.join(dist, extra), path.join(vendor, extra), extra, true);
}

// 3. 许可文件：优先用上游 0.8.2 的，缺则保留现有
for (const name of ['LICENSE', 'THIRD-PARTY-LICENSES.txt']) {
  const from = path.join(upstream, name);
  if (fs.existsSync(from)) copyFile(from, path.join(vendor, name), name);
}

// 4. 出处与构建清单
copyFile(manifestFile, path.join(vendor, 'local-player-build.json'), 'local-player-build.json');
for (const name of ['MINERADIO-UPSTREAM.json', 'STELLAFLIX-UPSTREAM.json']) {
  if (dryRun) {
    console.log('[dry-run] 写入 ' + name + '（version=' + version + '）');
  } else {
    fs.writeFileSync(path.join(vendor, name), JSON.stringify(provenance, null, 2));
  }
}

if (dryRun) {
  console.log('[dry-run] 未写盘。modules=' + mods.modules.length + ' version=' + version);
  process.exit(0);
}

const count = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).length;
console.log('deployed: assets=' + count(path.join(vendor, 'assets')) + ' version=' + version + ' modules=' + mods.modules.length);
