/**
 * 流水线步骤声明与体积检查脚本参数解析的单元测试。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PIPELINE_STEPS } from '../scripts/run-pipeline.ts';

test('流水线按需求顺序声明七个步骤', () => {
  assert.deepEqual(
    PIPELINE_STEPS.map((s) => s.name),
    ['install', 'lint', 'typecheck', 'test', 'build', 'size-check', 'preview']
  );
});

test('体积检查步骤在预览步骤之前', () => {
  const names = PIPELINE_STEPS.map((s) => s.name);
  assert.ok(names.indexOf('size-check') < names.indexOf('preview'));
});

test('每一步都是致命步骤，失败即终止', () => {
  for (const step of PIPELINE_STEPS) {
    assert.equal(step.fatal, true, step.name + ' 应当是致命步骤');
  }
});
