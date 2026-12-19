/*
 * Stellaflix 影视模块 — 汇联 BT 队列纯状态机
 * 依赖：无（纯函数，无 DOM、无网络、无定时器）。
 * 产出：SFV.huilianQueue — add 参数构造 / magnet 认领 / 可播阈值 / 任务视图。
 * 约定：qBittorrent 的 progress 为 0~1 制，可播阈值 0.05（5%）。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  // magnet 文本识别：仅接受 magnet:? 前缀，其余文本视为非法
  var MAGNET_RE = /^magnet:\?/i;
  // 可播阈值：进度 ≥5% 且文件已有大小
  var PLAYABLE_PROGRESS = 0.05;

  /*
   * vm 契约测沙箱跨 realm：deepStrictEqual 会比较对象原型，沙箱内字面量原语
   * 与宿主 realm 不等，需把返回对象原型对齐宿主 Object.prototype。
   * 仅在"裸 vm 沙箱"（global 无 alert/document）下才取 getPrototypeOf(global)：
   * 此时 global 是宿主 realm 的对象字面量，其原型即宿主 Object.prototype。
   * 真实浏览器中 window 的 getPrototypeOf 是 Window.prototype，含可枚举 WebIDL
   * 成员与依赖接收者的访问器，会污染 for...in / in 探测，故浏览器态退回 Object.prototype。
   */
  var IS_VM_SANDBOX = !!global && global.alert === undefined && global.document === undefined;
  var HOST_OBJECT_PROTO = IS_VM_SANDBOX ? (Object.getPrototypeOf(global) || Object.prototype) : Object.prototype;

  function hostObj() {
    return Object.create(HOST_OBJECT_PROTO);
  }

  /*
   * 构造 qBittorrent add 接口参数。
   * input：用户输入的磁力串（或任意文本）；fileBase64：上传的 .torrent 文件
   * { base64, name }。返回 {url} | {torrentBase64, fileName} | null（非法）。
   */
  function makeAddParams(input, fileBase64) {
    if (fileBase64 && fileBase64.base64 && fileBase64.name) {
      var t = hostObj();
      t.torrentBase64 = fileBase64.base64;
      t.fileName = fileBase64.name;
      return t;
    }
    if (typeof input === 'string' && MAGNET_RE.test(input)) {
      var m = hostObj();
      m.url = input;
      return m;
    }
    return null;
  }

  // 从 magnet 串提取 xt=urn:btih: 的 info-hash，并归一成 40 位小写 hex。
  // qBittorrent 回传的 magnet_uri 会重新拼装（tracker/dn 顺序变化、base32→hex），
  // 全串严格相等认领不到，必须按 info-hash 匹配。
  var BTIH_RE = /xt=urn:btih:([a-z0-9]+)/i;
  var B32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
  function btihKey(str) {
    if (!str || typeof str !== 'string') return '';
    var m = BTIH_RE.exec(str);
    if (!m) return '';
    var h = m[1].toLowerCase();
    if (/^[0-9a-f]{40}$/.test(h)) return h;          // 已是 40 位 hex
    if (!/^[a-z2-7]{32}$/.test(h)) return h;         // 非标准形态：原样小写，保守比对
    var bits = '';
    for (var i = 0; i < h.length; i++) {
      bits += ('00000' + B32_ALPHABET.indexOf(h[i]).toString(2)).slice(-5);
    }
    var hex = '';
    for (var j = 0; j < 160; j += 8) {
      hex += ('0' + parseInt(bits.substr(j, 8), 2).toString(16)).slice(-2);
    }
    return hex;
  }

  // 按磁力串在 torrent 列表中认领哈希：先全串精确比对，再按 info-hash 归一匹配；未命中返回 null
  function matchHash(torrents, magnetUrl) {
    // magnetUrl 为空时直接判空：否则条目同时缺 url/magnet_uri 时会 undefined===undefined 误命中
    if (!magnetUrl) return null;
    var list = Array.isArray(torrents) ? torrents : [];
    var want = btihKey(magnetUrl);
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t) continue;
      if (t.url === magnetUrl || t.magnet_uri === magnetUrl) {
        // 遵守 hash|string|null 契约：命中条目缺 hash 时返回 null 而非 undefined
        return t.hash || null;
      }
      if (!want) continue;
      var got = btihKey(t.url) || btihKey(t.magnet_uri);
      if (!got && typeof t.hash === 'string') got = btihKey('magnet:?xt=urn:btih:' + t.hash);
      if (got && got === want) return t.hash || null;
    }
    return null;
  }

  // 单文件可播判定：进度达 0~1 制的 5% 且 size 为正
  function isPlayable(file) {
    if (!file) return false;
    return file.progress >= PLAYABLE_PROGRESS && file.size > 0;
  }

  /*
   * B3：流式内核失败后应回落 qBt 的错误码（与 desktop/stream-kernel/route.js 的
   * FALLBACK_ERRORS 逐项对齐）。渲染层据此在提交/起播失败时自动或手动改走完整下载。
   * B3 起纳入 TorrServer 的「不可用/启动失败/瞬时」族；内核输入类错误不参与回落。
   * B3 评审返修：补 TORRSERVER_SIZE_MISMATCH / TORRSERVER_UNREADABLE（与 route.js
   * 同步，保持两表逐项相等）。
   */
  var STREAM_FALLBACK_ERRORS = [
    'STREAM_METADATA_TIMEOUT',
    'STREAM_STALLED',
    'STREAM_NOT_AVAILABLE',
    'STREAM_UNSUPPORTED_V2',
    'STREAM_NOT_FRIENDLY',
    'STREAM_DISABLED',
    'TORRSERVER_TIMEOUT',
    'TORRSERVER_CONNECT_REFUSED',
    'TORRSERVER_REQUEST_FAILED',
    'TORRSERVER_BAD_RESPONSE',
    'TORRSERVER_ADD_NO_HASH',
    'TORRSERVER_NOT_FOUND',
    'TORRSERVER_READY_TIMEOUT',
    'TORRSERVER_SPAWN_FAILED',
    'TORRSERVER_EXITED_BEFORE_READY',
    'TORRSERVER_PORT_FAILED',
    'TORRSERVER_CLIENT_UNAVAILABLE',
    'TORRSERVER_DATA_DIR_FAILED',
    'TORRSERVER_ACCS_DB_FAILED',
    'TORRSERVER_DIST_MANIFEST_INVALID',
    'TORRSERVER_CHECKSUM_MISMATCH',
    'TORRSERVER_SIZE_MISMATCH',
    'TORRSERVER_UNREADABLE',
  ];
  function isStreamFallbackError(code) {
    return STREAM_FALLBACK_ERRORS.indexOf(code) >= 0;
  }

  /*
   * B3/D12：任务行健康度文案（纯函数）。只展示调用方确实携带的字段：
   * seeders 由主进程从内核归一结果转发（rqbit=stats/v1 live_seeders，
   * TorrServer=connected_seeders）；leechers 两侧内核均未提供，显示 --。
   * dlRateMbps 为 MiB/s。
   */
  function formatHealth(row) {
    var f = row || {};
    var seeders = typeof f.seeders === 'number' && Number.isFinite(f.seeders) ? String(f.seeders) : '--';
    var leechers = typeof f.leechers === 'number' && Number.isFinite(f.leechers) ? String(f.leechers) : '--';
    var rate = '--';
    if (typeof f.dlRateMbps === 'number' && Number.isFinite(f.dlRateMbps)) {
      rate = (Math.round(f.dlRateMbps * 100) / 100) + ' MiB/s';
    }
    return '种子 ' + seeders + ' / 下载者 ' + leechers + ' / 下载 ' + rate;
  }

  /*
   * torrent 列表 → 任务视图模型（字段固定顺序，pct 为整数百分比）。
   * 输出：[{hash, name, state, progress, pct, dlspeed, upspeed}]
   */
  function reduceTasks(torrents) {
    var list = Array.isArray(torrents) ? torrents : [];
    var rows = [];
    // 输出数组原型对齐调用方数组所在 realm（浏览器中同为 no-op）
    if (Array.isArray(torrents)) {
      Object.setPrototypeOf(rows, Object.getPrototypeOf(torrents));
    }
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t) continue;
      var progress = typeof t.progress === 'number' ? t.progress : 0;
      var row = hostObj();
      row.hash = t.hash;
      row.name = t.name;
      row.state = t.state;
      row.progress = progress;
      row.pct = Math.round(progress * 100);
      row.dlspeed = t.dlspeed;
      row.upspeed = t.upspeed;
      // B2 流式任务附加字段：仅当调用方（汇联页合成行）显式携带才输出，
      // qBt 既有行不新增键，保持原契约形状不变。
      if (t.source !== undefined) row.source = t.source;
      if (t.taskId !== undefined && t.taskId !== null) row.taskId = String(t.taskId);
      if (typeof t.sizeBytes === 'number') row.sizeBytes = t.sizeBytes;
      if (Array.isArray(t.selected)) row.selected = t.selected.slice();
      // 健康度字段仅显式携带才输出（qBt 行维持原契约形状）
      if (t.seeders !== undefined && t.seeders !== null) row.seeders = t.seeders;
      if (t.leechers !== undefined && t.leechers !== null) row.leechers = t.leechers;
      if (typeof t.dlRateMbps === 'number') row.dlRateMbps = t.dlRateMbps;
      // B3：多文件索引快照原样透传（内核下标 + 名称/体积），供汇联页列出可选集
      if (Array.isArray(t.files)) row.files = t.files.slice();
      rows.push(row);
    }
    return rows;
  }

  SFV.huilianQueue = {
    makeAddParams: makeAddParams,
    matchHash: matchHash,
    isPlayable: isPlayable,
    reduceTasks: reduceTasks,
    formatHealth: formatHealth,
    STREAM_FALLBACK_ERRORS: STREAM_FALLBACK_ERRORS,
    isStreamFallbackError: isStreamFallbackError,
  };
})(typeof window !== 'undefined' ? window : this);
