'use strict';

/**
 * Stellaflare 影视态 — ffprobe 媒体元数据探测器 (ffprobe.js)
 * ----------------------------------------------------------------------------
 * 封装 ffprobe.exe 子进程，返回标准化的媒体元信息流。
 *
 * 输入：url / 文件路径 / 磁力 infohash（由前置模块解析成 file path）
 * 输出：统一的 MediaInfo 对象，供 mpv-controller 和 protocol-adapters 使用。
 *
 * 标准化输出结构（对齐 PDF 第 5.2 章片源码率探测）：
 *   {
 *     format: {
 *       durationSec: number,         // 总时长（秒）
 *       sizeBytes: number,           // 文件字节
 *       bitRate: number,             // 总码率（bps）
 *       formatName: string,          // 容器名（matroska, mov 等）
 *       streams: [{
 *         type: 'video'|'audio'|'subtitle',
 *         codec: string,
 *         width, height,
 *         bitRate,                   // 流级码率（VBR 优先）
 *         frameRate,
 *         colorSpace, colorTransfer,  // 用于 HDR 判别
 *         dvProfile,                 // 杜比视界 Profile（若有）
 *         language, title
 *       }]
 *     }
 *   }
 *
 * 关键设计：
 *   - 优先流级 bit_rate（对 VBR 更齐 PDF §5.2）
 *   - 容器级 format.bit_rate 次之
 *   - duration + size 反推作为兜底
 *   - ffprobe 路径从 video-config 读；质量探测服务（quality/probe-service）先显式解析，
 *     缺失时返回 FFPROBE_NOT_FOUND（不静默降级）；本模块直调时仍兜底裸名 ffprobe
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

let _config = null;

// Bound concurrent ffprobe children: list previews / batch probes can otherwise
// spawn dozens of remote-read processes and stall disk/CPU on the main machine.
const MAX_CONCURRENT_PROBES = 3;
let activeProbes = 0;
const probeWaiters = [];
const probeInflight = new Map();

// Batch A2：probeFast 真正生效的探测缓冲上限（与 spec §3.5 一致）
const DEFAULT_FAST_PROBESIZE = '3M';
const DEFAULT_FAST_ANALYZEDURATION = '2M';

function acquireProbeSlot() {
  if (activeProbes < MAX_CONCURRENT_PROBES) {
    activeProbes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    probeWaiters.push(resolve);
  });
}

function releaseProbeSlot() {
  const next = probeWaiters.shift();
  if (next) {
    // Hand the free slot directly to the next waiter.
    next();
  } else if (activeProbes > 0) {
    activeProbes -= 1;
  }
}

function inflightKey(input, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || 15000;
  // 探测参数不同则结果口径不同，必须分开去重，避免 fast/普通探测互相顶替
  const probesize = o.probesize || '-';
  const analyzeduration = o.analyzeduration || '-';
  // B7 返修：显式 ffprobePath 也必须进 key——暂存/安装态二进制探测的是同一 URL，
  // 但结果可能来自不同可执行文件；probe-service 是唯一注入方（直调通常不传）。
  const ffprobePath = o.ffprobePath || '-';
  return String(input || '') + '|' + timeoutMs + '|' + probesize + '|'
    + analyzeduration + '|' + ffprobePath;
}

function setConfig(cfg) {
  _config = cfg;
}

function getFfprobePath(opts) {
  const o = opts || {};
  // 调用方可显式指定可执行文件（质量探测服务解析后注入），优先级最高
  if (o.ffprobePath && fs.existsSync(o.ffprobePath)) return o.ffprobePath;
  if (_config && _config.mpv && _config.mpv.ffprobePath && fs.existsSync(_config.mpv.ffprobePath)) {
    return _config.mpv.ffprobePath;
  }
  // 兜底：PATH 里找 ffprobe
  return 'ffprobe';
}

/**
 * 执行 ffprobe 并返回 JSON
 * @param {string} input - URL 或文件路径
 * @param {object} opts.timeoutMs（默认 15000）
 * @param {object} opts.probesize / opts.analyzeduration - 探测缓冲上限（Batch A2）
 * @param {object} opts.ffprobePath - 显式指定可执行文件（存在时优先）
 */
function probeRaw(input, opts) {
  opts = opts || {};
  const ffprobe = getFfprobePath(opts);
  const timeoutMs = opts.timeoutMs || 15000;
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,bit_rate,r_frame_rate,color_space,color_transfer,color_primaries,profile,language,title:stream_disposition=:format=duration,size,bit_rate,format_name',
    ];
    if (opts.probesize) args.push('-probesize', String(opts.probesize));
    if (opts.analyzeduration) args.push('-analyzeduration', String(opts.analyzeduration));
    args.push(input);
    let stdout = '';
    let stderr = '';
    const child = spawn(ffprobe, args, { windowsHide: true });
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && child.pid) {
          const { spawnSync } = require('child_process');
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2000 });
        } else {
          child.kill('SIGKILL');
        }
      } catch (e) {
        try { child.kill('SIGKILL'); } catch (_) {}
      }
      reject(new Error('ffprobe timeout'));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) { reject(new Error('ffprobe exit ' + code + ': ' + stderr.slice(0, 200))); return; }
      try { resolve(JSON.parse(stdout)); }
      catch (e) { reject(new Error('ffprobe JSON parse error: ' + stdout.slice(0, 200))); }
    });
  });
}

/** 把 ffprobe 原始输出转成标准化 MediaInfo */
function normalize(raw) {
  const fmt = raw.format || {};
  const streams = (raw.streams || []).map(s => {
    const isVideo = s.codec_type === 'video';
    const isAudio = s.codec_type === 'audio';
    const isSub = s.codec_type === 'subtitle';
    let dvProfile = null;
    if (isVideo && (s.codec_name === 'dvh1' || s.codec_name === 'dvhe' || /dolby/i.test(s.profile || ''))) {
      dvProfile = parseInt((s.profile || '').replace(/\D/g, ''), 10) || 5;
    }
    let frameRate = null;
    if (s.r_frame_rate) {
      const parts = String(s.r_frame_rate).split('/');
      if (parts.length === 2 && parseInt(parts[1], 10) !== 0) {
        frameRate = parseInt(parts[0], 10) / parseInt(parts[1], 10);
      }
    }
    return {
      type: isVideo ? 'video' : isAudio ? 'audio' : isSub ? 'subtitle' : s.codec_type,
      codec: s.codec_name || '',
      width: isVideo ? (s.width || 0) : undefined,
      height: isVideo ? (s.height || 0) : undefined,
      bitRate: s.bit_rate ? parseInt(s.bit_rate, 10) : 0,
      frameRate,
      colorSpace: s.color_space,
      colorTransfer: s.color_transfer,
      colorPrimaries: s.color_primaries,
      dvProfile,
      language: s.language,
      title: s.title || s.profile || '',
    };
  });
  let durationSec = parseFloat(fmt.duration || '0');
  let sizeBytes = parseInt(fmt.size || '0', 10);
  let bitRate = parseInt(fmt.bit_rate || '0', 10);
  const videoStream = streams.find(s => s.type === 'video');
  // 对齐 PDF §5.2：流级 bit_rate 优先
  if (videoStream && videoStream.bitRate) bitRate = videoStream.bitRate;
  // duration+size 反推兜底
  if (!durationSec && bitRate && sizeBytes) durationSec = (sizeBytes * 8) / bitRate;
  return {
    format: {
      durationSec,
      sizeBytes,
      bitRate,
      formatName: fmt.format_name || '',
      streams,
      video: videoStream || null,
      audio: streams.find(s => s.type === 'audio') || null,
      subtitles: streams.filter(s => s.type === 'subtitle'),
    },
  };
}

/** 对外主入口：probe(input) → MediaInfo（全局限流 + 同 input inflight 去重） */
function probe(input, opts) {
  const key = inflightKey(input, opts);
  if (probeInflight.has(key)) return probeInflight.get(key);

  const work = (async () => {
    await acquireProbeSlot();
    try {
      const raw = await probeRaw(input, opts);
      return normalize(raw);
    } finally {
      releaseProbeSlot();
    }
  })();

  probeInflight.set(key, work);
  work.finally(() => {
    if (probeInflight.get(key) === work) probeInflight.delete(key);
  }).catch(() => {});
  return work;
}

/**
 * 快速探测：只拿头部几何/码率信息，不拉全片。
 * fast=true（显式开启）时注入 -probesize 3M -analyzeduration 2M 限制探测缓冲，
 * 并把超时压到 8s；fast 未开启时仅缩短超时（保持既有调用点行为）。
 * 消费方：协议适配器的"可用性校验"，以及质量探测服务（quality/probe-service）
 * 的低成本直探——后者以 fast:true 调用本函数，避免整文件读取。
 */
function probeFast(input, opts) {
  opts = opts || {};
  const o = { timeoutMs: opts.timeoutMs || 8000 };
  if (opts.fast) {
    o.probesize = opts.probesize || DEFAULT_FAST_PROBESIZE;
    o.analyzeduration = opts.analyzeduration || DEFAULT_FAST_ANALYZEDURATION;
  }
  // B7：显式 ffprobePath 必须透传给 probe/probeRaw，否则调用方（probe-service）
  // 解析出的安装态 / 暂存路径被丢弃，退回 _config.mpv.ffprobePath 或裸名
  // 'ffprobe'——PATH 无该命令时 spawn ENOENT，被误报成 FFPROBE_NOT_FOUND。
  if (opts.ffprobePath) o.ffprobePath = opts.ffprobePath;
  return probe(input, o);
}

module.exports = { probe, probeFast, probeRaw, normalize, setConfig };
