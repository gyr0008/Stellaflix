'use strict';

// 有界采样器：固定间隔采样，样本数上限；超过上限立即停止并标记 truncated。
// 不引入无界数组、不做日志循环、不创建窗口。

const { queryProcessMetrics } = require('./win-proc');
const { SAMPLE_JS, FULL_JS } = require('./renderer-probe');
const { nowMs, safeJsonParse, truncate } = require('./util');

class BoundedSampler {
  constructor(options) {
    const opts = options || {};
    this.app = opts.app || null;
    this.win = opts.win || null;
    this.intervalMs = Math.max(250, Number(opts.intervalMs) || 1000);
    this.maxSamples = Math.max(1, Number(opts.maxSamples) || 7200);
    this.winProcEvery = Math.max(1, Number(opts.winProcEvery) || 5);
    this.fullEvery = Math.max(1, Number(opts.fullEvery) || 30);
    this.onSample = typeof opts.onSample === 'function' ? opts.onSample : null;
    this.samples = [];
    this.fullSnapshots = [];
    this.phase = 'init';
    this.timer = null;
    this.tickIndex = 0;
    this.truncated = false;
    this.lastError = '';
    this.startedAt = 0;
    this.stoppedAt = 0;
  }

  setPhase(phase) {
    this.phase = String(phase || 'phase');
  }

  start() {
    if (this.timer) return;
    this.startedAt = nowMs();
    this.timer = setInterval(() => {
      this.tick().catch((error) => {
        this.lastError = truncate(String(error && error.message || error), 200);
      });
    }, this.intervalMs);
    if (this.timer && typeof this.timer.unref === 'function') {
      // 采样定时器不应阻止进程退出；场景结束由调用方显式 stop + app.quit。
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stoppedAt = nowMs();
  }

  async tick() {
    if (this.samples.length >= this.maxSamples) {
      if (!this.truncated) {
        this.truncated = true;
        this.stop();
      }
      return;
    }
    const index = this.tickIndex;
    this.tickIndex += 1;
    const sample = {
      t: nowMs(),
      phase: this.phase,
      index,
      appMetrics: null,
      renderer: null,
      rendererError: '',
      winProc: null,
    };

    try {
      const metrics = this.app && typeof this.app.getAppMetrics === 'function' ? this.app.getAppMetrics() : [];
      sample.appMetrics = (Array.isArray(metrics) ? metrics : []).map((row) => ({
        type: row && row.type,
        pid: row && Number.isFinite(Number(row.pid)) ? Math.round(Number(row.pid)) : null,
        name: row && row.name ? String(row.name) : '',
        cpuPercent: row && row.cpu ? Number(row.cpu.percentCPUUsage) || 0 : 0,
        cpuCumulative: row && row.cpu && Number.isFinite(Number(row.cpu.cumulativeCPUUsage)) ? Number(row.cpu.cumulativeCPUUsage) : null,
        workingSetKB: row && row.memory ? Number(row.memory.workingSetSize) || 0 : 0,
        peakWorkingSetKB: row && row.memory ? Number(row.memory.peakWorkingSetSize) || 0 : 0,
        privateBytesKB: row && row.memory && Number.isFinite(Number(row.memory.privateBytes)) ? Number(row.memory.privateBytes) : null,
        creationTime: row && Number.isFinite(Number(row.creationTime)) ? Number(row.creationTime) : null,
      }));
    } catch (error) {
      sample.appMetrics = [];
      sample.rendererError = truncate(String(error && error.message || error), 160);
    }

    if (this.win && !this.win.isDestroyed()) {
      try {
        const text = await this.win.webContents.executeJavaScript(SAMPLE_JS, true);
        sample.renderer = safeJsonParse(text, null);
        if (!sample.renderer) sample.rendererError = 'RENDERER_SAMPLE_PARSE_FAILED';
      } catch (error) {
        sample.rendererError = truncate(String(error && error.message || error), 200);
      }
    } else {
      sample.rendererError = 'WINDOW_UNAVAILABLE';
    }

    if (index % this.winProcEvery === 0) {
      const pids = [];
      if (sample.appMetrics) {
        for (const row of sample.appMetrics) {
          if (row.pid) pids.push(row.pid);
        }
      }
      sample.winProc = await queryProcessMetrics(pids, { timeoutMs: 15000 });
    }

    this.samples.push(sample);
    if (this.onSample) {
      try { this.onSample(sample, index); } catch (_e) { /* 观察者异常不影响采样 */ }
    }

    if (this.fullEvery > 0 && index % this.fullEvery === 0 && this.win && !this.win.isDestroyed()) {
      try {
        const text = await this.win.webContents.executeJavaScript(FULL_JS, true);
        const parsed = safeJsonParse(text, null);
        if (parsed) {
          parsed.index = index;
          parsed.phase = this.phase;
          parsed.t = nowMs();
          this.fullSnapshots.push(parsed);
        }
      } catch (_e) { /* 阶段快照失败不致命 */ }
    }
  }

  summary() {
    return {
      intervalMs: this.intervalMs,
      maxSamples: this.maxSamples,
      collected: this.samples.length,
      fullSnapshots: this.fullSnapshots.length,
      truncated: this.truncated,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      lastError: this.lastError,
    };
  }
}

module.exports = { BoundedSampler };
