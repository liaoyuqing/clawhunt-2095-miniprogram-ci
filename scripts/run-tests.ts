#!/usr/bin/env node
/**
 * 单元测试执行器。
 *
 * 做三件事：
 *   1. 用 Node 内置 test runner 跑全部用例，终端用 spec 报告
 *   2. 同时产出 JUnit XML 到 docs/checks/junit.xml
 *   3. 把 XML 里 testcase 的 file 属性从执行机绝对路径改成仓库相对路径
 *
 * 第 3 步是必须的：junit reporter 默认写绝对路径，报告会作为构建产物公开保存，
 * 绝对路径会暴露执行机的目录结构。归一化脚本同时会断言禁留片段零命中。
 *
 * 用法：
 *   node scripts/run-tests.ts
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeJunitXml, findForbidden } from './normalize-junit.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** JUnit 报告相对路径。 */
export const JUNIT_RELPATH = 'docs/checks/junit.xml';
/** 测试文件匹配模式。 */
export const TEST_GLOB = 'test/**/*.test.ts';

/** 归一化给定 XML 文件，返回是否通过禁留片段检查。 */
export function normalizeReport(absPath: string): { changed: number; forbidden: string[] } {
  const original = fs.readFileSync(absPath, 'utf8');
  const { xml, changed } = normalizeJunitXml(original, REPO_ROOT);
  fs.writeFileSync(absPath, xml, 'utf8');
  return { changed, forbidden: findForbidden(xml) };
}

function main(): void {
  const junitAbs = path.join(REPO_ROOT, JUNIT_RELPATH);
  fs.mkdirSync(path.dirname(junitAbs), { recursive: true });

  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=junit',
      '--test-reporter-destination=' + JUNIT_RELPATH,
      TEST_GLOB
    ],
    { cwd: REPO_ROOT, stdio: 'inherit' }
  );
  const testExit = result.status === null ? 1 : result.status;

  if (!fs.existsSync(junitAbs)) {
    process.stderr.write('未生成 JUnit 报告: ' + JUNIT_RELPATH + '\n');
    process.exit(testExit === 0 ? 1 : testExit);
  }

  const { changed, forbidden } = normalizeReport(junitAbs);
  process.stdout.write('\nJUnit 路径归一化\n');
  process.stdout.write('  文件      : ' + JUNIT_RELPATH + '\n');
  process.stdout.write('  改写条数  : ' + changed + '\n');
  process.stdout.write('  禁留片段  : ' + (forbidden.length === 0 ? '无命中' : forbidden.join(', ')) + '\n');
  process.stdout.write('  RESULT: ' + (forbidden.length === 0 ? 'PASS' : 'FAIL') + '\n');
  process.exit(testExit === 0 && forbidden.length === 0 ? 0 : 1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
