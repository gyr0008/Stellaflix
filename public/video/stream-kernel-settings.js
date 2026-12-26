/*
 * Stellaflix 影视模块 — 流式内核（TorrServer）灰度与设置弹窗
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B3 新增；六期 B2（TorrServer 引擎切换）扩展。
 *
 * 复用既有设置页风格（tmdb-settings.js 的模态 + localStorage 镜像 + toast）：
 *   - 内核选择 defaultKernel：torrserver（六期默认，推荐）/
 *     qbt（不走流式内核）；
 *   - 内核开关 mode：on（默认，内核优先，失败回落 qBt）/ gray（仅流式友好任务）/
 *     off（完全走旧 qBt）；
 *   - 可执行文件路径（可改）；dataDir 只读展示（由主进程解析，含 __appData__ 占位）；
 *   - 缓存上限（GiB，本仓 LRU 口径）与 TorrServer 缓存（MiB，引擎内滚动窗口）；
 *   - 上传/做种开关（默认关闭，对应 TorrServer DisableUpload=true）；
 *   - 监听地址（默认 127.0.0.1，回环是硬需求）与 API 端口（0=托管层随机选口）；
 *   - 内核状态/缓存统计（诊断数据源，不含凭据）。
 *
 * 持久化口径：写操作经 window.stellaflixVideo.stream.setConfig 交主进程落盘
 * （<userData>/stream-kernel-settings.json，白名单字段），渲染层 localStorage 仅作
 * 断网/桥异常时的即时回显镜像，不是第二数据源（下次打开以主进程 getConfig 为准）。
 * TorrServer 侧设置写为「整体替换」语义，故本面板保存时提交其管理的全部字段
 * （读-合并-写：先由 getConfig 回填，再整份提交），避免只带部分字段导致引擎侧
 * 未携带项被默认值回填。
 * 默认 on + torrserver；桥缺失时按钮禁用并提示。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  var LS_KEY = 'stellaflix-stream-kernel-settings';
  var GIB = 1024 * 1024 * 1024;
  var MIB = 1024 * 1024;
  var DEFAULT_CACHE_BYTES = 10 * GIB;
  var DEFAULT_TS_CACHE_BYTES = 64 * MIB;
  // H3-E：落盘缓存默认值（A 彻底版＝默认开启；与 settings-store.DISK_CACHE_DEFAULTS 对齐）
  var DEFAULT_DISK_CACHE_ENABLED = true;
  var DEFAULT_DISK_CACHE_QUOTA_GIB = 8;      // 明显大于实测最大单任务（Sintel 4K 5.49GB），留 4K＋数部 1080p 余量
  var DEFAULT_MAX_ENTRIES = 20;              // 关闭落盘时的主要闸门
  var DEFAULT_DISK_FREE_MIN_MIB = 512;       // 磁盘余量兜底绝对阈值
  var MODE_OPTIONS = [
    { value: 'off', label: '关闭（完全使用 qBt；需自备 qBittorrent，并在包配置 stellaflixVideo.qbt.enabled=true 后重启）' },
    { value: 'gray', label: '灰度（仅流式友好任务走内核）' },
    { value: 'on', label: '开启（默认流式，失败回落 qBt）' },
  ];
  var KERNEL_OPTIONS = [
    { value: 'torrserver', label: 'TorrServer（推荐，六期新内核）' },
    { value: 'qbt', label: 'qBt（不走流式内核）' },
  ];
  var DEFAULTS = {
    mode: 'on',
    defaultKernel: 'torrserver',
    executable: '',
    maxCacheBytes: DEFAULT_CACHE_BYTES,
    port: 0,
    cacheSizeBytes: DEFAULT_TS_CACHE_BYTES,
    disableUpload: true,
    listenIp: '127.0.0.1',
    diskCacheEnabled: DEFAULT_DISK_CACHE_ENABLED,
    diskCacheQuotaBytes: DEFAULT_DISK_CACHE_QUOTA_GIB * GIB,
    maxEntries: DEFAULT_MAX_ENTRIES,
    diskFreeMinBytes: DEFAULT_DISK_FREE_MIN_MIB * MIB,
  };

  function toast(msg) {
    if (SFV.ui && SFV.ui.toast) { SFV.ui.toast(msg); return; }
    if (SFV.online && SFV.online.toast) { SFV.online.toast(msg); return; }
    if (SFV.tmdbSettings && typeof SFV.tmdbSettings.toast === 'function') { SFV.tmdbSettings.toast(msg); return; }
    var doc = global.document;
    if (!doc || !doc.body) return;
    var t = doc.createElement('div');
    t.className = 'sfv-toast';
    t.textContent = msg;
    doc.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 2600);
  }

  function bridge() {
    var b = global.stellaflixVideo;
    return (b && b.stream && typeof b.stream.getConfig === 'function') ? b : null;
  }

  function readLocal() {
    try { return JSON.parse(global.localStorage.getItem(LS_KEY)) || {}; } catch (e) { return {}; }
  }
  function writeLocal(obj) {
    try { global.localStorage.setItem(LS_KEY, JSON.stringify(obj)); } catch (e) {}
  }
  // 陈旧镜像可能含已退役内核（如 rqbit）或非法值：过滤到白名单，避免下拉短暂空白。
  function validKernel(v) {
    for (var i = 0; i < KERNEL_OPTIONS.length; i++) {
      if (KERNEL_OPTIONS[i].value === v) return v;
    }
    return '';
  }

  function fmtGiB(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0';
    var g = n / GIB;
    return (Math.round(g * 100) / 100).toString();
  }
  function fmtMiB(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0';
    var m = n / MIB;
    return String(Math.round(m));
  }
  function numOr(v, d) {
    var n = Number(v);
    return Number.isFinite(n) ? n : d;
  }

  function el(tag, cls, text) {
    var n = global.document.createElement(tag);
    if (cls) n.setAttribute('class', cls);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function open() {
    var doc = global.document;
    if (!doc || !doc.body) return;
    if (doc.getElementById('sfv-stream-settings-modal')) return; // 防重复

    var local = readLocal();
    var b = bridge();
    // 六期 B4：发现层桥（缺桥时仅禁用该区，不影响内核设置）
    var tb = (global.stellaflixVideo && global.stellaflixVideo.torznab
      && typeof global.stellaflixVideo.torznab.getConfig === 'function') ? global.stellaflixVideo.torznab : null;
    var tzList = [];
    var tzEditingId = null;

    var overlay = el('div', 'sfv-tmdb-settings-overlay');
    // 用 setAttribute 而非 .id：与仓库假 DOM 测试约定一致（id 属性才可被 getElementById 命中）
    overlay.setAttribute('id', 'sfv-stream-settings-modal');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '流式内核设置');

    // H3-E：新增存储控件沿用既有输入框观感，但刻意使用独立类名——既有 DOM 契约测
    // （tests/stream-kernel-b3.test.js 钉桩 .sfv-tmdb-settings-input 的 8 项及索引）
    // 不被本批新增字段破坏，也无需改动其它批次的测试文件。
    if (doc.head && !doc.getElementById('sfv-h3e-input-style')) {
      var diskStyle = el('style');
      diskStyle.setAttribute('id', 'sfv-h3e-input-style');
      diskStyle.textContent = '.sfv-tmdb-settings-input-h3e{width:100%;box-sizing:border-box;'
        + 'padding:10px 12px;margin-bottom:6px;font-size:13px;'
        + 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;'
        + 'background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.22);'
        + 'border-radius:10px;outline:none;}';
      doc.head.appendChild(diskStyle);
    }

    var card = el('div', 'sfv-tmdb-settings-card');
    card.appendChild(el('div', 'sfv-tmdb-settings-title', '流式内核设置'));

    // ---- 内核选择 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '内核选择（默认 TorrServer；选 qBt 需自备 qBittorrent，并在包配置 stellaflixVideo.qbt.enabled=true 后重启）'));
    var kernelSel = el('select', 'sfv-tmdb-settings-input');
    kernelSel.setAttribute('data-role', 'stream-kernel');
    for (var k = 0; k < KERNEL_OPTIONS.length; k++) {
      var kopt = el('option');
      kopt.value = KERNEL_OPTIONS[k].value;
      kopt.textContent = KERNEL_OPTIONS[k].label;
      kernelSel.appendChild(kopt);
    }
    kernelSel.value = validKernel(local.defaultKernel) || DEFAULTS.defaultKernel;
    card.appendChild(kernelSel);

    // ---- 模式开关 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '内核模式（默认开启；失败回落 qBt 需自备 qBittorrent，并在包配置 stellaflixVideo.qbt.enabled=true 后重启）'));
    // 裁决（2026-12-22）：qBt 默认禁用，未开启时内核失败不会连接 qBt。
    // 设置层不提供启用开关（保持裁决最小面）：启用只能改包配置并重启。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      'qBt 完整下载默认禁用：需自备 qBittorrent，并在包配置 stellaflixVideo.qbt.enabled=true 后重启；开启后内核失败才会回落到完整下载。'));
    var modeSel = el('select', 'sfv-tmdb-settings-input');
    for (var i = 0; i < MODE_OPTIONS.length; i++) {
      var opt = el('option');
      opt.value = MODE_OPTIONS[i].value;
      opt.textContent = MODE_OPTIONS[i].label;
      modeSel.appendChild(opt);
    }
    modeSel.value = local.mode || DEFAULTS.mode;
    card.appendChild(modeSel);

    // ---- 可执行文件路径 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '内核可执行文件（留空使用随包默认位置）'));
    var exeInput = el('input', 'sfv-tmdb-settings-input');
    exeInput.type = 'text';
    exeInput.spellcheck = false;
    exeInput.autocomplete = 'off';
    exeInput.value = local.executable || '';
    exeInput.placeholder = '_up_/resources/torrserver/TorrServer-windows-amd64.exe';
    card.appendChild(exeInput);

    // ---- API 端口 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', 'API 端口（0＝自动随机；改动后下次启动内核生效）'));
    var portInput = el('input', 'sfv-tmdb-settings-input');
    portInput.type = 'number';
    portInput.min = '0';
    portInput.max = '65535';
    portInput.step = '1';
    portInput.setAttribute('data-role', 'stream-port');
    portInput.value = String(numOr(local.port, DEFAULTS.port));
    card.appendChild(portInput);

    // ---- dataDir（只读展示）----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '数据目录（只读，由主进程解析）'));
    var dirEl = el('div', 'sfv-tmdb-settings-note', local.dataDir || '（尚未读取）');
    dirEl.setAttribute('data-role', 'stream-datadir'); // 测试/自动化可定位；展示口径不变
    card.appendChild(dirEl);

    // ---- 本仓缓存上限 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '缓存上限（GiB，本仓索引/LRU 口径，立即生效）'));
    var cacheInput = el('input', 'sfv-tmdb-settings-input');
    cacheInput.type = 'number';
    cacheInput.min = '0';
    cacheInput.step = '1';
    cacheInput.value = fmtGiB(Number(local.maxCacheBytes) || DEFAULT_CACHE_BYTES);
    card.appendChild(cacheInput);

    // ---- H3-E：落盘缓存（A 彻底版＝默认开启，可手动关闭）----
    // 开启后内核把分片落到 <应用数据>/cache/stream/<btih>（与索引同目录），
    // 配额按整目录 LRU 淘汰；关闭时退化为「条目数上限 + 目录占用上限」。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '落盘缓存（默认开启：边下边存到应用数据目录，按配额自动清理；可手动关闭，关闭后仅保留索引并受条目上限约束）'));
    var diskChk = el('input', 'sfv-tmdb-settings-input-h3e');
    diskChk.type = 'checkbox';
    diskChk.setAttribute('data-role', 'stream-diskcache');
    diskChk.checked = local.diskCacheEnabled !== false; // 缺省＝开
    card.appendChild(diskChk);

    card.appendChild(el('div', 'sfv-tmdb-settings-note', '落盘配额（GiB，超过按最久未播放淘汰；在播/下载中任务不删）'));
    var diskQuotaInput = el('input', 'sfv-tmdb-settings-input-h3e');
    diskQuotaInput.type = 'number';
    // H3-E 评审返修：白名单要求配额 >0，UI 下限同步改 ≥1（填 0 不再被静默丢弃）。
    diskQuotaInput.min = '1';
    diskQuotaInput.step = '1';
    diskQuotaInput.setAttribute('data-role', 'stream-disk-quota');
    diskQuotaInput.value = String(Math.round((Number(local.diskCacheQuotaBytes) || DEFAULT_DISK_CACHE_QUOTA_GIB * GIB) / GIB));
    card.appendChild(diskQuotaInput);

    card.appendChild(el('div', 'sfv-tmdb-settings-note', '任务条目上限（未开落盘时的主要闸门；两种模式都生效）'));
    var maxEntriesInput = el('input', 'sfv-tmdb-settings-input-h3e');
    maxEntriesInput.type = 'number';
    maxEntriesInput.min = '1';
    maxEntriesInput.step = '1';
    maxEntriesInput.setAttribute('data-role', 'stream-max-entries');
    maxEntriesInput.value = String(Number(local.maxEntries) || DEFAULT_MAX_ENTRIES);
    card.appendChild(maxEntriesInput);

    card.appendChild(el('div', 'sfv-tmdb-settings-note', '磁盘余量兜底（MiB，可用空间低于该值时深度清理可回收任务）'));
    var diskFreeInput = el('input', 'sfv-tmdb-settings-input-h3e');
    diskFreeInput.type = 'number';
    diskFreeInput.min = '0';
    diskFreeInput.step = '1';
    diskFreeInput.setAttribute('data-role', 'stream-disk-free-min');
    diskFreeInput.value = String(Math.round((Number(local.diskFreeMinBytes) || DEFAULT_DISK_FREE_MIN_MIB * MIB) / MIB));
    card.appendChild(diskFreeInput);

    // ---- TorrServer 引擎缓存 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', 'TorrServer 缓存（MiB，引擎内滚动窗口，默认 64）'));
    var tsCacheInput = el('input', 'sfv-tmdb-settings-input');
    tsCacheInput.type = 'number';
    tsCacheInput.min = '1';
    tsCacheInput.step = '1';
    tsCacheInput.setAttribute('data-role', 'stream-ts-cache');
    tsCacheInput.value = fmtMiB(Number(local.cacheSizeBytes) || DEFAULT_TS_CACHE_BYTES);
    card.appendChild(tsCacheInput);

    // ---- 上传/做种开关 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '允许上传/做种（默认关闭，开启后会持续对外上传）'));
    var uploadChk = el('input', 'sfv-tmdb-settings-input');
    uploadChk.type = 'checkbox';
    uploadChk.setAttribute('data-role', 'stream-upload');
    uploadChk.checked = local.disableUpload === false; // 默认 disableUpload=true → 不勾选
    card.appendChild(uploadChk);

    // ---- 监听地址 ----
    // 语义：TorrServer＝HTTP API 绑定（关系 accs.db 暴露面）。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '监听地址（默认 127.0.0.1；TorrServer＝HTTP API 绑定）'));
    var listenInput = el('input', 'sfv-tmdb-settings-input');
    listenInput.type = 'text';
    listenInput.spellcheck = false;
    listenInput.autocomplete = 'off';
    listenInput.setAttribute('data-role', 'stream-listen');
    listenInput.value = local.listenIp || DEFAULTS.listenIp;
    card.appendChild(listenInput);

    // 非回环即时安全提示（不拦截保存，只明示暴露面）
    var listenWarn = el('div', 'sfv-tmdb-settings-note', '');
    listenWarn.setAttribute('data-role', 'stream-listen-warn');
    listenWarn.style.display = 'none';
    card.appendChild(listenWarn);
    function refreshListenWarn() {
      var v = String(listenInput.value || '').trim();
      var loopback = v === '127.0.0.1' || v === 'localhost' || v === '::1';
      if (v && !loopback) {
        listenWarn.textContent = '安全提示：' + v + ' 不是回环地址，内核 HTTP API 将暴露到所在网络'
          + '（含 accs.db）；仅在受信网络使用并自行放行防火墙。';
        listenWarn.style.display = 'block';
      } else {
        listenWarn.textContent = '';
        listenWarn.style.display = 'none';
      }
    }
    listenInput.addEventListener('input', refreshListenWarn);
    refreshListenWarn();

    // ---- 内核状态 ----
    var statusEl = el('div', 'sfv-tmdb-settings-note', '内核状态：读取中…');
    card.appendChild(statusEl);

    // 口径说明：listenIp 只控制 TorrServer HTTP API 的绑定地址（关系 accs.db 暴露面）；
    // BT swarm 入站由引擎自管，未做端口映射时公网 peer 入站受限，属预期。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '监听语义：TorrServer＝HTTP API 绑定（默认 127.0.0.1，关系数据目录下 accs.db 的暴露面）；'
      + '默认仅本机可访问。'));

    // B1 登记的事实口径：TorrServer 的 BasicAuth 账户必须落盘。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '凭据说明：TorrServer 官方 --httpauth 要求把账户写入数据目录下的 accs.db'
      + '（明文 JSON），该文件持久保留、Windows 无 0600 权限保证；'
      + '默认仅绑回环 127.0.0.1 收敛暴露面。'));

    var errEl = el('div', 'sfv-tmdb-settings-err');
    errEl.style.display = 'none';
    card.appendChild(errEl);

    function showErr(msg) { errEl.textContent = msg || ''; errEl.style.display = msg ? 'block' : 'none'; }
    function close() {
      try { doc.removeEventListener('keydown', onKey, true); } catch (_) {}
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    function onKey(e) {
      if (e && (e.key === 'Escape' || e.keyCode === 27)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    }

    function buildPatch() {
      var cacheGiB = Number(cacheInput.value);
      var tsCacheMiB = Number(tsCacheInput.value);
      var port = Number(portInput.value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        showErr('API 端口须为 0～65535 的整数（0＝随机）。');
        return null;
      }
      if (!Number.isFinite(cacheGiB) || cacheGiB < 0) {
        showErr('缓存上限须为 ≥0 的数字。');
        return null;
      }
      if (!Number.isFinite(tsCacheMiB) || tsCacheMiB < 1) {
        showErr('TorrServer 缓存须为 ≥1 的整数（MiB）。');
        return null;
      }
      var diskQuotaGiB = Number(diskQuotaInput.value);
      if (!Number.isFinite(diskQuotaGiB) || diskQuotaGiB < 1) {
        showErr('落盘配额须为 ≥1 的整数（GiB）。');
        return null;
      }
      var maxEntries = Number(maxEntriesInput.value);
      if (!Number.isInteger(maxEntries) || maxEntries < 1) {
        showErr('任务条目上限须为 ≥1 的整数。');
        return null;
      }
      var diskFreeMiB = Number(diskFreeInput.value);
      if (!Number.isFinite(diskFreeMiB) || diskFreeMiB < 0) {
        showErr('磁盘余量兜底须为 ≥0 的数字（MiB）。');
        return null;
      }
      var listen = String(listenInput.value || '').trim();
      if (!listen) {
        showErr('监听地址不得为空（默认 127.0.0.1）。');
        return null;
      }
      return {
        mode: modeSel.value,
        defaultKernel: kernelSel.value,
        executable: String(exeInput.value || '').trim(),
        maxCacheBytes: Math.round(cacheGiB * GIB),
        port: port,
        cacheSizeBytes: Math.round(tsCacheMiB * MIB),
        disableUpload: !uploadChk.checked,
        listenIp: listen,
        // H3-E：落盘通道与闸门（主进程白名单归一，非法值会被丢弃）
        diskCacheEnabled: diskChk.checked === true,
        diskCacheQuotaBytes: Math.round(diskQuotaGiB * GIB),
        maxEntries: maxEntries,
        diskFreeMinBytes: Math.round(diskFreeMiB * MIB),
      };
    }

    var btnRow = el('div', 'sfv-tmdb-settings-btns');

    var saveBtn = el('button', 'sfv-tmdb-settings-btn primary', '保存');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', function () {
      var patch = buildPatch();
      if (!patch) return;
      if (!b) { showErr('流式桥不可用，无法保存。'); return; }
      Promise.resolve(b.stream.setConfig(patch)).then(function (res) {
        if (!res || !res.ok) { showErr('保存失败：' + ((res && res.error) || '未知错误')); return; }
        writeLocal(patch);
        showErr('');
        toast('流式内核设置已保存，立即生效');
        refreshStatus();
      }).catch(function (err) { showErr('保存失败：' + String((err && err.message) || err)); });
    });

    var resetBtn = el('button', 'sfv-tmdb-settings-btn', '恢复默认');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', function () {
      modeSel.value = DEFAULTS.mode;
      kernelSel.value = DEFAULTS.defaultKernel;
      exeInput.value = '';
      portInput.value = String(DEFAULTS.port);
      cacheInput.value = fmtGiB(DEFAULTS.maxCacheBytes);
      tsCacheInput.value = fmtMiB(DEFAULTS.cacheSizeBytes);
      uploadChk.checked = !DEFAULTS.disableUpload;
      listenInput.value = DEFAULTS.listenIp;
      diskChk.checked = DEFAULTS.diskCacheEnabled !== false;
      diskQuotaInput.value = String(DEFAULT_DISK_CACHE_QUOTA_GIB);
      maxEntriesInput.value = String(DEFAULTS.maxEntries);
      diskFreeInput.value = String(DEFAULT_DISK_FREE_MIN_MIB);
      if (!b) { showErr('流式桥不可用，无法保存。'); return; }
      var patch = {
        mode: DEFAULTS.mode,
        defaultKernel: DEFAULTS.defaultKernel,
        executable: '',
        maxCacheBytes: DEFAULTS.maxCacheBytes,
        port: DEFAULTS.port,
        cacheSizeBytes: DEFAULTS.cacheSizeBytes,
        disableUpload: DEFAULTS.disableUpload,
        listenIp: DEFAULTS.listenIp,
        diskCacheEnabled: DEFAULTS.diskCacheEnabled,
        diskCacheQuotaBytes: DEFAULTS.diskCacheQuotaBytes,
        maxEntries: DEFAULTS.maxEntries,
        diskFreeMinBytes: DEFAULTS.diskFreeMinBytes,
      };
      Promise.resolve(b.stream.setConfig(patch)).then(function (res) {
        if (!res || !res.ok) { showErr('恢复默认失败：' + ((res && res.error) || '未知错误')); return; }
        writeLocal(patch);
        showErr('');
        toast('已恢复默认（TorrServer + 开启内核）');
        refreshStatus();
      }).catch(function (err) { showErr('恢复默认失败：' + String((err && err.message) || err)); });
    });

    var closeBtn = el('button', 'sfv-tmdb-settings-btn', '关闭');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', close);

    // H3-E：手动「立即清理」——只清未在播/未锁定任务 + 无索引孤儿，结果进诊断行。
    var cleanBtn = el('button', 'sfv-tmdb-settings-btn', '立即清理');
    cleanBtn.type = 'button';
    cleanBtn.setAttribute('data-role', 'stream-clean-now');
    cleanBtn.addEventListener('click', function () {
      if (!b || !b.stream) { showErr('流式桥不可用，无法清理。'); return; }
      Promise.resolve(b.stream.cleanup()).then(function (res) {
        if (!res || !res.ok) { showErr('清理失败：' + ((res && res.error) || '未知错误')); return; }
        var n = (res.data && Array.isArray(res.data.removed)) ? res.data.removed.length : 0;
        var on = (res.data && res.data.orphans && Array.isArray(res.data.orphans.removed))
          ? res.data.orphans.removed.length : 0;
        toast('已清理任务 ' + n + ' 个、孤儿目录 ' + on + ' 个');
        refreshStatus();
      }).catch(function (err) { showErr('清理失败：' + String((err && err.message) || err)); });
    });

    btnRow.appendChild(saveBtn);
    btnRow.appendChild(resetBtn);
    btnRow.appendChild(cleanBtn);
    btnRow.appendChild(closeBtn);
    card.appendChild(btnRow);

    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '「不做种」：正常播毕（eof）或手动删除时经内核移除任务（保留本地文件），非常驻做种；'
      + '异常中断不摘任务。「保留文件」计入缓存总量，超过缓存上限时按最旧优先被自动清理。'
      + '开启落盘缓存后，配额按整目录 LRU 淘汰（在播/下载中任务不删）；磁盘余量低于兜底阈值时'
      + '深度清理全部可回收对象与无索引孤儿目录。设置仅在本机生效。'));

    // ---- 六期 B4：种子索引器（Torznab / Jackett）----
    // 只做种子元数据检索（标题/体积/做种数/magnet），不提供内容站导航/分类浏览入口；
    // 地址与密钥由用户自行填写并自审合规与可用性，预置条目默认全部关闭。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '种子索引器（Torznab / Jackett）：仅用于检索种子元数据（标题/体积/做种数/磁力），'
      + '不提供任何影视内容导航或分类浏览。'));
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '合规提示：索引器地址与 API 密钥由你自行填写，请自行审阅其合规性与可用性；'
      + '预置条目默认关闭，只有勾选「启用」后才会向对应地址发起请求。'));
    // B4 评审返修登记：主进程按用户 URL 直连（仅 http/https），不做内网/回环拦截
    // （与既有协议适配器取舍一致）——用户自助配置、自担风险。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '网络提示：程序会按你填写的地址直接发起请求（含本机/内网地址，不做拦截），'
      + '请仅填写你信任的索引器；请求失败或超时会以固定错误码提示，不会重试到无限。'));
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '密钥以明文保存在本机应用数据目录（torznab-indexers.json），仅本机生效；'
      + '请勿填入你不愿在本机留存站外凭据。'));
    var tzListEl = el('div', 'sfv-torznab-list');
    tzListEl.setAttribute('data-role', 'torznab-list');
    card.appendChild(tzListEl);

    var tzForm = el('div', 'sfv-torznab-form');
    tzForm.setAttribute('data-role', 'torznab-form');
    tzForm.style.display = 'none';
    var tzName = el('input', 'sfv-torznab-input');
    tzName.type = 'text'; tzName.spellcheck = false; tzName.autocomplete = 'off';
    tzName.setAttribute('data-role', 'torznab-name'); tzName.placeholder = '名称（必填）';
    var tzUrl = el('input', 'sfv-torznab-input');
    tzUrl.type = 'text'; tzUrl.spellcheck = false; tzUrl.autocomplete = 'off';
    tzUrl.setAttribute('data-role', 'torznab-url'); tzUrl.placeholder = 'http(s)://…（留空表示暂不启用）';
    var tzKey = el('input', 'sfv-torznab-input');
    tzKey.type = 'password'; tzKey.spellcheck = false; tzKey.autocomplete = 'off';
    tzKey.setAttribute('data-role', 'torznab-key'); tzKey.placeholder = 'API 密钥（可留空）';
    var tzCats = el('input', 'sfv-torznab-input');
    tzCats.type = 'text'; tzCats.spellcheck = false; tzCats.autocomplete = 'off';
    tzCats.setAttribute('data-role', 'torznab-cats'); tzCats.placeholder = '分类（如 2000,5000，可留空）';
    var tzEnabled = el('input', 'sfv-torznab-input');
    tzEnabled.type = 'checkbox'; tzEnabled.setAttribute('data-role', 'torznab-enabled');
    tzForm.appendChild(tzName);
    tzForm.appendChild(tzUrl);
    tzForm.appendChild(tzKey);
    tzForm.appendChild(tzCats);
    tzForm.appendChild(tzEnabled);
    var tzSaveBtn = el('button', 'sfv-torznab-btn', '保存索引器');
    tzSaveBtn.type = 'button';
    tzSaveBtn.setAttribute('data-role', 'torznab-save');
    var tzCancelBtn = el('button', 'sfv-torznab-btn', '取消');
    tzCancelBtn.type = 'button';
    tzCancelBtn.setAttribute('data-role', 'torznab-cancel');
    tzForm.appendChild(tzSaveBtn);
    tzForm.appendChild(tzCancelBtn);
    card.appendChild(tzForm);

    var tzAddBtn = el('button', 'sfv-torznab-btn', '新增索引器');
    tzAddBtn.type = 'button';
    tzAddBtn.setAttribute('data-role', 'torznab-add');
    card.appendChild(tzAddBtn);
    var tzErrEl = el('div', 'sfv-tmdb-settings-err');
    tzErrEl.setAttribute('data-role', 'torznab-error');
    tzErrEl.style.display = 'none';
    card.appendChild(tzErrEl);
    var tzHint = el('div', 'sfv-tmdb-settings-note', tb ? '' : '发现层桥不可用（仅桌面版可用）。');
    tzHint.setAttribute('data-role', 'torznab-bridge-hint');
    card.appendChild(tzHint);

    function tzShowErr(msg) { tzErrEl.textContent = msg || ''; tzErrEl.style.display = msg ? 'block' : 'none'; }

    function tzRender() {
      tzListEl.innerHTML = '';
      if (!tzList.length) {
        tzListEl.appendChild(el('div', 'sfv-tmdb-settings-note', '暂无索引器（可点「新增索引器」，或使用预置模板）。'));
        return;
      }
      for (var i = 0; i < tzList.length; i++) {
        (function (item) {
          var row = el('div', 'sfv-torznab-row');
          row.setAttribute('data-id', item.id);
          var head = el('div', 'sfv-torznab-head');
          head.appendChild(el('span', 'sfv-torznab-name', item.name + (item.preset ? '（预置）' : '')));
          var toggle = el('input', '');
          toggle.type = 'checkbox';
          toggle.checked = item.enabled === true;
          toggle.setAttribute('data-role', 'torznab-toggle');
          toggle.setAttribute('data-id', item.id);
          toggle.setAttribute('aria-label', '启用 ' + item.name);
          var editBtn = el('button', 'sfv-torznab-btn', '编辑');
          editBtn.type = 'button';
          editBtn.setAttribute('data-role', 'torznab-edit');
          editBtn.setAttribute('data-id', item.id);
          var delBtn = el('button', 'sfv-torznab-btn', '删除');
          delBtn.type = 'button';
          delBtn.setAttribute('data-role', 'torznab-del');
          delBtn.setAttribute('data-id', item.id);
          head.appendChild(toggle);
          head.appendChild(editBtn);
          head.appendChild(delBtn);
          var meta = el('div', 'sfv-torznab-meta',
            (item.url || '（未填写地址）') + (item.categories ? ' · 分类 ' + item.categories : '')
            + (item.apiKey ? ' · 已填密钥' : ''));
          row.appendChild(head);
          row.appendChild(meta);
          tzListEl.appendChild(row);
        }(tzList[i]));
      }
    }

    function tzPersist() {
      if (!tb) { tzShowErr('发现层桥不可用，无法保存。'); return; }
      Promise.resolve(tb.setConfig(tzList)).then(function (res) {
        if (!res || !res.ok) { tzShowErr('保存失败：' + ((res && res.error) || '未知错误')); return; }
        tzList = (res.data && res.data.indexers) || tzList;
        tzShowErr('');
        tzRender();
        toast('种子索引器已保存');
      }).catch(function (err) { tzShowErr('保存失败：' + String((err && err.message) || err)); });
    }

    function tzFind(id) {
      for (var i = 0; i < tzList.length; i++) if (tzList[i].id === id) return tzList[i];
      return null;
    }

    function tzOpenForm(item) {
      tzEditingId = item ? item.id : null;
      tzName.value = item ? item.name : '';
      tzUrl.value = item ? (item.url || '') : '';
      tzKey.value = item ? (item.apiKey || '') : '';
      tzCats.value = item ? (item.categories || '') : '';
      tzEnabled.checked = item ? item.enabled === true : false;
      tzForm.style.display = 'block';
    }

    tzAddBtn.addEventListener('click', function () { tzShowErr(''); tzOpenForm(null); });

    tzSaveBtn.addEventListener('click', function () {
      var name = String(tzName.value || '').trim();
      var url = String(tzUrl.value || '').trim();
      var key = String(tzKey.value || '');
      var cats = String(tzCats.value || '').trim();
      if (!name) { tzShowErr('名称不得为空。'); return; }
      if (url && !/^https?:\/\//i.test(url)) { tzShowErr('地址须为 http(s):// 开头，或留空。'); return; }
      var patch = { name: name, url: url, apiKey: key, categories: cats, enabled: tzEnabled.checked === true };
      if (tzEditingId) {
        var cur = tzFind(tzEditingId);
        if (cur) tzList[tzList.indexOf(cur)] = Object.assign({}, cur, patch, { id: cur.id });
      } else {
        patch.id = 'idx-' + Date.now().toString(36);
        patch.preset = false;
        tzList.push(patch);
      }
      tzForm.style.display = 'none';
      tzPersist();
    });

    tzCancelBtn.addEventListener('click', function () { tzForm.style.display = 'none'; });

    tzListEl.addEventListener('click', function (ev) {
      var t = ev && ev.target;
      var id = t && t.getAttribute ? t.getAttribute('data-id') : null;
      var role = t && t.getAttribute ? t.getAttribute('data-role') : '';
      if (!id) return;
      var item = tzFind(id);
      if (!item) return;
      if (role === 'torznab-edit') { tzShowErr(''); tzOpenForm(item); return; }
      if (role === 'torznab-del') {
        tzList = tzList.filter(function (x) { return x.id !== id; });
        tzForm.style.display = 'none';
        tzPersist();
      }
    });
    tzListEl.addEventListener('change', function (ev) {
      var t = ev && ev.target;
      var id = t && t.getAttribute ? t.getAttribute('data-id') : null;
      if (!id || !t || t.getAttribute('data-role') !== 'torznab-toggle') return;
      var item = tzFind(id);
      if (!item) return;
      item.enabled = t.checked === true;
      tzPersist();
    });

    tzRender();
    if (tb) {
      Promise.resolve(tb.getConfig()).then(function (res) {
        if (!res || !res.ok) return;
        tzList = (res.data && res.data.indexers) || [];
        tzRender();
      }).catch(function () {});
    }

    overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    doc.addEventListener('keydown', onKey, true);
    doc.body.appendChild(overlay);

    function refreshStatus() {
      if (!b) { statusEl.textContent = '内核状态：流式桥不可用'; return; }
      Promise.resolve(b.stream.status()).then(function (res) {
        if (!res || !res.ok) { statusEl.textContent = '内核状态：读取失败'; return; }
        var d = res.data || {};
        var st = (d.available === false ? '不可用' : '可用') + ' · ' + (d.running ? '运行中' : '未运行');
        if (d.lastError) st += ' · ' + d.lastError;
        if (d.store) st += ' · 缓存 ' + fmtGiB(d.store.totalBytes) + '/' + fmtGiB(d.store.maxCacheBytes) + ' GiB';
        // H3-E：落盘通道与占用/余量展示（手动「立即清理」按钮见下方按钮行）
        if (d.diskCache) {
          st += ' · 落盘' + (d.diskCache.enabled ? '开' : '关')
            + '（配额 ' + fmtGiB(d.diskCache.quotaBytes) + ' GiB，条目 '
            + (d.store ? d.store.count : 0) + '/' + d.diskCache.maxEntries + '）';
          if (Number.isFinite(Number(d.diskCache.freeBytes))) {
            st += ' · 磁盘可用 ' + fmtGiB(d.diskCache.freeBytes) + ' GiB（兜底 '
              + fmtMiB(d.diskCache.freeMinBytes) + ' MiB）';
          }
        }
        statusEl.textContent = '内核状态：' + st;
      }).catch(function () { statusEl.textContent = '内核状态：读取失败'; });
    }

    // 用主进程真值覆盖本地镜像（断网/桥异常时保留本地值）
    if (b) {
      Promise.resolve(b.stream.getConfig()).then(function (res) {
        if (!res || !res.ok) return;
        var d = res.data || {};
        if (d.mode) modeSel.value = d.mode;
        if (d.defaultKernel) kernelSel.value = d.defaultKernel;
        if (typeof d.executable === 'string') exeInput.value = d.executable;
        if (d.dataDir) dirEl.textContent = d.dataDir;
        if (Number.isFinite(Number(d.maxCacheBytes))) cacheInput.value = fmtGiB(Number(d.maxCacheBytes));
        if (Number.isFinite(Number(d.port))) portInput.value = String(Number(d.port));
        if (Number.isFinite(Number(d.cacheSizeBytes))) tsCacheInput.value = fmtMiB(Number(d.cacheSizeBytes));
        if (typeof d.disableUpload === 'boolean') uploadChk.checked = !d.disableUpload;
        if (d.listenIp) listenInput.value = d.listenIp;
        // H3-E：落盘通道与闸门真值回填（本地镜像仅作桥异常时回显）
        if (typeof d.diskCacheEnabled === 'boolean') diskChk.checked = d.diskCacheEnabled === true;
        if (Number.isFinite(Number(d.diskCacheQuotaBytes))) {
          diskQuotaInput.value = String(Math.round(Number(d.diskCacheQuotaBytes) / GIB));
        }
        if (Number.isInteger(Number(d.maxEntries))) maxEntriesInput.value = String(Number(d.maxEntries));
        if (Number.isFinite(Number(d.diskFreeMinBytes))) {
          diskFreeInput.value = String(Math.round(Number(d.diskFreeMinBytes) / MIB));
        }
        refreshListenWarn();
        refreshStatus();
      }).catch(function () { refreshStatus(); });
    } else {
      statusEl.textContent = '内核状态：流式桥不可用（桌面版可用）';
    }
  }

  SFV.streamKernelSettings = { open: open, toast: toast };
})(typeof window !== 'undefined' ? window : this);
