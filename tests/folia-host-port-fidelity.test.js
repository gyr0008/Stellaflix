'use strict';
/*
 * tests/folia-host-port-fidelity.test.js — 「1:1 移植」的机器守卫（Task 4 缺陷修复轮新增）。
 *
 * 存在理由：Task 4 声称 01-folia-host.js 是参照库 public/folia-host.js L1-370 的 1:1 拷贝，
 * 只有三条受控偏离。口头声明不算证据 —— 本文件把「归一化 + 逐行 diff + 白名单核对」全部脚本化，
 * 任何「第 8 处差异」或「白名单站点丢失」都会变红。
 *
 * 参照文件路径：环境变量 FOLIA_REF_HOST_JS 优先，缺省
 *   C:/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js
 * 参照产品**不随本仓分发**，所以依赖它的用例（用例 1）在路径不存在时 t.skip() 并打印原因，
 * 绝不在别的机器上变成常红。用例 2（守卫自检）与用例 3（字面量守卫）不读参照文件，任何机器都真跑。
 *
 * ── 段表现状（Task 5c + Task 6 已全部并入）────────────────────────────────
 * SEGMENTS 是「段表」：每段 = 参照库的若干行区间 + 该段允许的白名单差异 + 本仓目标文件 + 追加闭合串。
 *   · Task 4 = L1-370（6 处白名单）；Task 5c = L586-769（0 处内容站点 + 1 条段账目 append；
 *     L769 = onMessage 闭合括号，计划口径 L586-768 系 off-by-one，缺它文件不可解析）。
 *   · Task 6 = 两段，按本仓体物理顺序插位：Task 6a-chrome = L371-585（chrome 自动隐藏/tick/audioTick/
 *     setInterface），Task 6b-tail = L770-881（observeMutation/冻结导出/storage 镜像/nav 折叠/MODE_KEY
 *     恢复/beforeunload）。段表顺序 = 本仓体切片顺序 = 参照行序；Task 5c 早先登记的 L803/L807 两行
 *     与本仓体物理连续段（770-881）无法拆段切片，故改记在尾段区间内（行序归位账目见 Task 6b 注释），
 *     Task 5c 段区间收缩为 [[586,769]] —— 参照库真实行界优先于计划口径（先例：L769 括号）。
 *   · 参照库 L882 是 IIFE 闭合 `})(window);`，本仓闭合是追加的 `})();`（Task 4 白名单 #1 无参 IIFE
 *     的成对形），由每段的 append 账目承载 —— 所以段表区间铺满 1-881，L882 由「用例：段表铺满」单独
 *     核对（缺一段必须变红，不许静默缩覆盖）。
 * 段表按顺序把本仓体切片：每段应占的行数 = 该段参照行数 + 该段白名单的净增删（expectedOursLength），
 * 所以各段不必填本仓行号；本仓体若有「没有归属」的余行，leftover 检查直接变红。
 * 区间端点、行号偏移、白名单条数都只在段表里各出现一次 —— 不要把 370 再硬编码进任何断言。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REPO_FILE = path.join(ROOT, 'public', 'js', 'modules', '12-folia', '01-folia-host.js');

const REF_ENV_VAR = 'FOLIA_REF_HOST_JS';
const REF_DEFAULT = 'C:/Users/Administrator/Desktop/Mineradio-2.5.1/public/folia-host.js';
const REF_PATH = process.env[REF_ENV_VAR] || REF_DEFAULT;

/* ------------------------------------------------------------------ 归一化 */

// 三条字面量规则（与控制器复现口径逐字一致）。顺序不可调换：global[ / global. 必须先于裸 global，
// 否则 \bglobal\b 会先把前两者吃掉。
function normalizeRefLine(line) {
  return line
    .replace(/global\[/g, 'window[')
    .replace(/global\./g, 'window.')
    .replace(/\bglobal\b/g, 'window')
    .replace(/mineradio/g, 'stellaflix')
    .replace(/Mineradio/g, 'Stellaflix');
}

function refBodyFor(ranges) {
  const all = fs.readFileSync(REF_PATH, 'utf8').split(/\r?\n/);
  const out = [];
  for (const [start, end] of ranges) {
    assert.ok(end <= all.length, `参照库只有 ${all.length} 行，段表却要求到 L${end}`);
    for (let n = start; n <= end; n++) out.push({ n, text: normalizeRefLine(all[n - 1]) });
  }
  return out;
}

/* ----------------------------------------------- 本仓侧的两个剥离步骤（行号基准） */

// 剥离文件顶部的 /*! ... */ 移植说明块。
function stripHeaderBlock(lines) {
  if (!lines.length || !/^\s*\/\*!/.test(lines[0])) return { lines, removed: [] };
  const removed = [];
  let i = 0;
  for (; i < lines.length; i++) {
    removed.push(lines[i]);
    if (/\*\/\s*$/.test(lines[i])) { i++; break; }
  }
  return { lines: lines.slice(i), removed };
}

// 「剥离尾部 })();」本身就是对第 7 处差异的检测：剥到就把那一行交给白名单条目核对；
// 剥不到就不剥，让它以「未列入白名单的插入块」形式变红，同时 append 站点报缺失。
function stripAppendClose(lines, expected) {
  const out = lines.slice();
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  if (!out.length || out[out.length - 1].trim() !== expected) return { lines: out, found: null };
  out.pop();
  return { lines: out, found: expected };
}

// n1（Task 5e）：解释性注释行不是代码差异 —— 与顶部 /*! */ 移植说明同属「注释剥离」一类，
// 白名单只登记代码行（否则白名单里混进一行 `// 受控偏离…`，逐行账目会被注释文本撑大）。
const CONTROLLED_COMMENT = /^\s*\/\/ 受控偏离 \d/;

function repoBodyFor(seg) {
  const raw = fs.readFileSync(REPO_FILE, 'utf8').split(/\r?\n/);
  const headerless = stripHeaderBlock(raw);
  assert.ok(headerless.removed.length > 0,
    `${seg.oursLabel} 顶部必须有 /*! ... */ 移植说明块（它是本仓行号偏移的基准）`);
  const offset = headerless.removed.length;
  const stripped = stripAppendClose(headerless.lines, seg.appendClose);
  return {
    lines: stripped.lines.map((text, k) => ({ n: offset + k + 1, text }))
      .filter((line) => !CONTROLLED_COMMENT.test(line.text)),
    appendFound: stripped.found,
    headerLines: offset,
  };
}

// 一段应当吃掉本仓体的多少行 = 参照区间行数 + 该段白名单的净增删。
// 有了它，段与段之间按参照顺序自动切片：Task 5/6 追加段落时无需手填行号，
// 而「本仓文件多出没有归属的行」会直接变红（= 有人往文件里加了没登记进段表的代码）。
function expectedOursLength(seg) {
  const refLen = seg.refRanges.reduce((sum, [a, b]) => sum + (b - a + 1), 0);
  const delta = seg.allowed.reduce((sum, e) =>
    (e.kind === 'append' ? sum : sum + e.ours.length - e.ref.length), 0);
  return refLen + delta;
}

/* ------------------------------------------------------------------------- */
/* 段表：Task 4 = 参照库 L1-370。Task 5/6 在数组尾部各追加一段，勿改本段。    */
/* ------------------------------------------------------------------------- */

const ALLOWED_TASK4 = [
  {
    id: '#1 IIFE 不再收 global 形参（本仓按 window 直取全局）',
    refLines: [2],
    ref: [/^\(function \(window\) \{$/],
    ours: [/^\(function \(\) \{$/],
  },
  {
    id: '#2 librarySongs() 改走 getFoliaLocalLibrarySongs()（受控偏离 3）',
    refLines: [41, 42],
    ref: [
      /^return Array\.isArray\(window\.localLibrarySongs\) && window\.localLibrarySongs\.length$/,
      /^\? window\.localLibrarySongs : \(Array\.isArray\(window\.playQueue\) \? window\.playQueue : \[\]\);$/,
    ],
    ours: [
      /^var library = typeof window\.getFoliaLocalLibrarySongs === 'function' \? window\.getFoliaLocalLibrarySongs\(\) : \[\];$/,
      /^return Array\.isArray\(library\) && library\.length$/,
      /^\? library : \(Array\.isArray\(window\.playQueue\) \? window\.playQueue : \[\]\);$/,
    ],
  },
  {
    id: '#3 syncRevisions() 的曲库快照',
    refLines: [106],
    ref: [/^var source = window\.localLibrarySongs \|\| \[\];$/],
    ours: [/^var source = \(typeof window\.getFoliaLocalLibrarySongs === 'function' \? window\.getFoliaLocalLibrarySongs\(\) : \[\]\) \|\| \[\];$/],
  },
  {
    id: '#4 queueTrackChange() 记录 librarySource',
    refLines: [232],
    ref: [/^song: song, queueClone: queueClone, librarySource: window\.localLibrarySongs,$/],
    ours: [/^song: song, queueClone: queueClone, librarySource: \(typeof window\.getFoliaLocalLibrarySongs === 'function' \? window\.getFoliaLocalLibrarySongs\(\) : \[\]\),$/],
  },
  {
    id: '#5 flushTrackChanges() 比对 librarySource',
    refLines: [250],
    ref: [/^if \(!song \|\| pending\.librarySource !== window\.localLibrarySongs$/],
    ours: [/^if \(!song \|\| pending\.librarySource !== \(typeof window\.getFoliaLocalLibrarySongs === 'function' \? window\.getFoliaLocalLibrarySongs\(\) : \[\]\)$/],
  },
  {
    id: '#6 追加的 IIFE 闭合 })();（参照库 L1-370 截在函数体中段，本仓必须自带闭合）',
    kind: 'append',
    oursExact: ['})();'],
  },
];

/* Task 5c（参照库 L586-769；其早先落地的 L803/L807 两行已按物理行序改记在 Task 6b-tail 段）：
 * 三条受控偏离（global→window、mineradio→stellaflix）全部由 normalizeRefLine 消化，
 * 本段内容差异应为 0 处。
 * n2（Task 5e）：追加闭合 `})();` 是文件尾的唯一物理行，全局只登记一次（首段 ALLOWED_TASK4 #6），
 * 段表断言只允许首段有 append 条目 —— 每段各列一条「同一物理行的重复登记」不挡任何东西。
 * 注：原 Task 4 白名单 #6（ensureFrame 的 aria-hidden 两行）已由控制器撤销（参照库从不给 iframe
 * 设常驻 aria-hidden，只切挂载点，见 progress.md「Task 5c 前控制器取证 ②」）。 */
const ALLOWED_TASK5C = [];

/* Task 6a（参照库 L371-585：chrome 自动隐藏、injectBarStyle、attachFrameActivity、tick/audioTick、
 * setInterface、stopTimers）：区间内 0 处 localLibrarySongs 裸读（实测 grep=0），
 * global 读点与 'mineradio' 字面量（setInterface 存 MODE_KEY 的值、bar/topnav 隐藏类名、注入样式
 * id 与选择器、storage 键前缀）全部由归一化五条规则逐字消化 —— 内容站点 0 处。 */
const ALLOWED_TASK6A = [];

/* Task 6b-tail（参照库 L770-881：observeMutation、L803/L807（Task 5c 已落地、行序归位本段）、
 * 冻结产品导出 L804-806、storage 镜像监听、play 捕获监听、data-folia-switch/import 点击接线、
 * nav 折叠、refreshFoliaUiLanguage、全屏联动 IIFE、observeMutation 注册、SonicWorkshop 挂闸、
 * MODE_KEY 恢复、beforeunload）：同样内容站点 0 处。
 * 边界调整登记（Task 5c 先例：参照库真实行界优先于计划口径）：
 *   · 计划口径 L769-806 拆为 L770-802+L803+L804-806（L769 括号归 Task 5c 段，已落地）；
 *   · L882 `})(window);` 不入区间 —— 本仓闭合为追加的 `})();`（stripAppendClose 先行剥离），
 *     即 Task 4 白名单 #1 无参 IIFE 的成对形，账目全局只在首段登记一次（n2）。 */
const ALLOWED_TASK6TAIL = [];

const SEGMENTS = [
  {
    id: 'Task 4',
    oursLabel: 'public/js/modules/12-folia/01-folia-host.js',
    refRanges: [[1, 370]],
    allowed: ALLOWED_TASK4,
    appendClose: '})();',
  },
  {
    id: 'Task 6a-chrome',
    oursLabel: 'public/js/modules/12-folia/01-folia-host.js',
    // 物理上位于 Task 4 段之后、Task 5c 段之前（参照行序即本仓行序），段表顺序必须与本仓体切片顺序一致。
    refRanges: [[371, 585]],
    allowed: ALLOWED_TASK6A,
    appendClose: '})();',
  },
  {
    id: 'Task 5c',
    oursLabel: 'public/js/modules/12-folia/01-folia-host.js',
    // L586-768 是计划口径；onMessage 的闭合括号实测在参照库 L769（缺它文件不可解析），已并入。
    // Task 6 行序归位后，原登记的 L803/L807 与本仓体连续段 770-881 无法拆开切片，改记 Task 6b-tail。
    refRanges: [[586, 769]],
    allowed: ALLOWED_TASK5C,
    appendClose: '})();',
  },
  {
    id: 'Task 6b-tail',
    oursLabel: 'public/js/modules/12-folia/01-folia-host.js',
    // 区间止于 881：L882 `})(window);` 是本文件尾部追加 `})();` 的参照原形（见 ALLOWED_TASK6TAIL 注）。
    refRanges: [[770, 881]],
    allowed: ALLOWED_TASK6TAIL,
    appendClose: '})();',
  },
  // ↓ 后续如再有追加段：refRanges 必须接在 L881 之后（或按参照行序插入对应物理位置），
  //   并登记一个 append 账目条目；「段表铺满」用例会核对 L1-881 无洞，缺区间必须变红。
];

/* ---------------------------------------------------------------- 逐行 diff */

// 标准 LCS 回溯，产出 '=' / '-'（参照侧独有）/ '+'（本仓侧独有）。
function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i].text === b[j].text
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].text === b[j].text) { ops.push({ op: '=', ref: a[i], ours: b[j] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ op: '-', ref: a[i] }); i++; }
    else { ops.push({ op: '+', ours: b[j] }); j++; }
  }
  while (i < n) { ops.push({ op: '-', ref: a[i] }); i++; }
  while (j < m) { ops.push({ op: '+', ours: b[j] }); j++; }
  return ops;
}

// 连续的非 '=' op 合成一个差异块 = diff 意义上的一个 hunk。
function diffBlocks(a, b) {
  const blocks = [];
  let cur = null;
  for (const op of lcsOps(a, b)) {
    if (op.op === '=') { cur = null; continue; }
    if (!cur) { cur = { ref: [], ours: [] }; blocks.push(cur); }
    if (op.op === '-') cur.ref.push(op.ref);
    else cur.ours.push(op.ours);
  }
  return blocks;
}

// 白名单站点按「去掉缩进后的内容」核对：缩进一致性已经由 LCS 的逐行全等在其他 364 行上强制，
// 这里再要求缩进只会让白名单条目变成不可读的一串空格。
function matches(preds, lines) {
  if (preds.length !== lines.length) return false;
  return preds.every((p, k) => {
    const text = lines[k].text.trim();
    return typeof p === 'function' ? !!p(text) : p.test(text);
  });
}

function describeBlock(block) {
  const refDesc = block.ref.length
    ? block.ref.map((l) => `        参照 L${l.n}: ${JSON.stringify(l.text)}`).join('\n')
    : '        参照侧：（纯插入，无对应行）';
  const oursDesc = block.ours.length
    ? block.ours.map((l) => `        本仓  L${l.n}: ${JSON.stringify(l.text)}`).join('\n')
    : '        本仓侧：（整块被删）';
  return `${refDesc}\n${oursDesc}`;
}

/* ------------------------------- 纯核对器（用例 2 直接喂假数据自检，不读参照文件） */

// 返回 { unmatched: 差异块[], missing: 白名单条目[], checkedBlocks, allowedCount }
// n2（Task 5e）：append 账目不在本函数里重复核对（它是文件尾的唯一物理行，全局只登记一次），
// 由 auditAppendAccounting 单独核；这里的 allowed 只含代码行站点。
function auditBlocks(blocks, allowed) {
  const used = new Set();
  const unmatched = [];
  for (const block of blocks) {
    const hit = allowed.findIndex((entry, k) =>
      entry.kind !== 'append' && !used.has(k)
      && matches(entry.ref, block.ref) && matches(entry.ours, block.ours));
    if (hit >= 0) used.add(hit);
    else unmatched.push(block);
  }
  const missing = allowed.filter((entry) => entry.kind !== 'append' && !used.has(allowed.indexOf(entry)));

  return {
    unmatched,
    missing,
    checkedBlocks: blocks.length,
    allowedCount: allowed.length,
    nonAppendAllowedCount: allowed.filter((e) => e.kind !== 'append').length,
  };
}

// n2：追加闭合 `})();` 全局只登记一次，且只允许登记在**首段**（段序 = 本仓物理序，闭合只在文件尾）。
// 返回 null = 账目成立；返回条目 = 缺失（调用方报红）。
function auditAppendAccounting(segments, appendFound) {
  const owners = [];
  segments.forEach((seg, i) => seg.allowed.forEach((e) => { if (e.kind === 'append') owners.push({ i, e }); }));
  assert.equal(owners.length, 1,
    '段表全局必须恰好一条 append 账目 —— 每段各登记一条是同一物理行的重复登记，挡不住任何东西');
  assert.equal(owners[0].i, 0, 'append 账目只允许登记在首段（段表断言只允许首段有 append）');
  const entry = owners[0].e;
  const ok = appendFound !== null && entry.oursExact.length === 1 && appendFound === entry.oursExact[0];
  return ok ? null : entry;
}

function formatFailure(seg, audit, appendFound) {
  const lines = [];
  lines.push(`${seg.id}（参照库 L${seg.refRanges.map(([s, e]) => s + '-' + e).join(' + ')} ↔ ${seg.oursLabel}）移植保真失败：`);
  if (audit.unmatched.length) {
    lines.push(`  ▸ 出现 ${audit.unmatched.length} 处「未列入白名单」的差异 —— 1:1 拷贝已被破坏：`);
    audit.unmatched.forEach((b, k) => lines.push(`      (${k + 1}) ${describeBlock(b)}`));
  }
  if (audit.missing.length) {
    lines.push(`  ▸ 白名单里有 ${audit.missing.length} 个站点在本次 diff 中没出现 —— 移植位置丢失：`);
    audit.missing.forEach((e, k) => lines.push(`      (${k + 1}) ${e.id}${e.refLines && e.refLines.length ? '（参照 L' + e.refLines.join(',') + '）' : ''}${e.kind === 'append' ? '（本次剥到的尾部 = ' + JSON.stringify(appendFound) + '）' : ''}`));
  }
  lines.push(`  ▸ 本次差异块 ${audit.checkedBlocks} 个，应恰好等于本段代码行白名单 ${audit.nonAppendAllowedCount} 条`
    + `（追加闭合 })(); 是文件尾唯一物理行，全局只在首段登记一次，由 auditAppendAccounting 单独核）。`);
  return lines.join('\n');
}

// 按段表顺序把本仓体切片，逐段核对；最后要求本仓体没有「无归属」的余行。
function checkSegments(segments) {
  const ours = repoBodyFor(segments[0]);
  const appendMissing = auditAppendAccounting(segments, ours.appendFound);
  let cursor = 0;
  const audits = [];
  for (const seg of segments) {
    const len = expectedOursLength(seg);
    const slice = ours.lines.slice(cursor, cursor + len);
    cursor += len;
    const audit = auditBlocks(diffBlocks(refBodyFor(seg.refRanges), slice), seg.allowed);
    if (audit.unmatched.length || audit.missing.length) {
      assert.fail(formatFailure(seg, audit, ours.appendFound));
    }
    audits.push({ seg, audit, sliceLines: slice.length, expected: len, firstLine: slice[0] && slice[0].n });
  }
  if (appendMissing) {
    assert.fail(`${segments[0].oursLabel} 的追加闭合账目丢失：${appendMissing.id}`
      + `（本次剥到的尾部 = ${JSON.stringify(ours.appendFound)}；` + '文件尾必须是 })(); 收尾）');
  }
  const leftover = ours.lines.length - cursor;
  assert.equal(leftover, 0,
    `${segments[0].oursLabel} 有 ${leftover} 行（本仓 L${ours.lines[cursor] ? ours.lines[cursor].n : '?'} 起）`
    + `不属于段表里任何一段 —— 往这个文件加代码必须同时在 SEGMENTS 登记它来自参照库哪几行。`);
  return audits;
}

/* ------------------------------------------------------------------- 用例 1 */

test('移植保真：参照库全量 L1-882 按段表切片，每段差异集恰好等于该段白名单', (t) => {
  if (!fs.existsSync(REF_PATH)) {
    t.skip(`参照库文件不在本机（试过的路径：${REF_PATH}）。参照产品不随本仓分发，这是诚实的缺失而非移植坏了；`
      + `要跑这条请设环境变量 ${REF_ENV_VAR}=<Mineradio-2.5.1>/public/folia-host.js。`
      + `用例 2/3（守卫自检 + 字面量守卫）不依赖参照文件，始终真跑。`);
    return;
  }
  const audits = checkSegments(SEGMENTS);
  const t4 = audits.find((a) => a.seg.id === 'Task 4');
  // 控制器独立复现的同一组：5 个 diff 差异块 + 1 处追加闭合 = 6（原 #6 aria-hidden 站点已撤销）。
  assert.equal(t4.audit.checkedBlocks, t4.audit.nonAppendAllowedCount, '差异块数必须等于非追加类白名单条目数');
  assert.equal(t4.audit.allowedCount, 6, 'Task 4 段的白名单必须恰好 6 处（改它要连同 brief 一起裁，不许悄悄加洞）');
  assert.equal(t4.sliceLines, t4.expected, 'Task 4 段的行数账必须对得上（参照 370 行 + 白名单净增 2 行）');
  const t6a = audits.find((a) => a.seg.id === 'Task 6a-chrome');
  // Task 6a（L371-585）：区间内 localLibrarySongs 裸读实测 0 处，其余差异全部由归一化消化。
  assert.equal(t6a.audit.checkedBlocks, t6a.audit.nonAppendAllowedCount, 'Task 6a 段不得有任何白名单外差异');
  assert.equal(t6a.audit.nonAppendAllowedCount, 0, 'Task 6a 段白名单必须恰好 0 处内容站点（+1 段账目 append）');
  assert.equal(t6a.sliceLines, t6a.expected, 'Task 6a 段的行数账必须对得上（参照 215 行，净增 0）');
  const t5c = audits.find((a) => a.seg.id === 'Task 5c');
  // Task 5c（L586-769；803/807 行序归位 Task 6b-tail）：内容差异应为 0 块。
  assert.equal(t5c.audit.checkedBlocks, t5c.audit.nonAppendAllowedCount, 'Task 5c 段不得有任何白名单外差异');
  assert.equal(t5c.audit.nonAppendAllowedCount, 0, 'Task 5c 段白名单必须恰好 0 处内容站点（+1 段账目 append）');
  assert.equal(t5c.sliceLines, t5c.expected, 'Task 5c 段的行数账必须对得上（参照 184 行，净增 0）');
  const t6t = audits.find((a) => a.seg.id === 'Task 6b-tail');
  assert.equal(t6t.audit.checkedBlocks, t6t.audit.nonAppendAllowedCount, 'Task 6 尾段不得有任何白名单外差异');
  assert.equal(t6t.audit.nonAppendAllowedCount, 0, 'Task 6 尾段白名单必须恰好 0 处内容站点（+1 段账目 append）');
  assert.equal(t6t.sliceLines, t6t.expected, 'Task 6 尾段的行数账必须对得上（参照 112 行 L770-881，净增 0；L882 由追加闭合承载）');
  // 参照文件在场时顺带核对 L882 的账目：它必须恰好是 IIFE 闭合原形，尾段止于 881 才不是漏登记。
  const refAll = fs.readFileSync(REF_PATH, 'utf8').split(/\r?\n/);
  while (refAll.length && refAll[refAll.length - 1] === '') refAll.pop();
  assert.equal(refAll.length, 882, '参照库必须恰好 882 行（行数变了段表就要重排）');
  assert.equal(refAll[881], '})(window);', '参照库 L882 必须是 IIFE 闭合 })(window);（对应本仓追加的 })();）');
});

/* --------------------------------------------------------- 用例 1.5（段表铺满） */

test('段表铺满：区间必须无洞无叠地 tile 参照库 L1-881（L882 由追加闭合承载）——不依赖参照文件', () => {
  const pairs = [];
  for (const seg of SEGMENTS) for (const r of seg.refRanges) pairs.push(r);
  pairs.sort((a, b) => a[0] - b[0]);
  let cursor = 1;
  for (const [s, e] of pairs) {
    assert.ok(e >= s, `区间 [${s},${e}] 端点倒置`);
    assert.equal(s, cursor, `段表铺满断裂：下一个区间必须从 L${cursor} 起，实为 L${s} —— `
      + `丢掉一段/漏登记区间只会让覆盖静默缩水，这条断言就是来堵这个的`);
    cursor = e + 1;
  }
  assert.equal(cursor, 882, `段表区间必须恰好铺到 L881（实到 L${cursor - 1}）：参照库共 882 行，`
    + 'L882 `})(window);` 是本仓追加 `})();` 的参照原形，不入区间而由每段 append 账目承载');
  // 本仓文件尾的账目实形（不读参照文件）：最后一行非空物理行必须恰是 }();
  const raw = fs.readFileSync(REPO_FILE, 'utf8').split(/\r?\n/);
  const lastPhysical = raw.filter((l) => l.trim() !== '').pop();
  assert.equal(lastPhysical, '})();', '文件尾必须以追加的 })(); 闭合（对应参照库 L882 })(window);）');
});

/* ------------------------------------------------------------------- 用例 2 */

test('守卫自检：白名单站点丢失 / 多出差异时，核对器必须报红（不依赖参照文件）', () => {
  const ref = [{ n: 1, text: 'A' }, { n: 2, text: 'B' }, { n: 3, text: 'C' }];
  const ours = [{ n: 1, text: 'A' }, { n: 2, text: 'X' }, { n: 3, text: 'C' }];
  const blocks = diffBlocks(ref, ours);
  assert.equal(blocks.length, 1, '前置：合成样本应恰好产出 1 个差异块');

  const hitEntry = { id: '替换 L2', refLines: [2], ref: [/^B$/], ours: [/^X$/] };
  const appendEntry = { id: '闭合', kind: 'append', oursExact: ['})();'] };

  // (a) 完全匹配 → 无红（append 账目由 auditAppendAccounting 单独核，不在白名单里重复登记）。
  const ok = auditBlocks(blocks, [hitEntry]);
  assert.deepEqual([ok.unmatched.length, ok.missing.length], [0, 0], '白名单齐全时不得误报');
  assert.equal(auditAppendAccounting([{ allowed: [hitEntry, appendEntry] }, { allowed: [] }], '})();'), null,
    '首段登记一次、尾部剥到 })(); 时账目成立（n2）');

  // (b) 多写一个不存在的站点（brief 要求的 RED 形状）→ 必须报「站点丢失」。
  const bogus = { id: '不存在的站点', refLines: [99], ref: [/^ZZZ$/], ours: [/^YYY$/] };
  const red1 = auditBlocks(blocks, [hitEntry, bogus]);
  assert.equal(red1.unmatched.length, 0, '多余白名单不应产生未匹配差异块');
  assert.equal(red1.missing.length, 1, '多余白名单站点必须被报成丢失');
  assert.match(formatFailure(SEGMENTS[0], red1, '})();'), /白名单里有 1 个站点在本次 diff 中没出现/);

  // (c) 第 8 处差异（本仓多改了 L3）→ 必须报「未列入白名单」。
  const red2 = auditBlocks(diffBlocks(ref, [{ n: 1, text: 'A' }, { n: 2, text: 'X' }, { n: 3, text: 'C' }, { n: 4, text: 'EXTRA' }]),
    [hitEntry]);
  assert.equal(red2.unmatched.length, 1, '白名单外的新增差异必须变红');
  assert.match(formatFailure(SEGMENTS[0], red2, '})();'), /未列入白名单/);

  // (d) 追加闭合丢失 → 必须报红；且账目不得在非首段重复登记（n2：段表断言只允许首段有 append）。
  assert.equal(auditAppendAccounting([{ allowed: [hitEntry, appendEntry] }, { allowed: [] }], null) !== null, true,
    '文件没有 })(); 收尾时账目必须报丢失');
  assert.throws(() => auditAppendAccounting([{ allowed: [] }, { allowed: [appendEntry] }], '})();'),
    /只允许登记在首段|恰好一条 append/, 'append 账目登记在非首段必须报红');
});

/* ------------------------------------------------------------------- 用例 3 */

test('字面量守卫（无需参照文件）：global 读点归零、曲库只走快照、通道与 iframe src 字面量精确', () => {
  const raw = fs.readFileSync(REPO_FILE, 'utf8').split(/\r?\n/);
  // 头注释里写着「global.→window.」这句话本身，必须排除在字面量扫描之外。
  const body = stripHeaderBlock(raw).lines.join('\n');
  const count = (re) => (body.match(re) || []).length;

  assert.equal(count(/\bglobal\./g), 0, '移植后不得残留 global. 读点');
  assert.equal(count(/\bglobal\[/g), 0, '移植后不得残留 global[ 读点');
  assert.equal(count(/\bglobal\b/g), 0, '移植后不得残留裸 global 引用');

  assert.equal(count(/\blocalLibrarySongs\b/g), 0, '不得裸读参照库那个本仓未声明的曲库全局');
  assert.ok(count(/getFoliaLocalLibrarySongs/g) >= 1, '曲库一律走适配层 getFoliaLocalLibrarySongs()');

  assert.match(body, /var CHANNEL = 'stellaflix-folia', VERSION = 1;/, '通道字面量必须是 stellaflix-folia');
  assert.equal(count(/'mineradio-folia'/g), 0, '旧通道字面量不得出现');

  assert.equal(count(/\/vendor\/folia\/index\.html\?host=stellaflix&surface=local-player-v3/g), 1,
    'iframe src 字面量必须恰好出现一次');
  assert.match(body, /frame\.src = '\/vendor\/folia\/index\.html\?host=stellaflix&surface=local-player-v3';/,
    'iframe src 必须逐字等于该串');
  assert.equal(count(/mineradio/gi), 0, '品牌改名 pass 不得在本文件留下任何 mineradio 痕迹');
});
