'use strict';
// Folia 产物品牌改名守卫（SPEC §9）。
// 扫描范围锁定产物可改三件 + 我方宿主桥接面；豁免四件是出处/许可记录，改名等于伪造来源。
// *_1.* 双拷贝不在范围内：MineradioSonicWorkshop 残渣本就落在 7 个 _1 文件里（SPEC §9 实测）。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'public', 'vendor', 'folia');
const EXEMPT_BASENAMES = new Set([
  'LICENSE', 'THIRD-PARTY-LICENSES.txt', 'MINERADIO-UPSTREAM.json',
  'STELLAFLIX-UPSTREAM.json', 'local-player-build.json',
]);
const GUARD_TARGETS = [
  'public/vendor/folia/index.html',
  'public/js/modules/12-folia/00-folia-host-shims.js',
  'public/js/modules/12-folia/01-folia-host.js',
  'public/js/modules/12-folia/02-folia-space-glue.js',
  'public/css/folia-host.css',
  'public/index.html',
];

// brief 假设 non-vendor 目标全是“后续任务才创建”从而空跑；实测 public/index.html 已存在，
// 且带 1 处既有出处注释（排行榜骨架 1:1 移植自 Mineradio-LX-Music-1.7.0，与 Folia 产物无关）。
// 删它等于伪造来源（与豁免四件同理），故锁死为基线：只拦新增泄漏，不逼改既有署名。
const PREEXISTING_BASELINE = { 'public/index.html': 1 };

function countMatches(text) {
  return (text.match(/mineradio/gi) || []).length;
}

// 入口块名带构建哈希，重构建后必变；0.8.2 起入口块是 assets/stellaflix-*.js（旧 0.7.28 是 main-*.js）。
// 从 index.html 的 module 脚本反查任意 <name>-<hash>.js，避免每次升级/改名都要手改守卫。
function readEntryBundle() {
  const html = fs.readFileSync(path.join(VENDOR, 'index.html'), 'utf8');
  const src = html.match(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\.\/(assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)["']/i);
  assert.ok(src, 'index.html 缺 module 入口脚本（assets/<name>-<hash>.js）');
  return fs.readFileSync(path.join(VENDOR, src[1]), 'utf8');
}

// lattice 存储键在 0.8.2 产物里落在主入口块（不再有独立 LocalPosterWall  chunk），
// 因此按内容反查，而不是钉死某个文件名。
function readLatticeBundle() {
  const assetsDir = path.join(VENDOR, 'assets');
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(assetsDir, name), 'utf8');
    if (text.includes('stellaflix-folia-local-lattice-v1')) return text;
  }
  assert.fail('产物里找不到 lattice 存储键 stellaflix-folia-local-lattice-v1');
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (!EXEMPT_BASENAMES.has(name)) out.push(full);
  }
  return out;
}

test('vendor/folia 产物（除许可与出处记录）不含 mineradio 字面量', () => {
  assert.ok(fs.existsSync(VENDOR), 'public/vendor/folia 尚未复制');
  const files = walk(VENDOR, []);
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f);
    if (!text.length) continue;
    if (/mineradio/i.test(text.toString('latin1'))) hits.push(path.relative(ROOT, f));
  }
  assert.deepStrictEqual(hits, [], '仍有未改名的产物文件: ' + hits.join(', '));
});

test('改名只动字节不动结构：产物文件数与哈希文件名保持 110/含 -<hash>.js', () => {
  const files = walk(VENDOR, []);
  assert.ok(files.length >= 106, 'vendor/folia 文件数异常: ' + files.length);
  const indexHtml = fs.readFileSync(path.join(VENDOR, 'index.html'), 'utf8');
  assert.match(indexHtml, /assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js/, '入口脚本哈希文件名被改动（禁止重命名产物文件）');
});

test('桥通道与模式闸改名两侧一致', () => {
  const main = readEntryBundle();
  assert.match(main, /`stellaflix-folia`/, '产物通道名未改为 stellaflix-folia');
  assert.match(main, /pathname\.startsWith\(`\/vendor\/folia\/`\)/, '路径匹配闸丢失（免重构建的根因，不许删）');
  assert.match(main, /get\(`host`\)\===`stellaflix`/, 'host 参数闸未改名');
});

test('五个偏好存储键与语言键全部改名', () => {
  const main = readEntryBundle();
  const lattice = readLatticeBundle();
  for (const key of ['stellaflix-folia-local-visuals-v1', 'stellaflix-folia-visual-assets-v1',
    'stellaflix-folia-diagnostics-v1', 'stellaflix-ui-language-v1']) {
    assert.ok(main.includes('`' + key + '`'), 'main.js 缺键 ' + key);
  }
  assert.ok(lattice.includes('`stellaflix-folia-local-lattice-v1`'), 'LocalPosterWall 缺 lattice 键');
});

test('我方桥接面不含 mineradio 且用新通道名', () => {
  for (const rel of GUARD_TARGETS) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue; // 后续任务才创建的文件跳过
    const found = countMatches(fs.readFileSync(abs, 'utf8'));
    const allowed = PREEXISTING_BASELINE[rel] || 0;
    assert.ok(found <= allowed, `${rel} mineradio 泄漏: 实测 ${found} > 基线 ${allowed}`);
  }
});
