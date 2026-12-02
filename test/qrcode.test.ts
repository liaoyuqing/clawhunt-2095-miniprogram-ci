/**
 * 二维码生成器的单元测试。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { byteCapacity, toUtf8Bytes, writeQrCodePng } from '../scripts/lib/qrcode.ts';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-qr-'));
}

test('PNG 文件头合法', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('hello', out);
    const head = fs.readFileSync(out).subarray(0, 8);
    assert.deepEqual(Array.from(head), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('生成的 PNG 文件大于 1KB', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    const info = writeQrCodePng('https://example.com/miniprogram/preview?version=1.0.0', out, { scale: 10 });
    assert.ok(info.bytes > 1024, '期望 PNG 大于 1KB，实际 ' + info.bytes);
    assert.equal(fs.statSync(out).size, info.bytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('版本随内容长度增长', () => {
  const dir = tmpDir();
  try {
    const short = writeQrCodePng('a', path.join(dir, 'a.png'));
    const long = writeQrCodePng('x'.repeat(200), path.join(dir, 'b.png'));
    assert.ok(long.version >= short.version);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('toUtf8Bytes 返回 UTF-8 字节数组', () => {
  assert.deepEqual(toUtf8Bytes('AB'), [65, 66]);
  assert.deepEqual(toUtf8Bytes('中'), [0xe4, 0xb8, 0xad]);
});

test('byteCapacity 随版本单调不减', () => {
  let previous = 0;
  for (let version = 1; version <= 10; version += 1) {
    const capacity = byteCapacity(version, 'M');
    assert.ok(capacity >= previous);
    previous = capacity;
  }
});

test('内容超出支持上限时报错', () => {
  const dir = tmpDir();
  try {
    assert.throws(
      () => writeQrCodePng('x'.repeat(2000), path.join(dir, 'big.png')),
      /二维码内容过长|超出当前实现支持的长度上限/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
