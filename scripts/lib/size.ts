/**
 * 主包体积检查。
 *
 * 阈值口径：1.8MB = 1.8 * 1024 * 1024 = 1887436.8 字节，脚本里取字节常量 1887436。
 * 语义：总字节数 <= 1887436 通过；1887437 字节（阈值 +1）失败。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 主包体积上限，单位字节。1.8MB（1.8 * 1024 * 1024 = 1887436.8）向下取整。 */
export const MAIN_PACKAGE_LIMIT_BYTES = 1887436;

/** 人类可读的阈值说明，README 与日志共用同一口径。 */
export const MAIN_PACKAGE_LIMIT_LABEL = '1.8MB';

/** 默认主包目录名，构建后由 build-npm.ts 产出。 */
export const DEFAULT_MAIN_PACKAGE_DIR = 'dist';

/** 统计时忽略的目录名（依赖目录与缓存不计入主包）。 */
export const IGNORED_DIR_NAMES = new Set(['node_modules', '.git', '.cache', 'coverage']);

/** 单个文件条目。 */
export interface SizeFileEntry {
  relPath: string;
  absPath: string;
  bytes: number;
}

/** 一级目录聚合条目。 */
export interface DirectorySizeRow {
  dir: string;
  bytes: number;
  fileCount: number;
  share: number;
}

/** 体积检查结论。 */
export interface SizeCheckResult {
  rootDir: string;
  exists: boolean;
  limitBytes: number;
  totalBytes: number;
  fileCount: number;
  ranking: DirectorySizeRow[];
  topFiles: SizeFileEntry[];
  exceeded: boolean;
  exitCode: number;
}

/**
 * 递归收集目录下所有文件，返回相对路径与字节数。
 */
export function collectFiles(rootDir: string): SizeFileEntry[] {
  const out: SizeFileEntry[] = [];
  const walk = (absDir: string, relDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(absDir, entry.name);
      const rel = relDir ? relDir + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIR_NAMES.has(entry.name)) continue;
        walk(abs, rel);
      } else if (entry.isFile()) {
        let bytes = 0;
        try {
          bytes = fs.statSync(abs).size;
        } catch {
          bytes = 0;
        }
        out.push({ relPath: rel, absPath: abs, bytes });
      }
    }
  };
  walk(rootDir, '');
  return out;
}

/**
 * 按一级子目录聚合体积排行，目录内文件递归计入。
 * 根目录下的散落文件归入 (root) 分组。
 */
export function aggregateByDirectory(files: SizeFileEntry[]): DirectorySizeRow[] {
  const buckets = new Map<string, DirectorySizeRow>();
  let total = 0;
  for (const file of files) {
    total += file.bytes;
    const slash = file.relPath.indexOf('/');
    const dir = slash === -1 ? '(root)' : file.relPath.slice(0, slash);
    const bucket = buckets.get(dir) || { dir, bytes: 0, fileCount: 0, share: 0 };
    bucket.bytes += file.bytes;
    bucket.fileCount += 1;
    buckets.set(dir, bucket);
  }
  const rows = Array.from(buckets.values());
  for (const row of rows) {
    row.share = total === 0 ? 0 : row.bytes / total;
  }
  rows.sort((a, b) => b.bytes - a.bytes || a.dir.localeCompare(b.dir));
  return rows;
}

/**
 * 计算主包体积检查结论。
 */
export function checkMainPackageSize(rootDir: string, limitBytes: number = MAIN_PACKAGE_LIMIT_BYTES): SizeCheckResult {
  const exists = fs.existsSync(rootDir);
  const files = exists ? collectFiles(rootDir) : [];
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  const ranking = aggregateByDirectory(files);
  const topFiles = files
    .slice()
    .sort((a, b) => b.bytes - a.bytes || a.relPath.localeCompare(b.relPath))
    .slice(0, 10);
  const exceeded = totalBytes > limitBytes;
  return {
    rootDir,
    exists,
    limitBytes,
    totalBytes,
    fileCount: files.length,
    ranking,
    topFiles,
    exceeded,
    exitCode: exceeded ? 1 : 0
  };
}

/** 把字节数格式化成 KB/MB 便于人读，精确字节数在日志行尾另列。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}
