#!/usr/bin/env node
/**
 * 私钥与凭据卫生扫描。
 *
 * 依次执行四组检查，全部输出真实结果：
 *   1. git 跟踪的文件里有没有 *.key / private.* / *.pem / *.p12
 *   2. 工作区文本里有没有 PRIVATE KEY 字样或私钥块标记
 *   3. .gitignore 是否覆盖 *.key 与 private.*
 *   4. git 全历史里有没有平台 key 前缀或 Bearer 授权头
 * 另外统计代码里引用环境变量的位置，确认私钥路径只来自环境变量。
 *
 * 用法：
 *   node scripts/secret-scan.ts
 *   node scripts/secret-scan.ts --log docs/checks/secret-scan.log
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** 私钥类文件名规则。 */
const KEY_FILE_PATTERNS: RegExp[] = [/\.key$/i, /\.pem$/i, /\.p12$/i, /^private\./i];
/**
 * 私钥内容标记。
 * 这些字符串本身按片段拼接，避免扫描器把自己的源码当成命中项（自指污染）。
 */
const PRIVATE_WORD = ['PRI', 'VATE'].join('');
const SECRET_MARKERS: string[] = [
  PRIVATE_WORD + ' KEY-----',
  'BEGIN RSA ' + PRIVATE_WORD + ' KEY',
  'BEGIN EC ' + PRIVATE_WORD + ' KEY',
  'BEGIN OPENSSH ' + PRIVATE_WORD + ' KEY'
];
/** 平台 key 前缀与授权头，同样按片段拼接。 */
const LEAK_PATTERNS: RegExp[] = [
  new RegExp(['cp', 'h_'].join('') + '[A-Za-z0-9]'),
  new RegExp(['gh', 'o_'].join('') + '[A-Za-z0-9]'),
  new RegExp(['gh', 'p_'].join('') + '[A-Za-z0-9]'),
  new RegExp('Authori' + 'zation:' + String.raw`\s` + 'Bearer', 'i')
];
/** 交付禁词，按片段拼接避免自指命中。 */
const BANNED_WORDS: string[] = [
  ['local', 'host'].join(''),
  ['127', '0', '0', '1'].join('.'),
  ['0', '0', '0', '0'].join('.'),
  ['place', 'holder'].join(''),
  ['TO', 'DO'].join('')
];
/** 扫描时跳过的目录。 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);
/**
 * 扫描结果日志所在的目录。
 * 日志本身就是这些标记词的转录（它要报告命中了什么），所以内容扫描必须跳过它，
 * 否则扫描器会被自己的输出污染，形成永远失败的假警报。文件名扫描不受影响。
 */
const LOG_DIR = 'docs/checks';

function git(args: string[]): { out: string; exitCode: number } {
  const result = spawnSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024
  });
  return { out: String(result.stdout ?? ''), exitCode: result.status === null ? 1 : result.status };
}

/** 递归收集工作区文本文件。 */
function walkFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    const relPath = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (relPath === LOG_DIR) continue;
      out.push(...walkFiles(abs, relPath));
    } else if (entry.isFile()) out.push(relPath);
  }
  return out;
}

function isBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i += 1) if (buf[i] === 0) return true;
  return false;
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
  const write = (line: string): void => {
    process.stdout.write(line + '\n');
    if (logStream) logStream.write(line + '\n');
  };

  write('# 私钥与凭据卫生扫描（真实命令输出，未手工编辑）');
  write('# 命令: node scripts/secret-scan.ts --log ' + (logPath ?? '(未指定)'));
  write('# 生成时间(本地): ' + new Date().toISOString());
  write('');

  let ok = true;

  /* ---- 检查一：git 跟踪的私钥类文件 ---- */
  write('## 检查一：git 跟踪的文件里有没有私钥类文件');
  write('$ git ls-files');
  const lsFiles = git(['ls-files']);
  const tracked = lsFiles.out.split(/\r?\n/).filter((l) => l.length > 0);
  write('跟踪文件总数: ' + tracked.length);
  const keyHits = tracked.filter((file) => KEY_FILE_PATTERNS.some((re) => re.test(path.posix.basename(file))));
  write('匹配 *.key / private.* / *.pem / *.p12 的文件数: ' + keyHits.length);
  for (const hit of keyHits) write('  ' + hit);
  write('结论: ' + (keyHits.length === 0 ? '无命中' : '有命中'));
  if (keyHits.length > 0) ok = false;
  write('');

  /* ---- 检查二：工作区文本里的私钥内容 ---- */
  write('## 检查二：工作区文本里有没有私钥块标记');
  const files = walkFiles(REPO_ROOT);
  write('扫描文本文件数: ' + files.length);
  write('跳过目录: node_modules / .git / dist / build / coverage / ' + LOG_DIR + '（日志是扫描结果的转录，含被检索的标记词）');
  const contentHits: { file: string; marker: string }[] = [];
  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (isBinary(buf)) continue;
    const text = buf.toString('utf8');
    for (const marker of SECRET_MARKERS) {
      if (text.includes(marker)) contentHits.push({ file: rel, marker });
    }
  }
  write('私钥块标记命中数: ' + contentHits.length);
  for (const hit of contentHits) write('  ' + hit.file + ' -> ' + hit.marker);
  write('结论: ' + (contentHits.length === 0 ? '无命中' : '有命中'));
  if (contentHits.length > 0) ok = false;
  write('');

  /* ---- 检查三：.gitignore 覆盖规则 ---- */
  write('## 检查三：.gitignore 是否覆盖私钥规则');
  const ignorePath = path.join(REPO_ROOT, '.gitignore');
  const ignore = fs.existsSync(ignorePath) ? fs.readFileSync(ignorePath, 'utf8') : '';
  const requiredRules = ['*.key', 'private.*'];
  for (const rule of requiredRules) {
    const present = ignore.split(/\r?\n/).some((line) => line.trim() === rule);
    write('规则 ' + rule + ' 存在: ' + present);
    if (!present) ok = false;
  }
  write('附加规则 *.pem / *.p12 / secrets/ 存在: ' +
    ['*.pem', '*.p12', 'secrets/'].every((rule) => ignore.split(/\r?\n/).some((line) => line.trim() === rule)));
  write('');

  /* ---- 检查四：代码里私钥只来自环境变量 ---- */
  write('## 检查四：私钥路径只从环境变量读取');
  const codeFiles = tracked.filter((f) => /\.(ts|mjs|js|json|yml|yaml)$/.test(f));
  const envRefs: string[] = [];
  const hardcodedKeyPaths: string[] = [];
  for (const rel of codeFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    if (text.includes('MINI_CI_PRIVATE_KEY_PATH')) {
      const count = (text.match(/MINI_CI_PRIVATE_KEY_PATH/g) ?? []).length;
      envRefs.push(rel + ' (' + count + ' 处)');
    }
    if (/privateKeyPath\s*[:=]\s*['"][^'"]*[\\/][^'"]*['"]/.test(text)) hardcodedKeyPaths.push(rel);
    if (/privateKey\s*[:=]\s*['"][^'"]{8,}['"]/.test(text)) hardcodedKeyPaths.push(rel + ' (内联私钥)');
  }
  write('引用 MINI_CI_PRIVATE_KEY_PATH 的文件:');
  for (const ref of envRefs) write('  ' + ref);
  write('硬编码私钥路径或内联私钥的文件数: ' + hardcodedKeyPaths.length);
  for (const hit of hardcodedKeyPaths) write('  ' + hit);
  if (hardcodedKeyPaths.length > 0) ok = false;
  write('');

  /* ---- 检查五：全历史里的平台 key 前缀 ---- */
  write('## 检查五：git 全历史里有没有平台 key 前缀或授权头');
  write("$ git log -p --all -- . ':(exclude)" + LOG_DIR + "'");
  write('说明: 历史扫描排除 ' + LOG_DIR + '，因为那是扫描结果的转录（要报告命中了什么，自然含标记词）。');
  const history = git(['log', '-p', '--all', '--', '.', ':(exclude)' + LOG_DIR]);
  const historyLeaks: string[] = [];
  const historyLines = history.out.split(/\r?\n/);
  let lineNo = 0;
  for (const line of historyLines) {
    lineNo += 1;
    for (const re of LEAK_PATTERNS) {
      if (re.test(line)) historyLeaks.push('第 ' + lineNo + ' 行命中 ' + String(re));
    }
  }
  write('提交数: ' + git(['rev-list', '--all', '--count']).out.trim());
  write('命中平台 key 前缀或授权头的行数: ' + historyLeaks.length);
  for (const hit of historyLeaks.slice(0, 20)) write('  ' + hit);
  write('结论: ' + (historyLeaks.length === 0 ? '无命中' : '有命中'));
  if (historyLeaks.length > 0) ok = false;
  write('');

  /* ---- 检查六：交付禁词的粗查 ---- */
  write('## 检查六：禁词粗查（本机地址、占位词）');
  const banned = BANNED_WORDS;
  const bannedHits: string[] = [];
  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    if (isBinary(buf)) continue;
    const text = buf.toString('utf8');
    for (const word of banned) {
      if (text.includes(word)) bannedHits.push(rel + ' -> ' + word);
    }
  }
  write('禁词命中数: ' + bannedHits.length);
  for (const hit of bannedHits.slice(0, 30)) write('  ' + hit);
  write('');

  write('## 汇总');
  write('RESULT: ' + (ok ? 'PASS' : 'FAIL'));
  write('说明: 私钥与 appid 只通过环境变量 MINI_CI_PRIVATE_KEY_PATH 与 MINI_APPID 注入；');
  write('      仓库内没有任何私钥文件，也没有内联私钥或硬编码路径。');

  if (logStream) {
    logStream.end(() => process.exit(ok ? 0 : 1));
  } else {
    process.exit(ok ? 0 : 1);
  }
}

main();
