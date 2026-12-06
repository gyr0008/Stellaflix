#!/usr/bin/env node
// 由源码图生成嵌入面的构建清单（modules），供产物守卫测试使用。
//
// 用法：
//   node gen-manifest.cjs <checkoutRoot> [outFile]
//
// 参数：
//   checkoutRoot  完整 Folia 0.8.2 源码树根目录（需含 src/ 与 packages/）
//   outFile       输出文件路径；默认 <本脚本目录>/generated-modules.json
//
// 说明：
//   从 stellaflix 适配层入口出发做静态依赖遍历（含 import.meta.glob 目录展开），
//   只保留 src/ 与 packages/ 下的模块，输出 { surface, entry, modules }。
//   产物侧守卫（tests/folia-static-surface.test.js 等）以该清单判断本地 store、
//   适配层组件是否真的进了 bundle。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SURFACE = 'folia-local-player';
const ENTRY_REL = 'src/stellaflix/local-entry.tsx';

function fail(message) {
  console.error('gen-manifest: ' + message);
  process.exit(2);
}

const rootArg = process.argv[2];
if (!rootArg) fail('缺少 checkoutRoot 参数（完整 Folia 0.8.2 源码树根目录）');

const root = path.resolve(rootArg);
if (!fs.existsSync(path.join(root, 'src'))) fail('不是有效的 Folia checkout：缺少 src/ 目录（收到 ' + root + '）');
if (!fs.existsSync(path.join(root, 'packages'))) fail('不是有效的 Folia checkout：缺少 packages/ 目录（收到 ' + root + '）');
if (!fs.existsSync(path.join(root, ENTRY_REL))) fail('checkout 内缺少入口 ' + ENTRY_REL);

const outFile = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(__dirname, 'generated-modules.json');

const aliases = {
  '@': path.join(root, 'src'),
  '@folia/folium-source-kit': path.join(root, 'packages/folium-source-kit/src'),
};

function candidates(base) {
  return [
    base,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.jsx',
    base + '.css',
    base + '/index.ts',
    base + '/index.tsx',
  ];
}

function resolveSpec(spec, importer) {
  let base = null;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(importer), spec);
  else if (spec.startsWith('@/')) base = path.join(aliases['@'], spec.slice(2));
  else if (spec.startsWith('@folia/folium-source-kit')) {
    base = path.join(aliases['@folia/folium-source-kit'], spec.slice('@folia/folium-source-kit'.length));
  } else {
    return null;
  }
  for (const candidate of candidates(base)) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

function expandGlob(pattern, file, queue) {
  if (!pattern.includes('*')) return;
  const dirPart = path.resolve(path.dirname(file), pattern.split('*')[0].replace(/\/$/, ''));
  const tail = pattern.split('*').slice(1).join('*').replace(/\.tsx?$/, '');
  let names;
  try {
    names = fs.readdirSync(dirPart);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue;
    if (tail && !name.replace(/\.tsx?$/, '').endsWith(tail.replace(/\.tsx?$/, ''))) continue;
    queue.push(path.join(dirPart, name));
  }
}

const seen = new Set();
const queue = [path.join(root, ENTRY_REL)];
while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const specs = new Set();
  const re = /(?:from\s*|import\s*\(\s*|import\s+|require\(\s*)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text))) specs.add(m[1]);
  // import.meta.glob('./*/entry.tsx') 之类：展开目录
  const gre = /import\.meta\.glob\(\s*['"]([^'"]+)['"]/g;
  while ((m = gre.exec(text))) expandGlob(m[1], file, queue);
  for (const spec of specs) {
    const resolved = resolveSpec(spec, file);
    if (resolved) queue.push(resolved);
  }
}

const srcPrefix = path.join(root, 'src') + path.sep;
const pkgPrefix = path.join(root, 'packages') + path.sep;
const mods = [...seen]
  .filter((f) => f.startsWith(srcPrefix) || f.startsWith(pkgPrefix))
  .map((f) => path.relative(root, f).split(path.sep).join('/'))
  .sort();

const manifest = { surface: SURFACE, entry: ENTRY_REL, modules: mods };
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(manifest, null, 1));

console.log('modules=' + mods.length);
console.log('stellaflix locals=' + mods.filter((m) => m.includes('/stellaflix/')).length);
console.log('written=' + outFile);
