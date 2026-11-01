# 艺人信息抓取（artist metadata enrichment）设计

- 日期：2026-11-01
- 状态：待主人确认（本文件不含实现）
- 前置：`docs/superpowers/specs/2026-10-18-local-music-library-design.md`（资料库三轴）、
  `docs/superpowers/plans/2026-10-26-mlib-detail-modal.md`（批D 详情两形态）

## §0 决策记录（主人 2026-11-01 定）

| # | 岔口 | 选定 | 含义 |
|---|---|---|---|
| 1 | 抓取范围 | **B** | 头像 + 简介 + **发行分区**（专辑/Single/EP） |
| 2 | 专辑口径 | **A+** | 默认只列已收藏；底部一行「还有 N 张未收藏」可展开 |
| 3 | 缓存落点 | **A** | SQLite 新表 `artist_meta` |
| 4 | 触发时机 | **B** | 打开详情即抓 + 空闲后台慢慢补艺人墙头像 |

不在本轮：相似艺人（实测 `simi_artist` 返回 code 301「未登录」，做不到）。

### §0.1 追加决策（主人 2026-11-01 第二次回复）

| 项 | 选定 | 落点 |
|---|---|---|
| 后台单次会话补墙上限 | **80 位**（原设计建议 40） | §6 |
| 「不是这位艺人」手动纠正入口 | **要做** | §2.4 第 5 条、§5.5 |
| 艺人详情页左贴边 592px 缺陷 | **本轮先补** | §11（已落地） |

## §1 范围与非范围

**范围内**
1. 本地曲目 → 网易云艺人的身份解析（名字→id，含确定性选条与手动纠正）。
2. 服务端聚合路由，一次拿到头像/简介/事实/发行列表。
3. SQLite 新表 `artist_meta` + 主进程三个方法（读/写/标记失败）。
4. 艺人详情页三件套：头像、简介（含来源行）、发行分区；底部「未收藏」展开区。
5. 艺人墙空闲后台补头像（带开关与限额）。

**范围外（明确不做，另行立项）**
- **线上点赞 / 导入歌单并进资料库的数据面**。当前 `public/js/modules/04-shelf/14-mlib-seam.js:54`
  `getTracks()` 只返回 `getLocalLibraryTracks()`（本地文件），`getPlaylists()` 在 `:66-69` 直接返回空数组
  并注释「本地自建歌单尚未接入」。这是取数面改造，与本设计的抓取层解耦，可独立验收。
  但本设计的**身份层按「两源共存」预留**，见 §2.3。
- 相似艺人、艺人 MV、粉丝数、艺人订阅。

## §2 数据来源与身份解析

### §2.1 三条可用通道（2026-11-01 实测，匿名无 cookie）

| 通道 | 入参 | 实测 | 用途 |
|---|---|---|---|
| `search` type=100 | `keywords` | code 200，6 候选；「陶喆」命中 `5196/m407/a30` 与 `31213543/m2/a0` | 名字→id |
| `artist_detail` | `id` | code 200；avatar / briefDesc(674 字) / musicSize / albumSize | 头像 + 简介 |
| `artist_album` | `id, limit, offset` | code 200；31 条，字段含 `type`(专辑\|Single\|EP)、`publishTime`、`size`、`picUrl` | 发行分区 |

不可用：`artists` 批量（三种入参全 code 400）、`simi_artist`（code 301 未登录）。
故**没有批量接口，头像只能逐个取**——这是 §6 限额设计的直接原因。

### §2.2 已装依赖

`NeteaseCloudMusicApi` 已含 `artist_detail` / `artist_album` / `artist_songs` / `artist_top_song` / `artists` / `simi_artist`。
`server.js:31` 已 import `artist_detail`。本设计需新增 import：`artist_album`。

### §2.3 身份优先级（关键：名字检索是**降级路径**）

| 顺序 | 来源 | 证据 |
|---|---|---|
| ① 已有平台身份 | 线上曲目经 `songAccountStateKey` 得 `netease:<songId>`；搜索结果自带 `artistId` | `05-playback/06-track-detail-lyrics-actions.js:1258`、`server.js:2176` |
| ② 本地↔在线匹配缓存 | `stellaflix-local-online-match-v1` 快照保留 `artists` 前 6 位 | `05-playback/03c-local-online-match.js:7`、`05-playback/09-queue-snapshot-autoplay.js:12` |
| ③ 名字检索 | 本地曲目无平台 id，只能回查 | `14-mlib-seam.js:35` `local-artist:<归一艺名>` |

本轮只做 ③（①② 随线上曲目进资料库才有对象），但**接口保留 `id` 入参**，将来直取不返工。

### §2.4 名字→id 选条规则（必须确定化）

1. 归一：`NFKC` → 去首尾与中间空白 → 转小写 → `&`/`、`/`与` 统一。
2. **只接受归一后与本地艺名全等**的候选（模糊名一律丢弃）。
3. 多条全等 → `musicSize` 降序 → `albumSize` 降序 → `id` 数值升序（纯数字裁决，不依赖返回顺序）。
4. 门槛：`musicSize < 5 && albumSize < 1` ⇒ 判 `uncertain`，**不采用、不显示**（挡「小陶喆」这类粉丝号）。
5. 手动纠正：详情页给「不是这位」入口，写 `pinned=1`，此后不再被自动改写。（主人已定：要做，见 §5.5）
6. **多艺人拼接名要先拆再查**（实测必需）：本地标签常写成 `梨冻紧 & Wiz_H张子豪` 这种拼接串，
   按整串检索命中 **0 条候选**。规则：先按 `&` `、` `,` `/` `;` `feat.` `ft.` 拆成单元逐个检索，
   任一单元解析成功即采用；专辑归属取所有成功单元该艺人的并集。

## §3 服务端：一条聚合路由

### §3.1 挂载方式

新建根模块 `artist-enrich-api.js`（与 `agent-api.js` / `daily-hot-api.js` 同级），
`server.js` 只加两行：顶部 require + 请求分发处一个分支。**不改 server.js 大块逻辑。**

### §3.2 契约

```
GET /api/artist/enrich?name=<艺名>&id=<artistId>&want=meta|releases|all&refresh=1
```

返回（字段名锁定，前后端共用）：

```js
{
  ok: true,
  resolvedFrom: 'id' | 'cache' | 'name',   // 本次 id 是怎么来的
  artistId: '5196',
  name: '陶喆',
  avatar: 'https://p4.music.126.net/...?param=200y200',  // 恒 https + 尺寸后缀
  brief: '...',                                          // 拿不到就是空串
  facts: { musicSize: 407, albumSize: 31 },
  releases: [ { id, name, type, publishTime, size, picUrl } ],  // want=meta 时为空数组
  uncertain: false,       // 选条命中门槛但仍有歧义时为 true，前端不显示头像
  cached: false,          // 是否来自 artist_meta
  fetchedAt: 1730000000000
}
```

失败：`{ ok:false, error:'NOT_FOUND'|'NETWORK'|'RISK_CONTROL'|'DB', artistId:'' }`，HTTP 仍 200
（前端按 `ok` 分支，不靠状态码判断业务语义——与既有 `apiJson` 口径一致）。

### §3.3 内部流程

```
1. 取缓存：artist_meta[key]；未过期且 !refresh → 直接返回 (cached:true)
2. 定 id：入参 id > pinned > 缓存 resolved_id（未过期）> search type=100 + §2.4 选条
3. 抓：artist_detail(id) [ + artist_album(id) 当 want 含 releases ]
4. 归一：http→https、avatar 加 ?param=200y200、brief 去首尾空白截断 800 字、
         releases 按 publishTime 降序
5. 落库：writeArtistMeta；失败写 fail_count+1，不阻断返回
```

**同进程直写 SQLite**：`server.js` 由 `desktop/main.js` 在同一主进程 `require`，
store 通过注入访问（仿 `setLocalFileAuthorizer` 的既有做法）。不新增 IPC 往返。

### §3.4 已实现的落点（批E-2，2026-11-01）

| 文件 | 改动 |
|---|---|
| `artist-enrich-api.js`（新，根目录，同 `agent-api.js` 惯例） | `createArtistEnrichApi(deps)` + 纯函数 `normalizeArtistName` / `splitArtistNames` / `pickArtistCandidate` / `withSizeSuffix` / `upgradeHttps`；TTL 常量、门槛、上限全在文件头集中声明 |
| `server.js` | +1 行 `const artist_album = neteaseApiFn('artist_album')`；+1 处实例化与 `artistMetaStoreProvider`；+1 个分发分支（紧邻 `/api/artist/detail`）；+1 行 `module.exports.setArtistMetaStoreProvider` |
| `desktop/main.js` | server 就绪、注入授权门之后，注入 `() => getLocalLibraryStore()` |

实现时相对 §3.2 的两处收紧（不改契约，只补语义）：

1. **`uncertain` 时不下发 `artistId`、不取详情、不出头像**，只带 `candidates` 前 6 位供「不是这位」纠正
   —— 与 §2.4 第 4 条「判 uncertain，不采用、不显示」对齐。
2. **解绑态**（`pinned=1` 且 `resolvedId=''`）返回 `unbound:true`，且**一次网都不打**。
3. 负缓存命中时返回 `retryAfterMs`，让前端能显示「稍后重试」而不是死等。

## §4 存储：`artist_meta` 新表

```sql
CREATE TABLE IF NOT EXISTS artist_meta (
  key                  TEXT PRIMARY KEY,          -- 归一艺名（与本地轴同一套归一）
  resolved_id          TEXT NOT NULL DEFAULT '',
  resolved_name        TEXT NOT NULL DEFAULT '',
  avatar_url           TEXT NOT NULL DEFAULT '',
  brief                TEXT NOT NULL DEFAULT '',
  music_size           INTEGER NOT NULL DEFAULT 0,
  album_size           INTEGER NOT NULL DEFAULT 0,
  releases_json        TEXT NOT NULL DEFAULT '',
  meta_fetched_at      INTEGER NOT NULL DEFAULT 0,
  releases_fetched_at  INTEGER NOT NULL DEFAULT 0,
  fail_count           INTEGER NOT NULL DEFAULT 0,
  last_fail_at         INTEGER NOT NULL DEFAULT 0,
  fail_code            TEXT NOT NULL DEFAULT '',
  pinned               INTEGER NOT NULL DEFAULT 0,
  updated_at           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_artist_meta_updated ON artist_meta(updated_at);
```

- 追加进 `desktop/local-library-store.js` 的 `SCHEMA_STATEMENTS`（`:268` 起的数组）：
  老库下次打开自动建表，**无需迁移脚本**（`CREATE TABLE IF NOT EXISTS`，已由 `tests/artist-meta-store.test.js` ⑧ 实测）。
- 不复用 `meta` 表：该表 `:269` 只有建表语句，全文件零读写代码，复用等于另写一套且语义含糊。

**store 新增方法**（名字即 preload 暴露名，照 `desktop/preload.js:82-92` 的命名惯例）

| 方法 | 作用 |
|---|---|
| `readArtistMeta(keys)` | 批量读，返回 `{ok, records:{key:record}}`；缺键不占位（调用方按缺键判「待补」） |
| `writeArtistMeta(records)` | **合并式** upsert：只覆盖显式给出的字段，未给的一律留旧值 |
| `pinArtistMeta(key, artistId, name)` | 冻结/改写身份；`artistId=''` ＝「都不是」解绑，`pinned` 仍为真 |
| `markArtistMetaFail(key, code)` | `fail_count+1`、记 `last_fail_at`/`fail_code`，**不动身份与内容列** |
| `clearArtistMeta()` | 清空（设置页用） |

> 原设计里的 `listArtistMetaCursor` **不实现**：后台补墙的艺人清单本来就由读层给（`07-mlibreadlayer`
> 的 artists 轴），一次 `readArtistMeta(全部键)` 做差集即可，多一个游标接口只增加状态面。

**合并式写入是硬要求**：头像/简介（30 天 TTL）与发行列表（7 天 TTL）分开抓、分开刷新，
任何一方单独写回都不许把另一方抹掉——这是 ReplayGain「轻量快照写回抹掉 extra」教训的同型问题，
已由 `tests/artist-meta-store.test.js` ③ 守卫，并以 MUTANT-2 证伪过（把旧值继承去掉，该用例立刻红）。

**TTL（调用侧常量，不写库）**
- 头像/简介：30 天
- 发行列表：7 天
- 负缓存（`fail_count>0`）：6 小时起，按 `fail_count` 指数退避，上限 7 天

## §5 渲染：艺人详情页三件套

### §5.1 DOM 增量（`public/index.html:340-348`）

```html
<div id="mlib-view-detail">
  <button id="mlib-detail-back">…</button>
  <div id="mlib-detail-head"></div>
  <div id="mlib-detail-sections"></div>   <!-- 新增：发行分区 -->
  <div id="mlib-detail-more"></div>       <!-- 新增：「还有 N 张未收藏」展开区 -->
  <div id="mlib-detail-tracks"></div>
</div>
```

两枚新节点默认空、零高度，对既有专辑/歌单轴（走弹窗）**无布局影响**；
艺人轴（全屏）才填充。

### §5.2 分区归桶

- 已收藏的专辑：来自本地 `albumsFromTracks`（`07-mlib-readlayer.js:14`），按归一专辑名去线上 `releases` 里找对应条目，用它的 `type` 决定归 专辑/Single/EP。
- **匹配不上 type 的本地专辑一律归「专辑」**，并加「仅本地」标记——不猜类型。
- 未收藏 = `releases` 里没被任何本地专辑匹配上的条目。`N = releases.length − 匹配数`。

### §5.3 底部总览行（原「还有 N 张未收藏」，实测后改口径）

**原设计与实测冲突**：真实曲库里每位艺人的线上发行数是 **35～100 张**（详见 §12），
按「未收藏 = 全量 − 已收藏」会得出「你还差 594 张」这种荒谬文案——用户只收藏了 1 首歌的艺人，
凭什么被提示还差 62 张。**差额叙事只适用于流媒体，不适用于资料库。**

改为**陈述事实，不做差评**：

- 文案：`共 62 张发行 · 你收藏了 1 张`（`已收藏 = 0` 时写 `共 62 张发行`）
- 点击展开内联列表，不跳页、不弹窗。
- 展开后：已收藏的条目标「在库」角标并排在最前，其余按发行时间降序。
- 已收藏条目的播放动作：走本地；未收藏条目**不合成播放地址**（沿用 `14-mlib-seam.js:6` 硬契约），
  只给「在线收听」入口，能不能播由音源决定。

> 该改动是主人「A+」决策在真实数据下的必要修正，不改变「默认只列已收藏 + 可展开」的形态。

### §5.4 头部的 `avatar` 与 `brief`

复用现有 `artistArt(card, hero)`（`08-mlib-page.js:111`）三级兜底：`meta.avatar` 有值才挂 `img`，
加载失败 `error` 事件移除 img 露出首字母。**不需要新兜底逻辑，只需把 avatar 喂进去。**
简介区结构逐字对齐参照库 `public/index.html:405-409` 的 `来源: X` / `查看条目` / `展开` 三段。

### §5.5 「不是这位艺人」纠正入口（主人已定要做）

- 位置：艺人详情 hero 的简介区下方，一行极小号文字按钮 `不是这位艺人？`，
  **只在 `resolvedFrom` 为 `name` 或 `uncertain` 时出现**（靠 id/缓存命中的不需要纠正）。
- 交互：点击后列出本次检索的前 6 个候选（名字 + 「N 首歌」量级），选中其一即
  `pinArtistMeta(key, id, name)`，立刻重抓该 id 并重绘；
  另给一项「都不是」，写入 `pinned=1, resolved_id=''` —— 此后这位艺人**永不再自动抓取**，只显示首字母。
- 不可用：`pinned=1 && resolved_id===''` 时该行的纠正入口仍在，用于反悔解绑。
- 断言口径：pin 后 `writeArtistMeta` 不得覆盖 `resolved_id`（§4 已写），需一条往返测试。

### §5.6 落地进度（2026-11-01）

**已完成 · 批E-3a**

| 项 | 落点 |
|---|---|
| DOM 两枚容器 | `public/index.html`：`#mlib-detail-sections` / `#mlib-detail-more`，同序进假 DOM 壳（`tests/helpers/mlib-fake-dom.js`） |
| 抓取接入 | `08-mlib-page.js`：`ensureArtistEnrich` 仅在打开详情时发一次；页面内 30 分钟缓存含失败结论（防失败风暴） |
| hero 头像 | 复用 `artistArt` 三级兜底，只把 `enrich.avatar` 喂进 `meta.avatar`；**绝不拿 `e.cover` 冒充** |
| 事实行 | 艺人轴补「N 张专辑」，口径＝本地曲目里出现过的专辑名去重（与参照库「只用本地关联数量」一致） |
| 简介 | 来源行「来源: 网易云音乐」+「查看条目」+ 正文 4 行折叠 + 超 120 字给「展开」 |
| 总览行 | 「共 N 张发行 · 你收藏了 M 张」（陈述式，见 §5.3） |
| 列对齐 | 新容器同样 `max-width:1240; margin:0 auto`，否则 592px 错位会复现 |

**过程中撞到的两处既有契约（已按它们的口径改，不是绕过）**

1. `tests/mlib-page-playback.test.js` 的源码守卫「页面模块不监听任何事件」——我最初给展开钮挂了
   `addEventListener`，判红。改为页面层只导出 `toggleArtistBio(btn)`，由 `09-mlib-bindings.js`
   的唯一 click 委托路由（`ARTIST_BIO_TOGGLE_SELECTOR` → `callPageAction('toggleArtistBio')`）。
2. `tests/mlib-bindings-contract.test.js` 守卫「绑定层不得出现轴名/卡文案字面量」——我注释里写了「艺人」
   二字被判红。注释改措辞后通过（0 处命中）。**这两个守卫不许放宽，只能改实现。**

**已完成 · 批E-3b（发行分区与展开区）**

| 项 | 落点 |
|---|---|
| 服务端匹配 | `artist-enrich-api.js` 新增 `looseAlbumName` + `decorateReleases`；路由接重复参数 `album=…`，每条发行多带 `inLibrary`，并回 `localMatched` / `localUnmatched` |
| 归一规则只一份 | 全等 → 宽松（去括号段 / 去碟号 / 破折号取主名）。**页面不复制这套规则**，只消费布尔标记 |
| 标记不入缓存 | 「在库」按请求现算；`artist_meta` 里存的永远是平台原始发行（换本地库照样复用同一次抓取，已测） |
| 分区 | 专辑 / Single / EP 固定顺序；空分区不渲染；认不出的 `type` 归「专辑」，不发明新分类 |
| 收起/展开 | 收起只列 `inLibrary`；展开追加未在库（已收藏排前）。总览行右侧「查看全部 / 收起」 |
| 匹配失败不丢内容 | `localUnmatched` 的本地专辑照常渲染，归「专辑」并标「仅本地」 |
| 交互归属 | 展开钮仍由 09 唯一 click 委托路由到 `toggleArtistReleases`，页面层零监听 |

**已知缺口（有意留到下一批）**：发行卡目前只做展示，点了不进专辑详情。
从艺人详情点进某张专辑需要新的意图分支并解决「轴从哪来」的判定口径（09 的 `currentAxis()` 读 body 类，
在艺人详情里会得到 artists），单独一批处理，不在本批硬塞。

**已完成 · 批E-3c（「不是这位艺人」纠正入口）**

| 项 | 落点 |
|---|---|
| 写入口 | 新路由 `POST /api/artist/pin`（`{name, artistId}` / `{name, artistId:''}` / `{name, reset:true}`），写操作不用 GET |
| 入口显隐 | 只在 `resolvedFrom==='name'` / `uncertain` / `unbound` / `pinned` 时出现——前两者要能纠正，后两者要能反悔 |
| 候选面板 | 列服务端回的前 6 位（带「N 首歌」量级，重名时靠量级认人）+「都不是，以后别再猜」+「恢复自动匹配」 |
| 换人清内容 | `pinArtistMeta` 检测身份变化即清空 avatar/brief/releases/TTL —— 否则新身份会顶着上一位的头像 |
| 解冻清内容 | `unpinArtistMeta` 连 `fail_count` 一起清，否则解冻后立刻被退避挡住 |
| 选完必重抓 | 页面层删掉该艺人的页面缓存再重抓，不会残留旧结论 |
| 交互归属 | 两颗选择器（`.stella-mlib-pin-open` / `[data-mlib-pin-pick]`）仍由 09 唯一 click 委托路由，页面层零监听 |

**已完成 · 批E-4（后台补墙 + 开关 + 限额）**

| 项 | 落点 |
|---|---|
| 触发 | 艺人轴渲染完 → `requestIdleCallback`（无则 2s 定时）；同刻只排一次 |
| 限额 | 上限 80 / 并发 2 / 连续失败 3 停整轮，全部为文件头常量，且可由 `stellaMlibWarm.status()` 读到 |
| 只补头像 | 走 `want=meta`（省一半负载），拿到后**就地**给网格卡换图，不重排整墙 |
| 结论去重 | 成功与失败都写页面缓存；失败过的名字下一轮不再被挑到（防慢速重试风暴） |
| 开关 | `localStorage['stellaflix-mlib-artist-warm-v1']`＝`on`/`off`，默认开；无 localStorage 时回落内存标志（隐私模式仍可关） |
| 可编程面 | `window.stellaMlibWarm = { isEnabled, setEnabled, status, runNow }` |

**已知缺口**：开关目前只有可编程面，**没有 UI 挂点**。放置位置需主人定（不急，但公开分发前必须补上）。

### §6.1 开关 UI 落点（主人 2026-11-01 定：方案 A）

放进控制台「视觉控制台 → 本地缓存」下面的新分区「联网补全」（`public/index.html` 的
`#artist-warm-panel`）：

| 元素 | 行为 |
|---|---|
| `#artist-warm-state` | 三态：`已开启` / `已关闭` / `不可用`（执行体未加载时） |
| `#artist-warm-toggle` | 按钮文案随状态反向写：开着显示「关闭」、关着显示「开启」 |
| `#artist-warm-run` | 「立即补一轮」；**关闭态直接禁用且点不动**（否则「关闭」形同虚设） |

- 控制台模块（`07-fx/08-cache-storage-settings.js`）只转调 `window.stellaMlibWarm`，
  **不复制任何抓取判断**（`tests/cache-settings-artist-warm-toggle.test.js` ⑦ 钉住这一点）。
- `refreshStellaflixCacheSettings()` 每次刷新占用时顺带对齐开关状态，避免用户在别处改过后面板显示过期。
- 两枚钮走内联 `onclick`，故函数显式挂到 `window`（块内 function 靠 Annex B 泄漏不可靠）。

## §6 后台预热（决策 4=B）的边界

**这是本设计唯一有对外影响的部分，参数必须在码里写死并可见。**

| 参数 | 建议值 | 理由 |
|---|---|---|
| 触发条件 | 艺人轴已渲染 + `requestIdleCallback` 空闲 2s + 有网 | 不与首屏抢带宽 |
| 并发 | **2** | 参照库用 8 是「登录后一次性抓 372 位」，我们不抢带宽也不撞风控 |
| 单次会话上限 | **80 位**（主人 2026-11-01 定） | 实测曲库只有 10 位艺人（§12），当前库一轮就跑完；80 是为将来曲库变大预留 |
| 失败退避 | 单条 30s；连续 3 次失败暂停整轮 | 风控前置刹车 |
| 抓取内容 | **只 avatar + brief**，不抓 releases | 省一半请求；releases 只在打开详情时取 |
| 开关 | 控制台「补全艺人头像」，默认开，可关 | 见 §8 |
| 身份来源 | 先查 §2.3 ②匹配缓存拿 id，命中就跳过检索 | 省一次请求 |

## §7 失败模式与降级

| 失败 | 表现 | 兜底 |
|---|---|---|
| 无网络 | 请求抛错 | 负缓存 + 全链降级首字母，**零报错零阻塞** |
| 风控 460/301 | code 非 200 | 记 `fail_count`，指数退避，不重试打爆 |
| 重名 | 头像张冠李戴 | §2.4 门槛 + `uncertain` 不出图 + 手动 pin |
| 接口改签名 | 字段全空 | 契约测试用固定 fixture，不依赖真实网络 |
| 表不存在（老库） | 读写抛错 | `IF NOT EXISTS` 自动建；方法内 try/catch 返回 `{ok:false}` |
| 后台把用户带宽跑满 | 用户抱怨 | 并发 2 + 会话上限 40 + 开关 |

## §8 红线与合规（必须显式说明）

1. **后台自动向第三方发请求**：公开发行后，每个用户只要打开资料库艺人轴，程序就会自动访问
   `music.163.com`。这是行为改变，必须：① 控制台可关；② 首次触发时有一行明示。
   **不得默认静默。**
2. 只发送艺名字符串，**不带 cookie、不带登录态、不带任何用户标识**。
3. 遵守 §2.4 门槛，宁可没头像，不许挂错人的照片。

## §9 验收口径

**已落地（批E-1 / 批E-2）**

| 文件 | 覆盖 | 结果 |
|---|---|---|
| `tests/artist-meta-store.test.js` | 建表落盘 / 字段往返 / 合并写 / pinned 冻结 / 解绑 / 失败自增 / 清空 / 老库自动补表 | 8/8 |
| `tests/artist-enrich-api.test.js` | 选条裁决 / 量级门槛 / 拆多艺人 / https+尺寸幂等 / 发行归一与排序去重 / TTL 缓存 / 负缓存退避 / want=meta / 缺参 / 解绑 / 钉住优先 / 接线守卫 | 12/12 |

两套均做过变异证伪（各自打掉单条用例后立即还原，md5 双向一致）：
MUTANT-1 摘 frozen → ④红；MUTANT-2 发行不继承 → ③红；MUTANT-A 摘门槛 → ②红；
MUTANT-B 不拆名 → ③红；MUTANT-C 关退避 → ⑦红；MUTANT-D 摘导出 → ⑫红。

**仍需真机（批E-3 之后）**

1. 打开陶喆详情：头像、简介、三分区、总览行均出现。
2. 断网打开：首字母占位，控制台零报错。
3. 关掉开关：后台不再发请求（用 server 日志计数证明）。
4. 断言一律「是什么」，不断言「在第几个」（项目铁律）。

## §10 开放问题（仍需主人裁定）

1. **是否保留「全部歌曲」平铺列表**？本地曲库里有大量无专辑标签的散曲，只靠发行分区会让它们不可达。
   建议：保留，作为最后一个分区「全部歌曲」。
2. **本地专辑名与线上发行名的匹配口径**：本设计用「归一后全等」，不做模糊匹配（模糊必然误配）。
   代价是本地标签写得随意时匹配不上，会被算进「未收藏」。是否接受？
3. **批C/批D 仍未提交**（HEAD `f6f4837`）。本设计会继续改 `08-mlib-page.js` 与 `music-library.css`。
   建议先提交批C/批D 再开工，否则两次改动会混在同一份 diff 里。

已答（本文件不再列为待定）：后台会话上限 = 80（§6）；纠正入口 = 要做（§5.5）。

## §11 已落地：艺人详情页列错位修复（2026-11-01）

**缺陷**：`#mlib-detail-head` 与 `#mlib-detail-tracks` 只有 `max-width:1240px`，漏 `margin` 自动，
宽窗口下左贴滚动容器内边距，与 `#mlib-grid-wrap`（`max-width:1240; margin:0 auto`）不在同一列。

**改动**（`public/css/music-library.css`，三处 + 注释）

```css
#mlib-detail-head   { max-width: 1240px; margin: 0 auto }
#mlib-detail-tracks { margin: 26px auto 0; max-width: 1240px }  /* 原 margin-top:26px，改四值写法保住上边距 */
#mlib-detail-back   { margin-left: max(0px, calc((100% - 1240px) / 2)); margin-bottom: 18px }
```

第三处是前两处的**连带必改项**：返回钮是详情头的前一个兄弟节点、`display:inline-flex` 在流中，
补列的改动会让它单独留在滚动容器内边距处（实测 L56 vs 列左缘 L648），看起来更歪。
参照库里它在 `.mlib-artist-detail` 内、后者包在 `.mlib-section{max-width:1240;margin:auto}` 里
（参照 `index.css:2938` / `1853-1856`），所以天然落在列左缘；我们这层没有 1240 包裹层，
故用同一个偏移公式补齐。列宽小于 1240 时 `max(0px,…)` 归零，回到内边距位。

**实测**（Edge headless `--dump-dom`，夹具 `.scratch/mlib-center-probe.html` + 跑批 `.scratch/mlib-center-run.js`，
结构逐字取自 `public/index.html:331-348`；详情头/曲目表/返回钮与网格包裹层同帧量，`@L` = 左边缘）

| 视口 | 改前 网格 | 改前 详情头/曲目表 | 差值 | 改前 返回钮 | 改后 全部五项 |
|---|---|---|---|---|---|
| 2536 | `@L648` | `@L56` | **592px** | `@L56` | 全部 `@L648` |
| 1576 | `@L168` | `@L50` | 118px | `@L50` | 全部 `@L168` |
| 1176 | `@L38` | `@L38` | 0（未溢出） | `@L38` | 全部 `@L38` |

五项 = 网格包裹层 / 详情头 / 曲目表 / hero / 返回钮。

**回归**：`node --test tests/mlib-*.test.js` → **223/223 通过**（改前改后各跑一次）。

## §13 主人真机反馈后的两处修复（2026-11-01 11:40）

### §13.1 「抓到头像却不显示，点进二级页却有」

**根因（不是猜，是查出来的）**：补墙把头像 **patch 到 DOM 网格卡**上，但艺人墙的卡在每次重绘
（资料库通知、切轴回来）时都会被重建，而读层卡里**没有 avatar 字段** —— 重建出来的卡退回首字母。
更糟的是页面缓存已把该名字记成「成功」，补墙再也不会挑它 → 头像**永久缺失**。
二级页则是每次现取（服务端 30 天缓存），所以二级页一直有脸。

**修复**：头像的真相源从「DOM 补丁」改成**页面级缓存** `artistAvatarCache`（艺名 → 地址）。
`artistArt()` 每次都查它 ⇒ **任何一次重绘都会自动带上头像**。补墙与打开详情都往里写。

**守卫**：`tests/mlib-artist-warm.test.js` ⑨「网格重绘后头像仍在」；
MUTANT-4b-1（`artistArt` 不查页面缓存）→ ⑨ 红。

### §13.2 「没收藏的专辑点不进二级页、不能播」

**修复**：新增**发行二级页**（艺人详情里的第三层，批E-4c）。

| 环节 | 落点 |
|---|---|
| 入口 | 发行卡带 `data-mlib-release-id` 且可点（不再只是展示卡） |
| 曲目清单 | 新路由 `GET /api/artist/release?id=<albumId>` → 平台 `album` 接口取**准确**曲目表（标题/时长/序号） |
| 播放 | 走**既有**在线解析链（`/api/lx-source/search` 取同名同歌手版本）→ `window.queueSong` → `window.playQueueAt`；不另造匹配规则、不合成假地址 |
| 无音源 | 按钮置灰 + `title=「暂无音源」`（沿用既有「不可播」口径；页面层不发明用户可见文案） |
| 返回 | `#mlib-release-back` → 收起发行视图、艺人层恢复 |
| 竞态 | 连续点两张发行时，晚到的旧响应作废（`releaseSeq`） |

**顺序守卫**：发行卡复用了 `.stella-mlib-album-card` 外形、发行行复用了 `.stella-mlib-track`，
因此 09 的发行分支**必须排在播放/详情分支之前**，否则会被当成普通卡与本地曲行。
（`tests/mlib-artist-release.test.js` ⑦ 钉住这个顺序。）

**注意**：已收藏的发行也统一走这张线上发行页（曲目更全）；本地那一份仍在下方「全部歌曲」列表里可播。

### §13.3 层级返回：进一层压一层，返回只弹一层（批E-4d）

**主人反馈**：艺人二级页 → 点进专辑 → 点「← 返回」，结果**直接退回艺人轴**，而不是回到艺人页。

**根因**：那枚「← 返回」是 `#mlib-detail-back`，它在 `#mlib-detail-head` 的**前面**（不是 head 的子节点），
所以发行页把 head/sections/more/tracks 收起时**它仍然可见**；而它绑的是 `closeDetail`（关掉整个详情）
⇒ 用户在发行页上点的其实是「退出整个详情」。

**修法**：改成**层级栈**。

| 动作 | 栈变化 |
|---|---|
| 开艺人页（全屏页轴） | `viewStack = [{type:'artist'}]` |
| 开发行页 | `push {type:'release'}` |
| 返回 / ESC | `popDetailView()`：栈顶是 release → 关发行页；是 artist → 关详情；栈空但详情开着（专辑/歌单弹窗轴）→ 按老口径关详情 |
| 关详情 | 栈清空 |

- 绑定层只调 `popDetailView`，**不读栈、不自己决定关什么**（`tests/mlib-artist-release.test.js` ⑧ 钉住）。
- **ESC 同口径**：发行页按 ESC 先回艺人页，不是直接退出详情。
- 发行页**不再另放返回钮**：两个「返回」同屏会让人分不清退到哪一层，返回只有顶部那一枚。

**两个自查出来的坑**（都是先红后修，不是猜的）：

1. `if (!top) return false;` 的早退把「弹窗轴兜底」短路了 ⇒ 专辑/歌单弹窗的返回钮直接失效。
   C1 两条既有断言（假 DOM + 真 DOM jsdom）当场变红，是它们发现的。
2. 绑定层有源码守卫禁止出现轴名/卡文案字面量，我的注释里写了「艺人」二字被判红（第三次踩到，注释也要守）。

## §12 实测数据（2026-11-01，主人真实曲库）

数据源：`C:\Users\Administrator\AppData\Roaming\Stellaflix\library.db`（只读打开，`readOnly:true`），
根目录 `C:\Users\Administrator\Music`。

### §12.1 规模（与设计假设差两个数量级）

| 项 | 值 |
|---|---|
| 曲库根 | 1 个 |
| 音频文件 | **11** |
| 艺人（有名字） | **10** |
| (艺人,专辑) 组合 | **11**，专辑名为空 0 |

> 会话历史里出现过「148 位艺人」，**与该库不符**（那是参照库/其它数据源的量）。
> §6 的 80 上限对当前库是超配，保留作为将来扩容余量。

### §12.2 艺人解析（名字检索 + §2.4 规则）

- 成功 **9 / 10**。
- 唯一失败：`梨冻紧 & Wiz_H张子豪` —— 整串检索 **0 条候选**。拼接名必须拆（已写入 §2.4 第 6 条）。

### §12.3 专辑名配对（本地 11 张为准）

| 档 | 数量 | 占比 |
|---|---|---|
| 精确（归一全等） | 8 | 72.7% |
| 宽匹配（去括号段/碟号/取主名后全等） | 2 | 18.2% |
| 未命中 | 1（就是那个拼接艺人） | 9.1% |

命中率：精确 72.7%，**含宽匹配 90.9%**。

宽匹配救回的两个真实例子：
- `Born To Die – Paradise Edition (Special Version) [Explicit]` ←→ `Born To Die (Deluxe Version)`：取主名后同 → `born to die`
- `Lighting` ←→ `Lighting (Deep inst)`：去括号段后同

### §12.4 id 桥（方案甲）可行度

`cloudsearch`（生产同款接口，旧 `search` **不返回 `al` 字段**，用错接口会得出 0/11 的假结论）+
标题归一全等 + 艺人名锚定，`limit=10`：

- 锚定成功 **8 / 11**，8 条全部拿到 `albumId`；其中专辑名精确 7、宽匹配 8。
- 3 条失败原因（不是接口坏，是搜索排名被翻唱/改编版挤占）：
  - `东风破`：30 条结果里艺人是周杰伦的只有 2 条，且「东风破」那条 `al` 为空；
  - `几分之几`：30 条里卢广仲有 17 条（`limit=10` 时被挤掉，`limit=30` 就能锚定）；
  - `那天下雨了`：30 条里周杰伦 1 条，且不是目标曲。

**结论：方案甲（id 桥）不采纳为主口径。** 名字宽匹配 90.9% > id 桥 72.7%，且 id 桥每曲一次请求、
失败模式（翻唱版挤占）比名字匹配更难控。先前我建议的方案甲，被这组数据推翻。

### §12.5 「未收藏 N」为何必须废弃

| 项 | 值 |
|---|---|
| 线上发行合计（9 位已解析艺人） | **609** |
| 被本地 11 张覆盖 | 15（含宽匹配） |
| 差额 | **594** |

单艺人发行量：Lana Del Rey 100（封顶）、宇多田ヒカル 100（封顶）、Noevo 92、EKKSTACY 69、
Aya Nakamura 62、许嵩 60、周杰伦 47、卢广仲 44、郑钧 35。

即：用户收藏 1 首歌的艺人，会被提示「还差 62 张」。**差额叙事在资料库场景不成立**，见 §5.3。

另：`artist_album` 的 `limit=100` 会截断（两位艺人到 100 封顶）⇒ 实现时上限取 **200**。

### §12.6 样本量免责

11 首、10 位艺人属**小样本**，90.9% 不足以代表任意标签质量的曲库。
曲库显著变大后（≥200 张专辑）须用同一脚本复测，再确认宽匹配规则是否仍成立。

复现脚本（均只读、不写库）：
`.scratch/lib-stats.js`（规模）、`.scratch/match-stats.js`（艺人+专辑配对）、
`.scratch/match-idbridge.js`（id 桥）、`.scratch/match-detail.js`（发行量与失败归因）、
`.scratch/debug-track-search.js`（接口字段差异取证）。
