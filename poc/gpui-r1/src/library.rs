//! R1 样例页：本地音乐库 / 歌单详情（单页）。
//!
//! 选型理由（最小可比成本）：这是 Stellaflix 的签名场景，且单页内同时覆盖
//! 文本、列表（uniform_list 虚拟化）、图片（SVG 封面）、交互（点击选中 /
//! 切歌单 / 播放控制）四类渲染与状态更新路径，直接对应 gpui-fast 的
//! retained mode + scroll layers 优化面。设置页需要自造 slider / toggle /
//! segmented 控件（gpui-fast 0.1.17 的 `elements/` 没有库存组件），
//! 既贵又不能代表真实负载，故不选。

use crate::model::{build_library, Playlist, Track};
use crate::stats::Probe;
use crate::RunOptions;
use gpui::*;
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

const BG: u32 = 0x0f1115;
const PANEL: u32 = 0x14171c;
const BORDER: u32 = 0x23272e;
const TEXT: u32 = 0xe8eaed;
const TEXT_DIM: u32 = 0x8b93a1;
const ACCENT: u32 = 0x6ea8fe;
const ACCENT_2: u32 = 0x34d399;

/// 行高固定，uniform_list 才能只测一次高度。
const ROW_H: f32 = 56.0;

/// B5 S2 的方向序列：每档保持一段时间，正负交替。
const DIRS: [i32; 8] = [1, 1, 1, -1, -1, 1, -1, 1];
/// B5 S2 的滚动速度：140px / 60ms。
const SCROLL_PX_PER_S: f32 = 140.0 * (1000.0 / 60.0);
/// 每档方向保持 1.5s。
const DIR_HOLD_S: f32 = 1.5;

/// `Track.duration` 存的是 `"分:秒"` 字符串（见 model.rs），播放栏需要把它
/// 还原成秒再乘进度，才能显示「已播 / 总时长」。
fn parse_secs(s: &str) -> f32 {
    let mut it = s.split(':');
    let mins = it.next().and_then(|x| x.trim().parse::<f32>().ok()).unwrap_or(0.0);
    let secs = it.next().and_then(|x| x.trim().parse::<f32>().ok()).unwrap_or(0.0);
    mins * 60.0 + secs
}

fn fmt_secs(total: f32) -> String {
    let s = total.round().max(0.0) as i64;
    format!("{}:{:02}", s / 60, s % 60)
}

pub struct LibraryView {
    playlists: Vec<Playlist>,
    active: usize,
    selected: Option<usize>,
    playing: Option<usize>,
    progress: f32,
    scroll: UniformListScrollHandle,
    scroll_pos: f32,
    dir_ix: usize,
    dir_timer: f32,
    probe: Rc<RefCell<Probe>>,
    opts: RunOptions,
    last_tick: Instant,
    tick_count: u64,
    render_count: u64,
}

impl LibraryView {
    pub fn new(window: &mut Window, cx: &mut Context<Self>, opts: RunOptions) -> Self {
        let assets_dir = opts.assets_dir.clone();
        let playlists = build_library(opts.list_len, &assets_dir, &opts.art_ext);
        let probe = Rc::new(RefCell::new(
            Probe::open(std::path::Path::new(&opts.out)).unwrap_or_default(),
        ));

        let view = Self {
            playlists,
            active: 0,
            selected: Some(0),
            playing: None,
            progress: 0.0,
            scroll: UniformListScrollHandle::new(),
            scroll_pos: 0.0,
            dir_ix: 0,
            dir_timer: 0.0,
            probe: probe.clone(),
            opts: opts.clone(),
            last_tick: Instant::now(),
            tick_count: 0,
            render_count: 0,
        };

        if view.opts.mode != "idle" {
            Self::arm_frames(window, cx.weak_entity(), probe.clone());
        }
        view.spawn_quit_timer(cx);
        view
    }

    /// 连续重挂 `on_next_frame`：每帧记录真实间隔，并按墙钟步进一步状态。
    ///
    /// 用帧回调而不是固定 16ms 定时器来驱动，是为了让滚动速度定义在墙钟上
    /// （140px/60ms，与 B5 S2 同速），不随显示器刷新率漂移。
    fn arm_frames(window: &Window, weak: WeakEntity<Self>, probe: Rc<RefCell<Probe>>) {
        window.on_next_frame({
            let weak = weak.clone();
            let probe = probe.clone();
            move |window, cx| {
                probe.borrow_mut().frame(Instant::now());
                if let Some(view) = weak.upgrade() {
                    let _ = view.update(cx, |view, cx| view.on_frame(cx));
                }
                Self::arm_frames(window, weak.clone(), probe.clone());
            }
        });
    }

    fn spawn_quit_timer(&self, cx: &mut Context<Self>) {
        let quit_view = cx.weak_entity();
        let quit_secs = self.opts.secs;
        cx.spawn(async move |_weak, cx: &mut AsyncApp| {
            cx.background_executor()
                .timer(Duration::from_secs(quit_secs))
                .await;
            if let Some(view) = quit_view.upgrade() {
                let _ = view.update(cx, |view, cx| view.finish(cx));
            }
            cx.update(|app| app.quit());
        })
        .detach();
    }

    fn on_frame(&mut self, cx: &mut Context<Self>) {
        let t0 = Instant::now();
        let dt = self.last_tick.elapsed().as_secs_f32();
        self.last_tick = Instant::now();

        match self.opts.mode.as_str() {
            "scroll" => self.drive_scroll(dt),
            "click" => self.drive_click(dt),
            "play" => {
                self.progress = (self.progress + dt / 240.0).clamp(0.0, 1.0);
                if self.progress >= 1.0 {
                    self.progress = 0.0;
                    self.advance_track();
                }
            }
            _ => {}
        }

        self.tick_count += 1;
        self.probe.borrow_mut().record_update(t0.elapsed());
        self.probe.borrow_mut().maybe_flush(Duration::from_secs(5));

        if self.opts.mode != "idle" {
            cx.notify();
        }
    }

    /// 与 B5 S2 同速的定向滚动；触边反向而不是 clamp。
    fn drive_scroll(&mut self, dt: f32) {
        self.dir_timer += dt;
        if self.dir_timer >= DIR_HOLD_S {
            self.dir_timer = 0.0;
            self.dir_ix = (self.dir_ix + 1) % DIRS.len();
        }
        let max = self.max_scroll();
        let mut y = self.scroll_pos + DIRS[self.dir_ix] as f32 * SCROLL_PX_PER_S * dt;
        if y <= 0.0 {
            y = 0.0;
            self.dir_ix = (self.dir_ix + 1) % DIRS.len();
        } else if y >= max {
            y = max;
            self.dir_ix = (self.dir_ix + 1) % DIRS.len();
        }
        self.scroll_pos = y;
        self.set_scroll(y);
    }

    /// 交互压力：每帧换选中的曲目，每 2s 换歌单。
    fn drive_click(&mut self, dt: f32) {
        self.dir_timer += dt;
        if self.dir_timer >= 2.0 {
            self.dir_timer = 0.0;
            self.active = (self.active + 1) % self.playlists.len();
            self.selected = Some(0);
            self.playing = Some(0);
            self.set_scroll(0.0);
            self.scroll_pos = 0.0;
        } else {
            let len = self.playlists[self.active].tracks.len();
            let next = match self.selected {
                Some(i) => (i + 1) % len,
                None => 0,
            };
            self.selected = Some(next);
            self.playing = Some(next);
        }
    }

    fn max_scroll(&self) -> f32 {
        let state = self.scroll.0.borrow();
        f32::from(state.base_handle.max_offset().y).max(0.0)
    }

    fn set_scroll(&self, y: f32) {
        let state = self.scroll.0.borrow();
        state.base_handle.set_offset(point(px(0.), px(-y)));
    }

    fn advance_track(&mut self) {
        let len = self.playlists[self.active].tracks.len();
        let next = match self.playing.or(self.selected) {
            Some(i) => (i + 1) % len,
            None => 0,
        };
        self.playing = Some(next);
        self.selected = Some(next);
    }

    fn finish(&mut self, _cx: &mut Context<Self>) {
        let _ = self.probe.borrow_mut().finish();
        let _ = self.probe.borrow_mut().flush();
    }

    // ---------- 渲染 ----------

    fn render_header(&self, playlist: &Playlist) -> Div {
        div()
            .h(px(52.))
            .flex()
            .flex_row()
            .items_center()
            .gap_3()
            .px_5()
            .bg(rgb(PANEL))
            .border_b(px(1.))
            .border_color(rgb(BORDER))
            .child(txt("Stellaflix", 17.0, TEXT))
            .child(txt(" / ", 13.0, TEXT_DIM))
            .child(txt(playlist.name.clone(), 15.0, ACCENT))
            .child(div().flex_1())
            .child(txt(
                format!("R1 gpui-fast 0.1.17 · mode={}", self.opts.mode),
                11.0,
                TEXT_DIM,
            ))
            .child(txt(
                format!(
                    "tracks={} ticks={} max={:.0} y={:.0}",
                    playlist.tracks.len(),
                    self.tick_count,
                    self.max_scroll(),
                    self.scroll_pos
                ),
                11.0,
                TEXT_DIM,
            ))
    }

    fn render_sidebar(&self, cx: &mut Context<Self>, active: usize) -> Div {
        let mut col = div()
            .w(px(248.))
            .h_full()
            .flex()
            .flex_col()
            .gap_1()
            .p_2()
            .bg(rgb(PANEL))
            .border_r(px(1.))
            .border_color(rgb(BORDER));

        for (i, p) in self.playlists.iter().enumerate() {
            let is_active = i == active;
            let bg = if is_active { 0x1f2630 } else { PANEL };
            let bar = if is_active { ACCENT } else { bg };
            let weak = cx.weak_entity();
            let row = div()
                .h(px(52.))
                .flex()
                .flex_row()
                .items_center()
                .gap_2()
                .px_2()
                .rounded(px(6.))
                .bg(rgb(bar))
                .cursor_pointer()
                .id("pl-row")
                .on_click(move |_ev: &ClickEvent, _w: &mut Window, cx: &mut App| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |view, cx| view.select_playlist(i, cx));
                    }
                })
                .child(
                    div()
                        .w(px(40.))
                        .h(px(40.))
                        .rounded(px(6.))
                        .overflow_hidden()
                        .bg(rgb(BORDER))
                        .child(img(PathBuf::from(&p.tracks[0].art))),
                )
                .child(
                    div()
                        .flex_1()
                        .flex()
                        .flex_col()
                        .min_w(px(0.))
                        .child(txt(p.name.clone(), 13.0, TEXT))
                        .child(txt(
                            format!("{} 首 · {}", p.tracks.len(), p.desc),
                            10.0,
                            TEXT_DIM,
                        )),
                )
                .child(txt(
                    if is_active { "●" } else { "" },
                    12.0,
                    ACCENT_2,
                ));
            col = col.child(row);
        }

        col.child(div().flex_1()).child(
            div()
                .px_2()
                .py_2()
                .border_t(px(1.))
                .border_color(rgb(BORDER))
                .child(txt(
                    format!(
                        "render#{} · items={} · playlists={}",
                        self.render_count,
                        self.opts.list_len,
                        self.playlists.len()
                    ),
                    10.0,
                    TEXT_DIM,
                )),
        )
    }

    fn render_main(
        &self,
        cx: &mut Context<Self>,
        playlist: &Playlist,
        selected: Option<usize>,
        playing: Option<usize>,
    ) -> Div {
        let tracks_rc: Rc<Vec<Track>> = Rc::new(playlist.tracks.clone());
        let weak = cx.weak_entity();
        let list_len = playlist.tracks.len();

        div()
            .flex_1()
            .h_full()
            .flex()
            .flex_col()
            .min_w(px(0.))
            .child(self.render_hero(playlist))
            .child(self.render_table_header())
            .child(
                div()
                    .flex_1()
                    .overflow_hidden()
                    .child(
                        uniform_list("tracks", list_len, move |range, _w, _cx| {
                            range
                                .map(|i| {
                                    let tracks = tracks_rc.clone();
                                    let weak = weak.clone();
                                    let track = &tracks[i];
                                    let is_sel = selected == Some(i);
                                    let is_playing = playing == Some(i);
                                    let bg = if is_sel { 0x1b2a3d } else { BG };
                                    let title_color = if is_playing { ACCENT_2 } else { TEXT };
                                    div()
                                        .h(px(ROW_H))
                                        .w_full()
                                        .flex()
                                        .flex_row()
                                        .items_center()
                                        .gap_3()
                                        .px_3()
                                        .bg(rgb(bg))
                                        .border_b(px(1.))
                                        .border_color(rgb(BORDER))
                                        .cursor_pointer()
                                        .id("track-row")
                                        .on_click(
                                            move |_ev: &ClickEvent, _w: &mut Window, cx: &mut App| {
                                                if let Some(view) = weak.upgrade() {
                                                    view.update(cx, |view, cx| {
                                                        view.select_track(i, cx)
                                                    });
                                                }
                                            },
                                        )
                                        .child(txt(format!("{:02}", i + 1), 11.0, TEXT_DIM))
                                        .child(
                                            div()
                                                .w(px(40.))
                                                .h(px(40.))
                                                .rounded(px(4.))
                                                .overflow_hidden()
                                                .bg(rgb(BORDER))
                                                .child(img(PathBuf::from(&track.art))),
                                        )
                                        .child(
                                            div()
                                                .flex_1()
                                                .flex()
                                                .flex_col()
                                                .min_w(px(0.))
                                                .child(txt(track.title.clone(), 13.0, title_color))
                                                .child(txt(track.album.clone(), 10.0, TEXT_DIM)),
                                        )
                                        .child(txt(track.duration.clone(), 12.0, TEXT_DIM))
                                        .child(txt(
                                            if is_playing { "▶" } else { "" },
                                            12.0,
                                            ACCENT_2,
                                        ))
                                })
                                .collect()
                        })
                        .size_full()
                        .track_scroll(&self.scroll),
                    ),
            )
    }

    fn render_hero(&self, playlist: &Playlist) -> Div {
        let total_min: f32 = playlist.tracks.len() as f32 * 3.2;
        div()
            .h(px(176.))
            .flex()
            .flex_row()
            .items_center()
            .gap_4()
            .px_5()
            .py_4()
            .border_b(px(1.))
            .border_color(rgb(BORDER))
            .child(
                div()
                    .w(px(140.))
                    .h(px(140.))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .bg(rgb(BORDER))
                    .child(img(PathBuf::from(&playlist.tracks[0].art))),
            )
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .min_w(px(0.))
                    .child(txt(playlist.name.clone(), 26.0, TEXT))
                    .child(txt(playlist.desc.clone(), 13.0, TEXT_DIM))
                    .child(txt(
                        format!("{} 首 · 约 {:.0} 分钟 · 本地 FLAC/MP3", playlist.tracks.len(), total_min),
                        12.0,
                        TEXT_DIM,
                    ))
                    .child(
                        div()
                            .flex()
                            .flex_row()
                            .gap_2()
                            .mt_2()
                            .child(button("▶ 播放", ACCENT, 0x0f1115))
                            .child(button("⤨ 导出清单", 0x23272e, TEXT)),
                    ),
            )
    }

    fn render_table_header(&self) -> Div {
        div()
            .h(px(38.))
            .flex()
            .flex_row()
            .items_center()
            .gap_3()
            .px_3()
            .bg(rgb(PANEL))
            .border_b(px(1.))
            .border_color(rgb(BORDER))
            .child(txt("#", 11.0, TEXT_DIM))
            .child(div().w(px(40.)))
            .child(div().flex_1().child(txt("标题", 11.0, TEXT_DIM)))
            .child(txt("时长", 11.0, TEXT_DIM))
            .child(div().w(px(14.)))
    }

    fn render_footer(
        &self,
        playlist: &Playlist,
        selected: Option<usize>,
        playing: Option<usize>,
    ) -> Div {
        let cur = playing.or(selected).unwrap_or(0);
        let track = &playlist.tracks[cur];
        div()
            .h(px(68.))
            .flex()
            .flex_row()
            .items_center()
            .gap_3()
            .px_5()
            .bg(rgb(PANEL))
            .border_t(px(1.))
            .border_color(rgb(BORDER))
            .child(
                div()
                    .w(px(46.))
                    .h(px(46.))
                    .rounded(px(6.))
                    .overflow_hidden()
                    .bg(rgb(BORDER))
                    .child(img(PathBuf::from(&track.art))),
            )
            .child(
                div()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .min_w(px(0.))
                    .child(txt(track.title.clone(), 13.0, TEXT))
                    .child(txt(track.album.clone(), 10.0, TEXT_DIM)),
            )
            .child(
                div()
                    .w(px(320.))
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(txt(
                        format!(
                            "{} / {}",
                            fmt_secs(self.progress * parse_secs(&track.duration)),
                            track.duration
                        ),
                        10.0,
                        TEXT_DIM,
                    ))
                    .child(
                        div()
                            .h(px(4.))
                            .rounded(px(2.))
                            .bg(rgb(0x2a2f37))
                            .child(div().h(px(4.)).rounded(px(2.)).bg(rgb(ACCENT)).w(px(
                                self.progress * 320.0,
                            ))),
                    ),
            )
            .child(txt(format!("tick#{}", self.tick_count), 11.0, TEXT_DIM))
    }

    fn select_playlist(&mut self, ix: usize, cx: &mut Context<Self>) {
        self.active = ix;
        self.selected = Some(0);
        self.playing = None;
        self.progress = 0.0;
        self.scroll_pos = 0.0;
        self.set_scroll(0.0);
        cx.notify();
    }

    fn select_track(&mut self, ix: usize, cx: &mut Context<Self>) {
        self.selected = Some(ix);
        self.playing = Some(ix);
        self.progress = 0.0;
        cx.notify();
    }
}

/// 小工具：文本节点。
fn txt(s: impl Into<SharedString>, size: f32, color: u32) -> Div {
    div()
        .text_size(px(size))
        .text_color(rgb(color))
        .child(s.into())
}

/// 小工具：按钮（静态样式，不绑交互，仅体现 GPUI 侧控件必须自造这一事实）。
fn button(label: &'static str, bg: u32, fg: u32) -> Div {
    div()
        .px_3()
        .py_1()
        .rounded(px(6.))
        .bg(rgb(bg))
        .text_color(rgb(fg))
        .text_size(px(12.))
        .child(label)
}

impl Render for LibraryView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t0 = Instant::now();
        self.render_count += 1;

        let active = self.active;
        let playlist = &self.playlists[active];
        let selected = self.selected;
        let playing = self.playing;

        let root = div()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(BG))
            .text_color(rgb(TEXT))
            .child(self.render_header(playlist))
            .child(
                div()
                    .flex_1()
                    .h_full()
                    .flex()
                    .flex_row()
                    .min_h(px(0.))
                    .child(self.render_sidebar(cx, active))
                    .child(self.render_main(cx, playlist, selected, playing)),
            )
            .child(self.render_footer(playlist, selected, playing));

        self.probe.borrow_mut().record_render(t0.elapsed());
        root
    }
}
