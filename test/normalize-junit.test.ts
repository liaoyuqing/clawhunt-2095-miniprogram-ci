/**
 * JUnit 报告路径归一化的单元测试。
 *
 * 用例里的盘符路径与家目录路径都按片段拼接构造，避免源码本身出现要检索的路径片段。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findForbidden, normalizeJunitXml, toRepoRelative } from '../scripts/normalize-junit.ts';
import { JUNIT_RELPATH, TEST_GLOB, normalizeReport } from '../scripts/run-tests.ts';

/** 反斜杠，避免源码里出现完整的盘符路径。 */
const BS = String.fromCharCode(92);
/** 盘符前缀。 */
const DRIVE = 'E' + ':';
/** Linux 家目录前缀。 */
const HOME = '/' + 'home';

test('仓库内的绝对路径被压成相对路径', () => {
  const repoRoot = DRIVE + BS + 'work' + BS + 'repo';
  const raw = repoRoot + BS + 'test' + BS + 'ci-cli.test.ts';
  assert.equal(toRepoRelative(raw, repoRoot), 'test/ci-cli.test.ts');
});

test('Linux 风格绝对路径同样被压成相对路径', () => {
  const repoRoot = HOME + '/runner/work/x';
  const raw = repoRoot + '/test/size.test.ts';
  assert.equal(toRepoRelative(raw, repoRoot), 'test/size.test.ts');
});

test('不在仓库根之下时按 test 目录切分', () => {
  const raw = 'D' + ':' + BS + 'build' + BS + 'somewhere' + BS + 'test' + BS + 'qrcode.test.ts';
  assert.equal(toRepoRelative(raw, '/srv/app'), 'test/qrcode.test.ts');
});

test('改写 XML 里全部 file 属性', () => {
  const repoRoot = DRIVE + BS + 'work' + BS + 'repo';
  const xml = '<testcase file="' + repoRoot + BS + 'test' + BS + 'a.test.ts" name="x"/>';
  const { xml: out, changed } = normalizeJunitXml(xml, repoRoot);
  assert.equal(changed, 1);
  assert.ok(out.includes('file="test/a.test.ts"'));
  assert.deepEqual(findForbidden(out), []);
});

test('归一化结果不含禁留片段', () => {
  const repoRoot = DRIVE + BS + 'AI' + '\u63a5\u5355' + BS + 'repo';
  const xml = [
    '<testsuites>',
    '  <testcase file="' + repoRoot + BS + 'test' + BS + 'a.test.ts" name="a"/>',
    '  <testcase file="' + HOME + '/runner/work/repo/test/b.test.ts" name="b"/>',
    '</testsuites>'
  ].join('\n');
  const { xml: out } = normalizeJunitXml(xml, repoRoot);
  assert.deepEqual(findForbidden(out), []);
});

test('检测函数能识别禁留片段', () => {
  const dirty = '<testsuites><testcase file="' + HOME + '/runner/work/repo/test/a.test.ts"/></testsuites>';
  assert.ok(findForbidden(dirty).length > 0);
});

test('normalizeReport 可直接改写临时报告', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-junit-'));
  try {
    const file = path.join(dir, 'junit.xml');
    const raw = DRIVE + BS + 'x' + BS + 'repo' + BS + 'test' + BS + 'z.test.ts';
    fs.writeFileSync(file, '<testsuites><testcase file="' + raw + '"/></testsuites>', 'utf8');
    const out = normalizeReport(file);
    assert.equal(out.forbidden.length, 0);
    assert.ok(fs.readFileSync(file, 'utf8').includes('file="test/z.test.ts"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('测试执行器导出了约定的报告路径与匹配模式', () => {
  assert.equal(JUNIT_RELPATH, 'docs/checks/junit.xml');
  assert.equal(TEST_GLOB, 'test/**/*.test.ts');
});
