#!/usr/bin/env node
/**
 * 本地完整流水线执行器。
 *
 * 按 CI 配置声明的顺序依次执行：依赖安装 -> lint -> typecheck -> test -> 构建 npm -> 主包体积检查 -> preview。
 * 每一步打印命令、退出码与耗时，步骤名后用 ... PASS / ... FAIL 标记。
 * 任一步失败即以非 0 退出码结束流水线。
 *
 * 用法：node scripts/run-pipeline.ts [--skip-install]
 */
import { spawnSync } from 'node:child_process';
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

/** 写行函数，便于测试时捕获输出。 */
export type Write = (line: string) => void;

/** 单步执行结果。 */
export interface StepResult {
  name: string;
  exitCode: number;
  durationMs: number;
  passed: boolean;
}

/**
 * 执行一条命令并把输出透传到标准输出。
 */
function runStep(step: PipelineStep, cwd: string, write: Write): StepResult {
  const display = step.command + ' ' + step.args.join(' ');
  write('');
  write('$ ' + display);
  const started = Date.now();
  const result = spawnSync(step.command, step.args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  const durationMs = Date.now() - started;
  const exitCode = result.status === null ? 1 : result.status;
  const passed = exitCode === 0;
  write(step.name + ' ... ' + (passed ? 'PASS' : 'FAIL') + ' (exit=' + exitCode + ', ' + durationMs + 'ms)');
  return { name: step.name, exitCode, durationMs, passed };
}

/**
 * 跑完整流水线。
 * @returns 每一步的执行结果
 */
export function runPipeline(options?: { skipInstall?: boolean; cwd?: string; write?: Write }): StepResult[] {
  const opts = options ?? {};
  const cwd = opts.cwd ?? REPO_ROOT;
  const write = opts.write ?? ((line: string): void => {
    process.stdout.write(line + '\n');
  });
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
  const skipInstall = process.argv.includes('--skip-install');
  const results = runPipeline({ skipInstall });
  const failed = results.filter((r) => !r.passed);
  process.exit(failed.length === 0 ? 0 : 1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
