#!/usr/bin/env node
/**
 * 构建小程序主包（npm）。
 *
 * 把 miniprogram/ 目录下的页面、组件与 npm 产物拷贝到 dist/ 作为主包，
 * 供主包体积检查与预览使用。本单不实现小程序业务代码，只提供一个可构建的最小骨架。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SOURCE_DIR = path.join(REPO_ROOT, 'miniprogram');
const OUTPUT_DIR = path.join(REPO_ROOT, 'dist');

function copyTree(from: string, to: string): number {
  let count = 0;
  const entries = fs.readdirSync(from, { withFileTypes: true });
  fs.mkdirSync(to, { recursive: true });
  for (const entry of entries) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      count += copyTree(src, dest);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dest);
      count += 1;
    }
  }
  return count;
}

function main(): void {
  if (!fs.existsSync(SOURCE_DIR)) {
    process.stderr.write('缺少小程序源码目录: miniprogram/\n');
    process.exit(1);
  }
  fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
  const copied = copyTree(SOURCE_DIR, OUTPUT_DIR);

  // 附一份构建清单，便于核对主包内容。
  const manifest = {
    builtFrom: 'miniprogram/',
    output: 'dist/',
    fileCount: copied,
    node: process.version
  };
  fs.writeFileSync(path.join(OUTPUT_DIR, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  process.stdout.write('构建主包完成\n');
  process.stdout.write('  输出目录: dist/\n');
  process.stdout.write('  拷贝文件数: ' + copied + '\n');
  process.exit(0);
}

main();
