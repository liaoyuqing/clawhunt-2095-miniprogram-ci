#!/usr/bin/env node
/**
 * 二维码 PNG 回读校验器。
 *
 * 目的：证明磁盘上的 PNG 真的承载了预期文本，而不是只写了一个 PNG 头。
 * 做法完全独立于编码器的内存状态：
 *   1. 解析 PNG 的 chunk 与 IDAT，还原像素
 *   2. 按暗像素外接框推断模块边长与版本，逐模块采样回 0/1 矩阵
 *   3. 校验三个定位图案、定时图形与两份格式信息
 *   4. 按标准之字形路径读出码字，用格式信息里的掩码还原
 *   5. 用 Reed-Solomon 校验每个块的纠错码字（余式必须全零）
 *   6. 解析字节模式头部，取出原始文本并与期望值比对
 *
 * 用法：
 *   node scripts/verify-qrcode.ts --file dist/preview-qrcode.png --expect "https://..."
 *   node scripts/verify-qrcode.ts --file <png>         仅回读，不比对
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { EC_LEVEL_FROM_BITS, getAlignmentPositions, getStructure } from './lib/qrcode.ts';
import type { EcLevel } from './lib/qrcode.ts';

/* ---------- PNG 解析 ---------- */
/** 解析后的 PNG 位图。 */
export interface PngImage {
  width: number;
  height: number;
  /** 每像素 0..255 的灰度值。 */
  pixels: Uint8Array;
}

function readChunks(buf: Buffer): { type: string; data: Buffer }[] {
  const chunks: { type: string; data: Buffer }[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    chunks.push({ type, data });
    off += 12 + len;
  }
  return chunks;
}

/** 读取只含 filter 0 的 8 位灰度 PNG。 */
export function decodePngGray(buf: Buffer): PngImage {
  const sig = buf.subarray(0, 8);
  const expected = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!sig.equals(expected)) throw new Error('不是合法的 PNG 文件头');
  const chunks = readChunks(buf);
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG 缺少 IHDR');
  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  if (bitDepth !== 8 || colorType !== 0) throw new Error('仅支持 8 位灰度 PNG，实际 bitDepth=' + bitDepth + ' colorType=' + colorType);
  const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const raw = zlib.inflateSync(idat);
  const stride = width + 1;
  if (raw.length !== stride * height) throw new Error('IDAT 解压后长度与图像尺寸不匹配');
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * stride]!;
    if (filter !== 0) throw new Error('第 ' + y + ' 行的 filter 不是 0，实际 ' + filter);
    for (let x = 0; x < width; x += 1) pixels[y * width + x] = raw[y * stride + 1 + x]!;
  }
  return { width, height, pixels };
}

/* ---------- 采样回矩阵 ---------- */
/**
 * 由暗像素外接框推断模块边长与版本，再逐模块中心采样。
 */
export function pixelsToMatrix(image: PngImage): { matrix: number[][]; scale: number; version: number } {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.pixels[y * image.width + x]! < 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error('图像里没有暗像素');
  const spanX = maxX - minX + 1;
  const spanY = maxY - minY + 1;
  if (spanX !== spanY) throw new Error('暗像素外接框不是正方形: ' + spanX + 'x' + spanY);

  let scale = 0;
  let version = 0;
  for (let v = 1; v <= 10; v += 1) {
    const modules = v * 4 + 17;
    if (spanX % modules === 0) {
      scale = spanX / modules;
      version = v;
      break;
    }
  }
  if (!scale) throw new Error('无法从外接框 ' + spanX + ' 推断模块边长');
  const modules = version * 4 + 17;
  const matrix: number[][] = [];
  for (let r = 0; r < modules; r += 1) {
    const row: number[] = [];
    for (let c = 0; c < modules; c += 1) {
      const px = minX + c * scale + Math.floor(scale / 2);
      const py = minY + r * scale + Math.floor(scale / 2);
      row.push(image.pixels[py * image.width + px]! < 128 ? 1 : 0);
    }
    matrix.push(row);
  }
  return { matrix, scale, version };
}

/* ---------- 结构校验 ---------- */
/** 校验三个定位图案与定时图形。 */
export function checkFunctionPatterns(matrix: number[][]): string[] {
  const problems: string[] = [];
  const size = matrix.length;
  const finder = (r0: number, c0: number, name: string): void => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const want = ring || core ? 1 : 0;
        if (matrix[r0 + r]![c0 + c] !== want) problems.push(name + ' 定位图案在 (' + r + ',' + c + ') 不符');
      }
    }
  };
  finder(0, 0, '左上');
  finder(0, size - 7, '右上');
  finder(size - 7, 0, '左下');

  for (let i = 8; i < size - 8; i += 1) {
    const want = i % 2 === 0 ? 1 : 0;
    if (matrix[6]![i] !== want) problems.push('横向定时图形第 ' + i + ' 列不符');
    if (matrix[i]![6] !== want) problems.push('纵向定时图形第 ' + i + ' 行不符');
  }
  return problems;
}

/* ---------- 格式信息 ---------- */
/** 解出纠错等级与掩码编号。 */
export function readFormatInfo(matrix: number[][]): { ecLevel: EcLevel; mask: number; first: number; second: number } {
  const size = matrix.length;
  // 第一份：第 8 列自上而下（跳过第 6 行），再从第 8 行第 7 列往左。
  const firstBits: number[] = [];
  for (let i = 0; i <= 5; i += 1) firstBits.push(matrix[i]![8]!);
  firstBits.push(matrix[7]![8]!);
  firstBits.push(matrix[8]![8]!);
  firstBits.push(matrix[8]![7]!);
  for (let i = 9; i < 15; i += 1) firstBits.push(matrix[8]![14 - i]!);
  let first = 0;
  for (let i = 0; i < 15; i += 1) first |= firstBits[i]! << i;

  // 第二份：第 8 列下方 7 位，第 8 行右侧 8 位。
  const secondBits: number[] = [];
  for (let i = 0; i < 7; i += 1) secondBits.push(matrix[size - 1 - i]![8]!);
  for (let i = 7; i < 15; i += 1) secondBits.push(matrix[8]![size - 15 + i]!);
  let second = 0;
  for (let i = 0; i < 15; i += 1) second |= secondBits[i]! << i;

  const raw = first ^ 0x5412;
  const data = raw >> 10;
  const ecLevel = EC_LEVEL_FROM_BITS[(data >> 3) & 0x3];
  if (!ecLevel) throw new Error('格式信息里的纠错等级不可识别');
  return { ecLevel, mask: data & 0x7, first, second };
}

/* ---------- 掩码与码字读取 ---------- */
const MASK_FNS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

/** 重建功能模块占用图（与编码端规则一致，按标准放置）。 */
export function buildFunctionMask(version: number): boolean[][] {
  const size = version * 4 + 17;
  const fixed: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (r: number, c: number): void => {
    if (r >= 0 && r < size && c >= 0 && c < size) fixed[r]![c] = true;
  };
  const finder = (row: number, col: number): void => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) mark(row + r, col + c);
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 8; i < size - 8; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  const align = getAlignmentPositions(version);
  const inFinder = (r: number, c: number): boolean =>
    (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
  for (const r of align) {
    for (const c of align) {
      if (inFinder(r, c)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) mark(r + dr, c + dc);
      }
    }
  }
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      mark(8, i);
      mark(i, 8);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    mark(8, size - 1 - i);
    mark(size - 1 - i, 8);
  }
  mark(size - 8, 8);
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const r = Math.floor(i / 3);
      const c = (i % 3) + size - 11;
      mark(r, c);
      mark(c, r);
    }
  }
  return fixed;
}

/** 按之字形路径读出全部码字（已去掩码）。 */
export function readCodewords(matrix: number[][], version: number, mask: number): number[] {
  const size = matrix.length;
  const fixed = buildFunctionMask(version);
  const maskFn = MASK_FNS[mask];
  if (!maskFn) throw new Error('掩码编号越界: ' + mask);
  const bits: number[] = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < size; i += 1) {
      const row = upward ? size - 1 - i : i;
      for (let c = 0; c < 2; c += 1) {
        const cc = col - c;
        if (fixed[row]![cc]) continue;
        const value = matrix[row]![cc]! ^ (maskFn(row, cc) ? 1 : 0);
        bits.push(value);
      }
    }
    upward = !upward;
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]!;
    codewords.push(byte);
  }
  return codewords;
}

/* ---------- Reed-Solomon 校验 ---------- */
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGf(): void {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

/** 计算 data 对生成多项式的余式，全零表示纠错码字自洽。 */
export function rsRemainderCheck(block: number[], ecCount: number): boolean {
  let poly = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, GF_EXP[i]!);
    }
    poly = next;
  }
  const buffer = block.slice();
  for (let i = 0; i < block.length - ecCount; i += 1) {
    const coef = buffer[i]!;
    if (coef === 0) continue;
    for (let j = 0; j < poly.length; j += 1) buffer[i + j] = buffer[i + j]! ^ gfMul(poly[j]!, coef);
  }
  return buffer.slice(block.length - ecCount).every((v) => v === 0);
}

/* ---------- 反交错 + 载荷解析 ---------- */
/** 按分块结构反交错，返回每块数据码字与是否所有块的纠错校验都通过。 */
export function deinterleave(codewords: number[], version: number, ecLevel: EcLevel): { data: number[]; rsOk: boolean } {
  const spec = getStructure(version, ecLevel);
  const blockSizes: number[] = [];
  for (const group of spec.groups) {
    for (let i = 0; i < group.count; i += 1) blockSizes.push(group.dataEach);
  }
  const totalBlocks = blockSizes.length;
  const maxData = Math.max(...blockSizes);
  const blocks: number[][] = blockSizes.map((n) => new Array<number>(n + spec.ec).fill(0));

  let idx = 0;
  for (let i = 0; i < maxData; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      if (i < blockSizes[b]!) blocks[b]![i] = codewords[idx++] ?? 0;
    }
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      blocks[b]![blockSizes[b]! + i] = codewords[idx++] ?? 0;
    }
  }

  let rsOk = true;
  const data: number[] = [];
  for (const block of blocks) {
    if (!rsRemainderCheck(block, spec.ec)) rsOk = false;
    data.push(...block.slice(0, block.length - spec.ec));
  }
  return { data, rsOk };
}

/** 解析字节模式载荷，返回原始文本。 */
export function parseBytePayload(dataCodewords: number[], version: number): string {
  const bits: number[] = [];
  for (const byte of dataCodewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >> i) & 1);
  }
  let pos = 0;
  const take = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i += 1) v = (v << 1) | (bits[pos + i] ?? 0);
    pos += n;
    return v;
  };
  const mode = take(4);
  if (mode !== 0b0100) throw new Error('顶层模式不是字节模式，实际 ' + mode.toString(2));
  const lengthBits = version <= 9 ? 8 : 16;
  const length = take(lengthBits);
  const bytes: number[] = [];
  for (let i = 0; i < length; i += 1) bytes.push(take(8));
  return Buffer.from(bytes).toString('utf8');
}

/* ---------- 对外入口 ---------- */
/** 回读结果。 */
export interface VerifyResult {
  version: number;
  ecLevel: EcLevel;
  mask: number;
  scale: number;
  modules: number;
  rsOk: boolean;
  text: string;
  problems: string[];
}

/** 回读一张二维码 PNG。 */
export function verifyQrPng(pngPath: string): VerifyResult {
  const image = decodePngGray(fs.readFileSync(pngPath));
  const { matrix, scale, version } = pixelsToMatrix(image);
  const problems = checkFunctionPatterns(matrix);
  const { ecLevel, mask, first, second } = readFormatInfo(matrix);
  if (first !== second) problems.push('两份格式信息不一致');
  const codewords = readCodewords(matrix, version, mask);
  const { data, rsOk } = deinterleave(codewords, version, ecLevel);
  const text = parseBytePayload(data, version);
  return { version, ecLevel, mask, scale, modules: matrix.length, rsOk, text, problems };
}

function main(): void {
  const argv = process.argv.slice(2);
  let file = '';
  let expect = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file') file = argv[++i] ?? '';
    else if (argv[i] === '--expect') expect = argv[++i] ?? '';
  }
  if (!file) {
    process.stderr.write('用法: node scripts/verify-qrcode.ts --file <png> [--expect <文本>]\n');
    process.exit(2);
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.isAbsolute(file) ? file : path.join(repoRoot, file);
  const result = verifyQrPng(target);
  process.stdout.write('二维码回读校验\n');
  process.stdout.write('  文件      : ' + path.relative(repoRoot, target).split(path.sep).join('/') + '\n');
  process.stdout.write('  版本      : ' + result.version + '（' + result.modules + 'x' + result.modules + ' 模块，模块边长 ' + result.scale + 'px）\n');
  process.stdout.write('  纠错等级  : ' + result.ecLevel + '\n');
  process.stdout.write('  掩码      : ' + result.mask + '\n');
  process.stdout.write('  功能图形  : ' + (result.problems.length === 0 ? 'OK' : result.problems.join('; ')) + '\n');
  process.stdout.write('  RS 校验   : ' + (result.rsOk ? 'OK（所有块的纠错码字与数据自洽）' : 'FAIL') + '\n');
  process.stdout.write('  解出内容  : ' + result.text + '\n');
  const matched = expect ? result.text === expect : true;
  if (expect) process.stdout.write('  期望内容  : ' + expect + '\n');
  const ok = result.rsOk && result.problems.length === 0 && matched;
  process.stdout.write('  RESULT: ' + (ok ? 'PASS' : 'FAIL') + '\n');
  process.exit(ok ? 0 : 1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
