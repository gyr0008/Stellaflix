/*
 * Stellaflix 影视模块 — 汇联页（BT 磁力播放·最小闭环入口）
 * 依赖：window.stellaflixVideo（desktop/preload-video.js 桥）、SFV.huilianQueue（纯状态机）、
 *       SFV.huilianPlayerBar（mpv 播控条，index.html 须先于本文件加载）；
 *       无桥时整体降级。IPC 返回形状统一 {ok:true,data} / {ok:false,error}。
 * 生命周期红线：unmount 必须清理轮询 interval + 强制销毁 mpv overlay（bar.destroy()），
 *       且离开页面只杀画面不删任务。
 */
(function (global) {
  'use strict';
  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});

  var POLL_INTERVAL_MS = 2000;
  // 状态键 → 中文文案；'stalled-meta' 为磁力加入后、hash 认领前的 pending 态，未知键原样兜底显示
  var STATE_LABELS = {
    'stalled-meta': '解析中',
    downloading: '下载中',
    stalledDL: '等待下载',
    uploading: '上传中',
    stalledUP: '等待上传',
    paused: '已暂停',
    queued: '排队中',
    checking: '校验中',
    moving: '移动中',
    error: '出错',
    // B2 流式任务（TorrServer）状态；qBt 既有键不变
    streaming: '流式下载中',
    cached: '可播（缓存）'
  };

  function bridge() {
    var b = global.stellaflixVideo;
    return (b && b.download && b.player) ? b : null;
  }

  function queue() { return SFV.huilianQueue || null; }

  // B3：流式可选集的媒体扩展名（与主进程 STREAM_VIDEO_EXTS 同表，仅用于点击闸）
  var STREAM_MEDIA_EXTS = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'ts', 'm2ts', 'mpg', 'mpeg', 'm4v'];
  function hasMediaExt(name) {
    var s = String(name || '').toLowerCase();
    var ext = s.slice(s.lastIndexOf('.') + 1);
    return STREAM_MEDIA_EXTS.indexOf(ext) >= 0;
  }

  function el(tag, opts) {
    var n = document.createElement(tag);
    if (opts && opts.id) n.setAttribute('id', opts.id);
    if (opts && opts.cls) n.setAttribute('class', opts.cls);
    return n;
  }

  // ---- 页面内部状态（mount 时重置） ----
  var nodes = null;       // { input, browse, list, error, stage }
  var tasks = [];         // reduceTasks 输出的任务视图行
  var pending = null;     // 已提交但未认领 hash 的磁力 { magnet }
  var pollTimer = null;
  var pollInFlight = false; // 轮询防重入：上一请求未落地时跳过本次 tick
  var mountGen = 0;         // 挂载代次：mount 递增，在途响应代次不符则丢弃（防 unmount/重挂串扰）
  var expanded = null;      // 展开态跨轮询保持 { hash, files }；files 为缓存 payload，重绘复用
  var bar = null;           // 当前播控条实例（SFV.huilianPlayerBar.create 返回），至多一个 overlay
  var handedOff = null;     // 播放侧转交来的磁力（T4 parse:0 特殊协议），等本页挂载后自动入队

  function showError(message) {
    if (nodes && nodes.error) nodes.error.textContent = message || '';
  }

  function fail(res, fallback) {
    showError((res && res.error) || fallback);
  }

  function stateLabel(state) {
    return STATE_LABELS[state] || String(state || '');
  }

  function stopPolling() {
    if (pollTimer !== null && pollTimer !== undefined) clearInterval(pollTimer);
    pollTimer = null;
  }

  // ---- 文件子行：展开任务行时按 download.files(hash) 渲染，展开态跨轮询重绘保持 ----
  function findRowNode(hash) {
    if (!nodes) return null;
    var kids = nodes.list.children;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].getAttribute && kids[i].getAttribute('data-hash') === hash) return kids[i];
    }
    return null;
  }

  function makeFilesBox(files, hash) {
    var q = queue();
    var box = el('div', { cls: 'huilian-files' });
    for (var i = 0; i < files.length; i++) {
      var f = files[i] || {};
      var fileNode = el('div', { cls: 'huilian-file' });
      // B3：流式任务按「可选集」处理——TorrServer 的 /stream?index=N 可按需取流，
      // 不以整体进度设闸；仅拦明显非媒体文件（.nfo/.pad/字幕外的杂项）。
      // qBt 本地文件仍沿用 progress≥5% 且 size>0 的既有阈值。
      var isStreamFile = !!f.stream_btih;
      // stream_whole：旧索引/单文件任务合成的整包行（无独立文件名可判），保持可播；
      // 其余流式文件按媒体扩展名设闸，避免误点 .nfo/.pad。
      var playable = isStreamFile
        ? (f.stream_whole ? true : hasMediaExt(f.name))
        : !!(q && q.isPlayable(f));
      fileNode.setAttribute('data-index', String(i));
      fileNode.setAttribute('data-playable', playable ? '1' : '0');
      fileNode.textContent = (f.name || ('文件 ' + i)) + ' · ' + Math.round((f.progress || 0) * 100) + '%';
      if (playable) {
        (function (index) {
          fileNode.addEventListener('click', function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation(); // 不冒泡到任务行（避免误折叠）
            playFile(hash, index);
          });
        })(i);
      } else {
        // 不可播行：仍拦截冒泡，否则点击穿透到任务行触发 toggleFiles → 收起整个文件列表
        fileNode.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
        });
      }
      box.appendChild(fileNode);
    }
    return box;
  }

  function openFiles(rowNode, files, hash) {
    if (!rowNode || rowNode._filesBox || !files) return;
    var box = makeFilesBox(files, hash);
    rowNode.appendChild(box);
    rowNode._filesBox = box;
  }

  // 落地 files payload：仅当该 hash 仍是当前展开目标（折叠/切换/卸载后丢弃）
  function applyFiles(hash, files) {
    if (!expanded || expanded.hash !== hash) return;
    expanded.files = files;
    openFiles(findRowNode(hash), files, hash);
  }

  // qbt files/list 接口直接返回裸数组，兼容 {files:[...]}/{torrents:[...]} 旧包装形状（真实桥为裸数组）
  function pickArray(data, key) {
    if (Array.isArray(data)) return data;
    return (data && Array.isArray(data[key])) ? data[key] : [];
  }

  // B3：stream.list() 行 → reduceTasks 可吃的合成 torrent 行。
  // 说明：dlRate/ulRate 为 Mbps（qBt 为字节/秒），仅作展示不做阈值；
  // sizeBytes 可能缺失，文件行用 1 占位以满足 isPlayable 的 size>0。
  function streamToTorrent(r) {
    var progress = typeof r.progress === 'number' ? r.progress : (r.complete ? 1 : 0);
    return {
      hash: r.btih,
      name: r.name || String(r.btih || '').slice(0, 8),
      state: r.state === 'streaming' ? 'streaming' : 'cached',
      progress: progress,
      dlspeed: r.dlRate || 0,
      upspeed: r.ulRate || 0,
      source: 'stream',
      taskId: r.taskId,
      sizeBytes: r.sizeBytes || 0,
      selected: Array.isArray(r.selected) ? r.selected.slice() : [],
      // B3/D12：健康度字段原样透传（seeders 缺失时为 null → 渲染 --）
      seeders: typeof r.seeders === 'number' ? r.seeders : null,
      dlRateMbps: typeof r.dlRate === 'number' ? r.dlRate : null,
      // B3：多文件索引快照（内核下标 + 名称/体积），供「剧集选集」展开
      files: Array.isArray(r.files) ? r.files.slice() : [],
    };
  }

  function findTaskRow(hash) {
    for (var i = 0; i < tasks.length; i++) {
      if (tasks[i] && tasks[i].hash === hash) return tasks[i];
    }
    return null;
  }

  function toggleFiles(hash, rowNode) {
    if (rowNode._filesBox) {
      rowNode.removeChild(rowNode._filesBox);
      rowNode._filesBox = null;
      expanded = null;
      return;
    }
    if (expanded && expanded.hash === hash) { expanded = null; return; } // 展开请求在途时再次点击 → 取消展开
    var row = findTaskRow(hash);
    if (row && row.source === 'stream') {
      // B3：优先用索引快照列出真实文件（剧集/多文件种子可选集）；
      // 旧条目无 files 快照时退回按选中下标合成单文件行（兼容历史索引）。
      var realFiles = Array.isArray(row.files) && row.files.length ? row.files : null;
      if (realFiles) {
        expanded = {
          hash: hash,
          files: realFiles.map(function (f, i) {
            return {
              name: f.name || ('文件 ' + i),
              progress: typeof row.progress === 'number' ? row.progress : 0,
              size: typeof f.size === 'number' && f.size > 0 ? f.size : 1,
              stream_btih: hash,
              stream_task_id: row.taskId,
              stream_index: i, // 数组位置；主进程按内核换算 TorrServer 1 起下标
            };
          }),
        };
        applyFiles(hash, expanded.files);
        return;
      }
      var streamIdx = (row.selected && row.selected[0]) || 0;
      var streamFile = {
        name: row.name || ('任务 ' + String(hash).slice(0, 8)),
        progress: typeof row.progress === 'number' ? row.progress : 0,
        size: row.sizeBytes || 1,
        stream_btih: hash,
        stream_task_id: row.taskId,
        stream_index: streamIdx,
        stream_whole: 1,
      };
      expanded = { hash: hash, files: [streamFile] };
      applyFiles(hash, expanded.files);
      return;
    }
    var b = bridge();
    if (!b) return;
    expanded = { hash: hash, files: null };
    b.download.files(hash).then(function (res) {
      if (!res || !res.ok) { fail(res, '获取文件列表失败'); return; }
      applyFiles(hash, pickArray(res.data, 'files'));
    }).catch(function (err) { fail(err, '获取文件列表失败'); }); // IPC reject 统一喂提示条（红线）
  }

  function makeTaskRow(row, hash) {
    var node = el('div', { cls: 'huilian-task' });
    if (hash) node.setAttribute('data-hash', hash);
    var line = (row.name || '未命名任务') + ' · ' + stateLabel(row.state) + ' · ' + (row.pct || 0) + '%';
    if (hash) {
      // B3/D12：流式行展示内核健康度（种子/下载者/下载速率，缺失显示 --）；
      // qBt 行保持既有 ↓/↑ 字节速率口径，不混入 MiB/s 语义。
      var q = queue();
      if (row.source === 'stream' && q && typeof q.formatHealth === 'function') {
        line += ' · ' + q.formatHealth(row);
      } else {
        line += ' · ↓' + (row.dlspeed || 0) + ' ↑' + (row.upspeed || 0);
      }
    }
    node.textContent = line;
    if (hash) node.addEventListener('click', function () { toggleFiles(hash, node); });
    return node;
  }

  function render() {
    if (!nodes) return;
    nodes.list.innerHTML = '';
    if (pending) {
      nodes.list.appendChild(makeTaskRow({ name: '新任务（等待元数据）', state: 'stalled-meta', pct: 0 }, ''));
    }
    for (var i = 0; i < tasks.length; i++) {
      nodes.list.appendChild(makeTaskRow(tasks[i], tasks[i] && tasks[i].hash));
    }
    // 轮询重绘后恢复展开行：有缓存 payload 直接重开（不重新请求），在途则由落地回调处理
    if (expanded && expanded.files) {
      openFiles(findRowNode(expanded.hash), expanded.files, expanded.hash);
    }
  }

  // ---- 播放：可播文件行 → mpv overlay + 播控条（生命周期红线见 destroyBar） ----
  // 由页面发起的销毁：unmount / 切换文件都走这里（任一时刻至多一个 overlay）
  function destroyBar() {
    if (!bar) return;
    var b = bar;
    bar = null;
    b.destroy(); // 内含 interval 清理 + 事件退订 + destroyOverlay；不调 download.delete
  }

  // I4：主窗隐藏（未走 unmount 的 hide/minimize）时 alwaysOnTop 未 parent 的 overlay 会残留；spec §4「页面隐藏→destroyOverlay」故拆画面留任务
  function onDocVisibility() {
    if (typeof document !== 'undefined' && document.hidden) destroyBar();
  }

  function playFile(hash, index) {
    var b = bridge();
    if (!b || !nodes) return;
    if (!SFV.huilianPlayerBar || typeof SFV.huilianPlayerBar.create !== 'function') {
      showError('播控模块未加载，请检查 video/huilian-player-bar.js');
      return;
    }
    var files = (expanded && expanded.hash === hash && expanded.files) || [];
    var file = files[index];
    if (!file) { showError('文件信息已失效，请重新展开任务'); return; }
    destroyBar(); // 换文件先销毁旧 overlay（红线）
    var gen = mountGen;
    // I3：onClose 带身份守卫——仅当自己仍是页面当前条时才清 bar，防旧条 onClose 孤儿化新条致 unmount 漏销 overlay
    var created = SFV.huilianPlayerBar.create({
      bridge: b,
      container: nodes.stage,
      file: file,
      hash: hash,
      onClose: function () { if (bar === created) bar = null; },
      onError: showError,
      // B3：流式失败/stalled 面板的「转完整下载」动作（复用最近一次提交的磁力）
      onFallbackQbt: fallbackToQbt,
      // 挂载代次失效（unmount/重挂）→ 播控条丢弃在途 overlay，不把控件条画进新页
      isStale: function () { return gen !== mountGen; },
    });
    bar = created;
  }

  // ---- 2s 轮询：download.list + B2 stream.list → matchHash 认领 → reduceTasks 重绘 ----
  function pollOnce() {
    var b = bridge();
    if (!b || pollInFlight) return Promise.resolve(); // 防重入：上一请求未落地则跳过本轮
    var gen = mountGen;
    pollInFlight = true;
    var q = queue();

    // R2-1 真机：qBt 不可用（未配置/未启动）时 download.list 返回 ok:false，
    // 原实现在此 early-return，导致 stream.list 永不被调用——纯流式任务完全不显示。
    // 现改为两源各自独立获取、各自降级：任一可用即渲染，仅当两者都不可用才提示错误。
    var dl = Promise.resolve(b.download.list()).catch(function () { return null; });
    var sl = (b.stream && typeof b.stream.list === 'function')
      ? Promise.resolve(b.stream.list()).catch(function () { return null; })
      : Promise.resolve(null);

    return Promise.all([dl, sl]).then(function (pair) {
      if (gen !== mountGen) return; // 过期挂载代次：unmount/重挂后落地，丢弃防状态与画面串扰
      pollInFlight = false;
      var dres = pair[0];
      var sres = pair[1];
      var torrents = [];
      if (dres && dres.ok) {
        torrents = pickArray(dres.data, 'torrents');
        if (pending && q && q.matchHash(torrents, pending.magnet)) pending = null;
      }
      var base = q ? q.reduceTasks(torrents) : [];
      if (sres && sres.ok && Array.isArray(sres.data) && q) {
        tasks = q.reduceTasks(torrents.concat(sres.data.map(streamToTorrent)));
      } else {
        tasks = base;
      }
      // 提示条件：两个源都不可用（一个源失败而另一个正常时不打扰用户；
      // 两源都正常但列表为空属正常空态，同样不报错）。
      var dlOk = !!(dres && dres.ok);
      var slOk = !!(sres && sres.ok);
      if (!dlOk && !slOk) fail(dres || sres, '获取任务列表失败');
      render();
    }).catch(function () {
      if (gen === mountGen) pollInFlight = false; // 桥异常静默，下轮自动重试
    });
  }

  function ensurePolling() {
    if (pollTimer === null || pollTimer === undefined) {
      pollTimer = setInterval(pollOnce, POLL_INTERVAL_MS);
    }
  }

  // ---- 加入任务 ----
  // B3：最近一次提交的磁力原文（仅内存），供「转 qBt 重试 / 失败回落」复用，
  // 不进 DOM、不落盘、不写日志（magnet token 属敏感信息）。
  var lastSubmittedMagnet = '';

  function addViaQbt(params) {
    var b = bridge();
    if (!b || !b.download || typeof b.download.addTorrent !== 'function') {
      fail(null, '下载桥不可用，无法加入任务');
      return Promise.resolve();
    }
    return b.download.addTorrent(params).then(function (res) {
      if (!res || !res.ok) { fail(res, '加入任务失败'); return; }
      showError('');
      // 磁力分支：add 无返回 hash，置 pending 等轮询认领；torrent 分支：交给 list 直接出现
      if (params && params.url) pending = { magnet: params.url };
      render();
      ensurePolling();
    }).catch(function (err) { fail(err, '加入任务失败'); });
  }

  /*
   * B3 手动回落：把最近一次提交的磁力改交 qBt 完整下载（播控条 stalled/失败面板
   * 的「转完整下载」按钮、以及提交失败后的重试都走这里）。幂等去重由 reduceTasks
   * 的 btihKey 归一承担，重复提交不会重复占盘。
   */
  function fallbackToQbt() {
    if (!lastSubmittedMagnet) { showError('缺少可回落的磁力地址，请重新粘贴后重试'); return; }
    var b = bridge();
    if (!b || !b.download || typeof b.download.addTorrent !== 'function') {
      showError('下载桥不可用，无法转完整下载');
      return;
    }
    showError('已改用完整下载（qBt）…');
    b.download.addTorrent({ url: lastSubmittedMagnet }).then(function (res) {
      if (!res || !res.ok) { fail(res, '转完整下载失败'); return; }
      showError('');
      pending = { magnet: lastSubmittedMagnet };
      render();
      ensurePolling();
    }).catch(function (err) { fail(err, '转完整下载失败'); });
  }

  function submitParams(params) {
    var b = bridge();
    if (!b || !params) return Promise.resolve();
    var magnet = params && params.url ? String(params.url) : '';
    // B3 路由分叉：仅磁力参与灰度（.torrent / 本地路径一律既有 qBt）；
    // 桥缺失或 route 异常时保守走 qBt，绝不因流式链故障阻断加入任务。
    var routePromise = (magnet && b.stream && typeof b.stream.route === 'function')
      ? Promise.resolve(b.stream.route(magnet)).catch(function () { return null; })
      : Promise.resolve(null);
    return routePromise.then(function (rr) {
      var useStream = !!(rr && rr.ok && rr.data && rr.data.decision === 'kernel');
      if (magnet) lastSubmittedMagnet = magnet;
      if (!useStream) return addViaQbt(params);
      return Promise.resolve(b.stream.addMagnet(magnet, {})).then(function (res) {
        if (res && res.ok) {
          showError('');
          ensurePolling();
          render();
          return;
        }
        // 失败自动回落：内核禁用/元数据超时/停滞/v2/gray 多文件 → 改走 qBt 完整下载
        var code = (res && res.error) || '';
        var q = queue();
        if (q && q.isStreamFallbackError(code)) {
          showError('流式内核不可用（' + code + '），已改用完整下载');
          return addViaQbt(params);
        }
        fail(res, '加入流式任务失败');
      }).catch(function (err) {
        var q = queue();
        if (q && q.isStreamFallbackError(String((err && err.message) || err))) {
          showError('流式内核异常，已改用完整下载');
          return addViaQbt(params);
        }
        fail(err, '加入流式任务失败');
      });
    });
  }

  function onAdd() {
    var q = queue();
    if (!q || !nodes) return;
    var params = q.makeAddParams(nodes.input.value || '', null);
    if (!params) { showError('输入无效：请粘贴 magnet: 链接或选择 .torrent 文件'); return; }
    submitParams(params);
  }

  /*
   * 播放侧转交入口：T4 规则解析出磁力/FTP 地址（parse:0）时，本机播放器放不了，
   * 唯一出路是进 BT 队列、由本页下载后播。页面未挂载时先记账，挂载即自动入队。
   * @returns {boolean} 桌面下载桥可用才返回 true
   */
  function handoff(magnet) {
    var text = String(magnet || '');
    if (!text || !bridge()) return false;
    if (nodes && nodes.input) {
      nodes.input.value = text;
      onAdd();
    } else {
      handedOff = text;
    }
    return true;
  }

  // 浏览…：#huilian-browse（input type=file accept=.torrent）→ FileReader → base64
  function onBrowseChange(ev) {
    var q = queue();
    if (!q) return;
    var target = ev && ev.target;
    var file = target && target.files && target.files[0];
    if (!file) return;
    var Reader = global.FileReader;
    if (!Reader) { showError('当前环境不支持读取 .torrent 文件'); return; }
    var reader = new Reader();
    reader.onload = function () {
      target.value = ''; // 复位选择框：同一文件修改后可再次选中触发 change
      var text = String(reader.result || '');
      var comma = text.indexOf(',');
      var base64 = comma >= 0 ? text.slice(comma + 1) : text;
      var params = q.makeAddParams('', { base64: base64, name: file.name });
      if (!params) { showError('读取 .torrent 文件失败：内容为空或文件名缺失'); return; }
      submitParams(params);
    };
    reader.onerror = function () {
      target.value = '';
      showError('读取 .torrent 文件失败');
    };
    reader.readAsDataURL(file);
  }

  function mount(host) {
    if (SFV.ui && SFV.ui.setTitle) SFV.ui.setTitle('汇联');
    if (SFV.ui && SFV.ui.setBrowseChrome) SFV.ui.setBrowseChrome(true);
    // 重新进入汇联页：重置上一轮状态与轮询（生命周期红线）；代次递增使旧挂载的在途响应作废
    stopPolling();
    destroyBar();
    mountGen += 1;
    nodes = null; tasks = []; pending = null;
    pollInFlight = false; expanded = null;
    host.innerHTML = '';
    var wrap = el('div', { cls: 'huilian-wrap' });
    var row = el('div', { cls: 'huilian-input-row' });
    var input = el('input', { id: 'huilian-input', cls: 'huilian-input' });
    input.setAttribute('placeholder', '粘贴磁力链接 magnet:...');
    var btn = el('button', { id: 'huilian-add', cls: 'huilian-btn' });
    btn.textContent = '加入下载';
    var browse = el('input', { id: 'huilian-browse', cls: 'huilian-browse' });
    browse.setAttribute('type', 'file');
    browse.setAttribute('accept', '.torrent');
    var browseBtn = el('button', { id: 'huilian-browse-btn', cls: 'huilian-btn' });
    browseBtn.textContent = '浏览…';
    browseBtn.addEventListener('click', function () { browse.click && browse.click(); });
    // B3：流式内核灰度/设置入口（复用既有设置页风格，见 public/video/stream-kernel-settings.js）
    var settingsBtn = el('button', { id: 'huilian-stream-settings', cls: 'huilian-btn' });
    settingsBtn.textContent = '流式设置';
    settingsBtn.addEventListener('click', function () {
      if (SFV.streamKernelSettings && typeof SFV.streamKernelSettings.open === 'function') {
        SFV.streamKernelSettings.open();
      } else {
        showError('流式设置模块未加载');
      }
    });
    var error = el('div', { cls: 'huilian-error' });
    // 视频容器：mpv overlay 覆盖其矩形；播控条由 huilian-player-bar.js 追加到同一父节点之后
    var playWrap = el('div', { cls: 'huilian-play-wrap' });
    var stage = el('div', { cls: 'huilian-stage' });
    stage.setAttribute('data-playing', '0');
    playWrap.appendChild(stage);
    var list = el('div', { id: 'huilian-tasks', cls: 'huilian-tasks' });
    if (!bridge()) {
      input.disabled = true; btn.disabled = true; browse.disabled = true; browseBtn.disabled = true;
      var hint = el('div', { cls: 'huilian-desk-only' });
      hint.textContent = 'BT 播放需在 Stellaflix 桌面版中使用';
      wrap.appendChild(hint);
    } else {
      btn.addEventListener('click', onAdd);
      browse.addEventListener('change', onBrowseChange);
      // I1：有桥即装 2s 轮询——重进汇联页立刻刷新任务列表（spec §4），无需先加入任务
      // I4：注册 visibilitychange，页面隐藏时拆除 overlay（onDocVisibility 内判 document.hidden）
      ensurePolling();
      document.addEventListener('visibilitychange', onDocVisibility);
    }
    row.appendChild(input); row.appendChild(btn); row.appendChild(browse); row.appendChild(browseBtn);
    row.appendChild(settingsBtn);
    wrap.appendChild(row); wrap.appendChild(error); wrap.appendChild(playWrap); wrap.appendChild(list);
    host.appendChild(wrap);
    nodes = { input: input, browse: browse, list: list, error: error, stage: stage };
    // 播放侧转交来的磁力（T4 parse:0）：页面挂载即入队，不等用户再粘一次
    if (handedOff && bridge()) {
      var queued = handedOff;
      handedOff = null;
      nodes.input.value = queued;
      onAdd();
    }
  }

  function unmount() {
    stopPolling();
    // I4：注销页面隐藏监听（防跨路由泄漏；与 mount 的 addEventListener 配对）
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onDocVisibility);
    // 生命周期红线：离开汇联页必先销毁 overlay（任务保留，仅杀画面；不删任务）
    destroyBar();
    nodes = null; tasks = []; pending = null;
    pollInFlight = false; expanded = null;
  }

  var page = {
    mount: mount,
    unmount: unmount,
    handoff: handoff,
    // B3：供播控条「转完整下载」按钮调用（最近一次提交的磁力 → qBt）
    fallbackToQbt: fallbackToQbt,
    back: function () { page.unmount(); return false; },
  };
  // 命名空间常驻：播放侧要靠 SFV.huilianPage.handoff 转交磁力，不能只在无路由时才挂
  SFV.huilianPage = page;
  if (SFV.router && SFV.router.register) SFV.router.register(Object.assign({ id: 'discover', title: '汇联' }, page));
})(typeof window !== 'undefined' ? window : this);
