/**
 * 主包体积检查的单元测试，重点覆盖阈值边界与目录聚合排行。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAIN_PACKAGE_LIMIT_BYTES,
  aggregateByDirectory,
  checkMainPackageSize,
  collectFiles,
  formatBytes
} from '../scripts/lib/size.ts';
import { parseArgs, printRanking, runSelfcheck } from '../scripts/check-main-package-size.ts';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-size-'));
}

test('阈值常量等于 1.8MB 向下取整的字节数', () => {
  assert.equal(MAIN_PACKAGE_LIMIT_BYTES, 1887436);
  assert.equal(MAIN_PACKAGE_LIMIT_BYTES, Math.floor(1.8 * 1024 * 1024));
});

test('恰好等于阈值时通过', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'payload.bin'), Buffer.alloc(MAIN_PACKAGE_LIMIT_BYTES));
    const result = checkMainPackageSize(dir);
    assert.equal(result.totalBytes, MAIN_PACKAGE_LIMIT_BYTES);
    assert.equal(result.exceeded, false);
    assert.equal(result.exitCode, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('比阈值多 1 字节时失败', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'payload.bin'), Buffer.alloc(MAIN_PACKAGE_LIMIT_BYTES + 1));
    const result = checkMainPackageSize(dir);
    assert.equal(result.totalBytes, MAIN_PACKAGE_LIMIT_BYTES + 1);
    assert.equal(result.exceeded, true);
    assert.equal(result.exitCode, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录聚合排行按字节数降序', () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'big.png'), Buffer.alloc(3000));
    fs.writeFileSync(path.join(dir, 'pages', 'index.js'), Buffer.alloc(1000));
    fs.writeFileSync(path.join(dir, 'app.js'), Buffer.alloc(500));
    const result = checkMainPackageSize(dir);
    assert.deepEqual(
      result.ranking.map((r) => r.dir),
      ['assets', 'pages', '(root)']
    );
    assert.deepEqual(
      result.ranking.map((r) => r.bytes),
      [3000, 1000, 500]
    );
    assert.equal(result.fileCount, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('aggregateByDirectory 计算占比', () => {
  const rows = aggregateByDirectory([
    { relPath: 'a/one.bin', absPath: '/a/one.bin', bytes: 750 },
    { relPath: 'b/two.bin', absPath: '/b/two.bin', bytes: 250 }
  ]);
  assert.equal(rows[0]!.share, 0.75);
  assert.equal(rows[1]!.share, 0.25);
});

test('collectFiles 跳过 node_modules 目录', () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), Buffer.alloc(999));
    fs.writeFileSync(path.join(dir, 'app.js'), Buffer.alloc(10));
    const files = collectFiles(dir);
    assert.equal(files.length, 1);
    assert.equal(files[0]!.relPath, 'app.js');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('目录不存在时不抛异常且统计为 0', () => {
  const result = checkMainPackageSize(path.join(os.tmpdir(), 'mini-ci-not-exist-dir'));
  assert.equal(result.exists, false);
  assert.equal(result.totalBytes, 0);
  assert.equal(result.exitCode, 0);
});

test('formatBytes 输出可读体积', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(1887436), '1.80 MB');
});

test('parseArgs 解析命令行选项', () => {
  const opts = parseArgs(['--dir', 'build/main', '--limit', '1000', '--json']);
  assert.equal(opts.dir, 'build/main');
  assert.equal(opts.limit, 1000);
  assert.equal(opts.json, true);
  assert.equal(opts.selfcheck, false);
});

test('printRanking 输出目录排行表', () => {
  const dir = tmpDir();
  try {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'big.bin'), Buffer.alloc(2048));
    const lines: string[] = [];
    printRanking(checkMainPackageSize(dir), (line) => lines.push(line));
    const text = lines.join('\n');
    assert.ok(text.includes('目录体积排行（按字节数降序）'));
    assert.ok(text.includes('assets'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runSelfcheck 验证恰好阈值通过与加 1 字节失败', () => {
  const lines: string[] = [];
  const ok = runSelfcheck((line) => lines.push(line));
  const text = lines.join('\n');
  assert.equal(ok, true);
  assert.ok(text.includes('limit_bytes=1887436'));
  assert.ok(text.includes('exact_case_pass=true'));
  assert.ok(text.includes('over_case_fail=true'));
  assert.ok(text.includes('RESULT: PASS'));
});
