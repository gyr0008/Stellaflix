'use strict';

// 汇总入口：读取 outputs/perf/b0/runs/**，产出 summary.json 与 baseline-report.md。
// 用法：electron scripts/perf/summarize.js [--json-only]

const path = require('path');
const { OUT_ROOT, writeJson, ensureDir } = require('./lib/util');
const { buildSummary } = require('./lib/summarize');
const { renderMarkdown } = require('./lib/report');

async function main() {
  const jsonOnly = process.argv.indexOf('--json-only') >= 0;
  const summary = buildSummary();
  const summaryFile = path.join(OUT_ROOT, 'summary.json');
  writeJson(summaryFile, summary);
  console.log('SUMMARY_WRITTEN ' + summaryFile);
  console.log(`runs=${summary.runCount} samples=${summary.sampleCount} errors=${summary.errorCount} hotspots=${summary.hotspots.rows.length}`);
  if (!jsonOnly) {
    const reportFile = path.join(OUT_ROOT, 'baseline-report.md');
    const md = renderMarkdown(summary);
    require('fs').writeFileSync(reportFile, md, 'utf8');
    console.log('REPORT_WRITTEN ' + reportFile);
  }
  const top = summary.hotspots.rows.slice(0, 10);
  for (const row of top) {
    console.log(`HOT ${row.name} totalMs=${row.totalMs} freqHz=${row.frequencyHz} impact=${row.impact} score=${row.score} src=${row.source}`);
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.log('SUMMARIZE_FATAL ' + String(error && error.stack || error));
  process.exit(1);
});
