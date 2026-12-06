/*
 * Stellaflix 影视模块 — IMDb 存在性维度（「视频功能深度改革」方向 A · Batch A6）
 * ----------------------------------------------------------------------------
 * 上游设计 §3.7/§3.8 与 O2：TMDB getExternalIds 只给 imdb_id、不给评分，故本期
 *   **只做存在性**——把 imdb_id 安全归一并透传成候选/详情字段，不做评分筛选，
 *   不引入任何外部评分 API（避免新依赖与隐私面）。
 *
 * 合规定位：imdbId 仅是影片身份元数据，用于信息展示；不暗示任何片源的合法性，
 *   不参与自动选源、不参与排序决策（与 O6「探测仅展示」同口径）。
 *
 * 零构建依赖：原生 JS、IIFE 挂 SFV.imdbPresence；纯函数，可被 node:test + vm 载入。
 */
(function (global) {
  'use strict';

  var SFV = (global.StellaflixVideo = global.StellaflixVideo || {});
  if (SFV.imdbPresence) return; // 幂等

  var NS = 'imdb-presence';
  // IMDb title id：tt + 7~8 位数字（历史 id 7 位，新 id 8 位）
  var IMDB_RE = /^tt\d{7,8}$/;
  var IMDB_DIGITS_RE = /^\d{7,8}$/;

  /**
   * 归一 imdb_id：接受 'tt0111161' / 'TT0111161' / '0111161' / 带空白；
   * 统一小写；非法或缺失返回 null（缺失降级：调用方据此不渲染任何标识）。
   */
  function normalizeImdbId(raw) {
    if (raw == null) return null;
    var s = String(raw).trim().toLowerCase();
    if (!s) return null;
    if (IMDB_RE.test(s)) return s;
    if (IMDB_DIGITS_RE.test(s)) return 'tt' + s;
    return null;
  }

  /** 详情页可跳转的 IMDb 页面地址；无有效 id 返回 null。 */
  function href(id) {
    var n = normalizeImdbId(id);
    return n ? ('https://www.imdb.com/title/' + n + '/') : null;
  }

  /**
   * 把外部 ID 归一结果并入候选单元（纯函数，不改写入参，返回新对象）。
   * 兼容 tmdb.getExternalIds 的 { imdbId } 与 TMDB 原始 { imdb_id } 两种形态。
   * 缺失 / 非法 → out.imdbId = null（显式存在，便于面板判断「无事实不渲染」）。
   */
  function applyImdbPresence(candidate, ext) {
    var src = (candidate && typeof candidate === 'object') ? candidate : {};
    var out = {};
    for (var k in src) {
      if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
    }
    var raw = ext ? (ext.imdbId != null ? ext.imdbId : ext.imdb_id) : null;
    out.imdbId = normalizeImdbId(raw);
    return out;
  }

  var api = Object.freeze({
    NS: NS,
    IMDB_PATTERN: IMDB_RE,
    normalizeImdbId: normalizeImdbId,
    applyImdbPresence: applyImdbPresence,
    href: href
  });

  SFV.imdbPresence = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SFV.imdbPresence;
  }
})(typeof window !== 'undefined' ? window : this);
