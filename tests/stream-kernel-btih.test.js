'use strict';

/**
 * B1：stream-kernel/btih.js 归一契约测。
 * ----------------------------------------------------------------------------
 * 覆盖 base32/hex、大小写、magnet/urn/裸串形态、无效输入返回 null，
 * 以及 v2（urn:btmh）不被当作 btih 归一。
 * 运行：node --test tests/stream-kernel-btih.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'desktop', 'stream-kernel', 'btih.js');

const sandbox = {
  require: () => ({}),
  module: { exports: {} },
  __dirname: path.dirname(SRC),
  console,
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(SRC, 'utf8'), sandbox, { filename: 'btih.js' });
const { normalizeBtih, base32ToHex, extractRawHash, isV2Magnet } = sandbox.module.exports;

const HEX = '43519d14444904f6015e1a0d92018068fb0a49fa';
const B32 = 'iniz2fcejecpmak6digzeamand5qusp2';

test('B1-btih：hex / base32 / 大小写归一结果一致', () => {
  const want = HEX;
  assert.strictEqual(normalizeBtih(HEX), want);
  assert.strictEqual(normalizeBtih(HEX.toUpperCase()), want);
  assert.strictEqual(normalizeBtih(B32), want);
  assert.strictEqual(normalizeBtih(B32.toUpperCase()), want);
});

test('B1-btih：magnet / urn:btih / 裸串都归一到同一 hex', () => {
  const magnetHex = 'magnet:?xt=urn:btih:' + HEX.toUpperCase() + '&tr=https%3A%2F%2Ftracker%2Fannounce&dn=x';
  const magnetB32 = 'magnet:?xt=urn:btih:' + B32 + '&dn=y';
  assert.strictEqual(normalizeBtih(magnetHex), HEX);
  assert.strictEqual(normalizeBtih(magnetB32), HEX);
  assert.strictEqual(normalizeBtih('urn:btih:' + HEX), HEX);
  assert.strictEqual(normalizeBtih('  ' + HEX + '  '), HEX, '应容忍首尾空白');
});

test('B1-btih：base32ToHex 单独可用且非法返回 null', () => {
  assert.strictEqual(base32ToHex(B32.toUpperCase()), HEX);
  assert.strictEqual(base32ToHex(''), null);
  assert.strictEqual(base32ToHex('abc'), null);
  assert.strictEqual(base32ToHex('notinbase32alphabet0000000000'), null, '含非法字符应 null');
  assert.strictEqual(base32ToHex(B32.slice(0, 31)), null, '长度不足应 null');
});

test('B1-btih：无效输入一律返回 null', () => {
  for (const bad of ['', '   ', null, undefined, 0, {}, [],
    'hello world', 'z'.repeat(40), '0'.repeat(32), HEX.slice(0, 39), B32 + 'a',
    'magnet:?dn=no-hash', 'magnet:?xt=urn:sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']) {
    assert.strictEqual(normalizeBtih(bad), null, '应为 null：' + String(bad));
  }
});

test('B1-btih：v2/hybrid（urn:btmh）不作为 btih 归一，isV2Magnet 可识别', () => {
  const v2 = 'magnet:?xt=urn:btmh:1220caf1e1c30e4a5b3cf4a95a2a1a4d0e4b7f6a5c9d8e7f6a5b4c3d2e1f0a9b8&dn=v2';
  assert.strictEqual(normalizeBtih(v2), null, 'btmh 不应被当作 btih');
  assert.strictEqual(isV2Magnet(v2), true);
  assert.strictEqual(isV2Magnet('magnet:?xt=urn:btih:' + HEX), false);
  assert.strictEqual(isV2Magnet(''), false);
  assert.strictEqual(isV2Magnet(null), false);
});

test('B1-btih：extractRawHash 对 magnet 与裸 hash 的提取', () => {
  assert.strictEqual(extractRawHash('magnet:?xt=urn:btih:' + B32), B32);
  assert.strictEqual(extractRawHash(HEX.toUpperCase()), HEX.toUpperCase());
  assert.strictEqual(extractRawHash(''), '');
});
