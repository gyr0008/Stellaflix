'use strict';

// 批E-2：艺人信息聚合路由（/api/artist/enrich）契约回归。
// 网络侧全用桩（不起 server、不打真网），缓存侧用**真 SQLite**（临时库），
// 这样「第二次不再打网」「负缓存退避」这两条才是真的在测存储，而不是测一个假 Map。
// 钉住：
//   ① 选条规则：只认全等 → musicSize → albumSize → id 数字升序；
//   ② 量级门槛：musicSize<5 且 albumSize<1 判 uncertain，且**不去取详情**（宁缺勿错）；
//   ③ 多艺人拼接名先拆再查（实测整串 0 候选）；
//   ④ 头像 http→https + 尺寸后缀，且对已带后缀幂等；
//   ⑤ 发行列表归一化、按发行时间降序、按 id 去重；
//   ⑥ TTL 内二次调用不再打网；
//   ⑦ 上游失败记负缓存，退避窗口内不再打网；
//   ⑧ want=meta 不拉发行列表；
//   ⑨ 缺参返回 BAD_REQUEST；
//   ⑩ 「都不是」解绑态永不再自动抓。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const storeModule = require('../desktop/local-library-store.js');
const { createArtistEnrichApi } = require('../artist-enrich-api.js');

const NOW = 1793500000000;

/**
 * 造一套网易云接口桩，记录调用次数。
 * @param {object} table 配置：{artistsByKeyword, detailById, albumsById}。
 * @returns {object} {search, artistDetail, artistAlbum, calls}。
 */
function makeStubs(table) {
  const calls = { search: 0, detail: 0, album: 0 };
  const cfg = table || {};
  const search = async (params) => {
    calls.search += 1;
    const list = (cfg.artistsByKeyword || {})[params.keywords] || [];
    return { body: { code: 200, result: { artists: list } } };
  };
  const artistDetail = async (params) => {
    calls.detail += 1;
    const hit = (cfg.detailById || {})[String(params.id)];
    if (!hit) return { body: { code: 404 } };
    return { body: { code: 200, artist: hit } };
  };
  const artistAlbum = async (params) => {
    calls.album += 1;
    const list = (cfg.albumsById || {})[String(params.id)] || [];
    return { body: { code: 200, hotAlbums: list } };
  };
  return { search, artistDetail, artistAlbum, calls };
}

/**
 * 临时库 + 聚合实例。
 * @param {object} cfg 桩配置。
 * @param {Function} run 测试体，接收 {api, handle, stubs, calls}。
 * @returns {Promise<void>} 测试体结果。
 */
async function withApi(cfg, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellaflix-artist-enrich-'));
  const store = storeModule.createLocalLibraryStore({ directory: dir });
  const stubs = makeStubs(cfg);
  const api = createArtistEnrichApi({
    search: stubs.search,
    artistDetail: stubs.artistDetail,
    artistAlbum: stubs.artistAlbum,
    album: (cfg && cfg.album) || (async () => ({ body: { code: 404 } })),
    getStore: () => store,
    now: () => NOW,
    log: () => {},
  });
  try {
    return await run({ api, store, stubs, calls: stubs.calls });
  } finally {
    try { store.close(); } catch (_e) { /* 关闭失败交给 rm */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_e) { /* 系统回收 */ }
  }
}

const TAO = { id: 5196, name: '陶喆', avatar: 'http://p4.music.126.net/a.jpg', briefDesc: '华语流行', musicSize: 407, albumSize: 31 };

test('① 选条：只认全等，同名按 musicSize 决胜负', async () => {
  await withApi({
    artistsByKeyword: {
      陶喆: [
        { id: 31213543, name: '陶喆', musicSize: 2, albumSize: 0 },
        { id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 },
        { id: 47692428, name: '小陶喆', musicSize: 9, albumSize: 2 }, // 名字不全等，必须被丢掉
      ],
    },
    detailById: { 5196: TAO },
    albumsById: { 5196: [] },
  }, async ({ api }) => {
    const res = await api.handle(new URLSearchParams({ name: '陶喆', want: 'meta' }));
    assert.equal(res.ok, true);
    assert.equal(res.artistId, '5196', '同名时应选 musicSize 大的那位');
    assert.equal(res.uncertain, false);
  });
});

test('② 量级门槛：小号判 uncertain，且不去取详情', async () => {
  await withApi({
    artistsByKeyword: {
      冷门歌手: [{ id: 9001, name: '冷门歌手', musicSize: 2, albumSize: 0 }],
    },
    detailById: { 9001: { id: 9001, name: '冷门歌手', avatar: 'http://x/a.jpg', musicSize: 2, albumSize: 0 } },
  }, async ({ api, calls }) => {
    const res = await api.handle(new URLSearchParams({ name: '冷门歌手' }));
    assert.equal(res.ok, true);
    assert.equal(res.uncertain, true, '量级不够必须标不确定');
    assert.equal(res.artistId, '', '不确定时不下发 id');
    assert.equal(res.avatar, '', '不确定时不出头像（宁缺勿错）');
    assert.equal(calls.detail, 0, '不确定时不该去打详情接口');
    assert.equal(res.candidates.length, 1, '候选要带出来，供「不是这位」纠正');
  });
});

test('③ 多艺人拼接名先拆再查', async () => {
  await withApi({
    artistsByKeyword: {
      '梨冻紧 & Wiz_H张子豪': [], // 整串实测 0 候选
      梨冻紧: [{ id: 111, name: '梨冻紧', musicSize: 30, albumSize: 3 }],
      Wiz_H张子豪: [],
    },
    detailById: { 111: { id: 111, name: '梨冻紧', avatar: 'https://x/l.jpg', musicSize: 30, albumSize: 3 } },
    albumsById: { 111: [] },
  }, async ({ api }) => {
    const res = await api.handle(new URLSearchParams({ name: '梨冻紧 & Wiz_H张子豪', want: 'meta' }));
    assert.equal(res.ok, true);
    assert.equal(res.artistId, '111', '拆开后命中的单元应被采用');
  });
});

test('④ 头像 http→https 并加尺寸后缀，已带后缀时不重复加', async () => {
  await withApi({
    artistsByKeyword: {
      甲: [{ id: 1, name: '甲', musicSize: 50, albumSize: 5 }],
      乙: [{ id: 2, name: '乙', musicSize: 50, albumSize: 5 }],
    },
    detailById: {
      1: { id: 1, name: '甲', avatar: 'http://p4.music.126.net/a.jpg', musicSize: 50, albumSize: 5 },
      2: { id: 2, name: '乙', avatar: 'https://p4.music.126.net/b.jpg?param=100y100', musicSize: 50, albumSize: 5 },
    },
  }, async ({ api }) => {
    const a = await api.handle(new URLSearchParams({ name: '甲', want: 'meta' }));
    assert.equal(a.avatar, 'https://p4.music.126.net/a.jpg?param=200y200', 'http 必须升 https 并补尺寸');
    const b = await api.handle(new URLSearchParams({ name: '乙', want: 'meta' }));
    assert.equal(b.avatar, 'https://p4.music.126.net/b.jpg?param=100y100', '已有尺寸后缀不许再叠一层');
  });
});

test('⑤ 发行列表：归一化字段、按发行时间降序、按 id 去重', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: {
      5196: [
        { id: 1, name: '旧专辑', type: '专辑', publishTime: 1000, size: 10, picUrl: 'http://p/a1.jpg', extra: 'ignored' },
        { id: 2, name: '新单曲', type: 'Single', publishTime: 3000, size: 1, picUrl: 'https://p/a2.jpg' },
        { id: 2, name: '新单曲（重复）', type: 'Single', publishTime: 3000, size: 1, picUrl: 'https://p/a2.jpg' },
        { id: 3, name: '中EP', type: 'EP', publishTime: 2000, size: 5, picUrl: 'https://p/a3.jpg' },
      ],
    },
  }, async ({ api }) => {
    const res = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(res.releases.length, 3, '同 id 应去重');
    assert.deepEqual(res.releases.map((r) => r.name), ['新单曲', '中EP', '旧专辑'], '必须按发行时间降序');
    assert.equal(res.releases[0].type, 'Single');
    const old = res.releases.find((r) => r.id === '1');
    assert.equal(old.picUrl, 'https://p/a1.jpg', '发行封面也要升 https');
    assert.equal(Object.prototype.hasOwnProperty.call(old, 'extra'), false, '上游多余字段不往外透');
  });
});

test('⑥ TTL 内二次调用不再打网', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [{ id: 1, name: 'A', type: '专辑', publishTime: 1, size: 1, picUrl: 'https://p/a.jpg' }] },
  }, async ({ api, calls }) => {
    const first = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(first.cached, false);
    const before = { ...calls };
    const second = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(second.cached, true, '第二次应走缓存');
    assert.equal(second.artistId, first.artistId);
    assert.equal(second.releases.length, 1, '缓存里也要带回发行列表');
    assert.deepEqual({ ...calls }, before, 'TTL 内不该再打任何接口');
  });
});

test('⑦ 上游失败记负缓存，退避窗口内不再打网', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: {}, // 空 = 返回 404
  }, async ({ api, store, calls }) => {
    const first = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(first.ok, false);
    assert.equal(first.error, 'NOT_FOUND');
    const row = store.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(row.failCount, 1, '失败要落库（供退避）');

    const before = calls.detail;
    const second = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(second.ok, false);
    assert.equal(second.cached, true, '退避期应标 cached');
    assert.ok(second.retryAfterMs > 0, '要给出还要等多久');
    assert.equal(calls.detail, before, '退避期内不许再打详情接口');
  });
});

test('⑧ want=meta 不拉发行列表', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [{ id: 1, name: 'A', type: '专辑', publishTime: 1, size: 1, picUrl: '' }] },
  }, async ({ api, calls }) => {
    const res = await api.handle(new URLSearchParams({ name: '陶喆', want: 'meta' }));
    assert.equal(res.ok, true);
    assert.equal(calls.album, 0, 'want=meta 不许去打发行接口');
    assert.deepEqual(res.releases, [], 'meta 请求不返回发行列表');
  });
});

test('⑨ 缺参返回 BAD_REQUEST', async () => {
  await withApi({}, async ({ api, calls }) => {
    const res = await api.handle(new URLSearchParams({}));
    assert.equal(res.ok, false);
    assert.equal(res.error, 'BAD_REQUEST');
    assert.equal(calls.search + calls.detail + calls.album, 0, '缺参不许打任何接口');
  });
});

test('⑩ 「都不是」解绑态：永不再自动抓', async () => {
  await withApi({}, async ({ api, store, calls }) => {
    store.pinArtistMeta('陶喆', '', ''); // 用户点了「都不是」
    const res = await api.handle(new URLSearchParams({ name: '陶喆' }));
    assert.equal(res.ok, true);
    assert.equal(res.unbound, true, '解绑态要能被页面识别');
    assert.equal(res.avatar, '');
    assert.equal(calls.search + calls.detail + calls.album, 0, '解绑后一次网都不该打');
  });
});

test('⑪ 重名纠正后按钉住的 id 取，不再回检索', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 31213543, name: '陶喆', musicSize: 2, albumSize: 0 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [] },
  }, async ({ api, store, calls }) => {
    store.pinArtistMeta('陶喆', '5196', '陶喆');
    const res = await api.handle(new URLSearchParams({ name: '陶喆', want: 'meta' }));
    assert.equal(res.ok, true);
    assert.equal(res.artistId, '5196', '必须用用户钉住的 id');
    assert.equal(res.resolvedFrom, 'cache', '钉住的 id 属于缓存身份，不该再走名字检索');
    assert.equal(calls.search, 0, '钉住后不许再检索');
  });
});

test('⑬ 本地专辑名匹配：全等与宽松两档都算「在库」', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: {
      5196: [
        { id: 1, name: '叶惠美', type: '专辑', publishTime: 1000, size: 10, picUrl: '' },
        { id: 2, name: 'Born To Die (Deluxe Version)', type: '专辑', publishTime: 2000, size: 10, picUrl: '' },
        { id: 3, name: '范特西', type: '专辑', publishTime: 3000, size: 10, picUrl: '' },
      ],
    },
  }, async ({ api }) => {
    const sp = new URLSearchParams([['name', '陶喆'], ['album', '叶惠美'], ['album', 'Born To Die – Paradise Edition (Special Version) [Explicit]']]);
    const res = await api.handle(sp);
    const byId = {};
    res.releases.forEach((r) => { byId[r.id] = r; });
    assert.equal(byId['1'].inLibrary, true, '全等应判在库');
    assert.equal(byId['2'].inLibrary, true, '去括号/破折号后应判在库（实测那两个长名就是这个情况）');
    assert.equal(byId['3'].inLibrary, false, '库里没有的必须是未在库');
    assert.equal(res.localUnmatched.length, 0, '两张本地专辑都对上了');
  });
});

test('⑭ 匹配不上的本地专辑不会被丢掉：进 localUnmatched 而不是消失', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [{ id: 1, name: '叶惠美', type: '专辑', publishTime: 1000, size: 10, picUrl: '' }] },
  }, async ({ api }) => {
    const sp = new URLSearchParams([['name', '陶喆'], ['album', '叶惠美'], ['album', '我瞎写的专辑名']]);
    const res = await api.handle(sp);
    assert.deepEqual(res.localMatched, ['叶惠美']);
    assert.deepEqual(res.localUnmatched, ['我瞎写的专辑名'], '对不上的要原样带回来，页面据此仍然显示它');
  });
});

test('⑮ 「在库」标记不写回缓存：换一个本地库仍复用同一次抓取', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [{ id: 1, name: '叶惠美', type: '专辑', publishTime: 1000, size: 10, picUrl: '' }] },
  }, async ({ api, store, calls }) => {
    const first = await api.handle(new URLSearchParams([['name', '陶喆'], ['album', '叶惠美']]));
    assert.equal(first.releases[0].inLibrary, true);

    const before = calls.detail;
    const second = await api.handle(new URLSearchParams([['name', '陶喆'], ['album', '完全不同的专辑']]));
    assert.equal(second.releases[0].inLibrary, false, '换本地库后标记必须重算');
    assert.equal(calls.detail, before, '同一位艺人不应因为换了参数就重新抓一遍');
    // 落库的发行里不许带 inLibrary（缓存只存平台原始数据）
    const row = store.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(Object.prototype.hasOwnProperty.call(row.releases[0], 'inLibrary'), false, '缓存不得被本地标记污染');
  });
});

test('⑯ handlePin：钉住 / 都不是 / 恢复自动三条出口', async () => {
  await withApi({
    artistsByKeyword: { 陶喆: [{ id: 5196, name: '陶喆', musicSize: 407, albumSize: 31 }] },
    detailById: { 5196: TAO },
    albumsById: { 5196: [] },
  }, async ({ api, store }) => {
    // 先抓一次，落身份与内容
    await api.handle(new URLSearchParams({ name: '陶喆', want: 'meta' }));
    assert.equal(store.readArtistMeta(['陶喆']).records['陶喆'].avatarUrl, TAO.avatar.replace(/^http:/, 'https:') + '?param=200y200');

    // ① 钉到另一位
    const pinned = await api.handlePin({ name: '陶喆', artistId: '31213543', artistName: '陶喆' });
    assert.equal(pinned.ok, true);
    let row = store.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(row.pinned, true);
    assert.equal(row.resolvedId, '31213543');
    assert.equal(row.avatarUrl, '', '换身份必须清旧头像');

    // ② 都不是：解绑但保持冻结
    const none = await api.handlePin({ name: '陶喆', artistId: '' });
    assert.equal(none.ok, true);
    row = store.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(row.resolvedId, '');
    assert.equal(row.pinned, true, '「都不是」之后不许再自动猜');

    // ③ 恢复自动：解冻
    const reset = await api.handlePin({ name: '陶喆', reset: true });
    assert.equal(reset.ok, true);
    row = store.readArtistMeta(['陶喆']).records['陶喆'];
    assert.equal(row.pinned, false, '恢复自动后应重新可猜');
  });
});

test('⑰ handlePin：缺名与无 store 都如实报错，不静默成功', async () => {
  await withApi({}, async ({ api }) => {
    const bad = await api.handlePin({ artistId: '1' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'BAD_REQUEST');
  });
  // 无 store：用一份拿不到缓存实例的实例验证
  const noStore = createArtistEnrichApi({
    search: async () => ({ body: { code: 200, result: { artists: [] } } }),
    artistDetail: async () => ({ body: { code: 404 } }),
    artistAlbum: async () => ({ body: { code: 404 } }),
    getStore: () => null,
    now: () => NOW,
    log: () => {},
  });
  const res = await noStore.handlePin({ name: '陶喆', artistId: '1' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'STORE_UNAVAILABLE', '没有库就明说，不许假装钉住了');
});

test('⑱ handleRelease：按发行 id 取专辑与曲目；缺 id 与上游异常都如实报错', async () => {
  await withApi({
    album: async (params) => ({
      body: {
        code: 200,
        album: { id: Number(params.id), name: '黑色柳丁', picUrl: 'http://p/2.jpg', publishTime: 1100000000000, size: 12, type: '专辑', artist: { name: '陶喆' } },
        songs: [
          { id: 11, name: '黑色柳丁', ar: [{ name: '陶喆' }], dt: 240 },
          { id: 12, name: '今天晚间新闻', ar: [{ name: '陶喆' }], dt: 300 },
        ],
      },
    }),
  }, async ({ api }) => {
    const res = await api.handleRelease(new URLSearchParams({ id: '12345' }));
    assert.equal(res.ok, true);
    assert.equal(res.album.name, '黑色柳丁');
    assert.equal(res.album.picUrl, 'https://p/2.jpg', '封面要升 https');
    assert.equal(res.album.artist, '陶喆');
    assert.equal(res.songs.length, 2);
    assert.equal(res.songs[0].index, 1, '序号从 1 起');
    assert.equal(res.songs[0].artist, '陶喆');
    assert.equal(res.songs[1].duration, 300);

    const bad = await api.handleRelease(new URLSearchParams({}));
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'BAD_REQUEST');
  });
  // 上游非 200：如实报错，不给空壳
  await withApi({ album: async () => ({ body: { code: 460 } }) }, async ({ api }) => {
    const res = await api.handleRelease(new URLSearchParams({ id: '1' }));
    assert.equal(res.ok, false);
    assert.equal(res.error, 'RISK_CONTROL');
  });
});

test('⑫ 接入面：server 挂上路由与注入点，main 把 store 提供者递进去', () => {
  const repo = path.join(__dirname, '..');
  const serverSource = fs.readFileSync(path.join(repo, 'server.js'), 'utf8');
  const mainSource = fs.readFileSync(path.join(repo, 'desktop', 'main.js'), 'utf8');

  // 依赖：artist_album 必须真的被 import，否则运行时字段全空（这是最隐蔽的接错法）。
  assert.match(serverSource, /const artist_album = neteaseApiFn\('artist_album'\)/);
  // 路由分支必须在请求分发里，且走聚合实例。
  assert.match(serverSource, /if \(pn === '\/api\/artist\/enrich'\)[\s\S]{0,200}artistEnrich\.handle\(url\.searchParams\)/);
  // 写入口必须是 POST 且真的读体（批E-3c），不许退化成一个 GET 副作用。
  assert.match(serverSource, /if \(pn === '\/api\/artist\/pin'\)[\s\S]{0,200}req\.method !== 'POST'[\s\S]{0,200}artistEnrich\.handlePin\(await readRequestBody\(req\)\)/);
  // 发行清单路由（批E-4c）必须挂上，且真的调 handleRelease。
  assert.match(serverSource, /if \(pn === '\/api\/artist\/release'\)[\s\S]{0,200}artistEnrich\.handleRelease\(url\.searchParams\)/);
  // album 接口必须真的注进去（不注入的话发行页永远取不到曲目）。
  assert.match(serverSource, /const netease_album = neteaseApiFn\('album'\)/);
  assert.match(serverSource, /album: netease_album,/);
  // 注入面必须导出，否则主进程没法把 store 递进来。
  assert.match(serverSource, /module\.exports\.setArtistMetaStoreProvider = setArtistMetaStoreProvider/);
  // 主进程必须在 server 就绪后注入提供者（缺这一步＝缓存永远不生效，但路由看起来正常）。
  assert.match(mainSource, /localServer\.setArtistMetaStoreProvider\(\(\) => \{[\s\S]{0,160}getLocalLibraryStore\(\)/);
});
