/*
 * 09a-resource-ledger.js — GPU 资源台账（B2 · 2A）
 *
 * 目的：给 Texture / Material / Geometry / RenderTarget 建「创建—释放」台账，
 *   区分「JS 引用删除」与「GPU dispose()」，并按像素字节估算占用，
 *   供 S4 双态往返 / S6 长时运行做归因（哪一类资源、由哪个模块创建、是否释放）。
 *
 * 铁律：
 *   - 只读诊断，不改变任何渲染行为；不阻止 GC（WeakRef 持有实例）。
 *   - 台账只记录创建时的元数据（模块、尺寸、mipmap、估算字节），dispose 后打标记。
 *   - 快照对死对象（WeakRef 已回收）自动剔除，避免台账自身成为泄漏源。
 *   - 任何异常都吞掉并降级（台账不可用 ≠ 页面不可用）。
 *
 * 暴露：window.__stellaflixResourceLedger = { snapshot(), stats(), enabled }
 *   __stellaflixPerfSnapshot().renderer.ledger 会带上汇总。
 */
(function (global) {
  'use strict';

  var THREE = global.THREE;
  if (!THREE || global.__stellaflixResourceLedger) return;
  if (typeof WeakRef !== 'function') return;   // 无法安全持有 → 直接不安装

  var LEDGER_FILE = /09a-resource-ledger\.js/;
  // 台账自身函数名：bundle 后文件名统一为 stellaflix-index-modules.js，
  // 只能靠函数名跳过 register/Wrap/callerFrame 这些内部帧。
  var LEDGER_FNS = /(callerFrame|register|wrapCtor|Wrapped|markDisposed|installPrototypeDispose|tryWrap|describe|imageSize|textureBytes|geometryBytes)/;
  var records = new Map();          // id -> record
  var seq = 0;
  var disposedTotal = 0;
  var deadCollected = 0;
  var installedAt = Date.now();
  var maxDetail = 200;              // 快照里最多回传的明细条数

  function nowMs() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }

  // 创建调用方位置（跳过台账自身帧）。返回 bundle 文件名 + 行号，
  // 离线再按 bundle 的「// ===== 模块路径 =====」边界映射回源模块。
  function callerFrame() {
    try {
      var stack = new Error().stack || '';
      var frames = stack.split('\n');
      var parsed = [];
      for (var i = 0; i < frames.length; i++) {
        var line = frames[i];
        if (!line) continue;
        var m = line.match(/([A-Za-z0-9_\-\/\.]+\.js):(\d+):(\d+)/);
        if (m) parsed.push({ text: line, file: m[1].slice(-80), line: Number(m[2]) });
      }
      // 台账调用链固定为 callerFrame → register → Wrapped → 业务创建点。
      // bundle 注入后所有帧共用 stellaflix-index-modules.js，只能按位置跳过前 3 帧，
      // 再兜底跳过任何仍带台账函数名的帧。
      var idx = 0;
      while (idx < parsed.length && (idx < 3 || LEDGER_FNS.test(parsed[idx].text))) idx += 1;
      if (parsed[idx]) return { file: parsed[idx].file, line: parsed[idx].line, col: 0 };
    } catch (e) { /* ignore */ }
    return { file: '', line: 0, col: 0 };
  }

  function imageSize(img) {
    if (!img) return null;
    var w = 0, h = 0;
    if (typeof img.width === 'number' && typeof img.height === 'number') { w = img.width; h = img.height; }
    else if (img.videoWidth != null) { w = img.videoWidth; h = img.videoHeight; }
    if (!w || !h) return null;
    return { w: w | 0, h: h | 0 };
  }

  function textureBytes(w, h, mipmaps) {
    if (!w || !h) return 0;
    return Math.round(w * h * 4 * (mipmaps ? 1.3333 : 1));
  }

  function geometryBytes(geo) {
    var bytes = 0;
    try {
      var attrs = geo && geo.attributes;
      if (attrs) {
        for (var key in attrs) {
          if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
          var attr = attrs[key];
          if (attr && attr.array && attr.array.byteLength) bytes += attr.array.byteLength;
          else if (attr && attr.array && attr.array.length) bytes += attr.array.length * 4;
        }
      }
      if (geo && geo.index && geo.index.array && geo.index.array.byteLength) bytes += geo.index.array.byteLength;
    } catch (e) { /* ignore */ }
    return bytes;
  }

  function describe(inst, kind) {
    var size = null, imageTag = '', mipmaps = false;
    try {
      if (kind === 'geometry') return { size: null, imageTag: '', mipmaps: false };
      if (inst.image != null) {
        size = imageSize(inst.image);
        imageTag = (inst.image.tagName || '').toUpperCase();
      }
      mipmaps = inst.generateMipmaps === true ||
        (inst.parameters && inst.parameters.generateMipmaps === true);
    } catch (e) { /* ignore */ }
    return { size: size, imageTag: imageTag, mipmaps: mipmaps };
  }

  function register(inst, kind, label) {
    if (!inst) return;
    var id = 'r' + (++seq);
    var meta = describe(inst, kind);
    var bytes = 0;
    if (kind === 'texture' || kind === 'renderTarget') bytes = textureBytes(meta.size && meta.size.w, meta.size && meta.size.h, meta.mipmaps);
    else if (kind === 'geometry') bytes = geometryBytes(inst);
    var frame = callerFrame();
    try {
      records.set(id, {
        id: id,
        uuid: (inst.uuid != null ? String(inst.uuid) : ''),
        weak: new WeakRef(inst),
        kind: kind,
        label: label,
        file: frame.file,
        line: frame.line,
        width: meta.size ? meta.size.w : 0,
        height: meta.size ? meta.size.h : 0,
        imageTag: meta.imageTag,
        mipmaps: meta.mipmaps,
        bytes: bytes,
        disposed: false,
        createdAt: nowMs()
      });
    } catch (e) { /* ignore */ }
  }

  function markDisposed(inst) {
    try {
      var uuid = String(inst && inst.uuid != null ? inst.uuid : '');
      if (!uuid) return;
      // 按 uuid 反查（线性扫描一次，dispose 频率低）
      var it = records.values();
      for (var entry = it.next(); !entry.done; entry = it.next()) {
        if (entry.value.uuid === uuid) {
          if (!entry.value.disposed) { entry.value.disposed = true; disposedTotal++; }
          return;
        }
      }
    } catch (e) { /* ignore */ }
  }

  // ---- 构造器包装 ----
  // Reflect.construct 保持原型链与原构造器一致（instanceof 两侧均成立），
  // 仅额外登记台账，不改变对象本身。
  function wrapCtor(ctor, kind, label) {
    if (typeof ctor !== 'function' || ctor.__stellaflixWrapped) return null;
    function Wrapped() {
      var args = Array.prototype.slice.call(arguments);
      var inst = Reflect.construct(ctor, args, Wrapped);
      register(inst, kind, label);
      return inst;
    }
    Wrapped.prototype = ctor.prototype;
    Object.setPrototypeOf(Wrapped, ctor);
    try { Object.defineProperty(Wrapped, 'name', { value: ctor.name, configurable: true }); } catch (e) { /* ignore */ }
    Wrapped.__stellaflixWrapped = true;
    Wrapped.__stellaflixOriginal = ctor;
    return Wrapped;
  }

  function installPrototypeDispose(proto) {
    if (!proto) return;
    var orig = proto.dispose;
    if (typeof orig !== 'function' || orig.__stellaflixPatched) return;
    function Patched() {
      markDisposed(this);
      return orig.apply(this, arguments);
    }
    Patched.__stellaflixPatched = true;
    proto.dispose = Patched;
  }

  var wrapped = { texture: 0, material: 0, geometry: 0, renderTarget: 0 };

  function tryWrap(name, kind) {
    var ctor;
    try { ctor = THREE[name]; } catch (e) { return; }
    if (typeof ctor !== 'function') return;
    try {
      var w = wrapCtor(ctor, kind, name);
      if (!w) return;
      THREE[name] = w;
      wrapped[kind] = (wrapped[kind] || 0) + 1;
    } catch (e) { /* ignore */ }
  }

  try {
    var texNames = ['Texture', 'CanvasTexture', 'VideoTexture', 'DataTexture', 'DataTexture3D', 'CompressedTexture', 'CubeTexture'];
    for (var i = 0; i < texNames.length; i++) tryWrap(texNames[i], 'texture');

    // 材质类：按后缀扫，覆盖 Mesh*/Shader*/Points/Line/Sprite 等全部子类
    var keys = Object.keys(THREE);
    for (var k = 0; k < keys.length; k++) {
      var name = keys[k];
      if (!/Material$/.test(name)) continue;
      tryWrap(name, 'material');
    }
    tryWrap('BufferGeometry', 'geometry');
    tryWrap('Geometry', 'geometry');
    tryWrap('WebGLRenderTarget', 'renderTarget');
    tryWrap('WebGLRenderTargetCube', 'renderTarget');

    installPrototypeDispose(THREE.Texture && THREE.Texture.prototype);
    installPrototypeDispose(THREE.Material && THREE.Material.prototype);
    installPrototypeDispose(THREE.BufferGeometry && THREE.BufferGeometry.prototype);
    installPrototypeDispose(THREE.WebGLRenderTarget && THREE.WebGLRenderTarget.prototype);
  } catch (e) { /* ignore */ }

  function snapshot(options) {
    options = options || {};
    var detail = options.detailed !== false;
    var live = [];
    var byKind = { texture: 0, material: 0, geometry: 0, renderTarget: 0 };
    var byKindBytes = { texture: 0, material: 0, geometry: 0, renderTarget: 0 };
    var byLabel = {};
    var byFile = {};
    var liveBytes = 0;
    var liveCount = 0;
    var it = records.values();
    for (var entry = it.next(); !entry.done; entry = it.next()) {
      var rec = entry.value;
      var inst = null;
      try { inst = rec.weak.deref(); } catch (e) { inst = null; }
      if (!inst) { records.delete(rec.id); deadCollected++; continue; }
      if (rec.disposed) continue;
      liveCount += 1;
      byKind[rec.kind] = (byKind[rec.kind] || 0) + 1;
      byKindBytes[rec.kind] = (byKindBytes[rec.kind] || 0) + (rec.bytes || 0);
      liveBytes += rec.bytes || 0;
      var lbl = rec.label || 'unknown';
      byLabel[lbl] = byLabel[lbl] || { count: 0, bytes: 0 };
      byLabel[lbl].count += 1;
      byLabel[lbl].bytes += rec.bytes || 0;
      var file = rec.file || '';
      if (file) {
        byFile[file + ':' + rec.line] = byFile[file + ':' + rec.line] || { count: 0, bytes: 0 };
        byFile[file + ':' + rec.line].count += 1;
        byFile[file + ':' + rec.line].bytes += rec.bytes || 0;
      }
      if (detail && live.length < maxDetail) {
        live.push({
          id: rec.id, kind: rec.kind, label: lbl, file: file, line: rec.line,
          width: rec.width, height: rec.height, imageTag: rec.imageTag,
          mipmaps: rec.mipmaps, bytes: rec.bytes,
          ageMs: Math.round(nowMs() - rec.createdAt)
        });
      }
    }
    live.sort(function (a, b) { return b.bytes - a.bytes; });
    return {
      installed: true,
      installedAt: installedAt,
      tracked: records.size,
      deadCollected: deadCollected,
      disposedTotal: disposedTotal,
      liveCount: liveCount,
      liveBytes: liveBytes,
      byKind: byKind,
      byKindBytes: byKindBytes,
      byLabel: byLabel,
      byFile: byFile,
      live: detail ? live : undefined,
      wrapped: wrapped
    };
  }

  global.__stellaflixResourceLedger = {
    snapshot: snapshot,
    stats: function () {
      var s = snapshot({ detailed: true });
      if (Array.isArray(s.live)) s.live = s.live.slice(0, 120);
      return s;
    },
    enabled: true,
    liveByLabel: function (label) {
      var s = snapshot({ detailed: false });
      return s.byLabel[label] || null;
    }
  };
})(typeof window !== 'undefined' ? window : this);
