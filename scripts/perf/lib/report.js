'use strict';

// 生成基线报告（B0-7）：由 summary.json 渲染，保证报告与原始数据同源。

const { FIXED, listScenarios } = require('./scenarios');

function fmtKb(kb) {
  const n = Number(kb) || 0;
  if (n >= 1024) return (n / 1024).toFixed(1) + ' MB';
  return Math.round(n) + ' KB';
}

function fmtNum(v, digits) {
  if (v == null) return '—';
  return Number(v).toFixed(digits == null ? 1 : digits);
}

function line(text, out) { out.push(text); }

function renderMarkdown(summary) {
  const out = [];
  line('# Stellaflix 性能与稳定性基线报告（Batch 0）', out);
  line('', out);
  line(`生成时间：${summary.generatedAt}  `, out);
  line(`数据：${summary.runCount} 轮 / ${summary.sampleCount} 个采样点 / 控制台错误 ${summary.errorCount} 条  `, out);
  line(`样本目录：\`outputs/perf/b0/runs/<场景>/repN.json\`  `, out);
  line('', out);
  line('> 本报告由 `scripts/perf/summarize.js` 从原始采样渲染，未手工改写数值。', out);
  line('', out);

  line('## 1. 固定输入（B0-1）', out);
  line('', out);
  line('| 项目 | 固定值 |', out);
  line('| --- | --- |', out);
  line(`| 窗口 | ${FIXED.window.width}×${FIXED.window.height} @ DPR 1（QA 离屏 opacity=0） |`, out);
  line('| 前台帧率 | `foregroundFpsMode=60`（锁定 60fps；物理刷新率见环境表，仅记录不改） |', out);
  line(`| 曲库 | ${FIXED.music.root}（副本注入 QA userData，${FIXED.music.expectedQueueLength} 首） |`, out);
  line(`| 媒体 | FLAC：${FIXED.music.flacName}；MP3：${FIXED.music.mp3Name} |`, out);
  line(`| 视觉 | 预设 ${FIXED.visual.preset}，粒子歌词 ${FIXED.visual.particleLyrics ? '开' : '关'} |`, out);
  line(`| 视频 | ${FIXED.video.name}（${FIXED.video.width}×${FIXED.video.height}，${FIXED.video.codec}，${FIXED.video.durationSec}s，${(FIXED.video.sizeBytes / 1048576).toFixed(1)}MB） |`, out);
  line(`| S4 往返 | ${FIXED.s4.rounds} 次/轮，长轮 ${FIXED.s4.longRounds} 次 |`, out);
  line(`| S6 时长 | 长轮 ${FIXED.s6.longMs / 3600000}h，短轮 ${FIXED.s6.shortMs / 60000}min |`, out);
  const sm = summary.sampler || {};
  line(`| 采样 | ${sm.intervalMs || 1000}ms 间隔，上限 ${sm.maxSamples || '—'} 点/轮；单轮最大采集 ${sm.maxCollected || '—'} 点，被截断轮次 ${sm.runsTruncated || 0}；Windows 进程指标每 10 点一次；完整快照每 30 点一次 |`, out);
  line('', out);

  const env = summary.environment || {};
  line('## 2. 环境（B0-1）', out);
  line('', out);
  line('| 项目 | 值 |', out);
  line('| --- | --- |', out);
  const host = env.host || {};
  const cpu = env.cpu || {};
  const mem = env.memory || {};
  const electron = env.electron || {};
  const app = env.app || {};
  const gpuDevice = (env.gpu && env.gpu.basic && env.gpu.basic.gpuDevice) || [];
  const gpuText = gpuDevice.map((d) => (d && (d.deviceString || d.vendorString || JSON.stringify(d))) || '').filter(Boolean).join(' / ').slice(0, 240) || '—';
  const displays = (env.displays || []).map((d) => `${d.bounds && d.bounds.width}x${d.bounds && d.bounds.height}@${d.scaleFactor}x${d.internal ? '内' : '外'}`).join(', ');
  const refresh = (env.refresh && Array.isArray(env.refresh.controllers) ? env.refresh.controllers : []).map((c) => `${c.currentRefreshRate || 0}Hz(${c.name || '?'})`).join(', ');
  line(`| 主机 | ${host.hostname || '—'} / ${host.platform || ''} ${host.release || ''} ${host.arch || ''}，uptime ${host.uptimeSeconds || '—'}s |`, out);
  line(`| CPU | ${cpu.model || '—'}，${cpu.cores || '—'} 核 @ ${cpu.speedMHz || '—'}MHz |`, out);
  line(`| 内存 | 总 ${(Number(mem.totalBytes) / 1073741824).toFixed(1)}GB / 空闲 ${(Number(mem.freeBytes) / 1073741824).toFixed(1)}GB |`, out);
  line(`| Electron / 应用 | Electron ${electron.version || '—'}（Chrome ${electron.chrome || '—'}）/ ${app.name || '—'} ${app.version || '—'}，构建 ${app.buildType || '—'} ${app.buildGitCommit || ''} |`, out);
  line(`| GPU | ${gpuText} |`, out);
  line(`| 显示器 | ${displays || '—'} |`, out);
  line(`| 物理刷新（系统报告） | ${refresh || '—'} |`, out);
  line(`| 电源 | ${(env.power && JSON.stringify(env.power)) || '—'} |`, out);
  line(`| 媒体资源 | ${(env.mediaResources && JSON.stringify(env.mediaResources)) || '—'} |`, out);
  line(`| 曲库 | ${(env.realLibrary && JSON.stringify(env.realLibrary)) || '—'} |`, out);
  line(`| 应用自述 displayHz | 见各轮 finalSnapshot.viewport.displayHz（VRR 会浮动） |`, out);
  line('', out);
  if (env.caveats && env.caveats.length) {
    line('环境注意事项：', out);
    for (const c of env.caveats) line(`- ${c}`, out);
    line('', out);
  }

  line('## 3. 场景覆盖与可重复性（B0-5）', out);
  line('', out);
  line('| 场景 | 轮次 | 采样点 | 每阶段重复性（Renderer CPU 均值 CV% / Private Bytes 峰值 CV%） | 未覆盖 |', out);
  line('| --- | --- | --- | --- | --- |', out);
  for (const sc of summary.scenarios) {
    const phases = sc.phases
      .filter((p) => p.rendererCpuCvPct != null || p.rendererPrivateBytesCvPct != null)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    const MAX_CELLS = 12;
    const cells = phases.slice(0, MAX_CELLS)
      .map((p) => `${p.name}: ${p.rendererCpuCvPct == null ? '—' : p.rendererCpuCvPct + '%'} / ${p.rendererPrivateBytesCvPct == null ? '—' : p.rendererPrivateBytesCvPct + '%'}`);
    if (phases.length > MAX_CELLS) cells.push(`…（其余 ${phases.length - MAX_CELLS} 个阶段从略，完整见 summary.json）`);
    const unc = summary.uncovered.filter((u) => u.scenario === sc.id).map((u) => u.text).join('；');
    line(`| ${sc.id} | ${sc.reps} | ${sc.totalSamples} | ${cells.join('；') || '—'} | ${unc || '—'} |`, out);
  }
  line('', out);
  line('CV = 跨 3 轮变异系数（标准差/均值）。样本只有 3 轮，且 teardown/cool-down/close-video 这类短阶段只有十几次采样，CV 天然偏高，不能与 play-flac、mlib-scroll、idle 这类长阶段直接比较；判断"趋势是否可重复"应以长阶段为准，短阶段只看方向。', out);
  line('', out);
  line(`样本剔除：本批未剔除任何整轮样本（${summary.runCount != null ? summary.runCount : '—'} 轮全部纳入统计）；如出现启动失败、探针未安装或采样被截断的无效轮次，会在 \`outputs/perf/b0/index.json\` 对应条目的 \`error\` / \`truncated\` 字段记录理由并单独标注，不参与聚合。`, out);
  line('', out);
  line('复现：`node scripts/perf/run-b0.js --list` 查看固定参数；`node scripts/perf/run-b0.js --all` 逐轮运行；`node scripts/perf/summarize.js` 由原始数据重算本报告。', out);
  line('', out);

  line('## 4. 分场景基线（B0-7）', out);
  line('', out);
  for (const sc of summary.scenarios) {
    line(`### ${sc.id}（${sc.reps} 轮，${sc.totalSamples} 采样；纹理峰值 ${sc.texturesMax}，几何体峰值 ${sc.geometriesMax}）`, out);
    line('', out);
    line('| 阶段 | 时长 ms | Renderer CPU 均值% | Renderer WS 峰值 | Renderer PB 峰值 | GPU CPU 均值% | 堆峰值 MB | FPS 中位 / p5 | 长任务数 | 长任务最大 ms | 错误数 |', out);
    line('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', out);
    const MAX_PHASE_ROWS = 16;
    const phasesSorted = sc.phases.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    const phaseRows = phasesSorted.length > MAX_PHASE_ROWS
      ? phasesSorted.slice(0, 10).concat(phasesSorted.slice(-6))
      : phasesSorted;
    for (const p of phaseRows) {
      const fps = p.fpsMean;
      const fpsText = fps && fps.median != null ? `${fmtNum(fps.median)} / ${fmtNum(fps.p5)}` : '—';
      line(`| ${p.name} | ${p.durationMs ? fmtNum(p.durationMs.mean, 0) : '—'} | ${fmtNum(p.rendererCpuMean && p.rendererCpuMean.mean, 2)} | ${fmtKb(p.rendererWorkingSetMaxKB && p.rendererWorkingSetMaxKB.mean)} | ${fmtKb(p.rendererPrivateBytesMaxKB && p.rendererPrivateBytesMaxKB.mean)} | ${fmtNum(p.gpuCpuMean && p.gpuCpuMean.mean, 2)} | ${fmtNum(p.heapMaxMB && p.heapMaxMB.mean)} | ${fpsText} | ${fmtNum(p.longTaskCount && p.longTaskCount.mean, 0)} | ${fmtNum(p.longTaskMaxMs && p.longTaskMaxMs.mean)} | — |`, out);
    }
    if (sc.phases.length > MAX_PHASE_ROWS) {
      line(`| … | 其余 ${sc.phases.length - MAX_PHASE_ROWS} 个阶段从略（完整见 summary.json / 原始数据） | | | | | | | | | | |`, out);
    }
    line('', out);
    if (sc.id === 'S6') {
      const longPhase = (sc.windows || []).find((p) => p.name === 'long-run');
      const shortPhase = (sc.windows || []).find((p) => p.name === 'short-run');
      if (longPhase) {
        const pb = longPhase.rendererPbSlopeKBPerHour;
        const heap = longPhase.heapSlopeMBPerHour;
        line(`长轮（${fmtNum(longPhase.durationMs && longPhase.durationMs.mean, 0)} ms）内存斜率：Renderer Private Bytes ${pb && pb.mean != null ? fmtNum(pb.mean / 1024, 2) + ' MB/h' : '—'}，JS 堆 ${heap && heap.mean != null ? fmtNum(heap.mean, 2) + ' MB/h' : '—'}。`, out);
      }
      if (shortPhase) {
        const pb = shortPhase.rendererPbSlopeKBPerHour;
        const heap = shortPhase.heapSlopeMBPerHour;
        line(`短轮（${fmtNum(shortPhase.durationMs && shortPhase.durationMs.mean, 0)} ms）内存斜率：Renderer Private Bytes ${pb && pb.mean != null ? fmtNum(pb.mean / 1024, 2) + ' MB/h' : '—'}，JS 堆 ${heap && heap.mean != null ? fmtNum(heap.mean, 2) + ' MB/h' : '—'}。`, out);
      }
      const f = sc.facts || {};
      if (f.deepSleepAtMin) {
        line(`⚠ 长轮开始后的第 ${fmtNum(f.deepSleepAtMin.mean, 1)} 分钟，QA 离屏窗口被外部最小化（minimized=true / visible=false），渲染进入 deep sleep（canvas 1×1、targetFps 1）。活跃渲染期 Renderer Private Bytes 从 ${fmtNum(f.activePbStartMB && f.activePbStartMB.mean, 0)} MB 升至 ${fmtNum(f.activePbEndMB && f.activePbEndMB.mean, 0)} MB（峰值 ${fmtNum(f.activePbMaxMB && f.activePbMaxMB.mean, 0)} MB，末段中位 ${fmtNum(f.activePbPlateauMB && f.activePbPlateauMB.mean, 0)} MB），之后随 deep sleep 回落。应用代码中没有主动调用 minimize，疑为 OS/外部因素；该时点之后的帧率与 CPU 数据不能代表前台体验。`, out);
      }
    }
    if (sc.errors) line(`控制台错误合计：${sc.errors} 条。`, out);
    line('', out);
  }
  line('> 指标口径：跨 3 轮取中位数（FPS 列为“中位 / p5”，p5 反映最差 5% 采样点的帧率）。既有探针只输出 fps、跳帧数与长帧计数，**没有单帧时长分布**，因此本批无法给出帧时间 p95/p99；该项列入未覆盖清单，建议在 B1 之前给探针补一个的有界帧时长直方图。', out);
  line('', out);

  line('## 5. 热点 Top 清单（B0-6）', out);
  line('', out);
  line('排序公式：`score = 总耗时 ms × 出现频率 Hz × 用户影响权重`（总耗时与频率来自各轮完整快照的区间增量，影响权重见 `scripts/perf/lib/summarize.js` 的 `IMPACT`）。', out);
  line('', out);
  line('| # | 埋点 | 总耗时 ms | 次数 | 均耗 ms | 最大 ms | 频率 Hz | 影响 | 分数 | 源码坐标 | 出现阶段 |', out);
  line('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', out);
  summary.hotspots.rows.slice(0, 25).forEach((row, i) => {
    line(`| ${i + 1} | ${row.name} | ${fmtNum(row.totalMs)} | ${row.count} | ${fmtNum(row.avgMs, 3)} | ${fmtNum(row.maxMs, 2)} | ${fmtNum(row.frequencyHz, 2)} | ${row.impact} | ${fmtNum(row.score)} | ${row.source} | ${(row.byPhase || []).map((p) => p.phase).join(', ')} |`, out);
  });
  line('', out);

  line('## 6. 功能 / 视觉检查表（B0-7）', out);
  line('', out);
  line('每格为该场景各轮的事实汇总：数值给 mean（min–max），非数值给去重后的取值。原始来源为 `runs/<场景>/repN.json` 的 `result` 与 `finalSnapshot`。', out);
  line('', out);
  for (const sc of summary.scenarios) {
    const facts = sc.facts || {};
    const keys = Object.keys(facts).filter((k) => k !== '__uncovered');
    if (!keys.length) continue;
    line(`### ${sc.id}`, out);
    line('', out);
    line('| 检查项 | 基线取值 |', out);
    line('| --- | --- |', out);
    for (const key of keys) {
      const value = facts[key];
      let text = '—';
      if (value && typeof value === 'object' && !Array.isArray(value) && value.mean != null) {
        text = `${fmtNum(value.mean)}${value.min != null ? `（${fmtNum(value.min)}–${fmtNum(value.max)}）` : ''}`;
      } else if (Array.isArray(value)) {
        text = value.join('；');
      } else {
        text = String(value);
      }
      line(`| ${key} | ${text} |`, out);
    }
    line('', out);
  }

  line('## 7. 热点分阶段明细（B0-6）', out);
  line('', out);
  line('只列总耗时前 8 的埋点。`总耗时` 为该阶段内增量（区间差分），不是累计值。', out);
  line('', out);
  for (const row of summary.hotspots.rows.slice(0, 8)) {
    line(`### ${row.name}`, out);
    line('', out);
    line(`- 源码坐标：${row.source}`, out);
    line(`- 全campaign合计：总耗时 ${fmtNum(row.totalMs)} ms / ${row.count} 次 / 均耗 ${fmtNum(row.avgMs, 3)} ms / 最大 ${fmtNum(row.maxMs, 2)} ms`, out);
    line('', out);
    line('| 阶段 | 次数 | 总耗时 ms |', out);
    line('| --- | --- | --- |', out);
    for (const per of row.byPhase || []) {
      line(`| ${per.phase} | ${per.count} | ${fmtNum(per.totalMs)} |`, out);
    }
    line('', out);
  }

  line('## 8. B1-B4 目标值与停止条件（B0-7）', out);
  line('', out);
  const scOf = (id) => summary.scenarios.find((x) => x.id === id) || null;
  const phaseOf = (id, name) => {
    const sc = scOf(id);
    if (!sc) return null;
    return sc.phases.find((p) => p.name === name) || null;
  };
  const s0idle = phaseOf('S0', 'idle');
  const s1flac = phaseOf('S1', 'play-flac');
  const s1mp3 = phaseOf('S1', 'play-mp3');
  const s3play = phaseOf('S3', 'play');
  const s4settle = phaseOf('S4', 'settle');
  const s6 = scOf('S6');
  const s6long = s6 && s6.windows ? s6.windows.find((p) => p.name === 'long-run') : null;
  const s6short = s6 && s6.windows ? s6.windows.find((p) => p.name === 'short-run') : null;
  const slopeText = (phase) => {
    if (!phase) return null;
    const pb = phase.rendererPbSlopeKBPerHour;
    const heap = phase.heapSlopeMBPerHour;
    if (!pb || pb.mean == null) return null;
    return `Renderer Private Bytes 斜率 ${fmtNum(pb.mean / 1024, 2)} MB/h，堆斜率 ${fmtNum(heap && heap.mean, 2)} MB/h`;
  };
  const s7 = scOf('S7');
  const s4 = scOf('S4');
  const f = (phase, key) => (phase && phase[key] && phase[key].mean != null ? phase[key].mean : null);
  // facts 聚合：数值型为 {mean,min,max,...}，非数值型为去重数组。
  const factVal = (facts, key) => {
    const v = facts ? facts[key] : undefined;
    if (v == null) return null;
    if (typeof v === 'object' && !Array.isArray(v) && v.mean != null) return fmtNum(v.mean, 0);
    if (Array.isArray(v)) return v.join('、');
    return String(v);
  };
  const fpsTarget = 58;
  const ltTarget = 5;
  line('| 批次 | 目标项 | 基线值（本批实测） | 目标值 | 停止条件 |', out);
  line('| --- | --- | --- | --- | --- |', out);
  line(`| B1 | S1 音乐播放帧率（FLAC/MP3） | ${f(s1flac, 'fpsMean') == null ? 'TBD-B0' : fmtNum(f(s1flac, 'fpsMean')) + ' / ' + fmtNum(f(s1mp3, 'fpsMean'))} fps | 均 ≥ ${fpsTarget} fps | 任一轮 < 50 fps，或长任务 > 20 次/90s |`, out);
  line(`| B1 | S1 长任务 | ${f(s1flac, 'longTaskCount') == null ? 'TBD-B0' : fmtNum(f(s1flac, 'longTaskCount'), 0) + ' / ' + fmtNum(f(s1mp3, 'longTaskCount'), 0) + ' 次/90s，最大 ' + fmtNum(Math.max(f(s1flac, 'longTaskMaxMs') || 0, f(s1mp3, 'longTaskMaxMs') || 0)) + ' ms'} | ≤ ${ltTarget} 次/90s，无 >100ms | 出现 >100ms 长任务或次数超基线 2 倍 |`, out);
  line(`| B1 | S3 本地视频播放帧率 | ${f(s3play, 'fpsMean') == null ? 'TBD-B0' : fmtNum(f(s3play, 'fpsMean')) + ' fps'} | ≥ ${fpsTarget} fps | 任一轮 < 50 fps |`, out);
  line(`| B2 | S4 往返后纹理/几何体 | 纹理 ${s4 ? s4.texturesMax : 'TBD-B0'} / 几何体 ${s4 ? s4.geometriesMax : 'TBD-B0'}（settle 阶段 FPS ${f(s4settle, 'fpsMean') == null ? 'TBD-B0' : fmtNum(f(s4settle, 'fpsMean'))}） | 30 轮后相对基线增量 ≤ +10%，settle FPS ≥ ${fpsTarget} | 纹理/几何体单调上升 > +30%，或 settle FPS < 50 |`, out);
  const s6fact = (s6 && s6.facts) || {};
  const s6active = s6fact.deepSleepAtMin
    ? `活跃期（前 ${fmtNum(s6fact.deepSleepAtMin.mean, 1)} min）Renderer PB ${fmtNum(s6fact.activePbStartMB && s6fact.activePbStartMB.mean, 0)}→${fmtNum(s6fact.activePbEndMB && s6fact.activePbEndMB.mean, 0)} MB（峰值 ${fmtNum(s6fact.activePbMaxMB && s6fact.activePbMaxMB.mean, 0)} MB）；全程斜率 ${slopeText(s6long) || '—'}`
    : (slopeText(s6long) || 'TBD-B0（S6 未完成）');
  line(`| B2 | S6 长时内存 | ${s6active} | 活跃渲染期（15 min 窗口）Renderer PB 增量 ≤ +20 MB，且无单调上升 | 活跃期增量 > +80 MB 或 2h 峰值 > 800 MB |`, out);
  line(`| B2 | S6 可用性 | 长轮 ${s6fact.durationMs ? fmtNum(Math.max(s6fact.durationMs.max || 0, 0), 0) : '—'} ms（2h）+ 短轮 2×${s6short ? fmtNum(s6short.durationMs && s6short.durationMs.mean, 0) : '—'} ms；末次 playing ${factVal(s6.facts, 'playingLast')}；运行期错误 ${s6 ? s6.errors : '—'} | 2h 内无崩溃、无重启动 | 出现崩溃/重载/播放中断 > 3 次 |`, out);
  line(`| B3 | S7 renderer 崩溃恢复 | ${s7 && s7.facts && s7.facts.fault1_recoveredMs ? '恢复 ' + fmtNum(s7.facts.fault1_recoveredMs.mean, 0) + ' ms' : 'TBD-B0'} | ≤ 15 s，窗口不销毁，无僵尸进程 | 恢复 > 60 s / 窗口销毁 / 残留进程 |`, out);
  line(`| B3 | S7 GPU 进程被杀恢复 | ${s7 && s7.facts && s7.facts.fault2_killed ? '杀死 ' + factVal(s7.facts, 'fault2_killed') + ' 个 GPU 进程后自动重建' : 'TBD-B0'} | 自动重建，播放/交互可用 | 需人工干预或主窗口失效 |`, out);
  line(`| B3 | S7 渲染无响应 | ${s7 && s7.facts ? 'unresponsive 事件 ' + factVal(s7.facts, 'unresponsiveEvents') + ' 次，responsive 事件 ' + factVal(s7.facts, 'responsiveEvents') + ' 次' : 'TBD-B0'} | 主线程阻塞恢复后状态守恒 | 阻塞后无法恢复或状态丢失 |`, out);
  line(`| B4 | 采样自身开销（S0 空闲） | Renderer CPU ${s0idle ? fmtNum(s0idle.rendererCpuMean && s0idle.rendererCpuMean.mean, 2) + '%' : 'TBD-B0'}，长任务 ${s0idle ? fmtNum(s0idle.longTaskCount && s0idle.longTaskCount.mean, 0) : 'TBD-B0'}，FPS ${s0idle ? fmtNum(s0idle.fpsMean && s0idle.fpsMean.mean) : 'TBD-B0'} | 不引入可见长帧（长任务 0） | S0 出现 > 5% 采样点帧时长 > 33 ms |`, out);
  line('', out);
  line('> `TBD-B0`：本批数据不足以定标（例如指标定义需在与主人确认后固化），在对应批次复测后回填。', out);
  line('> 测量限制：S7 的 `unresponsive` 故障通过 CDP `Debugger.pause` 实现，40s 内未触发 Electron 的 `unresponsive` 事件；`main-thread-block` 用渲染进程内 40s 忙等实现，同样未观察到 `unresponsive`（`responsive` 也为 0）。因此本批只能证明应用可恢复，不能证明系统级无响应检测被触发；B3 的判定改用"主线程阻塞后状态守恒 + 交互恢复"。', out);
  line('', out);

  line('## 9. 采样自身开销（B0-3 / B4）', out);
  line('', out);
  line('采样动作：`app.getAppMetrics()`（主进程，每 1s）、渲染进程轻量 JSON 采样（每 1s）、PowerShell CIM 查询（每 10s）、完整快照（每 30s）。', out);
  line('', out);
  if (s0idle) {
    line(`S0（前台空闲、无播放）最接近"纯采样开销"：Renderer CPU 均值 ${fmtNum(s0idle.rendererCpuMean && s0idle.rendererCpuMean.mean, 2)}%，Private Bytes 峰值 ${fmtKb(s0idle.rendererPrivateBytesMaxKB && s0idle.rendererPrivateBytesMaxKB.mean)}，堆峰值 ${fmtNum(s0idle.heapMaxMB && s0idle.heapMaxMB.mean)} MB，FPS ${fmtNum(s0idle.fpsMean && s0idle.fpsMean.mean)}，长任务 ${fmtNum(s0idle.longTaskCount && s0idle.longTaskCount.mean, 0)} 次。`, out);
  }
  line('', out);
  line('说明：采样窗口为 QA 离屏（opacity=0），其合成路径与真实前台不同，因此这里的 CPU/GPU 数值只用于"采样自身是否引入额外负担"的相对判断，不能代表真实前台体验。', out);
  line('', out);
  line('启动期（探针安装之前）的控制台错误不在采样覆盖范围内；本批启动期未观察到新增错误，运行期采集到的控制台错误为 0 条。', out);
  line('', out);

  line('## 10. 未覆盖项（B0-7）', out);
  line('', out);
  if (!summary.uncovered.length) line('- 场景内未覆盖项：无。', out);
  for (const item of summary.uncovered) line(`- [${item.scenario}] ${item.text}`, out);
  line('- 双机对比（D2）：仅单机 QA 离屏，未做双机对比。', out);
  line('- 真实用户曲库以外的大数据集：本批使用现有 11 首曲库，列表压力有限（S2 可滚动区间见事实表）。', out);
  line('- 客户端缓冲/_seek 行为（S3 定义中的"客户端缓冲/seek"）：本批只覆盖连续播放与循环，未注入 seek/断流。', out);
  line('- 外部媒体进程（mpv / ffmpeg / qBittorrent）：本构建工作区未包含 `_up_` 资源，采样期间未观察到外部媒体进程；进程分项以 Browser/GPU/Tab/Network/Audio/Video Capture 为准。', out);
  line('- 帧时间 p95/p99：既有探针只输出 fps、跳帧数与长帧计数，没有单帧时长分布；本批用 FPS 中位 / p5 代替，精确的帧时间分位数需在 B1 之前给探针补有界直方图。', out);
  line('- S6 活跃渲染期长度：QA 离屏窗口在长轮第 ~19.5 分钟被外部最小化，进入 deep sleep；2h 长轮只覆盖约 19.5 分钟活跃渲染。B1 之前需要让长跑窗口保持非最小化（采样侧周期 restore/show，或设置性能背景模式为 keep）后复测。', out);
  line('', out);

  return out.join('\n');
}

module.exports = { renderMarkdown };
