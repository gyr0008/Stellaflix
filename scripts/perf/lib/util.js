'use strict';

// Batch 0 诊断工装通用工具。仅测量/导出，不改变产品行为。
// 红线：所有数组必须有界；不做无限日志循环；不创建常驻窗口。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..', '..');
// 允许用 STELLAFLIX_PERF_OUT 覆盖产物根目录（相对 ROOT 或绝对路径），
// 便于 B1 及后续批次复测写入独立目录，不覆盖 B0 基线。默认仍是 b0。
const PERF_OUT_ARG = process.env.STELLAFLIX_PERF_OUT || path.join('outputs', 'perf', 'b0');
const OUT_ROOT = path.isAbsolute(PERF_OUT_ARG) ? PERF_OUT_ARG : path.join(ROOT, PERF_OUT_ARG);
const RUNS_DIR = path.join(OUT_ROOT, 'runs');
const INDEX_FILE = path.join(OUT_ROOT, 'index.json');
const QA_DIR = path.join(OUT_ROOT, '_qa-userdata');
const REAL_USER_DATA = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), 'Stellaflix');
const REAL_DB = path.join(REAL_USER_DATA, 'library.db');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowMs() {
  return Date.now();
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function ensureDir(target) {
  fs.mkdirSync(target, { recursive: true });
  return target;
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    return raw ? JSON.parse(raw) : null;
  } catch (_e) {
    return null;
  }
}

function round(value, digits) {
  const scale = Math.pow(10, digits == null ? 3 : digits);
  return Math.round((Number(value) || 0) * scale) / scale;
}

function toNumberArray(values) {
  return (Array.isArray(values) ? values : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
}

function sum(values) {
  return toNumberArray(values).reduce((acc, v) => acc + v, 0);
}

function mean(values) {
  const list = toNumberArray(values);
  return list.length ? sum(list) / list.length : 0;
}

function minValue(values) {
  const list = toNumberArray(values);
  return list.length ? Math.min.apply(null, list) : 0;
}

function maxValue(values) {
  const list = toNumberArray(values);
  return list.length ? Math.max.apply(null, list) : 0;
}

function percentile(values, p) {
  const list = toNumberArray(values).sort((a, b) => a - b);
  if (!list.length) return 0;
  if (list.length === 1) return list[0];
  const rank = (list.length - 1) * Math.max(0, Math.min(1, Number(p) || 0));
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return list[low];
  return list[low] + (list[high] - list[low]) * (rank - low);
}

function median(values) {
  return percentile(values, 0.5);
}

function standardDeviation(values) {
  const list = toNumberArray(values);
  if (list.length < 2) return 0;
  const m = mean(list);
  const variance = sum(list.map((v) => (v - m) * (v - m))) / (list.length - 1);
  return Math.sqrt(variance);
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function truncate(value, max) {
  const text = String(value == null ? '' : value);
  const limit = Number(max) || 200;
  return text.length > limit ? text.slice(0, limit) + '...' : text;
}

function linearSlope(values) {
  // 最小二乘斜率（每样本）。用于内存增长趋势，不用于证明泄漏。
  const list = toNumberArray(values);
  const n = list.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += list[i];
    sumXY += i * list[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (!denom) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}

function stableInteger(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch (_e) {
    return fallback === undefined ? null : fallback;
  }
}

module.exports = {
  ROOT,
  OUT_ROOT,
  RUNS_DIR,
  INDEX_FILE,
  QA_DIR,
  REAL_USER_DATA,
  REAL_DB,
  sleep,
  nowMs,
  sha1,
  ensureDir,
  writeJson,
  readJson,
  round,
  sum,
  mean,
  minValue,
  maxValue,
  median,
  percentile,
  standardDeviation,
  clamp,
  truncate,
  linearSlope,
  stableInteger,
  safeJsonParse,
};
