/*
 * Stellaflix 影视模块 — 流式内核（rqbit）灰度与设置弹窗
 * ----------------------------------------------------------------------------
 * 「视频功能深度改革」方向 B · Batch B3 新增。
 *
 * 复用既有设置页风格（tmdb-settings.js 的模态 + localStorage 镜像 + toast）：
 *   - 内核开关 mode：off（默认，完全走旧 qBt）/ gray（仅流式友好任务）/ on（默认流式，失败回落）；
 *   - rqbit 可执行文件路径（可改）；dataDir 只读展示（由主进程解析，含 __appData__ 占位）；
 *   - 缓存上限（GiB，写入 streamKernel.maxCacheBytes，立即并入 LRU 判定）；
 *   - 内核状态/缓存统计（诊断数据源，不含凭据）。
 *
 * 持久化口径：写操作经 window.stellaflixVideo.stream.setConfig 交主进程落盘
 * （<userData>/stream-kernel-settings.json，白名单字段），渲染层 localStorage 仅作
 * 断网/桥异常时的即时回显镜像，不是第二数据源（下次打开以主进程 getConfig 为准）。
 * 默认 off；桥缺失时按钮禁用并提示。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  var LS_KEY = 'stellaflix-stream-kernel-settings';
  var GIB = 1024 * 1024 * 1024;
  var DEFAULT_CACHE_BYTES = 10 * GIB;
  var MODE_OPTIONS = [
    { value: 'off', label: '关闭（完全使用 qBt）' },
    { value: 'gray', label: '灰度（仅流式友好任务走内核）' },
    { value: 'on', label: '开启（默认流式，失败回落 qBt）' },
  ];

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

  function fmtGiB(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0';
    var g = n / GIB;
    return (Math.round(g * 100) / 100).toString();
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

    var overlay = el('div', 'sfv-tmdb-settings-overlay');
    // 用 setAttribute 而非 .id：与仓库假 DOM 测试约定一致（id 属性才可被 getElementById 命中）
    overlay.setAttribute('id', 'sfv-stream-settings-modal');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '流式内核设置');

    var card = el('div', 'sfv-tmdb-settings-card');
    card.appendChild(el('div', 'sfv-tmdb-settings-title', '流式内核设置（rqbit）'));

    // ---- 模式开关 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '内核模式（默认关闭，行为与旧版一致）'));
    var modeSel = el('select', 'sfv-tmdb-settings-input');
    for (var i = 0; i < MODE_OPTIONS.length; i++) {
      var opt = el('option');
      opt.value = MODE_OPTIONS[i].value;
      opt.textContent = MODE_OPTIONS[i].label;
      modeSel.appendChild(opt);
    }
    modeSel.value = local.mode || 'off';
    card.appendChild(modeSel);

    // ---- 可执行文件路径 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', 'rqbit 可执行文件（留空使用随包默认位置）'));
    var exeInput = el('input', 'sfv-tmdb-settings-input');
    exeInput.type = 'text';
    exeInput.spellcheck = false;
    exeInput.autocomplete = 'off';
    exeInput.value = local.executable || '';
    exeInput.placeholder = '_up_/resources/rqbit/rqbit.exe';
    card.appendChild(exeInput);

    // ---- dataDir（只读展示）----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '数据目录（只读，由主进程解析）'));
    var dirEl = el('div', 'sfv-tmdb-settings-note', local.dataDir || '（尚未读取）');
    dirEl.setAttribute('data-role', 'stream-datadir'); // 测试/自动化可定位；展示口径不变
    card.appendChild(dirEl);

    // ---- 缓存上限 ----
    card.appendChild(el('div', 'sfv-tmdb-settings-note', '缓存上限（GiB，立即生效）'));
    var cacheInput = el('input', 'sfv-tmdb-settings-input');
    cacheInput.type = 'number';
    cacheInput.min = '0';
    cacheInput.step = '1';
    cacheInput.value = fmtGiB(Number(local.maxCacheBytes) || DEFAULT_CACHE_BYTES);
    card.appendChild(cacheInput);

    // ---- 内核状态 ----
    var statusEl = el('div', 'sfv-tmdb-settings-note', '内核状态：读取中…');
    card.appendChild(statusEl);

    // R2-2 真机登记②的口径说明：默认只出不进，避免用户误以为「已开启内核就一定快」。
    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '入站说明：BT 监听默认只绑本机（127.0.0.1），仅主动连出、不接受外网入站；'
      + '改善入站的首选是路由器端口映射（UPnP 已禁用）。也可在受信网络把配置 '
      + 'streamKernel.listenIp 改为 0.0.0.0／局域网 IP 并放行防火墙——只做这一步而不做 '
      + '端口映射/NAT，公网 peer 仍连不进来，且监听口会暴露到所在网络，风险自负。'));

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

    var btnRow = el('div', 'sfv-tmdb-settings-btns');

    var saveBtn = el('button', 'sfv-tmdb-settings-btn primary', '保存');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', function () {
      var cacheGiB = Number(cacheInput.value);
      if (!Number.isFinite(cacheGiB) || cacheGiB < 0) {
        showErr('缓存上限须为 ≥0 的数字。');
        return;
      }
      var patch = {
        mode: modeSel.value,
        executable: String(exeInput.value || '').trim(),
        maxCacheBytes: Math.round(cacheGiB * GIB),
      };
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
      modeSel.value = 'off';
      exeInput.value = '';
      cacheInput.value = fmtGiB(DEFAULT_CACHE_BYTES);
      if (!b) { showErr('流式桥不可用，无法保存。'); return; }
      var patch = { mode: 'off', executable: '', maxCacheBytes: DEFAULT_CACHE_BYTES };
      Promise.resolve(b.stream.setConfig(patch)).then(function (res) {
        if (!res || !res.ok) { showErr('恢复默认失败：' + ((res && res.error) || '未知错误')); return; }
        writeLocal(patch);
        showErr('');
        toast('已恢复默认（关闭内核）');
        refreshStatus();
      }).catch(function (err) { showErr('恢复默认失败：' + String((err && err.message) || err)); });
    });

    var closeBtn = el('button', 'sfv-tmdb-settings-btn', '关闭');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', close);

    btnRow.appendChild(saveBtn);
    btnRow.appendChild(resetBtn);
    btnRow.appendChild(closeBtn);
    card.appendChild(btnRow);

    card.appendChild(el('div', 'sfv-tmdb-settings-note',
      '「不做种」：正常播毕（eof）或手动删除时经内核移除任务（保留本地文件），非常驻做种；异常中断不摘任务。'
      + '「保留文件」计入缓存总量，超过缓存上限时按最旧优先被自动清理。设置仅在本机生效。'));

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
        statusEl.textContent = '内核状态：' + st;
      }).catch(function () { statusEl.textContent = '内核状态：读取失败'; });
    }

    // 用主进程真值覆盖本地镜像（断网/桥异常时保留本地值）
    if (b) {
      Promise.resolve(b.stream.getConfig()).then(function (res) {
        if (!res || !res.ok) return;
        var d = res.data || {};
        if (d.mode) modeSel.value = d.mode;
        if (typeof d.executable === 'string') exeInput.value = d.executable;
        if (d.dataDir) dirEl.textContent = d.dataDir;
        if (Number.isFinite(Number(d.maxCacheBytes))) cacheInput.value = fmtGiB(Number(d.maxCacheBytes));
        refreshStatus();
      }).catch(function () { refreshStatus(); });
    } else {
      statusEl.textContent = '内核状态：流式桥不可用（桌面版可用）';
    }
  }

  SFV.streamKernelSettings = { open: open, toast: toast };
})(typeof window !== 'undefined' ? window : this);
