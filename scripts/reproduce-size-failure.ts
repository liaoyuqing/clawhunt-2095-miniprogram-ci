#!/usr/bin/env node
/**
 * 主包体积超限的可复现验证。
 *
 * 做的事：
 *   1. 构建主包（npm run build:npm）拿到一份干净的 dist/
 *   2. 往 dist/assets/ 放入一个 2MB 的演示资源文件
 *   3. 跑体积检查脚本，捕获它的标准输出与退出码
 *   4. 断言体积检查确实失败（非 0 退出码）且输出里有目录体积排行
 *   5. 清理注入的 2MB 文件，恢复干净状态
 *   6. 把全过程写进日志文件
 *
 * 用法：
 *   node scripts/reproduce-size-failure.ts
 *   node scripts/reproduce-size-failure.ts --log docs/checks/size-check-failed.log
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** 注入的 2MB 资源大小：2 * 1024 * 1024 字节。 */
export const INJECTED_BYTES = 2 * 1024 * 1024;

/** 注入文件在 dist 下的相对路径（落在 assets 一级目录，便于排行把它排到首位）。 */
export const INJECTED_RELPATH = 'assets/demo-membership-photo.bin';

/** 单条命令的执行结果。 */
export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

function runCommand(command: string, args: string[]): CommandResult {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024
  });
  return {
    command: command + ' ' + args.join(' '),
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
    exitCode: result.status === null ? 1 : result.status
  };
}

/** 逐行输出并同时写入日志。 */
function makeWriter(logStream: fs.WriteStream | null): (line: string) => void {
  return (line: string): void => {
    process.stdout.write(line + '\n');
    if (logStream) logStream.write(line + '\n');
  };
}

function emitResult(write: (line: string) => void, result: CommandResult): void {
  write('$ ' + result.command);
  for (const line of result.stdout.split(/\r?\n/)) if (line.length > 0) write(line);
  for (const line of result.stderr.split(/\r?\n/)) if (line.length > 0) write('[stderr] ' + line);
  write('exit_code=' + result.exitCode);
}

function main(): void {
  const argv = process.argv.slice(2);
  const logIndex = argv.indexOf('--log');
  const logPath = logIndex >= 0 ? argv[logIndex + 1] : undefined;

  let logStream: fs.WriteStream | null = null;
  if (logPath) {
    const abs = path.isAbsolute(logPath) ? logPath : path.join(REPO_ROOT, logPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    logStream = fs.createWriteStream(abs, { encoding: 'utf8' });
  }
  const write = makeWriter(logStream);

  write('# 主包体积超限的可复现验证日志（由脚本直接写盘，未手工编辑）');
  write('# 命令: node scripts/reproduce-size-failure.ts --log ' + (logPath ?? '(未指定)'));
  write('# 生成时间(本地): ' + new Date().toISOString());
  write('# Node: ' + process.version);
  write('');

  const injectedAbs = path.join(REPO_ROOT, 'dist', INJECTED_RELPATH);
  let ok = false;
  try {
    write('## 第一步：构建干净的主包');
    emitResult(write, runCommand('npm', ['run', 'build:npm']));
    write('');

    write('## 第二步：往主包目录放入 2MB 资源文件');
    write('注入路径: dist/' + INJECTED_RELPATH);
    write('注入字节: ' + INJECTED_BYTES + ' (2MB)');
    fs.mkdirSync(path.dirname(injectedAbs), { recursive: true });
    fs.writeFileSync(injectedAbs, Buffer.alloc(INJECTED_BYTES, 0x5a));
    const actual = fs.statSync(injectedAbs).size;
    write('实际落盘字节: ' + actual);
    write('');

    write('## 第三步：跑主包体积检查');
    const check = runCommand('node', ['scripts/check-main-package-size.ts']);
    emitResult(write, check);
    write('');

    write('## 第四步：断言检查确实失败且输出了目录排行');
    const hasRanking = check.stdout.includes('目录体积排行');
    const failed = check.exitCode !== 0;
    const topIsAssets = /^\s+1\s+assets\s/m.test(check.stdout);
    write('体积检查退出码非 0: ' + failed);
    write('输出包含目录体积排行: ' + hasRanking);
    write('排行首位是 assets 目录: ' + topIsAssets);
    ok = failed && hasRanking && topIsAssets;
    write('RESULT: ' + (ok ? 'PASS' : 'FAIL'));
    write('');
  } finally {
    write('## 第五步：清理注入的资源文件，恢复干净状态');
    fs.rmSync(injectedAbs, { recursive: true, force: true });
    const assetsDir = path.join(REPO_ROOT, 'dist', 'assets');
    if (fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).length === 0) fs.rmdirSync(assetsDir);
    write('已删除: dist/' + INJECTED_RELPATH);
    write('文件仍存在: ' + fs.existsSync(injectedAbs));
  }

  if (logStream) {
    logStream.end(() => process.exit(ok ? 0 : 1));
  } else {
    process.exit(ok ? 0 : 1);
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
