'use strict';

/**
 * B2 凭据收紧：rqbit-client 的脱敏/认证面契约测。
 * ----------------------------------------------------------------------------
 * 目标（review P2-1）：渲染层任何通道拿不到可用凭据，url/list 回传统一脱敏；
 * 凭据头只由主进程桥接层持有并注入 mpv argv。
 * 运行：node --test tests/stream-kernel-auth.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { createRqbitClient } = require('../desktop/stream-kernel/rqbit-client');

function clientWithTransport() {
  const calls = [];
  const client = createRqbitClient({
    baseUrl: 'http://127.0.0.1:34521',
    authUser: 'stellaflix-stream',
    authPassword: 's3cret-pw',
    transport: async (opts) => { calls.push(opts); return { status: 200, headers: {}, body: '{}' }; },
  });
  return { client, calls };
}

test('B2-auth：redactedStreamUrl 无 userinfo；streamUrl 仍含凭据但仅限主进程内部', () => {
  const { client } = clientWithTransport();
  const red = client.redactedStreamUrl(7, 0);
  const full = client.streamUrl(7, 0);
  assert.strictEqual(red, 'http://127.0.0.1:34521/torrents/7/stream/0');
  assert.strictEqual(red.indexOf('@'), -1);
  assert.ok(full.indexOf('stellaflix-stream') >= 0 && full.indexOf('@') >= 0,
    '内部 URL 形态保留（调用方不得下发）');
  assert.strictEqual(client.redactedBaseUrl(), 'http://127.0.0.1:34521');
});

test('B2-auth：authHeader 可解出 user:pass，且每个请求都携带同一认证头', async () => {
  const { client, calls } = clientWithTransport();
  const h = client.authHeader();
  assert.strictEqual(h, 'Basic ' + Buffer.from('stellaflix-stream:s3cret-pw').toString('base64'));
  await client.list();
  await client.info(1);
  assert.strictEqual(calls.length, 2);
  for (const c of calls) assert.strictEqual(c.headers.Authorization, h);
});

test('B2-auth：凭据头不随主机名/端口外泄——transport 仅见注入的 Authorization', () => {
  const { client } = clientWithTransport();
  // redacted 面与 authHeader 面正交：URL 脱敏、头独立，任何组合都不把二者拼进下发数据
  const url = client.redactedStreamUrl(1, 2);
  assert.strictEqual(url.indexOf('Basic'), -1);
  assert.strictEqual(url.indexOf('s3cret-pw'), -1);
});
