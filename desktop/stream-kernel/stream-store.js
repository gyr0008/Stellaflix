'use strict';

/**
 * Stellaflare 影视态 — 流式任务索引与缓存 store (stream-kernel/stream-store.js)
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B2 新增。职责（对齐上游设计 §3.8）：
 *   - btih 索引：同 btih 再次添加命中同一 store 目录，不重复占盘；
 *   - 缓存布局：<cacheDir>/stream/<btih>/（内核输出目录即此目录）；
 *   - LRU 淘汰：按 maxCacheBytes 上限，从「最久未播」开始删数据；
 *   - 会话持久化：索引落 appData（StellaMedia）下的 stream-index.json，非 tmpdir；
 *   - 索引读写原子化（tmp + rename），文件损坏时按磁盘目录重建。
 *
 * 合规边界：本模块只做本地索引/目录记账，不接触网络、不读取媒体内容；
 * magnet 原文只入索引（用户自行添加的任务），日志不得回显完整 magnet token。
 *
 * 依赖：仅 node:fs / node:path（无 Electron），可被主进程与 node:test 直接使用。
 * 说明：「不做种」的 remove 调用在 IPC 桥接层（B2 接入删除通道；B3 已落实播毕
 *   自动 remove + 清在用锁），本模块只提供 remove({deleteFiles}) / setLocked 能力。
 */

const fs = require('fs');
const path = require('path');

const INDEX_VERSION = 1;
const HEX40_RE = /^[0-9a-f]{40}$/;
const DEFAULT_MAX_CACHE_BYTES = 10 * 1024 * 1024 * 1024; // 10GiB，对齐 mediaLibrary.maxCacheSize
// H3-E：条目上限默认 20。落盘关闭时字节计量恒 0（store 目录无数据），
// 条目上限是退化模式的主闸门；开启后作为辅助闸门继续生效。
const DEFAULT_MAX_ENTRIES = 20;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/** 目录体积（字节）：递归累加普通文件大小；缺失/不可读目录返回 0（不抛）。 */
function sizeOfDir(dir) {
  let total = 0;
  let st;
  try { st = fs.statSync(dir); } catch (_) { return 0; }
  if (!st.isDirectory()) return 0;
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return 0; }
  for (const name of names) {
    const p = path.join(dir, name);
    let s;
    try { s = fs.statSync(p); } catch (_) { continue; }
    if (s.isDirectory()) total += sizeOfDir(p);
    else if (s.isFile()) total += Number(s.size) || 0;
  }
  return total;
}

function dirMtimeMs(dir) {
  try { return fs.statSync(dir).mtimeMs || 0; } catch (_) { return 0; }
}

/** 保护集合归一：接受 Set / 数组 / 单值；统一小写 btih（vm 跨 realm 亦可用）。 */
function normalizeProtect(v) {
  const out = new Set();
  if (!v) return out;
  const add = (x) => { const s = String(x === undefined || x === null ? '' : x).toLowerCase(); if (s) out.add(s); };
  if (typeof v[Symbol.iterator] === 'function') { for (const x of v) add(x); }
  else add(v);
  return out;
}

/** 索引条目归一：字段固定、类型收敛；非法条目直接丢弃（不抛）。 */
function normalizeEntry(btih, raw) {
  if (!HEX40_RE.test(btih) || !isObj(raw)) return null;
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const selected = Array.isArray(raw.selected)
    ? raw.selected.filter((n) => Number.isInteger(n) && n >= 0).slice(0, 1000)
    : [];
  // B3：文件索引快照（内核下标 + 名称/体积）。TorrServer 为 1 起，
  // 原样保留各内核语义；缺失时按数组顺序兜底（见 ipc-video.kernelFileSnapshot）。
  const files = Array.isArray(raw.files)
    ? raw.files.slice(0, 1000).map((f) => ({
      index: Number.isInteger(f && f.index) ? f.index : 0,
      name: String((f && f.name) || ''),
      size: typeof (f && f.size) === 'number' && Number.isFinite(f.size) ? f.size : 0,
    }))
    : [];
  return {
    btih,
    magnet: typeof raw.magnet === 'string' ? raw.magnet : '',
    name: typeof raw.name === 'string' ? raw.name : '',
    taskId: raw.taskId === undefined || raw.taskId === null ? null : String(raw.taskId),
    addedAt: num(raw.addedAt, 0),
    lastPlayedAt: num(raw.lastPlayedAt, 0),
    selected,
    files,
    complete: raw.complete === true,
    sizeBytes: num(raw.sizeBytes, 0),
    locked: raw.locked === true,
    storePath: path.join('', btih), // 相对 streamRoot，跨机移植索引时不绑死绝对路径
  };
}

/**
 * 残留条目归一（C1）：forget/deleteFiles=false 保留的文件不再跟索引条目走，
 * 单独记一笔「保留占用」——仍计入缓存总量、可被 LRU 回收，但删除动作本身不立刻删。
 */
function normalizeResidual(btih, raw) {
  if (!HEX40_RE.test(btih) || !isObj(raw)) return null;
  const releasedAt = typeof raw.releasedAt === 'number' && Number.isFinite(raw.releasedAt) && raw.releasedAt >= 0
    ? raw.releasedAt : 0;
  return { btih, releasedAt };
}

/**
 * @param {object} opts
 *   - cacheDir: 缓存基目录，实际每任务目录为 <cacheDir>/stream/<btih>/
 *   - maxCacheBytes: LRU 上限（默认 10GiB，对齐 mediaLibrary.maxCacheSize）
 *   - maxEntries: 条目数上限（默认 20；落盘关闭时的主闸门）
 *   - inPlayChecker: (btih)=>boolean，主进程注入的真实「在播」判定（_h3_E）
 *   - now: 可注入时钟（测试用）
 *   - logger: 可选日志函数（不得回传 magnet/凭据）
 */
function createStreamStore(opts) {
  const o = opts || {};
  const cacheDir = path.resolve(String(o.cacheDir || path.join(process.cwd(), 'cache')));
  const indexPath = path.resolve(String(o.indexPath || path.join(path.dirname(cacheDir), 'stream-index.json')));
  const maxCacheBytes = Number.isFinite(Number(o.maxCacheBytes)) && Number(o.maxCacheBytes) >= 0
    ? Number(o.maxCacheBytes) : DEFAULT_MAX_CACHE_BYTES;
  // H3-E：条目上限只收 ≥1 的整数，非法回默认（与 setMaxEntries 同口径）。
  const maxEntries = Number.isInteger(o.maxEntries) && o.maxEntries >= 1
    ? o.maxEntries : DEFAULT_MAX_ENTRIES;
  // H3-E：真实「在播」判定由主进程注入（url 成功时写入 _inPlayBtihs），
  // 与 locked 一起构成淘汰硬闸；未注入时退化为仅 locked。
  let inPlayChecker = typeof o.inPlayChecker === 'function' ? o.inPlayChecker : null;
  const isInPlay = (btih) => {
    if (typeof inPlayChecker !== 'function') return false;
    try { return !!inPlayChecker(btih); } catch (_) { return false; }
  };
  const logger = typeof o.logger === 'function' ? o.logger : () => {};
  const clock = typeof o.now === 'function' ? o.now : () => Date.now();
  // 测试可注入部分 fs 方法（如让 rmSync 抛错验证「删失败自愈」），默认全量真实 fs
  const fsx = Object.assign({}, fs, o.fsImpl || {});

  let entries = Object.create(null);
  // C1：forget(deleteFiles=false) 保留文件的「残留占用」账本（btih → releasedAt）。
  // 单独于 entries 记账：计入总量、淘汰时优先回收，但不随删除动作立刻删用户保留的文件。
  let residuals = Object.create(null);
  let loaded = false;

  const streamRoot = () => path.join(cacheDir, 'stream');
  const storePathOf = (btih) => path.join(streamRoot(), btih);

  /** 持久化快照（不含内部字段；magnet 原样保留——本地索引，用于去重认领）。 */
  function snapshot() {
    const out = Object.create(null);
    for (const k of Object.keys(entries)) {
      const e = entries[k];
      out[k] = {
        btih: e.btih,
        magnet: e.magnet,
        name: e.name,
        taskId: e.taskId,
        addedAt: e.addedAt,
        lastPlayedAt: e.lastPlayedAt,
        selected: e.selected.slice(),
        files: Array.isArray(e.files) ? e.files.map((f) => ({
          index: f.index, name: f.name, size: f.size,
        })) : [],
        complete: e.complete,
        sizeBytes: e.sizeBytes,
        locked: e.locked === true,
      };
    }
    return out;
  }

  /** 残留账本快照（只保留 btih + releasedAt，体积按目录实量）。 */
  function residualSnapshot() {
    const out = Object.create(null);
    for (const k of Object.keys(residuals)) {
      const r = residuals[k];
      out[k] = { btih: r.btih, releasedAt: r.releasedAt };
    }
    return out;
  }

  /**
   * 原子写：tmp + rename（同卷，Windows 用 MoveFileEx 替换语义）。
   * 失败抛出带 code='STREAM_STORE_IO' 的 Error，绝不留下半截索引。
   */
  function persist() {
    let dirOk = true;
    try { fsx.mkdirSync(path.dirname(indexPath), { recursive: true }); }
    catch (_) { dirOk = false; }
    const tmp = indexPath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    try {
      if (dirOk) {
        fsx.writeFileSync(tmp, JSON.stringify({
          version: INDEX_VERSION,
          updatedAt: clock(),
          entries: snapshot(),
          // C1：残留账本随索引一起持久化，重启后保留文件仍纳入缓存口径
          residuals: residualSnapshot(),
        }), 'utf8');
        fsx.renameSync(tmp, indexPath);
      } else {
        throw new Error('index dir unavailable');
      }
    } catch (err) {
      try { if (fsx.existsSync(tmp)) fsx.unlinkSync(tmp); } catch (_) {}
      const e = new Error('STREAM_STORE_IO');
      e.code = 'STREAM_STORE_IO';
      e.cause = err;
      throw e;
    }
  }

  /** @returns {{entries:object, residuals:object}}；损坏返回 null。 */
  function parseIndex(text) {
    const data = JSON.parse(text);
    if (!isObj(data) || data.version !== INDEX_VERSION || !isObj(data.entries)) return null;
    const out = Object.create(null);
    for (const k of Object.keys(data.entries)) {
      const e = normalizeEntry(k, data.entries[k]);
      if (e) out[k] = e;
    }
    // C1：旧索引无 residuals 键时按空账本处理（向后兼容）
    const res = Object.create(null);
    if (isObj(data.residuals)) {
      for (const k of Object.keys(data.residuals)) {
        const r = normalizeResidual(k, data.residuals[k]);
        if (r) res[k] = r;
      }
    }
    // C1 返修：同一 btih 不得同时挂两本账——索引与残留重复时丢弃 residual，
    // 防双计总量与无谓 evict（旧索引/异常写入的兜底）。
    for (const k of Object.keys(res)) {
      if (out[k]) delete res[k];
    }
    return { entries: out, residuals: res };
  }

  /**
   * 按磁盘目录重建：扫 <cacheDir>/stream/*，仅收 40 位 hex 目录名。
   * 用于索引缺失/损坏时恢复（name/magnet 未知留空，taskId 未知置 null，
   * 由内核 list 重新对账；B2 最小闭环里够用，B3 可再增强扫描 torrent 元数据）。
   */
  function rebuildFromDisk() {
    const out = Object.create(null);
    let names = [];
    try { names = fsx.readdirSync(streamRoot()); } catch (_) { names = []; }
    for (const name of names) {
      if (!HEX40_RE.test(name)) continue;
      const dir = path.join(streamRoot(), name);
      let st;
      try { st = fsx.statSync(dir); } catch (_) { continue; }
      if (!st.isDirectory()) continue;
      const e = normalizeEntry(name, {
        magnet: '', name: '', taskId: null,
        addedAt: Math.round(st.mtimeMs || 0), lastPlayedAt: 0,
        selected: [], complete: false, sizeBytes: sizeOfDir(dir),
      });
      if (e) out[name] = e;
    }
    logger('index rebuilt from disk, count=' + Object.keys(out).length);
    return out;
  }

  function load() {
    if (loaded) return entries;
    let raw = null;
    try { raw = fsx.readFileSync(indexPath, 'utf8'); } catch (_) { raw = null; }
    let parsed = null;
    if (raw) { try { parsed = parseIndex(raw); } catch (_) { parsed = null; } }
    if (parsed) {
      entries = parsed.entries;
      residuals = parsed.residuals;
    } else {
      // 索引缺失/损坏：按盘重建只认领为普通条目，残留账本无从恢复，置空避免重复计数
      entries = rebuildFromDisk();
      residuals = Object.create(null);
      try { persist(); } catch (e) { logger('index persist failed: ' + e.message); }
    }
    loaded = true;
    return entries;
  }

  function assertBtih(btih) {
    if (typeof btih !== 'string' || !HEX40_RE.test(btih)) {
      const e = new Error('STREAM_STORE_INVALID_BTIH');
      e.code = 'STREAM_STORE_INVALID_BTIH';
      throw e;
    }
  }

  const api = {
    cacheDir,
    indexPath,
    maxCacheBytes,
    maxEntries,

    streamRoot,
    storePath: storePathOf,
    load,

    /** H3-E：主进程注入/替换「在播」判定（淘汰与深清的硬闸）。 */
    setInPlayChecker(fn) { inPlayChecker = typeof fn === 'function' ? fn : null; },

    get(btih) {
      assertBtih(btih);
      load();
      return entries[btih] || null;
    },

    list() {
      load();
      return Object.keys(entries)
        .map((k) => entries[k])
        .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    },

    /** 写入/合并条目并持久化；随后按 LRU 上限淘汰。 */
    put(entry) {
      if (!isObj(entry)) { const e = new Error('STREAM_STORE_INVALID_ENTRY'); e.code = 'STREAM_STORE_INVALID_ENTRY'; throw e; }
      assertBtih(entry.btih);
      load();
      const prev = entries[entry.btih] || null;
      const merged = normalizeEntry(entry.btih, Object.assign({}, prev || {}, entry));
      if (!merged) { const e = new Error('STREAM_STORE_INVALID_ENTRY'); e.code = 'STREAM_STORE_INVALID_ENTRY'; throw e; }
      merged.storePath = entry.btih;
      // addedAt 首次写入时落时间戳；lastPlayedAt 默认沿用旧值
      if (!merged.addedAt) merged.addedAt = clock();
      entries[entry.btih] = merged;
      // C1：同 btih 重新入索引后，旧残留记录作废，避免「残留 + 条目」重复计数
      delete residuals[entry.btih];
      persist();
      // H3-E：put() 自带的即时 evict 必须保护「本次刚写入」的条目。add 路径在 put 之后
      // 才上 locked，若配额已被占满或单任务超配额，新条目会在「未上锁、未被使用」的
      // 瞬间被自己触发的淘汰删除（H2 §3 登记的边界）。保护仅限该次 put 引发的 evict。
      api.evict([entry.btih]);
      return merged;
    },

    touch(btih) {
      assertBtih(btih);
      load();
      const e = entries[btih];
      if (!e) return false;
      e.lastPlayedAt = clock();
      persist();
      return true;
    },

    /**
     * 在用锁：任务创建 / 取流地址 / 起播期间置 true，LRU 跳过；删除或播放结束后清除。
     * B2 由 IPC 桥接在 add/url 置锁、delete 清锁（remove 本身即删条目）；
     * B3 已落实播毕经 remove(btih,false) 停做种并清索引/在用锁。
     */
    setLocked(btih, flag) {
      assertBtih(btih);
      load();
      const e = entries[btih];
      if (!e) return false;
      e.locked = flag === true;
      persist();
      return true;
    },

    /** 删任务目录；失败返回 false（调用方须保留索引条目与计数，允许重试）。 */
    _rmTaskDir(btih) {
      try { fsx.rmSync(storePathOf(btih), { recursive: true, force: true }); return true; }
      catch (e) { logger('task dir rm failed btih=' + btih + ' ' + e.message); return false; }
    },

    /**
     * 删除条目。deleteFiles=true 时连 <cacheDir>/stream/<btih>/ 一起删；
     * **删目录失败时保留索引条目并持久化原状**（可重试自愈，不静默丢计数）；
     * 返回该条目此前是否存在：true=确有条目被移除；false=本就不存在。
     * 调用方若需要「幂等成功」语义应忽略返回值（IPC delete 即如此），不要据 false 判失败。
     */
    remove(btih, options) {
      assertBtih(btih);
      const delFiles = !!(options && options.deleteFiles === true);
      load();
      const existed = !!entries[btih];
      if (delFiles && !api._rmTaskDir(btih)) return existed; // 保留条目，下轮 evict/delete 可重试
      delete entries[btih];
      if (delFiles) {
        delete residuals[btih]; // 连文件一起删，残留账也作废
      } else if (existed) {
        // C1：forget(deleteFiles=false) 保留的文件转入「残留占用」记账：
        // 仍计入缓存总量、可由 evict 优先回收；但删除动作本身不立刻删用户想留的文件。
        // 重复 forget（已无条目）保持既有残留记录，不刷新 releasedAt。
        residuals[btih] = { btih, releasedAt: clock() };
      }
      persist();
      return existed;
    },

    /** 磁盘上的任务目录集合（含未被索引收录者），供重建/对账。 */
    diskBtihs() {
      let names = [];
      try { names = fsx.readdirSync(streamRoot()); } catch (_) { names = []; }
      return names.filter((n) => HEX40_RE.test(n));
    },

    /**
     * 按 (lastPlayedAt || addedAt) 升序的普通条目候选（locked / 在播 / 受保护一律跳过）。
     * H3-E：在播判定由主进程注入（`_inPlayBtihs`），与 locked 同为硬闸。
     */
    _lruVictims(protectSet) {
      return api.list()
        .filter((e) => !e.locked
          && !protectSet.has(e.btih.toLowerCase())
          && !isInPlay(e.btih))
        .sort((a, b) => ((a.lastPlayedAt || a.addedAt || 0) - (b.lastPlayedAt || b.addedAt || 0))
          || a.btih.localeCompare(b.btih));
    },

    /**
     * LRU 淘汰 + 条目数上限（H3-E）：按 (lastPlayedAt || addedAt) 升序删到总量 ≤ maxCacheBytes，
     * 并把普通条目数压到 maxEntries 以内。
     * C1：先回收「残留占用」（forget 保留文件，按 releasedAt 最旧优先），再淘汰普通条目；
     * locked / 在播条目跳过；淘汰即删数据目录，**删目录失败保留条目与计数**。
     * @param {Set|string[]} [protect] 本次淘汰需额外跳过的 btih（put() 用于保护新写入条目）
     * @returns {string[]} 被淘汰的 btih 列表
     */
    evict(protect) {
      load();
      const protectedSet = normalizeProtect(protect);
      const evicted = [];
      let current = api.stats().totalBytes;

      if (current > api.maxCacheBytes) {
        // C1：残留优先——无索引孤儿曾长期绕过 maxCacheBytes；仅在因新内容触发淘汰时回收，
        // forget 当场不删，避免「刚保留就被删」。
        const residualKeys = Object.keys(residuals)
          .filter((k) => !protectedSet.has(k.toLowerCase()) && !isInPlay(k))
          .sort((a, b) => ((residuals[a].releasedAt || 0) - (residuals[b].releasedAt || 0))
            || a.localeCompare(b));
        for (const btih of residualKeys) {
          if (current <= api.maxCacheBytes) break;
          const size = sizeOfDir(storePathOf(btih));
          if (!api._rmTaskDir(btih)) continue; // 删不掉就保留，不能虚减计数
          delete residuals[btih];
          evicted.push(btih);
          current -= size;
        }

        for (const e of api._lruVictims(protectedSet)) {
          if (current <= api.maxCacheBytes) break;
          const size = sizeOfDir(storePathOf(e.btih));
          if (!api._rmTaskDir(e.btih)) continue; // 删不掉就保留，不能虚减计数
          delete entries[e.btih];
          evicted.push(e.btih);
          current -= size;
        }
      }

      // H3-E：条目上限独立于字节配额生效（落盘关闭时字节恒 0，这是主闸门）。
      while (Object.keys(entries).length > api.maxEntries) {
        const victim = api._lruVictims(protectedSet)[0];
        if (!victim) break; // 其余全被 locked/在播 保护——上限不可硬保证，如实保留
        if (!api._rmTaskDir(victim.btih)) break; // 删不掉就保留，不虚减
        delete entries[victim.btih];
        evicted.push(victim.btih);
      }
      if (evicted.length) persist();
      return evicted;
    },

    stats() {
      load();
      let totalBytes = 0;
      for (const k of Object.keys(entries)) totalBytes += sizeOfDir(storePathOf(k));
      // C1：残留目录同样计入总量；磁盘上已被外部清理的残留直接销账，不再虚占
      let residualCount = 0;
      let pruned = false;
      for (const k of Object.keys(residuals)) {
        if (!fsx.existsSync(storePathOf(k))) { delete residuals[k]; pruned = true; continue; }
        residualCount += 1;
        totalBytes += sizeOfDir(storePathOf(k));
      }
      // D1：内存销账后立即落盘，避免索引陈旧（否则下次启动又从磁盘读回幽灵残留）
      if (pruned) {
        try { persist(); } catch (e) { logger('residual prune persist failed: ' + e.message); }
      }
      return {
        count: Object.keys(entries).length,
        residualCount,
        totalBytes,
        maxCacheBytes: api.maxCacheBytes,
        // H3-E：条目上限与其实量（设置面板展示 + 测试断言）
        maxEntries: api.maxEntries,
      };
    },

    /**
     * B3：运行期调整缓存上限（设置页）。立即按新上限执行一次 LRU 淘汰；
     * 非有限正数时忽略（保持原值），返回生效后的上限。
     */
    setMaxCacheBytes(bytes) {
      // 类型前置校验：拒绝布尔/字符串等可被 Number() 强转的值（B3 review）
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return api.maxCacheBytes;
      api.maxCacheBytes = Math.round(bytes);
      try { api.evict(); } catch (_) { /* 淘汰失败不影响上限生效 */ }
      return api.maxCacheBytes;
    },

    /** H3-E：仅调整条目上限（≥1 整数才生效），并立即执行一次淘汰。 */
    setMaxEntries(n) {
      if (!Number.isInteger(n) || n < 1) return api.maxEntries;
      api.maxEntries = n;
      try { api.evict(); } catch (_) { /* 淘汰失败不影响上限生效 */ }
      return api.maxEntries;
    },

    /**
     * H3-E：一次设置上限（字节 + 条目），立即生效并执行淘汰。
     * 非法字段忽略、保持原值；返回生效后的 {maxCacheBytes, maxEntries}。
     */
    setLimits(limits) {
      const o = limits && typeof limits === 'object' ? limits : {};
      if (typeof o.maxCacheBytes === 'number' && Number.isFinite(o.maxCacheBytes) && o.maxCacheBytes >= 0) {
        api.maxCacheBytes = Math.round(o.maxCacheBytes);
      }
      if (Number.isInteger(o.maxEntries) && o.maxEntries >= 1) api.maxEntries = o.maxEntries;
      try { api.evict(); } catch (_) { /* 淘汰失败不影响上限生效 */ }
      return { maxCacheBytes: api.maxCacheBytes, maxEntries: api.maxEntries };
    },

    /**
     * H3-E：孤儿目录清理——扫 streamRoot（可含额外引擎 savePath 根），删除「无索引条目、
     * 无残留账、非在播」的 40hex 目录。用于崩溃后 stale 分支留下的无索引目录，以及
     * 用户手动清理过索引的场景。删目录失败计入 failed，不抛错。
     * @returns {{scanned:number, removed:string[], failed:string[]}}
     */
    cleanupOrphans(options) {
      load();
      const o = options || {};
      let roots = [];
      if (Array.isArray(o.roots) && o.roots.length) roots = o.roots;
      else roots = [streamRoot()];
      const removed = [];
      const failed = [];
      const seen = new Set();
      for (let r = 0; r < roots.length; r++) {
        const root = String(roots[r] || '');
        if (!root) continue;
        let names = [];
        try { names = fsx.readdirSync(root); } catch (_) { continue; }
        for (const name of names) {
          if (!HEX40_RE.test(name)) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          if (entries[key] || residuals[key]) continue;
          if (isInPlay(key)) continue;
          try {
            fsx.rmSync(path.join(root, name), { recursive: true, force: true });
            removed.push(key);
          } catch (e) {
            logger('orphan rm failed btih=' + key + ' ' + e.message);
            failed.push(key);
          }
        }
      }
      if (removed.length) logger('orphan dirs cleaned count=' + removed.length);
      return { scanned: seen.size, removed, failed };
    },

    /**
     * H3-E：磁盘余量兜底「深度清理」——删除全部可回收对象（普通条目 → 残留），
     * locked / 在播 / 受保护条目保留；随后调用方再补孤儿清理。
     * @param {{protect?:Set|string[]}} [options]
     * @returns {string[]} 实际删除的 btih 列表
     */
    deepCleanup(options) {
      load();
      const o = options || {};
      const protectedSet = normalizeProtect(o.protect);
      const removed = [];
      // 先普通条目（按 LRU 最旧优先），再残留账（用户 forget 保留的文件，极端水位下回收）
      const victims = api.list()
        .filter((e) => !e.locked
          && !protectedSet.has(e.btih.toLowerCase())
          && !isInPlay(e.btih))
        .sort((a, b) => ((a.lastPlayedAt || a.addedAt || 0) - (b.lastPlayedAt || b.addedAt || 0))
          || a.btih.localeCompare(b.btih));
      for (const e of victims) {
        if (!api._rmTaskDir(e.btih)) continue;
        delete entries[e.btih];
        removed.push(e.btih);
      }
      for (const k of Object.keys(residuals)) {
        if (protectedSet.has(k.toLowerCase()) || isInPlay(k)) continue;
        if (!api._rmTaskDir(k)) continue;
        delete residuals[k];
        removed.push(k);
      }
      if (removed.length) {
        try { persist(); } catch (e) { logger('deepCleanup persist failed: ' + e.message); }
      }
      return removed;
    },

    /**
     * H3-E：探测目录所在文件系统剩余可用字节（statfs/statvfs，能力守卫）。
     * 不支持或不可读时返回 null（调用方据此跳过磁盘水位兜底，保守不误删）。
     */
    statFreeBytes(dir) {
      try {
        const target = String(dir || cacheDir);
        if (typeof fsx.statfsSync === 'function') {
          const st = fsx.statfsSync(target, { bigint: false });
          if (st && typeof st.bsize === 'number') {
            const avail = typeof st.bavail === 'number' ? st.bavail : st.bfree;
            if (typeof avail === 'number') return Math.max(0, avail * st.bsize);
          }
        }
        if (typeof fsx.statvfsSync === 'function') {
          const st = fsx.statvfsSync(target);
          if (st && typeof st.bsize === 'number') {
            const avail = typeof st.bavail === 'number' ? st.bavail : st.bfree;
            if (typeof avail === 'number') return Math.max(0, avail * st.bsize);
          }
        }
      } catch (_) { /* 无权限/平台不支持：按未知处理 */ }
      return null;
    },

    /** 测试/运维缝：丢弃内存态重新读盘。 */
    reload() { loaded = false; entries = Object.create(null); return api.load(); },
  };

  return api;
}

module.exports = {
  createStreamStore,
  sizeOfDir,
  normalizeEntry,
  INDEX_VERSION,
  DEFAULT_MAX_CACHE_BYTES,
  DEFAULT_MAX_ENTRIES,
};
