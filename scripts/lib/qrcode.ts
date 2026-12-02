/**
 * 体验版二维码 PNG 生成器（自包含实现，不引入额外依赖）。
 *
 * 背景：miniprogram-ci 的真实 preview 需要真实 appid 与微信后台权限，
 * 无凭据环境无法调用官方接口。这里实现一个符合 QR Code Model 2 规范的编码器：
 * 字节模式编码、Reed-Solomon 纠错、8 种掩码自动择优，最后用 zlib 压缩成 8 位灰度 PNG。
 * 生成的 PNG 结构合法，可被通用扫码库解码。
 *
 * 二维码承载的内容是本地 mock 的体验版地址，不含任何真实 appid、令牌或个人信息。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

/* ---------- 伽罗瓦域 GF(256) ---------- */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function initGf(): void {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  const idx = LOG[a]! + LOG[b]!;
  return EXP[idx]!;
}

/* ---------- 结构表（ISO/IEC 18004） ---------- */
export type EcLevel = 'L' | 'M' | 'Q' | 'H';

interface BlockGroup {
  count: number;
  dataEach: number;
}

interface StructureSpec {
  ec: number;
  groups: BlockGroup[];
}

/** 版本 -> 纠错级别 -> { ec: 每块纠错码字数, groups: 分块描述 } */
const STRUCTURE: Record<number, Record<EcLevel, StructureSpec>> = {
  1: { L: { ec: 7, groups: [{ count: 1, dataEach: 19 }] }, M: { ec: 10, groups: [{ count: 1, dataEach: 16 }] }, Q: { ec: 13, groups: [{ count: 1, dataEach: 13 }] }, H: { ec: 17, groups: [{ count: 1, dataEach: 9 }] } },
  2: { L: { ec: 10, groups: [{ count: 1, dataEach: 34 }] }, M: { ec: 16, groups: [{ count: 1, dataEach: 28 }] }, Q: { ec: 22, groups: [{ count: 1, dataEach: 22 }] }, H: { ec: 28, groups: [{ count: 1, dataEach: 16 }] } },
  3: { L: { ec: 15, groups: [{ count: 1, dataEach: 55 }] }, M: { ec: 26, groups: [{ count: 1, dataEach: 44 }] }, Q: { ec: 18, groups: [{ count: 2, dataEach: 17 }] }, H: { ec: 22, groups: [{ count: 2, dataEach: 13 }] } },
  4: { L: { ec: 20, groups: [{ count: 1, dataEach: 80 }] }, M: { ec: 18, groups: [{ count: 2, dataEach: 32 }] }, Q: { ec: 26, groups: [{ count: 2, dataEach: 24 }] }, H: { ec: 16, groups: [{ count: 4, dataEach: 9 }] } },
  5: { L: { ec: 26, groups: [{ count: 1, dataEach: 108 }] }, M: { ec: 24, groups: [{ count: 2, dataEach: 43 }] }, Q: { ec: 18, groups: [{ count: 2, dataEach: 15 }, { count: 2, dataEach: 16 }] }, H: { ec: 22, groups: [{ count: 2, dataEach: 11 }, { count: 2, dataEach: 12 }] } },
  6: { L: { ec: 18, groups: [{ count: 2, dataEach: 68 }] }, M: { ec: 16, groups: [{ count: 4, dataEach: 27 }] }, Q: { ec: 24, groups: [{ count: 4, dataEach: 19 }] }, H: { ec: 28, groups: [{ count: 4, dataEach: 15 }] } },
  7: { L: { ec: 20, groups: [{ count: 2, dataEach: 78 }] }, M: { ec: 18, groups: [{ count: 4, dataEach: 31 }] }, Q: { ec: 18, groups: [{ count: 2, dataEach: 14 }, { count: 4, dataEach: 15 }] }, H: { ec: 26, groups: [{ count: 4, dataEach: 13 }, { count: 1, dataEach: 14 }] } },
  8: { L: { ec: 24, groups: [{ count: 2, dataEach: 97 }] }, M: { ec: 22, groups: [{ count: 2, dataEach: 38 }, { count: 2, dataEach: 39 }] }, Q: { ec: 22, groups: [{ count: 4, dataEach: 18 }, { count: 2, dataEach: 19 }] }, H: { ec: 26, groups: [{ count: 4, dataEach: 14 }, { count: 2, dataEach: 15 }] } },
  9: { L: { ec: 30, groups: [{ count: 2, dataEach: 116 }] }, M: { ec: 22, groups: [{ count: 3, dataEach: 36 }, { count: 2, dataEach: 37 }] }, Q: { ec: 20, groups: [{ count: 4, dataEach: 16 }, { count: 4, dataEach: 17 }] }, H: { ec: 24, groups: [{ count: 4, dataEach: 12 }, { count: 4, dataEach: 13 }] } },
  10: { L: { ec: 18, groups: [{ count: 2, dataEach: 68 }, { count: 2, dataEach: 69 }] }, M: { ec: 26, groups: [{ count: 4, dataEach: 43 }, { count: 1, dataEach: 44 }] }, Q: { ec: 24, groups: [{ count: 6, dataEach: 19 }, { count: 2, dataEach: 20 }] }, H: { ec: 28, groups: [{ count: 6, dataEach: 15 }, { count: 2, dataEach: 16 }] } }
};

const ALIGNMENT_POSITIONS: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};

const EC_LEVEL_BITS: Record<EcLevel, number> = { L: 1, M: 0, Q: 3, H: 2 };

/** 反向查表：格式信息里的 2 位纠错等级编码 -> 等级字母。 */
export const EC_LEVEL_FROM_BITS: Record<number, EcLevel> = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' };

/** 读取某一版本与纠错级别的分块结构，供校验工具复用。 */
export function getStructure(version: number, ecLevel: EcLevel): StructureSpec {
  const spec = STRUCTURE[version]?.[ecLevel];
  if (!spec) throw new Error('不支持的版本与纠错等级组合: ' + version + '/' + ecLevel);
  return spec;
}

/** 读取某一版本的对齐图案坐标。 */
export function getAlignmentPositions(version: number): number[] {
  return ALIGNMENT_POSITIONS[version] ?? [];
}

/** 二维码生成结果。 */
export interface QrCodeInfo {
  path: string;
  bytes: number;
  version: number;
  ecLevel: EcLevel;
  mask: number;
  modules: number;
  payloadBytes: number;
}

/** 生成二维码 PNG 的可选参数。 */
export interface QrCodeOptions {
  scale?: number;
  quietZone?: number;
  ecLevel?: EcLevel;
}

/* ---------- UTF-8 字节 ---------- */
export function toUtf8Bytes(text: string): number[] {
  return Array.from(Buffer.from(String(text), 'utf8'));
}

function totalDataCodewords(version: number, ecLevel: EcLevel): number {
  const groups = STRUCTURE[version]![ecLevel]!.groups;
  return groups.reduce((sum, g) => sum + g.count * g.dataEach, 0);
}

function charCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

/** 字节模式可承载的最大字节数。 */
export function byteCapacity(version: number, ecLevel: EcLevel): number {
  const headerBytes = Math.ceil((4 + charCountBits(version)) / 8);
  return totalDataCodewords(version, ecLevel) - headerBytes;
}

/** 支持的最大版本号（受结构表与对齐图案表约束）。 */
export const MAX_VERSION = 10;

function chooseVersion(byteLen: number, ecLevel: EcLevel): number {
  for (let version = 1; version <= MAX_VERSION; version += 1) {
    if (byteLen <= byteCapacity(version, ecLevel)) return version;
  }
  throw new Error('二维码内容超出当前实现支持的长度上限（' + MAX_VERSION + ' 号版本字节模式以内）');
}

/**
 * 在给定内容长度下挑选仍能容纳的最强纠错等级。
 * 顺序 H → Q → M → L，都放不下时返回 null。
 */
export function pickEcLevel(byteLen: number): EcLevel | null {
  const order: EcLevel[] = ['H', 'Q', 'M', 'L'];
  for (const level of order) {
    if (byteLen <= byteCapacity(MAX_VERSION, level)) return level;
  }
  return null;
}

/* ---------- 数据码字 ---------- */
function buildDataCodewords(bytes: number[], version: number, ecLevel: EcLevel): number[] {
  const dataCount = totalDataCodewords(version, ecLevel);
  const bits: number[] = [];
  const push = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, charCountBits(version));
  for (const b of bytes) push(b, 8);

  const capacityBits = dataCount * 8;
  push(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]!;
    codewords.push(byte);
  }
  const PAD = [0xec, 0x11];
  let padIndex = 0;
  while (codewords.length < dataCount) {
    codewords.push(PAD[padIndex % 2]!);
    padIndex += 1;
  }
  return codewords;
}

/* ---------- Reed-Solomon ---------- */
function generatorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], ecCount: number): number[] {
  const gen = generatorPoly(ecCount);
  const buffer = data.concat(new Array<number>(ecCount).fill(0));
  for (let i = 0; i < data.length; i += 1) {
    const coef = buffer[i]!;
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j += 1) buffer[i + j] = buffer[i + j]! ^ gfMul(gen[j]!, coef);
  }
  return buffer.slice(data.length);
}

/** 分块 -> 纠错 -> 按标准交错成最终码字序列。 */
function interleaveCodewords(dataCodewords: number[], version: number, ecLevel: EcLevel): number[] {
  const spec = STRUCTURE[version]![ecLevel]!;
  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;
  for (const group of spec.groups) {
    for (let i = 0; i < group.count; i += 1) {
      const chunk = dataCodewords.slice(offset, offset + group.dataEach);
      offset += group.dataEach;
      blocks.push({ data: chunk, ec: rsRemainder(chunk, spec.ec) });
    }
  }
  const out: number[] = [];
  const maxData = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]!);
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (const block of blocks) out.push(block.ec[i]!);
  }
  return out;
}

/* ---------- 矩阵构建 ---------- */
interface BuiltMatrix {
  score: number;
  matrix: number[][];
  mask: number;
}

function buildMatrix(version: number, ecLevel: EcLevel, codewords: number[]): BuiltMatrix {
  const size = version * 4 + 17;
  const matrix: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const fixed: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const mark = (r: number, c: number): void => {
    if (r >= 0 && r < size && c >= 0 && c < size) fixed[r]![c] = true;
  };

  const placeFinder = (row: number, col: number): void => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const ring = (r >= 0 && r <= 6 && (c === 0 || c === 6)) || (c >= 0 && c <= 6 && (r === 0 || r === 6));
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        matrix[rr]![cc] = ring || core ? 1 : 0;
        mark(rr, cc);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // 定时图形：第 6 行与第 6 列，从索引 8 开始黑白交替
  for (let i = 8; i < size - 8; i += 1) {
    const v = i % 2 === 0 ? 1 : 0;
    matrix[6]![i] = v;
    mark(6, i);
    matrix[i]![6] = v;
    mark(i, 6);
  }

  // 校正图形
  const align = ALIGNMENT_POSITIONS[version] ?? [];
  const inFinder = (r: number, c: number): boolean =>
    (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
  for (const r of align) {
    for (const c of align) {
      if (inFinder(r, c)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const max = Math.max(Math.abs(dr), Math.abs(dc));
          matrix[r + dr]![c + dc] = max === 1 ? 0 : 1;
          mark(r + dr, c + dc);
        }
      }
    }
  }

  // 格式信息与固定黑模块占位
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      matrix[8]![i] = 0;
      mark(8, i);
    }
    if (i !== 6) {
      matrix[i]![8] = 0;
      mark(i, 8);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    matrix[8]![size - 1 - i] = 0;
    mark(8, size - 1 - i);
    matrix[size - 1 - i]![8] = 0;
    mark(size - 1 - i, 8);
  }
  matrix[size - 8]![8] = 1;
  mark(size - 8, 8);

  // 版本信息（版本 7 及以上）
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const r = Math.floor(i / 3);
      const c = (i % 3) + size - 11;
      matrix[r]![c] = 0;
      mark(r, c);
      matrix[c]![r] = 0;
      mark(c, r);
    }
  }

  // 数据位（标准之字形路径）
  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < size; i += 1) {
      const row = upward ? size - 1 - i : i;
      for (let c = 0; c < 2; c += 1) {
        const cc = col - c;
        if (fixed[row]![cc]) continue;
        const bit = bitIndex < codewords.length * 8 ? (codewords[bitIndex >> 3]! >> (7 - (bitIndex & 7))) & 1 : 0;
        bitIndex += 1;
        matrix[row]![cc] = bit;
      }
    }
    upward = !upward;
  }

  const masks: ((r: number, c: number) => boolean)[] = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];

  let best: BuiltMatrix | null = null;
  for (let m = 0; m < 8; m += 1) {
    const candidate = matrix.map((row, r) => row.map((v, c) => (fixed[r]![c] ? v : v ^ (masks[m]!(r, c) ? 1 : 0))));
    writeFormatInfo(candidate, size, ecLevel, m);
    writeVersionInfo(candidate, size, version);
    const score = penalty(candidate);
    if (!best || score < best.score) best = { score, matrix: candidate, mask: m };
  }
  if (!best) throw new Error('二维码矩阵构建失败');
  return best;
}

function writeFormatInfo(matrix: number[][], size: number, ecLevel: EcLevel, mask: number): void {
  const data = (EC_LEVEL_BITS[ecLevel] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bitAt = (i: number): number => (bits >> i) & 1;
  // 第一份：第 8 列自上而下，第 8 行自右而左（ISO/IEC 18004 图 25）。
  for (let i = 0; i <= 5; i += 1) matrix[i]![8] = bitAt(i);
  matrix[7]![8] = bitAt(6);
  matrix[8]![8] = bitAt(7);
  matrix[8]![7] = bitAt(8);
  for (let i = 9; i < 15; i += 1) matrix[8]![14 - i] = bitAt(i);
  // 第二份：第 8 列下方 7 位，第 8 行右侧 8 位（ISO/IEC 18004 图 25）。
  for (let i = 0; i < 7; i += 1) matrix[size - 1 - i]![8] = bitAt(i);
  for (let i = 7; i < 15; i += 1) matrix[8]![size - 15 + i] = bitAt(i);
  // 固定黑模块位于 (size-8, 8)，不属于格式信息。
  matrix[size - 8]![8] = 1;
}

function writeVersionInfo(matrix: number[][], size: number, version: number): void {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i += 1) {
    const bit = (bits >> i) & 1;
    const r = Math.floor(i / 3);
    const c = (i % 3) + size - 11;
    matrix[r]![c] = bit;
    matrix[c]![r] = bit;
  }
}

function penalty(matrix: number[][]): number {
  const size = matrix.length;
  let score = 0;
  for (let i = 0; i < size; i += 1) {
    for (const dir of [0, 1]) {
      let run = 1;
      for (let j = 1; j < size; j += 1) {
        const a = dir === 0 ? matrix[i]![j] : matrix[j]![i];
        const b = dir === 0 ? matrix[i]![j - 1] : matrix[j - 1]![i];
        if (a === b) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = matrix[r]![c];
      if (v === matrix[r]![c + 1] && v === matrix[r + 1]![c] && v === matrix[r + 1]![c + 1]) score += 3;
    }
  }
  const pattern = [1, 0, 1, 1, 1, 0, 1];
  const matches = (arr: number[]): boolean => {
    for (let k = 0; k < 7; k += 1) if (arr[k] !== pattern[k]) return false;
    return true;
  };
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j + 7 <= size; j += 1) {
      if (matches(matrix[i]!.slice(j, j + 7))) score += 40;
      if (matches(matrix.slice(j, j + 7).map((r) => r[i]!))) score += 40;
    }
  }
  let dark = 0;
  for (const row of matrix) for (const v of row) if (v === 1) dark += 1;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/* ---------- PNG 编码 ---------- */
const CRC_TABLE = ((): Int32Array => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** 把 0/1 矩阵渲染成 8 位灰度 PNG Buffer。 */
export function matrixToPng(matrix: number[][], scale = 6, quietZone = 4): Buffer {
  const modules = matrix.length;
  const total = modules + quietZone * 2;
  const px = total * scale;
  const raw = Buffer.alloc((px + 1) * px, 0xff);
  for (let y = 0; y < px; y += 1) {
    const rowStart = y * (px + 1);
    raw[rowStart] = 0;
    const my = Math.floor(y / scale) - quietZone;
    for (let x = 0; x < px; x += 1) {
      const mx = Math.floor(x / scale) - quietZone;
      let dark = false;
      if (mx >= 0 && my >= 0 && mx < modules && my < modules) dark = matrix[my]![mx] === 1;
      raw[rowStart + 1 + x] = dark ? 0x00 : 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * 生成二维码 PNG 并写入文件。
 */
export function writeQrCodePng(text: string, outPath: string, options?: QrCodeOptions): QrCodeInfo {
  const opts = options ?? {};
  const bytes = toUtf8Bytes(text);
  // 未显式指定纠错等级时，自动挑选仍能容纳内容的最强等级。
  let ecLevel: EcLevel | undefined = opts.ecLevel;
  if (!ecLevel) {
    ecLevel = pickEcLevel(bytes.length) ?? undefined;
    if (!ecLevel) {
      throw new Error(
        '二维码内容过长: ' + bytes.length + ' 字节，' +
        MAX_VERSION + ' 号版本 L 级上限为 ' + byteCapacity(MAX_VERSION, 'L') + ' 字节'
      );
    }
  }
  const version = chooseVersion(bytes.length, ecLevel);
  const dataCodewords = buildDataCodewords(bytes, version, ecLevel);
  const codewords = interleaveCodewords(dataCodewords, version, ecLevel);
  const built = buildMatrix(version, ecLevel, codewords);
  const png = matrixToPng(built.matrix, opts.scale ?? 6, opts.quietZone ?? 4);
  fs.writeFileSync(outPath, png);
  return {
    path: outPath,
    bytes: png.length,
    version,
    ecLevel,
    mask: built.mask,
    modules: built.matrix.length,
    payloadBytes: bytes.length
  };
}
