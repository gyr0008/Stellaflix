'use strict';
// Folia 静态面与打包白名单守卫（移植计划 Task 8）。
//
// 端口纪律：本文件只允许占用测试自带的 3999（HOST=127.0.0.1），起→测→杀都在同一进程内完成。
// 3000 是产品默认端口（历史数据丢失根因），测试绝不触碰；也不做“复用已运行实例”的兜底。
// 测试尾部会断言子进程已 exit 且 fetch 3999 失败，证明端口随子进程释放。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const { spawnQaServer, killQaServer, PORT, ORIGIN, listenOwnerPid } = require('./helpers/qa-server');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// 一次性诱饵：只在该测试体内活着，finally 必关。
function listenDecoy() {
  const server = net.createServer((conn) => {
    conn.on('error', () => {});
    conn.on('data', () => {
      const body = 'FOREIGN-INSTANCE\n';
      conn.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: '
        + Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n' + body);
      conn.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(PORT), '127.0.0.1', () => resolve(server));
  });
}
const closeDecoy = (server) => new Promise((resolve) => server.close(resolve));

test('MA-1 身份闸：3999 被陌生实例占着时 spawnQaServer 必须直接报错，绝不把「有人应答」当成「我的实例起来了」', async () => {
  // 评审探针 p5 的常驻版。旧实现（轮询到任意 200 即就绪）65ms 就会对陌生服务报 ready，
  // 后续测试流量全打到别人身上 —— 头注释那句「绝不连上已有实例」当时并不成立。
  const decoy = await listenDecoy().catch((err) => {
    throw new Error('诱饵起不来，3999 已被本机某个陌生进程占用（先把端口腾出来再测）：' + err.message);
  });
  try {
    await assert.rejects(spawnQaServer(), (err) => {
      // 必须点名「陌生实例 + 占用者 PID」。旧写法只断 /占用|被占/，会被泛化文案
      // 「启动即退出（PORT=3999 是否被占？）」匹配上 —— 身份闸的报错被外层 catch 吞掉时照样绿。
      assert.match(err.message, /陌生实例/, '必须是身份闸的拒绝，不是泛化的启动失败');
      assert.match(err.message, new RegExp('PID ' + process.pid + '\\b'), '必须点名占用者就是本进程里的诱饵');
      assert.doesNotMatch(err.message, /启动即退出/, '不得把身份拒绝降级成「启动即退出」的误导文案');
      return true;
    }, '陌生实例在场时工装必须拒起，而不是把它的 200 当成就绪');
  } finally {
    await closeDecoy(decoy);
  }
});

test('MA-1 身份闸必须 fail-closed：归属判定不得写成「取到 PID 才比对」', () => {
  // 形状契约（非行为证据）：netstat 取不到监听者时 listenOwnerPid() 回 null，
  // 若比对前加 `owner &&` 短路，就等于「无法自证归属也放行」，退回评审 MA-1 的原缺陷。
  const src = read('tests/helpers/qa-server.js');
  assert.match(src, /if \(owner !== String\(child\.pid\)\)/, '归属比对必须无条件执行，null 也要拒起');
  assert.doesNotMatch(src, /if \(owner &&/, '禁止 truthy 短路把身份闸变成 fail-open');
});

test('MA-1 端口持有者自证走真实解析层：本进程监听 3999 时 listenOwnerPid() 认出的就是自己', async () => {
  // 身份闸的地基（desktop/port-lock.js 的 netstat 纯解析层）。这条测不出来说明
  // spawnQaServer 的「PID === child.pid」那一步在这台机器上是空转。
  const own = net.createServer();
  await new Promise((resolve, reject) => {
    own.once('error', reject);
    own.listen(Number(PORT), '127.0.0.1', resolve);
  });
  try {
    const owner = await listenOwnerPid();
    assert.equal(owner, String(process.pid), 'netstat 取到的监听者 PID 必须就是本进程');
  } finally {
    await new Promise((resolve) => own.close(resolve));
  }
});

test('/vendor/folia/index.html 在隔离端口可取且 no-store', async () => {
  const { child, origin } = await spawnQaServer();
  try {
    const res = await fetch(origin + '/vendor/folia/index.html');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const html = await res.text();
    assert.match(html, /<title>Folia 本地播放器 · Stellaflix<\/title>/);
    assert.match(html, /name="stellaflix-surface" content="folia-local-player"/);
  } finally {
    await killQaServer(child);
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      'QA server 子进程必须已退出，不能留残留 node',
    );
  }
  // 子进程 exit 后端口必须不可连：这是“测试自起自灭、不占 3000/不留 3999”的自证。
  await assert.rejects(
    fetch(origin + '/'),
    '3999 端口必须随 QA server 子进程退出而释放',
  );
});

test('打包白名单覆盖 vendor 产物（build.files 含 public/**/*）', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(
    pkg.build.files.includes('public/**/*'),
    'build.files 必须含 public/**/*，否则 vendor 产物不进安装包（历史坑：白名单漏新根文件）',
  );
  assert.ok(
    !pkg.build.files.some((f) => String(f).includes('vendor/folia') && String(f).startsWith('!')),
    '不得存在把 vendor/folia 排除掉的 negation 条目',
  );
});

test('许可与出处记录随包且未被改名', () => {
  for (const f of ['LICENSE', 'THIRD-PARTY-LICENSES.txt', 'MINERADIO-UPSTREAM.json',
    'STELLAFLIX-UPSTREAM.json', 'local-player-build.json']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'folia', f)), f + ' 缺失');
  }
  // 主出处记录是 STELLAFLIX-UPSTREAM.json（0.8.2 批次起）：升级只改产物不改出处记录，
  // 出处记录必须跟着源码批次走，所以版本/许可/修订一并钉死。
  const upstream = JSON.parse(read('public/vendor/folia/STELLAFLIX-UPSTREAM.json'));
  assert.equal(upstream.license, 'AGPL-3.0');
  assert.equal(upstream.version, '0.8.2');
  assert.equal(typeof upstream.referenceRevision, 'string', '缺 referenceRevision 字段');
  assert.ok(upstream.referenceRevision.length > 0, 'referenceRevision 不得为空（上游 0.8.2 出处修订）');
});

// 黑屏/堆叠回归：嵌入面海报墙自 B7 起恢复上游 0.8.2 `PosterWall`（无限周期 lattice），
// LocalPosterWall 已弃用。一旦产物 CSS 丢了 lattice 视口/世界容器的定位声明，海报卡会退回
// position:static 竖向堆叠，世界容器被撑高、相机停在空白区表现为整屏纯黑。这里钉的是
// **实际渲染**的 lattice 类名与关键声明：
//   - 组件侧证据：vendor-src 的 LocalPlayer.tsx 确实 import 并挂载 `@/components/app/lattice/PosterWall`；
//     本机构建副本在场时再核对该组件源码真的渲染 lattice-field / lattice-world（避免守卫钉到
//     「没人用的选择器」）。`_scratch/` 是 gitignored 中间物、干净检出不在场，此时由产物入口块
//     反查这两个类名兜底——import + 产物内容双证仍成立。
//   - 产物侧证据：入口 bundle 含类名（组件真进了构建图）；CSS 规则含关键声明，且必须校验命中规则
//     所在的 CSS 文件真的被 index.html 链接，否则规则写在未被引入的文件里也会「假绿」。
// 只验选择器存在会被「留个空规则」骗过，所以逐个断言防堆叠的声明本身。
test('产物 lattice 墙面基础样式齐全（黑屏/堆叠回归）', () => {
  // 先钉住嵌入面真的挂载上游 PosterWall（避免守卫钉到无人使用的组件）。
  const playerSrc = read('vendor-src/stellaflix-folia/src/stellaflix/local/LocalPlayer.tsx');
  assert.match(playerSrc, /from '@\/components\/app\/lattice\/PosterWall'/, 'LocalPlayer 应 import 上游 PosterWall');
  assert.match(playerSrc, /<PosterWall\b/, 'LocalPlayer 应挂载 PosterWall');
  assert.match(playerSrc, /local-stage/, 'LocalPlayer 应渲染 local-stage 舞台容器');

  // 组件源码侧复核（若构建副本在场）：PosterWall 真的渲染这两个 lattice 类名。
  const upstreamWall = '_scratch/folia-0802-build/src/components/app/lattice/PosterWall.tsx';
  if (fs.existsSync(path.join(ROOT, upstreamWall))) {
    const wallSrc = read(upstreamWall);
    assert.match(wallSrc, /className="lattice-field"/, '上游 PosterWall 应渲染 lattice-field');
    assert.match(wallSrc, /className="lattice-world"/, '上游 PosterWall 应渲染 lattice-world');
  }

  // 产物入口块：类名必须真在构建图里（不是 import 了一个被裁剪的空壳）。
  const html = read('public/vendor/folia/index.html');
  const entryMatch = html.match(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\.\/(assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)["']/i);
  assert.ok(entryMatch, 'index.html 缺 module 入口脚本（assets/<name>-<hash>.js）');
  const entryBundle = read(path.posix.join('public/vendor/folia', entryMatch[1].replace(/^\.\//, '')));
  assert.ok(entryBundle.includes('lattice-field'), '产物入口块缺 lattice-field（PosterWall 未进包）');
  assert.ok(entryBundle.includes('lattice-world'), '产物入口块缺 lattice-world（PosterWall 未进包）');

  const assetsDir = path.join(ROOT, 'public', 'vendor', 'folia', 'assets');
  const cssFiles = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.css'));
  assert.ok(cssFiles.length > 0, 'assets 下没有 CSS 产物');
  const cssText = new Map(cssFiles.map((name) => [
    name,
    fs.readFileSync(path.join(assetsDir, name), 'utf8'),
  ]));

  // index.html 真正引入的样式表（modulepreload 只是预载，不算样式引入）。
  const linkedCss = [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)]
    .map((tag) => (tag[0].match(/\bhref=["']([^"']+)["']/i) || [])[1])
    .filter(Boolean)
    .map((href) => href.replace(/^\.\//, '').replace(/^assets\//, ''))
    .filter((file) => cssText.has(file));
  assert.ok(linkedCss.length > 0, 'index.html 未链接任何 assets/*.css');

  // 返回命中的规则体，并确保它所在的 CSS 文件确实被 index.html 链接。
  //
  // 已知局限（别高估这条守卫的边界）：正则对每个 CSS 文件只取**第一条**命中规则，
  // 同文件里后追加的覆盖规则（例如再写一条 `.lattice-world{position:static}` 盖掉前一条）
  // 不会被检查——「先合法、后被覆盖改坏」的回归仍会漏报；多文件命中时同样只看先遍历到的那条。
  // 需要更严的口径时应改为收集全部命中并逐个断言。
  const ruleBodyFrom = (files, selector) => {
    const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}');
    for (const [name, text] of files) {
      const m = text.match(pattern);
      if (!m) continue;
      assert.ok(
        linkedCss.includes(name),
        `${name} 含 ${selector} 规则但未被 index.html 链接（假绿：规则不在生效样式里）`,
      );
      return m[1];
    }
    return null;
  };
  const ruleBody = (selector) => {
    const body = ruleBodyFrom(cssText, selector);
    assert.ok(body !== null, `产物 CSS 缺 ${selector}{…} 基础规则（海报墙会堆叠成黑屏）`);
    return body;
  };

  // 外层舞台：嵌入面自己包的容器，绝对定位铺满（这一层丢了一样会塌）。
  const stage = ruleBody('.local-stage');
  assert.match(stage, /position:\s*absolute\b/, '.local-stage 必须绝对定位');
  assert.match(stage, /inset:\s*0\b/, '.local-stage 必须铺满（inset:0）');

  // lattice-field：相机视口，绝对定位铺满 + 裁掉超出部分（海报卡都在它的坐标系里平移）。
  const field = ruleBody('.lattice-field');
  assert.match(field, /position:\s*absolute\b/, '.lattice-field 必须绝对定位');
  assert.match(field, /inset:\s*0\b/, '.lattice-field 必须铺满（inset:0）');
  assert.match(field, /overflow:\s*(hidden|clip)\b/, '.lattice-field 必须裁掉超出视口的海报');

  // lattice-world：承载全部海报卡的世界容器，绝对定位铺满后 transform 原点才正确。
  const world = ruleBody('.lattice-world');
  assert.match(world, /position:\s*absolute\b/, '.lattice-world 必须绝对定位');
  assert.match(world, /inset:\s*0\b/, '.lattice-world 必须铺满（inset:0）');

  // lattice-root：PosterWall 外面的 lattice 舞台根，同样要绝对铺满 + 裁溢出。
  const root = ruleBody('.lattice-root');
  assert.match(root, /position:\s*absolute\b/, '.lattice-root 必须绝对定位');
  assert.match(root, /inset:\s*0\b/, '.lattice-root 必须铺满（inset:0）');
  assert.match(root, /overflow:\s*hidden\b/, '.lattice-root 必须 overflow:hidden');

  // 变异自检（防守卫退化成恒绿）：把 `.lattice-world` 的 position/inset 从**内存副本**里删掉，
  // 同一套断言必须判红。只证明守卫真的在读声明，不写盘。
  const worldFile = [...cssText.entries()].find(([, text]) => text.includes('.lattice-world{'));
  assert.ok(worldFile, '无法定位 .lattice-world 所在 CSS 文件（变异自检前置）');
  const mutatedCss = new Map(cssText);
  mutatedCss.set(worldFile[0], worldFile[1]
    .replace(/position:\s*absolute;?\s*/g, '')
    .replace(/inset:\s*0;?\s*/g, ''));
  const mutatedWorld = ruleBodyFrom(mutatedCss, '.lattice-world');
  assert.ok(mutatedWorld !== null, '变异副本仍应命中 .lattice-world（只删声明，不删规则）');
  assert.throws(
    () => assert.match(mutatedWorld, /position:\s*absolute\b/, '变异后应缺 position:absolute'),
    /变异后应缺 position:absolute/,
    '删掉 .lattice-world 的 position/inset 后守卫必须变红',
  );
});

// 0.8.2 起 lucideIconResolver 走 lucide-react/dynamicIconImports，每个图标都成了动态入口。
// 适配层若丢掉 codeSplitting 分组，rolldown 会把 1900+ 个单文件图标 chunk 全铺在 assets/ 顶层
// （实测 2026-11-14 升级现场）。这里钉住「顶层不超百、图标另有其目录」的形状。
test('产物分割结构：单文件图标 chunk 不堆在 assets/ 顶层', () => {
  const assets = path.join(ROOT, 'public', 'vendor', 'folia', 'assets');
  const topJs = fs.readdirSync(assets).filter((name) => name.endsWith('.js'));
  // 分组后顶层只剩语义块（实测 112 个）；一旦 codeSplitting 丢了，这里会瞬间涨到 1900+。
  assert.ok(topJs.length > 0 && topJs.length <= 200, 'assets/ 顶层 js 块数异常: ' + topJs.length);
  const iconsDir = path.join(assets, 'folium-icons');
  assert.ok(fs.existsSync(iconsDir), '缺 assets/folium-icons/（动态图标目录）');
  assert.ok(fs.readdirSync(iconsDir).length > 1000, '动态图标目录内容过少');
  // 动态加载器必须真的指向那个目录，否则图标目录是死重。
  const loader = fs.readFileSync(path.join(assets, topJs.find((name) => name.startsWith('dynamicIconImports-'))), 'utf8');
  assert.match(loader, /folium-icons/, '动态图标加载器不再指向 assets/folium-icons/');
});
