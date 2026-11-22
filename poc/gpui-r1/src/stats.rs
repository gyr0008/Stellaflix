//! R1 测量探针：帧间隔与每帧更新耗时，落盘为 JSONL。
//!
//! 帧间隔来自 `Window::on_next_frame` 的连续重挂（每次回调后再挂一次），
//! 因此测到的是「应用实际被驱动出一帧」的节奏，而不是合成器的 vsync。
//! 更新耗时来自 tick 循环里状态变更**之前**采样的时间戳到下一轮 tick 的间隔
//! （`library.rs` 的 tick 闭包：先记 `update_mark`，改状态，再 `cx.notify()`），
//! 即 GPUI 侧一帧的脏标记 + 重渲染准备成本（不含真正的绘制/合成）。
//!
//! 落盘口径：桶级行（`maybe_flush`）里的 `cum_*` 是**从启动到该桶的累计值**，
//! 只有 `final` 行是整段口径；报告只引用 `final`。

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub struct Probe {
    frame_gaps_ms: Vec<f32>,
    frame_first: Option<Instant>,
    frame_last: Option<Instant>,
    update_us: Vec<u32>,
    render_us: Vec<u32>,
    writer: Option<BufWriter<File>>,
    frames_since_flush: usize,
    updates_since_flush: usize,
    update_us_since_flush: Vec<u32>,
    last_flush: Option<Instant>,
    started: Instant,
}

impl Default for Probe {
    fn default() -> Self {
        Self {
            frame_gaps_ms: Vec::new(),
            frame_first: None,
            frame_last: None,
            update_us: Vec::new(),
            render_us: Vec::new(),
            writer: None,
            frames_since_flush: 0,
            updates_since_flush: 0,
            update_us_since_flush: Vec::new(),
            last_flush: None,
            started: Instant::now(),
        }
    }
}

impl Probe {
    pub fn open(path: &Path) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = File::create(path)?;
        Ok(Self {
            writer: Some(BufWriter::new(file)),
            started: Instant::now(),
            ..Default::default()
        })
    }

    pub fn frame(&mut self, now: Instant) {
        if let Some(last) = self.frame_last {
            self.frame_gaps_ms
                .push(now.duration_since(last).as_secs_f32() * 1000.0);
        } else {
            self.frame_first = Some(now);
        }
        self.frame_last = Some(now);
        self.frames_since_flush += 1;
    }

    pub fn record_update(&mut self, d: Duration) {
        let us = d.as_micros().min(u32::MAX as u128) as u32;
        self.update_us.push(us);
        self.update_us_since_flush.push(us);
        self.updates_since_flush += 1;
    }

    pub fn record_render(&mut self, d: Duration) {
        let us = d.as_micros().min(u32::MAX as u128) as u32;
        self.render_us.push(us);
    }

    /// 每个 tick 调用；每 `every` 落盘一行汇总。
    pub fn maybe_flush(&mut self, every: Duration) {
        let due = self
            .last_flush
            .map(|t| t.elapsed() >= every)
            .unwrap_or(true);
        if due {
            let _ = self.flush();
        }
    }

    pub fn flush(&mut self) -> std::io::Result<()> {
        let elapsed = self.started.elapsed().as_secs_f32();
        let (max_gap, p95_gap) = percentile(&self.frame_gaps_ms, 95.0);
        let (update_p95, update_max) = percentile_u32(&self.update_us_since_flush, 95.0);
        // cum_* 明确标注累计语义：frame_gaps_ms 从启动起不清空，
        // 桶行的 gap 数与分位会逐桶递增，不能当桶内分位读。
        let line = format!(
            "{{\"t_ms\":{:.0},\"elapsed_s\":{:.2},\"frames\":{},\"cum_frame_gaps\":{},\"cum_max_gap_ms\":{:.3},\"cum_p95_gap_ms\":{:.3},\"updates\":{},\"update_p95_us\":{:.1},\"update_max_us\":{}}}",
            now_ms(),
            elapsed,
            self.frames_since_flush,
            self.frame_gaps_ms.len(),
            max_gap,
            p95_gap,
            self.updates_since_flush,
            update_p95,
            update_max,
        );
        if let Some(w) = self.writer.as_mut() {
            writeln!(w, "{}", line)?;
            w.flush()?;
        }
        self.frames_since_flush = 0;
        self.updates_since_flush = 0;
        self.update_us_since_flush.clear();
        self.last_flush = Some(Instant::now());
        Ok(())
    }

    pub fn finish(&mut self) -> std::io::Result<()> {
        let (max_gap, p95_gap) = percentile(&self.frame_gaps_ms, 95.0);
        let (update_p95, update_max) = percentile_u32(&self.update_us, 95.0);
        let (render_p95, render_max) = percentile_u32(&self.render_us, 95.0);
        let total_frames = self.frame_gaps_ms.len();
        let span_s = self
            .frame_last
            .zip(self.frame_first)
            .map(|(a, b)| a.duration_since(b).as_secs_f32())
            .unwrap_or(0.0);
        // `frames` 是帧**间隔**数（= 帧事件数 - 1），历史字段名保留以兼容既有
        // 产物；`frame_events` 才是真实的 on_next_frame 触发次数。
        let line = format!(
            "{{\"final\":true,\"frames\":{},\"frame_events\":{},\"span_s\":{:.2},\"fps\":{:.1},\"max_gap_ms\":{:.3},\"p95_gap_ms\":{:.3},\"update_p95_us\":{:.1},\"update_max_us\":{},\"render_p95_us\":{:.1},\"render_max_us\":{}}}",
            total_frames,
            total_frames + 1,
            span_s,
            if span_s > 0.0 { total_frames as f32 / span_s } else { 0.0 },
            max_gap,
            p95_gap,
            update_p95,
            update_max,
            render_p95,
            render_max,
        );
        if let Some(w) = self.writer.as_mut() {
            writeln!(w, "{}", line)?;
            w.flush()?;
        }
        Ok(())
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn percentile(sorted_src: &[f32], p: f64) -> (f32, f32) {
    if sorted_src.is_empty() {
        return (0.0, 0.0);
    }
    let mut v = sorted_src.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let max = *v.last().unwrap();
    let idx = ((v.len() as f64 - 1.0) * p / 100.0).round() as usize;
    (max, v[idx])
}

fn percentile_u32(src: &[u32], p: f64) -> (f32, u32) {
    if src.is_empty() {
        return (0.0, 0);
    }
    let mut v = src.to_vec();
    v.sort_unstable();
    let max = *v.last().unwrap();
    let idx = ((v.len() as f64 - 1.0) * p / 100.0).round() as usize;
    (v[idx] as f32, max)
}
