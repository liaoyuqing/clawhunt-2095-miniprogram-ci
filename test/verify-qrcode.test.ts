/**
 * 二维码 PNG 回读校验的单元测试：编码 -> 落盘 -> 从像素读回 -> 比对原文。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getStructure, writeQrCodePng } from '../scripts/lib/qrcode.ts';
import {
  buildFunctionMask,
  checkFunctionPatterns,
  decodePngGray,
  deinterleave,
  parseBytePayload,
  pixelsToMatrix,
  readCodewords,
  readFormatInfo,
  rsRemainderCheck,
  verifyQrPng
} from '../scripts/verify-qrcode.ts';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-verify-'));
}

test('PNG 解码回像素矩阵', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('round trip', out, { scale: 4 });
    const image = decodePngGray(fs.readFileSync(out));
    assert.equal(image.width, image.height);
    assert.ok(image.width > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('从像素还原的矩阵通过了定位图案与定时图形检查', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('https://example.com/a?b=1', out, { scale: 5 });
    const image = decodePngGray(fs.readFileSync(out));
    const { matrix } = pixelsToMatrix(image);
    assert.deepEqual(checkFunctionPatterns(matrix), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('回读内容与写入内容一致', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    const text = 'https://example.com/miniprogram/preview?version=9.9.9';
    writeQrCodePng(text, out, { scale: 6 });
    const result = verifyQrPng(out);
    assert.equal(result.text, text);
    assert.equal(result.rsOk, true);
    assert.deepEqual(result.problems, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('两份格式信息一致', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('format info', out, { scale: 5 });
    const { matrix } = pixelsToMatrix(decodePngGray(fs.readFileSync(out)));
    const info = readFormatInfo(matrix);
    assert.equal(info.first, info.second);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('功能模块占用图覆盖全部定位图案区域', () => {
  const fixed = buildFunctionMask(6);
  assert.equal(fixed[0]![0], true);
  assert.equal(fixed[6]![6], true);
  assert.equal(fixed[8]![0], true);
  const size = fixed.length;
  assert.equal(size, 41);
});

/** 按分块结构把交错码字切成独立块，便于逐块做 RS 校验。 */
function splitBlocks(codewords: number[], version: number, ecLevel: 'L' | 'M' | 'Q' | 'H'): number[][] {
  const spec = getStructure(version, ecLevel);
  const sizes: number[] = [];
  for (const group of spec.groups) {
    for (let i = 0; i < group.count; i += 1) sizes.push(group.dataEach);
  }
  const blocks: number[][] = sizes.map((n) => new Array<number>(n + spec.ec).fill(0));
  const maxData = Math.max(...sizes);
  let idx = 0;
  for (let i = 0; i < maxData; i += 1) {
    for (let b = 0; b < sizes.length; b += 1) if (i < sizes[b]!) blocks[b]![i] = codewords[idx++] ?? 0;
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (let b = 0; b < sizes.length; b += 1) blocks[b]![sizes[b]! + i] = codewords[idx++] ?? 0;
  }
  return blocks;
}

test('每个块的 Reed-Solomon 校验余式为零', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('tamper check', out, { scale: 5 });
    const { matrix, version } = pixelsToMatrix(decodePngGray(fs.readFileSync(out)));
    const info = readFormatInfo(matrix);
    const codewords = readCodewords(matrix, version, info.mask);
    const spec = getStructure(version, info.ecLevel);
    const blocks = splitBlocks(codewords, version, info.ecLevel);
    assert.ok(blocks.length > 0);
    for (const block of blocks) {
      assert.equal(rsRemainderCheck(block, spec.ec), true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RS 校验能识别被篡改的块', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    writeQrCodePng('tamper check', out, { scale: 5 });
    const { matrix, version } = pixelsToMatrix(decodePngGray(fs.readFileSync(out)));
    const info = readFormatInfo(matrix);
    const codewords = readCodewords(matrix, version, info.mask);
    const spec = getStructure(version, info.ecLevel);
    const blocks = splitBlocks(codewords, version, info.ecLevel);
    const first = blocks[0]!;
    assert.equal(rsRemainderCheck(first, spec.ec), true);
    const broken = first.slice();
    broken[3] = (broken[3]! ^ 0xff) & 0xff;
    assert.equal(rsRemainderCheck(broken, spec.ec), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('反交错后能解析出原始载荷', () => {
  const dir = tmpDir();
  try {
    const out = path.join(dir, 'qr.png');
    const text = 'payload-1234567890';
    writeQrCodePng(text, out, { scale: 5 });
    const { matrix, version } = pixelsToMatrix(decodePngGray(fs.readFileSync(out)));
    const info = readFormatInfo(matrix);
    const codewords = readCodewords(matrix, version, info.mask);
    const { data, rsOk } = deinterleave(codewords, version, info.ecLevel);
    assert.equal(rsOk, true);
    assert.equal(parseBytePayload(data, version), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
