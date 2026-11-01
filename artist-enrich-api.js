'use strict';

// ============================================================================
// artist-enrich-api.js —— 艺人信息聚合路由（批E-2）
//
//   GET /api/artist/enrich?name=<本地艺人标签>&id=<artistId>&want=meta|releases|all&refresh=1
//
// 一条路由办完「名字 → 艺人 id → 头像/简介/发行列表」。为什么不拆成三次调用：
//   ① 名字→id 的选条规则必须单点实现。实测「陶喆」同时命中 5196（407 首）与 31213543（2 首），
//      还有「小陶喆」这种粉丝号（1 首）；规则散在前端各写一份必然漂移。
//   ② 一次往返代替三次。
//   ③ 缓存、负缓存、退避只有一个挂点。
//
// 缓存落在主进程 SQLite 的 artist_meta（批E-1）。store 未注入时整条路由照常工作，只是不缓存。
// 设计依据：docs/superpowers/specs/2026-11-01-artist-metadata-enrichment-design.md
// ============================================================================

// 头像/简介 30 天、发行列表 7 天（发行会变，简介基本不变）。
const META_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RELEASES_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// 负缓存：6 小时起，按失败次数翻倍，最长 7 天。
const NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_TTL_MAX_MS = 7 * 24 * 60 * 60 * 1000;
// 实测 limit=100 会让发行量大的艺人截断（Lana Del Rey / 宇多田ヒカル 均顶到 100），取 200。
const RELEASES_LIMIT = 200;
const AVATAR_SIZE = 200;
const BRIEF_MAX = 800;
// 量级门槛：低于此值视为「不确定」，宁可不出头像也不挂错人（挡「小陶喆」这类粉丝号）。
const MIN_MUSIC_SIZE = 5;
const CANDIDATE_LIMIT = 6;

/**
 * 归一艺人名：全半角统一、去空白、小写、引号与书名号统一。
 * 比对两侧都走这一个函数，规则只此一份。
 * @param {*} value 原始名。
 * @returns {string} 归一名。
 */
function normalizeArtistName(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[’‘`´]/g, "'")
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[《》「」“”"]/g, '')
    .replace(/[·・]/g, '')
    .trim();
}

/**
 * 拆多艺人拼接名。本地标签常写成「梨冻紧 & Wiz_H张子豪」，整串检索实测 0 候选。
 * @param {*} value 原始名。
 * @returns {Array<string>} 拆出的单元（不含原串）；无分隔符时返回空数组。
 */
function splitArtistNames(value) {
  const raw = String(value == null ? '' : value);
  const parts = raw.split(/\s*(?:&|＆|、|,|，|\/|;|；|\+|feat\.?|ft\.?|with)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 1 ? parts : [];
}

/**
 * 把 http 图升到 https（网易云头像给的是 http，专辑封面给的是 https，同一接口内混着）。
 * @param {*} url 原始地址。
 * @returns {string} https 地址；非 http(s) 原样返回。
 */
function upgradeHttps(url) {
  const text = String(url == null ? '' : url).trim();
  if (!text) return '';
  return text.replace(/^http:\/\//i, 'https://');
}

/**
 * 给图加尺寸后缀（网易云 CDN 认 param=NyN）。已有后缀则不重复加，幂等。
 * @param {*} url 地址。
 * @param {number} size 边长。
 * @returns {string} 带后缀地址。
 */
function withSizeSuffix(url, size) {
  const text = upgradeHttps(url);
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) return text;
  if (/[?&]param=\d+y\d+/i.test(text)) return text;
  return text + (text.indexOf('?') >= 0 ? '&' : '?') + 'param=' + size + 'y' + size;
}

/**
 * 简介截断（超长会撑坏 hero 区；超出的交给页面「展开」）。
 * @param {*} value 原文。
 * @returns {string} 截断后的文本。
 */
function trimBrief(value) {
  const text = String(value == null ? '' : value).trim();
  return text.length > BRIEF_MAX ? text.slice(0, BRIEF_MAX) : text;
}

/**
 * 收敛上游错误码：301/460 是登录态与风控，其余按一般上游错误。
 * @param {*} code 上游 code。
 * @returns {string} 错误代码。
 */
function upstreamErrorCode(code) {
  const n = Number(code);
  if (n === 301 || n === 460 || n === 403) return 'RISK_CONTROL';
  if (n === 404) return 'NOT_FOUND';
  return 'UPSTREAM';
}

/**
 * 专辑名宽松归一（用于「本地这张 = 线上那张」的判定）。
 * 比艺人名多三步：去括号段、去碟号、破折号取主名——实测这三类差异占未命中样本的绝大多数
 * （`Born To Die – Paradise Edition (Special Version) [Explicit]` ↔ `Born To Die (Deluxe Version)`）。
 * @param {*} value 原始专辑名。
 * @returns {string} 宽松归一名。
 */
function looseAlbumName(value) {
  let text = String(value == null ? '' : value).normalize('NFKC');
  text = text.replace(/[\(\[【][^\)\]】]*[\)\]】]/g, ' '); // 去括号段（全半角）
  text = text.replace(/\b(disc|cd)\s*\d+\b/ig, ' ');       // 去碟号
  const head = text.split(/\s+[-–—]\s+/)[0];               // 破折号取主名
  if (head && head.trim().length >= 3) text = head;
  return normalizeArtistName(text);
}

/**
 * 从检索候选里按 §2.4 规则选一位。
 * 规则：只认归一后全等 → musicSize 降序 → albumSize 降序 → id 数值升序 → 量级门槛。
 * @param {Array<object>} candidates 检索候选（网易云 artists）。
 * @param {string} target 目标艺名（本地标签）。
 * @returns {object} {status:'resolved'|'uncertain'|'none', artist, candidates}。
 */
function pickArtistCandidate(candidates, target) {
  const want = normalizeArtistName(target);
  const list = Array.isArray(candidates) ? candidates : [];
  const exact = list.filter((item) => normalizeArtistName(item && item.name) === want);
  const numId = (item) => {
    const n = Number(item && item.id);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  };
  exact.sort((a, b) => (Number(b.musicSize) || 0) - (Number(a.musicSize) || 0)
    || (Number(b.albumSize) || 0) - (Number(a.albumSize) || 0)
    || numId(a) - numId(b));
  const shortlist = exact.slice(0, CANDIDATE_LIMIT).map((item) => ({
    id: String(item.id == null ? '' : item.id),
    name: String(item.name == null ? '' : item.name),
    musicSize: Number(item.musicSize) || 0,
    albumSize: Number(item.albumSize) || 0,
  }));
  const best = exact[0];
  if (!best) return { status: 'none', artist: null, candidates: shortlist };
  const musicSize = Number(best.musicSize) || 0;
  const albumSize = Number(best.albumSize) || 0;
  if (musicSize < MIN_MUSIC_SIZE && albumSize < 1) {
    return { status: 'uncertain', artist: best, candidates: shortlist };
  }
  return { status: 'resolved', artist: best, candidates: shortlist };
}

/**
 * 建聚合路由。依赖全注入，单测无需起 server、无需真网。
 * @param {object} deps {search, artistDetail, artistAlbum, getStore?, now?, log?}。
 * @returns {object} {handle(searchParams), 以及若干纯函数供测试直取}。
 */
function createArtistEnrichApi(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};

  /** 取 store；未注入或抛错一律当「没有缓存」，绝不让缓存拖垮路由。 */
  function store() {
    try {
      const handle = typeof d.getStore === 'function' ? d.getStore() : null;
      if (!handle || typeof handle.readArtistMeta !== 'function') return null;
      return handle;
    } catch (_e) {
      return null;
    }
  }

  async function readRow(handle, key) {
    try {
      const res = await handle.readArtistMeta([key]);
      const records = (res && res.records) || {};
      return records[key] || null;
    } catch (_e) {
      return null;
    }
  }

  async function writeRow(handle, record) {
    try {
      await handle.writeArtistMeta(record);
    } catch (_e) { /* 缓存写失败不影响本次返回 */ }
  }

  async function markFail(handle, key, code) {
    if (!handle || !key) return;
    try {
      await handle.markArtistMetaFail(key, code);
    } catch (_e) { /* 记失败失败只丢退避信息，不影响主流程 */ }
  }

  /** 检索艺人候选。 */
  async function searchArtists(name) {
    try {
      const res = await d.search({ keywords: name, type: 100, limit: 10, offset: 0, timestamp: now() });
      const body = (res && res.body) || res || {};
      if (body.code !== undefined && Number(body.code) !== 200) {
        return { ok: false, error: upstreamErrorCode(body.code), candidates: [] };
      }
      const candidates = (body.result && body.result.artists) || body.artists || [];
      return { ok: true, candidates: candidates };
    } catch (e) {
      log('[ArtistEnrich] search 失败', name, e && e.message);
      return { ok: false, error: 'NETWORK', candidates: [] };
    }
  }

  /**
   * 名字 → id。先试整串，再试拆开的每个单元（多艺人拼接名）。
   * @param {string} rawName 本地艺人标签。
   * @returns {object} {status:'resolved'|'uncertain'|'none', artistId, candidates, error}。
   */
  async function resolveIdentity(rawName) {
    const names = [rawName].concat(splitArtistNames(rawName)).filter((v, i, arr) => v && arr.indexOf(v) === i);
    let uncertain = null;
    let shortlist = [];
    let lastError = '';
    for (const name of names) {
      const res = await searchArtists(name);
      if (!res.ok) { lastError = res.error; continue; }
      const picked = pickArtistCandidate(res.candidates, name);
      if (!shortlist.length) shortlist = picked.candidates;
      if (picked.status === 'resolved') {
        return { status: 'resolved', artistId: String(picked.artist.id), candidates: picked.candidates };
      }
      if (picked.status === 'uncertain' && !uncertain) uncertain = { picked: picked };
    }
    if (uncertain) return { status: 'uncertain', artistId: '', candidates: uncertain.picked.candidates };
    return { status: 'none', artistId: '', candidates: shortlist, error: lastError };
  }

  /** 拉头像/简介/量级。 */
  async function fetchMeta(artistId) {
    try {
      const res = await d.artistDetail({ id: artistId, timestamp: now() });
      const body = (res && res.body) || res || {};
      if (body.code !== undefined && Number(body.code) !== 200) {
        return { ok: false, error: upstreamErrorCode(body.code) };
      }
      const artist = body.artist || (body.data && body.data.artist) || {};
      return {
        ok: true,
        avatar: withSizeSuffix(artist.avatar || artist.picUrl || artist.img1v1Url || '', AVATAR_SIZE),
        brief: trimBrief(artist.briefDesc || artist.description || artist.desc || ''),
        musicSize: Number(artist.musicSize || artist.songSize) || 0,
        albumSize: Number(artist.albumSize) || 0,
      };
    } catch (e) {
      log('[ArtistEnrich] artist_detail 失败', artistId, e && e.message);
      return { ok: false, error: 'NETWORK' };
    }
  }

  /** 拉发行列表（专辑 / Single / EP）。 */
  async function fetchReleases(artistId) {
    try {
      const res = await d.artistAlbum({ id: artistId, limit: RELEASES_LIMIT, offset: 0, timestamp: now() });
      const body = (res && res.body) || res || {};
      if (body.code !== undefined && Number(body.code) !== 200) {
        return { ok: false, error: upstreamErrorCode(body.code) };
      }
      const raw = body.hotAlbums || body.albums || [];
      const seen = new Set();
      const releases = [];
      for (const item of raw) {
        const id = String((item && item.id) == null ? '' : item.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        releases.push({
          id: id,
          name: String((item && item.name) == null ? '' : item.name),
          type: String((item && item.type) == null ? '' : item.type),
          publishTime: Number(item && item.publishTime) || 0,
          size: Number(item && item.size) || 0,
          picUrl: upgradeHttps(item && item.picUrl),
        });
      }
      releases.sort((a, b) => b.publishTime - a.publishTime);
      return { ok: true, releases: releases };
    } catch (e) {
      log('[ArtistEnrich] artist_album 失败', artistId, e && e.message);
      return { ok: false, error: 'NETWORK', releases: [] };
    }
  }

  function emptyResult(extra) {
    return Object.assign({
      ok: true,
      resolvedFrom: 'name',
      artistId: '',
      name: '',
      avatar: '',
      brief: '',
      facts: { musicSize: 0, albumSize: 0 },
      releases: [],
      candidates: [],
      uncertain: false,
      cached: false,
    }, extra || {});
  }

  /**
   * 给发行列表打「本地有没有」标记。
   * 只影响分区与角标，**不影响是否显示** —— 匹配失败最多是分组标签不对或角标缺失，
   * 绝不把用户库里真实存在的专辑变成「不存在」（这正是主人对「归一全等」的担心）。
   * 判定用两档：全等优先，其次宽松（去括号段/碟号/破折号主名）。
   * @param {Array<object>} releases 原始发行列表。
   * @param {Array<string>} localAlbums 本地专辑名（原串）。
   * @returns {object} {releases(带 inLibrary), localMatched, localUnmatched}。
   */
  function decorateReleases(releases, localAlbums) {
    const locals = (Array.isArray(localAlbums) ? localAlbums : [])
      .map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
    const exactKeys = new Set(locals.map(normalizeArtistName));
    const looseKeys = new Set(locals.map(looseAlbumName));
    const matchedLocal = new Set();
    const out = (Array.isArray(releases) ? releases : []).map((rel) => {
      const name = String((rel && rel.name) || '');
      const nameExact = normalizeArtistName(name);
      const nameLoose = looseAlbumName(name);
      const inLibrary = exactKeys.has(nameExact) || looseKeys.has(nameLoose);
      if (inLibrary) {
        locals.forEach((local) => {
          if (normalizeArtistName(local) === nameExact || looseAlbumName(local) === nameLoose) matchedLocal.add(local);
        });
      }
      return Object.assign({}, rel, { inLibrary: inLibrary });
    });
    return {
      releases: out,
      localMatched: Array.from(matchedLocal),
      localUnmatched: locals.filter((local) => !matchedLocal.has(local)),
    };
  }

  /**
   * 处理一次请求。返回值即响应体（server 侧直接 sendJSON）。
   * @param {URLSearchParams|object} searchParams 查询参数。
   * @returns {Promise<object>} 响应体。
   */
  async function handle(searchParams) {
    const get = (key) => {
      try {
        if (!searchParams) return '';
        if (typeof searchParams.get === 'function') return String(searchParams.get(key) || '').trim();
        return String(searchParams[key] || '').trim();
      } catch (_e) {
        return '';
      }
    };
    const rawName = get('name');
    const givenId = get('id');
    const wantRaw = get('want') || 'all';
    // 本地专辑名（重复参数 album=...）。只用于给发行打「在库」标记，不参与缓存键。
    const localAlbums = (() => {
      try {
        if (searchParams && typeof searchParams.getAll === 'function') return searchParams.getAll('album');
        const raw = searchParams && searchParams.album;
        if (Array.isArray(raw)) return raw;
        return raw ? [raw] : [];
      } catch (_e) {
        return [];
      }
    })();
    const want = /^(meta|releases|all)$/.test(wantRaw) ? wantRaw : 'all';
    const refresh = get('refresh') === '1';
    if (!rawName && !givenId) return { ok: false, error: 'BAD_REQUEST', artistId: '' };

    const key = rawName ? normalizeArtistName(rawName) : ('id:' + givenId);
    const stamp = now();
    const handle0 = store();
    const row = handle0 && key ? await readRow(handle0, key) : null;

    // 负缓存：退避窗口内不再打网（抓一次就失败时不该被反复重试打爆）。
    if (row && row.failCount > 0 && !refresh) {
      const backoff = Math.min(NEGATIVE_TTL_MS * Math.pow(2, Math.max(0, row.failCount - 1)), NEGATIVE_TTL_MAX_MS);
      if (stamp - row.lastFailAt < backoff) {
        return {
          ok: false,
          error: row.failCode || 'BACKOFF',
          artistId: row.resolvedId || '',
          cached: true,
          retryAfterMs: Math.max(0, row.lastFailAt + backoff - stamp),
        };
      }
    }

    // 用户说过「都不是」：解绑态，永不再自动抓。
    if (!givenId && row && row.pinned && !row.resolvedId) {
      return emptyResult({ resolvedFrom: 'cache', name: rawName, unbound: true, cached: true });
    }

    const metaFresh = !!(row && row.metaFetchedAt > 0 && (stamp - row.metaFetchedAt) < META_TTL_MS);
    const releasesFresh = !!(row && row.releasesFetchedAt > 0 && (stamp - row.releasesFetchedAt) < RELEASES_TTL_MS);

    let artistId = givenId || (row && row.resolvedId) || '';
    let resolvedFrom = givenId ? 'id' : (artistId ? 'cache' : 'name');
    let identityCandidates = [];

    if (!artistId) {
      const identity = await resolveIdentity(rawName);
      if (identity.status === 'none') {
        await markFail(handle0, key, identity.error === 'NETWORK' ? 'NETWORK' : 'NOT_FOUND');
        return { ok: false, error: identity.error || 'NOT_FOUND', artistId: '', candidates: identity.candidates || [] };
      }
      if (identity.status === 'uncertain') {
        // 有候选但量级不够：不出头像（宁缺勿错），把候选交给页面做「不是这位」纠正。
        return emptyResult({ uncertain: true, name: rawName, candidates: identity.candidates, resolvedFrom: 'name' });
      }
      artistId = identity.artistId;
      resolvedFrom = 'name';
      // 按名字解析出来的，把候选一并带回：页面要拿它列「不是这位艺人？」的备选。
      identityCandidates = identity.candidates || [];
    }

    let avatar = row ? row.avatarUrl : '';
    let brief = row ? row.brief : '';
    let musicSize = row ? row.musicSize : 0;
    let albumSize = row ? row.albumSize : 0;
    let releases = [];
    let fetchedMeta = false;
    let fetchedReleases = false;

    const needMeta = want !== 'releases' && (!metaFresh || refresh);
    if (needMeta) {
      const meta = await fetchMeta(artistId);
      if (!meta.ok) {
        await markFail(handle0, key, meta.error);
        return { ok: false, error: meta.error, artistId: artistId };
      }
      avatar = meta.avatar;
      brief = meta.brief;
      musicSize = meta.musicSize;
      albumSize = meta.albumSize;
      fetchedMeta = true;
    }

    if (want === 'releases' || want === 'all') {
      if (!releasesFresh || refresh) {
        const rel = await fetchReleases(artistId);
        if (rel.ok) {
          releases = rel.releases;
          fetchedReleases = true;
        } else if (row) {
          releases = row.releases || []; // 拉失败就用手上的旧列表，不把已抓到的抹成空
        }
      } else {
        releases = (row && row.releases) || [];
      }
    }

    if (handle0 && key && (fetchedMeta || fetchedReleases || resolvedFrom === 'name')) {
      const record = { key: key };
      if (resolvedFrom === 'name') {
        record.resolvedId = artistId;
        record.resolvedName = rawName;
      }
      if (fetchedMeta) {
        record.avatarUrl = avatar;
        record.brief = brief;
        record.musicSize = musicSize;
        record.albumSize = albumSize;
        record.metaFetchedAt = stamp;
      }
      if (fetchedReleases) {
        record.releases = releases;
        record.releasesFetchedAt = stamp;
      }
      await writeRow(handle0, record);
    }

    // 「在库」标记按请求现算，不写回缓存：缓存里存的永远是平台原始发行，换个本地库也能复用。
    const decorated = decorateReleases(releases, localAlbums);
    return emptyResult({
      resolvedFrom: resolvedFrom,
      artistId: artistId,
      name: rawName,
      avatar: avatar,
      brief: brief,
      facts: { musicSize: musicSize, albumSize: albumSize },
      releases: want === 'meta' ? [] : decorated.releases,
      localMatched: decorated.localMatched,
      localUnmatched: decorated.localUnmatched,
      // 只有「靠名字解析出来」时才带候选：给页面列「不是这位艺人？」的备选。
      candidates: resolvedFrom === 'name' ? identityCandidates : [],
      // 冻结状态要给页面：用户钉过的也要能反悔（否则改了就没退路）。
      pinned: !!(row && row.pinned),
      cached: !fetchedMeta && !fetchedReleases,
    });
  }

  /**
   * 处理「不是这位艺人」的纠正请求（POST /api/artist/pin）。
   * body：
   *   { name, artistId: '<id>', artistName? }  → 钉住这位（此后不再按名字自动解析）
   *   { name, artistId: '' }                   → 「都不是」：解绑但保持冻结，此后不再自动抓
   *   { name, reset: true }                    → 「恢复自动」：解冻并清空派生数据，下次重新按名字解析
   * @param {object} body 请求体。
   * @returns {Promise<object>} {ok, key, artistId|reset} 或 {ok:false,error}。
   */
  async function handlePin(body) {
    const src = body || {};
    const rawName = String(src.name || src.key || '').trim();
    const key = normalizeArtistName(rawName);
    if (!key) return { ok: false, error: 'BAD_REQUEST' };
    const handle0 = store();
    if (!handle0 || typeof handle0.pinArtistMeta !== 'function') return { ok: false, error: 'STORE_UNAVAILABLE' };
    const wantsReset = src.reset === true || src.reset === '1' || src.reset === 1;
    try {
      if (wantsReset) {
        if (typeof handle0.unpinArtistMeta !== 'function') return { ok: false, error: 'STORE_UNAVAILABLE' };
        const res = await handle0.unpinArtistMeta(key);
        if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'UNPIN_FAILED' };
        return { ok: true, key: key, reset: true };
      }
      const artistId = String(src.artistId == null ? '' : src.artistId).trim();
      const artistName = String(src.artistName == null ? rawName : src.artistName).trim();
      const res = await handle0.pinArtistMeta(key, artistId, artistName);
      if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'PIN_FAILED' };
      return { ok: true, key: key, artistId: artistId };
    } catch (e) {
      log('[ArtistEnrich] pin 失败', key, e && e.message);
      return { ok: false, error: 'PIN_FAILED' };
    }
  }

  /**
   * 取某个线上发行的曲目清单（批E-4c：发行二级页）。
   * 用平台自带的 album 接口拿**准确**的曲目表（标题/时长/序号），
   * 播放地址另走既有在线解析链（lx 聚合搜索），不在这里造播放地址。
   * @param {URLSearchParams|object} params 查询参数（id）。
   * @returns {Promise<object>} {ok, album, songs}。
   */
  async function handleRelease(params) {
    let id = '';
    try {
      if (params && typeof params.get === 'function') id = String(params.get('id') || '').trim();
      else if (params) id = String(params.id || '').trim();
    } catch (_e) { id = ''; }
    if (!id) return { ok: false, error: 'BAD_REQUEST' };
    if (typeof d.album !== 'function') return { ok: false, error: 'UPSTREAM_UNAVAILABLE' };
    try {
      const res = await d.album({ id: id, timestamp: now() });
      const body = (res && res.body) || res || {};
      if (body.code !== undefined && Number(body.code) !== 200) {
        return { ok: false, error: upstreamErrorCode(body.code) };
      }
      const album = body.album || {};
      const songs = Array.isArray(body.songs) ? body.songs : [];
      return {
        ok: true,
        album: {
          id: String(album.id == null ? id : album.id),
          name: String(album.name || ''),
          picUrl: upgradeHttps(album.picUrl),
          publishTime: Number(album.publishTime) || 0,
          size: Number(album.size) || songs.length,
          type: String(album.type || ''),
          artist: String((album.artist && album.artist.name) || album.artist || ''),
        },
        songs: songs.map((s, i) => ({
          id: String((s && s.id) == null ? '' : s.id),
          index: i + 1,
          name: String((s && s.name) || ''),
          artist: String((s && s.ar && s.ar[0] && s.ar[0].name) || (s && s.artists && s.artists[0] && s.artists[0].name) || ''),
          duration: Number((s && (s.dt || s.duration)) || 0) || 0,
        })),
      };
    } catch (e) {
      log('[ArtistEnrich] album 失败', id, e && e.message);
      return { ok: false, error: 'NETWORK' };
    }
  }

  return {
    handle: handle,
    handlePin: handlePin,
    handleRelease: handleRelease,
    // 纯函数一并挂出，单测可直接取用，不必绕 handle 构造网络桩。
    normalizeArtistName: normalizeArtistName,
    splitArtistNames: splitArtistNames,
    pickArtistCandidate: pickArtistCandidate,
    withSizeSuffix: withSizeSuffix,
    upgradeHttps: upgradeHttps,
  };
}

module.exports = {
  createArtistEnrichApi: createArtistEnrichApi,
  normalizeArtistName: normalizeArtistName,
  splitArtistNames: splitArtistNames,
  looseAlbumName: looseAlbumName,
  pickArtistCandidate: pickArtistCandidate,
  withSizeSuffix: withSizeSuffix,
  upgradeHttps: upgradeHttps,
  META_TTL_MS: META_TTL_MS,
  RELEASES_TTL_MS: RELEASES_TTL_MS,
  NEGATIVE_TTL_MS: NEGATIVE_TTL_MS,
};
