#!/usr/bin/env node
/**
 * 小程序 CI 入口。
 *
 * 命令：
 *   node scripts/ci.ts preview    生成体验版二维码 PNG（默认 dry-run，本地可跑）
 *   node scripts/ci.ts upload     上传指定版本（默认 dry-run，真实上传需显式 --real）
 *   node scripts/ci.ts version    打印版本号与版本描述
 *
 * 版本号取 package.json 的 version；版本描述取最近一次提交说明。
 * appid 与私钥路径只从环境变量 MINI_APPID / MINI_CI_PRIVATE_KEY_PATH 读取。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENV_APPID,
  ENV_KEY_PATH,
  describeEnvPresence,
  readLatestCommitMessage,
  readPackageVersion,
  readUploadEnv,
  resolveVersionDescription
} from './lib/config.ts';
import { generatePreviewQrCode, uploadVersion } from './lib/miniprogram-ci.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

/** 命令行解析结果。 */
export interface ParsedArgs {
  command: string;
  flags: Set<string>;
}

/** 解析命令行参数。 */
export function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : '';
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  return { command, flags };
}

/** 版本元数据。 */
export interface ReleaseMetadata {
  version: string;
  versionDesc: string;
}

/** 读取本次运行的版本号与版本描述。 */
export function readReleaseMetadata(repoRoot: string = REPO_ROOT): ReleaseMetadata {
  const version = readPackageVersion(path.join(repoRoot, 'package.json'));
  const commitMessage = readLatestCommitMessage(repoRoot);
  const versionDesc = resolveVersionDescription(commitMessage, version);
  return { version, versionDesc };
}

function usage(): void {
  process.stdout.write(
    [
      '用法:',
      '  node scripts/ci.ts preview [--real]',
      '  node scripts/ci.ts upload  [--real]',
      '  node scripts/ci.ts version',
      '',
      '环境变量:',
      '  ' + ENV_APPID + '            小程序 appid（只从环境变量读取）',
      '  ' + ENV_KEY_PATH + '  上传私钥文件路径（只从环境变量读取）',
      '',
      '说明:',
      '  默认 dry-run，不发起任何网络请求；--real 才调用 miniprogram-ci。'
    ].join('\n') + '\n'
  );
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const real = flags.has('--real');

  if (!command || command === 'help' || flags.has('--help')) {
    usage();
    process.exit(command ? 0 : 1);
  }

  if (command === 'version') {
    const meta = readReleaseMetadata();
    process.stdout.write('version=' + meta.version + '\n');
    process.stdout.write('version_desc=' + meta.versionDesc + '\n');
    process.stdout.write('env=' + describeEnvPresence(process.env) + '\n');
    process.exit(0);
  }

  if (command !== 'preview' && command !== 'upload') {
    process.stderr.write('未知命令: ' + command + '\n');
    usage();
    process.exit(1);
  }

  const meta = readReleaseMetadata();
  process.stdout.write('命令: ' + command + '\n');
  process.stdout.write('版本号: ' + meta.version + ' （来自 package.json 的 version）\n');
  process.stdout.write('版本描述: ' + meta.versionDesc + ' （来自最近一次提交说明）\n');

  if (command === 'preview') {
    const outputPath = 'dist/preview-qrcode.png';
    const result = await generatePreviewQrCode({
      repoRoot: REPO_ROOT,
      version: meta.version,
      versionDesc: meta.versionDesc,
      outputPath,
      dryRun: !real,
      env: process.env
    });
    process.stdout.write('预览模式: ' + result.mode + '\n');
    process.stdout.write('二维码文件: ' + path.relative(REPO_ROOT, result.path).split(path.sep).join('/') + '\n');
    process.stdout.write('二维码字节数: ' + result.bytes + '\n');
    if (result.mode === 'dry-run') {
      process.stdout.write('二维码内容: ' + result.payload + '\n');
      process.stdout.write('二维码规格: 版本 ' + result.qrVersion + '，' + result.qrModules + 'x' + result.qrModules + ' 模块，纠错等级 ' + result.qrEcLevel + '\n');
    }
    process.exit(0);
  }

  const outputPath = 'dist/preview-qrcode.png';
  if (!real) {
    const summary = await uploadVersion({
      repoRoot: REPO_ROOT,
      version: meta.version,
      versionDesc: meta.versionDesc,
      outputPath,
      execute: false,
      env: process.env
    });
    process.stdout.write('上传模式: dry-run（未发起任何网络请求）\n');
    process.stdout.write('将要上传的版本号: ' + summary.version + '\n');
    process.stdout.write('将要上传的版本描述: ' + summary.versionDesc + '\n');
    process.stdout.write('将要上传的产物: ' + summary.artifact + '\n');
    process.stdout.write('appid 来源: ' + ENV_APPID + '（当前 dry-run 未读取）\n');
    process.stdout.write('私钥来源: ' + ENV_KEY_PATH + '（当前 dry-run 未读取）\n');
    process.exit(0);
  }

  try {
    readUploadEnv(process.env);
  } catch (err) {
    process.stderr.write('环境变量校验失败: ' + (err as Error).message + '\n');
    process.exit(2);
  }
  const summary = await uploadVersion({
    repoRoot: REPO_ROOT,
    version: meta.version,
    versionDesc: meta.versionDesc,
    outputPath,
    execute: true,
    env: process.env
  });
  process.stdout.write('上传模式: real\n');
  process.stdout.write('上传完成: ' + summary.version + '\n');
  process.exit(0);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((err: unknown) => {
    process.stderr.write('执行失败: ' + (err as Error).message + '\n');
    process.exit(1);
  });
}
