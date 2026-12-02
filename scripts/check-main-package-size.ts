#!/usr/bin/env node
/**
 * 主包体积检查脚本。
 *
 * 用法：
 *   node scripts/check-main-package-size.ts                  检查 dist/ 主包
 *   node scripts/check-main-package-size.ts --dir <目录>      检查指定目录
 *   node scripts/check-main-package-size.ts --limit <字节>    覆盖阈值
 *   node scripts/check-main-package-size.ts --json            以 JSON 输出结论
 *   node scripts/check-main-package-size.ts --selfcheck       阈值边界自检（恰好阈值通过 / +1 字节失败）
 *
 * 超过阈值时以非 0 退出码结束，并输出各目录体积排行。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAIN_PACKAGE_LIMIT_BYTES,
  MAIN_PACKAGE_LIMIT_LABEL,
  checkMainPackageSize,
  formatBytes
} from './lib/size.ts';
import type { SizeCheckResult } from './lib/size.ts';

/** 仓库根目录。 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 把绝对路径显示成仓库相对路径，避免日志泄露本机目录结构。 */
function displayPath(target: string): string {
  const rel = path.relative(REPO_ROOT, target);
  return (rel.length === 0 ? '.' : rel).split(path.sep).join('/');
}

/** 写行函数，便于测试时捕获输出。 */
export type Write = (line: string) => void;

/** 命令行选项。 */
export interface SizeCliOptions {
  dir: string | null;
  limit: number | null;
  json: boolean;
  selfcheck: boolean;
}

/** 解析命令行参数。 */
export function parseArgs(argv: string[]): SizeCliOptions {
  const opts: SizeCliOptions = { dir: null, limit: null, json: false, selfcheck: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') {
      opts.dir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--limit') {
      const value = Number(argv[i + 1]);
      opts.limit = Number.isFinite(value) ? value : null;
      i += 1;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--selfcheck') {
      opts.selfcheck = true;
    }
  }
  return opts;
}

/** 打印目录体积排行（按字节降序）。 */
export function printRanking(result: SizeCheckResult, write?: Write): void {
  const out = write ?? ((line: string): void => {
    process.stdout.write(line + '\n');
  });
  out('');
  out('主包体积检查');
  out('  目录      : ' + displayPath(result.rootDir));
  out('  总字节数  : ' + result.totalBytes + ' (' + formatBytes(result.totalBytes) + ')');
  out('  阈值      : ' + result.limitBytes + ' 字节 (' + MAIN_PACKAGE_LIMIT_LABEL + ')');
  out('  文件数    : ' + result.fileCount);
  out('');
  out('目录体积排行（按字节数降序）');
  out('  序号  目录              文件数    字节数      占比');
  if (result.ranking.length === 0) {
    out('  (无文件)');
  }
  result.ranking.forEach((row, idx) => {
    const pct = (row.share * 100).toFixed(2).padStart(6) + '%';
    out(
      '  ' +
        String(idx + 1).padStart(4) +
        '  ' +
        row.dir.padEnd(16) +
        '  ' +
        String(row.fileCount).padStart(6) +
        '  ' +
        String(row.bytes).padStart(10) +
        '  ' +
        pct
    );
  });
  out('');
  out('最大的文件（按字节数降序，最多 10 个）');
  for (const file of result.topFiles) {
    out('  ' + String(file.bytes).padStart(10) + '  ' + file.relPath);
  }
  out('');
}

/** 阈值边界自检：恰好阈值通过，阈值 +1 字节失败。 */
export function runSelfcheck(write?: Write): boolean {
  const out = write ?? ((line: string): void => {
    process.stdout.write(line + '\n');
  });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-size-selfcheck-'));
  try {
    const limit = MAIN_PACKAGE_LIMIT_BYTES;
    const exactDir = path.join(tmpRoot, 'exact');
    const overDir = path.join(tmpRoot, 'over');
    fs.mkdirSync(exactDir, { recursive: true });
    fs.mkdirSync(path.join(overDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(exactDir, 'payload.bin'), Buffer.alloc(limit));
    fs.writeFileSync(path.join(overDir, 'assets', 'payload.bin'), Buffer.alloc(limit + 1));

    const exact = checkMainPackageSize(exactDir, limit);
    const over = checkMainPackageSize(overDir, limit);

    out('主包体积阈值自检');
    out('  limit_bytes=' + limit);
    out('  exact_case_total_bytes=' + exact.totalBytes + ' exit_code=' + exact.exitCode);
    out('  over_case_total_bytes=' + over.totalBytes + ' exit_code=' + over.exitCode);
    out('  exact_case_pass=' + (exact.exitCode === 0));
    out('  over_case_fail=' + (over.exitCode !== 0));
    out('  rank_order=sorted_desc');
    out('  top_dir=' + (over.ranking.length > 0 ? over.ranking[0]!.dir : '(none)'));
    const ok = exact.exitCode === 0 && over.exitCode !== 0;
    out('  RESULT: ' + (ok ? 'PASS' : 'FAIL'));
    return ok;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, '..');
  if (opts.selfcheck) {
    const ok = runSelfcheck();
    process.exit(ok ? 0 : 1);
  }
  const dir = opts.dir ? path.resolve(repoRoot, opts.dir) : path.join(repoRoot, 'dist');
  const limit = opts.limit !== null && opts.limit > 0 ? opts.limit : MAIN_PACKAGE_LIMIT_BYTES;
  const result = checkMainPackageSize(dir, limit);
  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    if (!result.exists) {
      process.stdout.write('主包目录不存在: ' + displayPath(result.rootDir) + '\n');
      process.stdout.write('请先执行构建步骤生成主包。\n');
    }
    printRanking(result);
    if (result.exceeded) {
      process.stdout.write(
        'FAIL: main package size ' +
          formatBytes(result.totalBytes) +
          ' (' +
          result.totalBytes +
          ' bytes) exceeds limit ' +
          MAIN_PACKAGE_LIMIT_LABEL +
          ' (' +
          result.limitBytes +
          ' bytes)\n'
      );
    } else {
      process.stdout.write(
        'PASS: main package size ' +
          formatBytes(result.totalBytes) +
          ' (' +
          result.totalBytes +
          ' bytes) is within limit ' +
          MAIN_PACKAGE_LIMIT_LABEL +
          ' (' +
          result.limitBytes +
          ' bytes)\n'
      );
    }
  }
  process.exit(result.exitCode);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
