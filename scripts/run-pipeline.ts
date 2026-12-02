#!/usr/bin/env node
/**
 * 本地完整流水线执行器。
 *
 * 按 CI 配置声明的顺序依次执行：依赖安装 -> lint -> typecheck -> test -> 构建 npm -> 主包体积检查 -> preview。
 * 每一步打印执行的命令、退出码与耗时，步骤名后用 ... PASS / ... FAIL 标记。
 * 任一步失败即以非 0 退出码结束流水线。
 *
 * 用法：
 *   node scripts/run-pipeline.ts
 *   node scripts/run-pipeline.ts --skip-install
 *   node scripts/run-pipeline.ts --log docs/checks/pipeline-success.log
 *
 * --log 把标准输出与子进程输出逐字写进日志文件，日志行的内容与终端看到的完全一致。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** 流水线步骤定义。 */
export interface PipelineStep {
  name: string;
  command: string;
  args: string[];
  /** 步骤失败是否终止流水线。 */
  fatal: boolean;
}

/** 按需求顺序声明的七个步骤。 */
export const PIPELINE_STEPS: PipelineStep[] = [
  { name: 'install', command: 'npm', args: ['ci', '--no-audit', '--no-fund'], fatal: true },
  { name: 'lint', command: 'npm', args: ['run', 'lint'], fatal: true },
  { name: 'typecheck', command: 'npm', args: ['run', 'typecheck'], fatal: true },
  { name: 'test', command: 'npm', args: ['run', 'test'], fatal: true },
  { name: 'build', command: 'npm', args: ['run', 'build:npm'], fatal: true },
  { name: 'size-check', command: 'npm', args: ['run', 'check:size'], fatal: true },
  { name: 'preview', command: 'npm', args: ['run', 'preview'], fatal: true }
];

/** 写行函数。 */
export type Write = (line: string) => void;

/** 单步执行结果。 */
export interface StepResult {
  name: string;
  exitCode: number;
  durationMs: number;
  passed: boolean;
}

/**
 * 执行一条命令，把子进程输出逐行回放到标准输出。
 */
function runStep(step: PipelineStep, cwd: string, write: Write): StepResult {
  const display = step.command + ' ' + step.args.join(' ');
  write('');
  write('$ ' + display);
  const started = Date.now();
  const result = spawnSync(step.command, step.args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024
  });
  const durationMs = Date.now() - started;
  for (const stream of [result.stdout, result.stderr]) {
    if (!stream) continue;
    for (const line of String(stream).split(/\r?\n/)) {
      if (line.length > 0) write(line);
    }
  }
  const exitCode = result.status === null ? 1 : result.status;
  const passed = exitCode === 0;
  write(step.name + ' ... ' + (passed ? 'PASS' : 'FAIL') + ' (exit=' + exitCode + ', ' + durationMs + 'ms)');
  return { name: step.name, exitCode, durationMs, passed };
}

/**
 * 跑完整流水线。
 */
export function runPipeline(options?: {
  skipInstall?: boolean;
  cwd?: string;
  write?: Write;
  header?: string[];
}): StepResult[] {
  const opts = options ?? {};
  const cwd = opts.cwd ?? REPO_ROOT;
  const write = opts.write ?? ((line: string): void => {
    process.stdout.write(line + '\n');
  });
  if (opts.header) for (const line of opts.header) write(line);
  const steps = opts.skipInstall ? PIPELINE_STEPS.filter((s) => s.name !== 'install') : PIPELINE_STEPS;
  const results: StepResult[] = [];
  write('流水线开始，共 ' + steps.length + ' 步');
  for (const step of steps) {
    const result = runStep(step, cwd, write);
    results.push(result);
    if (!result.passed && step.fatal) {
      write('');
      write('流水线在 ' + step.name + ' 步骤失败，终止。');
      return results;
    }
  }
  write('');
  write('流水线全部通过，步骤汇总：');
  for (const result of results) {
    write('  ' + result.name + ' ... ' + (result.passed ? 'PASS' : 'FAIL') + ' (exit=' + result.exitCode + ', ' + result.durationMs + 'ms)');
  }
  return results;
}

function main(): void {
  const argv = process.argv.slice(2);
  const skipInstall = argv.includes('--skip-install');
  const logIndex = argv.indexOf('--log');
  const logPath = logIndex >= 0 ? argv[logIndex + 1] : undefined;

  let fileStream: fs.WriteStream | null = null;
  let write: Write = (line: string): void => {
    process.stdout.write(line + '\n');
  };
  if (logPath) {
    const abs = path.isAbsolute(logPath) ? logPath : path.join(REPO_ROOT, logPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fileStream = fs.createWriteStream(abs, { encoding: 'utf8' });
    write = (line: string): void => {
      process.stdout.write(line + '\n');
      fileStream!.write(line + '\n');
    };
  }

  const header = logPath
    ? [
        '# 完整流水线运行日志（由 scripts/run-pipeline.ts 直接写盘，未手工编辑）',
        '# 命令: node scripts/run-pipeline.ts --log ' + logPath,
        '# 步骤顺序与 .github/workflows/mini-ci.yml 一致: install -> lint -> typecheck -> test -> build -> size-check -> preview',
        '# 生成时间(本地): ' + new Date().toISOString(),
        '# 平台: ' + process.platform + ' ' + process.arch,
        '# Node: ' + process.version + '   npm: ' + npmVersion(),
        ''
      ]
    : [];

  const results = runPipeline({ skipInstall, write, header });
  const failed = results.filter((r) => !r.passed);
  if (fileStream) {
    fileStream.end(() => {
      process.exit(failed.length === 0 ? 0 : 1);
    });
  } else {
    process.exit(failed.length === 0 ? 0 : 1);
  }
}

/** 取 npm 版本，取不到时返回 unknown。 */
function npmVersion(): string {
  const result = spawnSync('npm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  return result.status === 0 ? String(result.stdout).trim() : 'unknown';
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
