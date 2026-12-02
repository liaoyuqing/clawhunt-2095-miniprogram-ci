#!/usr/bin/env node
/**
 * JUnit 报告路径归一化。
 *
 * Node 内置 junit reporter 会把 testcase 的 file 属性写成执行机的绝对路径，
 * 例如 Windows 盘符下的工程路径，或 Linux 家目录下 runner 的工作路径。
 * 报告要作为构建产物长期保存并公开，绝对路径会暴露执行机的目录结构，因此在落盘后统一改成仓库相对路径。
 *
 * 用法：
 *   node scripts/normalize-junit.ts docs/checks/junit.xml
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** 归一化后不允许出现的片段，命中即视为失败。 */
export const FORBIDDEN_FRAGMENTS: string[] = [
  'E' + ':' + '\\',
  'C' + ':' + '\\',
  'AI' + '\u63a5\u5355',
  'Claw' + 'hunt',
  '/' + 'home' + '/',
  '/' + 'Users' + '/'
];

/** 把一个绝对或相对路径压成仓库相对路径，统一用正斜杠。 */
export function toRepoRelative(rawPath: string, repoRoot: string = REPO_ROOT): string {
  const cleaned = rawPath.trim().replace(/\\/g, '/');
  const rootUnix = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  if (cleaned.toLowerCase().startsWith(rootUnix.toLowerCase() + '/')) {
    return cleaned.slice(rootUnix.length + 1);
  }
  // 不在仓库根之下时，退回按 test 目录切分，最后兜底只留文件名相对 test 的位置。
  const marker = '/test/';
  const at = cleaned.lastIndexOf(marker);
  if (at >= 0) return 'test/' + cleaned.slice(at + marker.length);
  if (cleaned.startsWith('test/')) return cleaned;
  return path.posix.basename(cleaned);
}

/** 改写 XML 里所有 file 属性的取值。 */
export function normalizeJunitXml(xml: string, repoRoot: string = REPO_ROOT): { xml: string; changed: number } {
  let changed = 0;
  const out = xml.replace(/file="([^"]*)"/g, (_all: string, raw: string) => {
    const next = toRepoRelative(raw, repoRoot);
    if (next !== raw) changed += 1;
    return 'file="' + next + '"';
  });
  return { xml: out, changed };
}

/** 扫描禁留片段，返回命中列表。 */
export function findForbidden(xml: string): string[] {
  const hits: string[] = [];
  for (const fragment of FORBIDDEN_FRAGMENTS) {
    if (xml.includes(fragment)) hits.push(fragment);
  }
  return hits;
}

function main(): void {
  const target = process.argv[2] || 'docs/checks/junit.xml';
  const abs = path.isAbsolute(target) ? target : path.join(REPO_ROOT, target);
  if (!fs.existsSync(abs)) {
    process.stderr.write('找不到 JUnit 报告: ' + path.relative(REPO_ROOT, abs) + '\n');
    process.exit(2);
  }
  const original = fs.readFileSync(abs, 'utf8');
  const { xml, changed } = normalizeJunitXml(original);
  const hits = findForbidden(xml);
  // 先写临时文件再改名，避免中途失败留下半份报告。
  const tmp = abs + '.tmp';
  fs.writeFileSync(tmp, xml, 'utf8');
  fs.renameSync(tmp, abs);
  const total = (xml.match(/file="/g) ?? []).length;
  process.stdout.write('JUnit 路径归一化\n');
  process.stdout.write('  文件      : ' + path.relative(REPO_ROOT, abs).split(path.sep).join('/') + '\n');
  process.stdout.write('  属性总数  : ' + total + '\n');
  process.stdout.write('  改写条数  : ' + changed + '\n');
  process.stdout.write('  禁留片段  : ' + (hits.length === 0 ? '无命中' : hits.join(', ')) + '\n');
  process.stdout.write('  RESULT: ' + (hits.length === 0 ? 'PASS' : 'FAIL') + '\n');
  process.exit(hits.length === 0 ? 0 : 1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main();
}
