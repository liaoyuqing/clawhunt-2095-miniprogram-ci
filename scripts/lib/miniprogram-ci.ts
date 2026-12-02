/**
 * miniprogram-ci 的薄封装。
 *
 * 真实上传与真实预览都需要发单方在自己的环境里注入 MINI_APPID 与 MINI_CI_PRIVATE_KEY_PATH。
 * 无凭据时走 dry-run：打印将要使用的版本号、版本描述与产物路径，不发起任何网络请求。
 * 该模块不硬编码任何 appid、私钥路径或凭据。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { EnvLike } from './config.ts';
import { writeQrCodePng } from './qrcode.ts';

/** 小程序项目配置。 */
export interface ProjectConfig {
  appid: string;
  projectname: string;
  miniprogramRoot: string;
  output: string;
}

/** 从 package.json 读取小程序项目配置（appid 用占位说明，不落真实值）。 */
export function readProjectConfig(repoRoot: string): ProjectConfig {
  const configPath = path.join(repoRoot, 'project.config.json');
  if (!fs.existsSync(configPath)) {
    return { appid: '', projectname: 'miniprogram-ci-demo', miniprogramRoot: 'miniprogram/', output: 'dist/' };
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<ProjectConfig>;
  return {
    appid: typeof raw.appid === 'string' ? raw.appid : '',
    projectname: raw.projectname ?? 'miniprogram-ci-demo',
    miniprogramRoot: raw.miniprogramRoot ?? 'miniprogram/',
    output: raw.output ?? 'dist/'
  };
}

/** 生成体验版二维码的入参。 */
export interface PreviewOptions {
  repoRoot: string;
  version: string;
  versionDesc: string;
  outputPath: string;
  dryRun: boolean;
  env: EnvLike;
}

/** 生成体验版二维码的结果。 */
export interface PreviewResult {
  mode: 'real' | 'dry-run';
  path: string;
  bytes: number;
  version: string;
  versionDesc: string;
  payload?: string;
  qrVersion?: number;
  qrModules?: number;
  qrEcLevel?: string;
}

/**
 * 构造 dry-run 二维码的承载文本。
 *
 * 纯 ASCII，长度固定可控，避免中文提交说明被百分号编码后撑爆容量。
 * 这是本地 mock 地址，不含 appid、令牌或任何真实链接。
 */
export function buildPreviewPayload(version: string): string {
  const safeVersion = /^[0-9A-Za-z.+-]{1,32}$/.test(version) ? version : '0.0.0';
  return 'https://example.com/miniprogram/preview?version=' + safeVersion;
}

/**
 * 生成体验版二维码。
 * 真实模式：调用 miniprogram-ci 的 preview 接口（需要 appid 与私钥）。
 * dry-run 模式：使用自包含的二维码生成器产出本地 mock 体验版地址的 PNG。
 */
export async function generatePreviewQrCode(options: PreviewOptions): Promise<PreviewResult> {
  const { repoRoot, version, versionDesc, outputPath, dryRun, env } = options;
  const project = readProjectConfig(repoRoot);
  const target = path.resolve(repoRoot, outputPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  if (!dryRun) {
    const ci = await import('miniprogram-ci');
    const appid = String(env.MINI_APPID ?? '').trim();
    const privateKeyPath = String(env.MINI_CI_PRIVATE_KEY_PATH ?? '').trim();
    if (!appid || !privateKeyPath) {
      throw new Error('真实预览模式需要 MINI_APPID 与 MINI_CI_PRIVATE_KEY_PATH 两个环境变量');
    }
    const projectPath = path.join(repoRoot, project.miniprogramRoot);
    await ci.preview({
      project: new ci.Project({
        projectPath,
        type: 'miniProgram',
        appid,
        privateKeyPath
      }),
      version,
      desc: versionDesc,
      robot: 1,
      qrcodeFormat: 'image',
      qrcodeOutputDest: target,
      onProgressUpdate: (info: unknown) => {
        process.stdout.write('[preview] ' + JSON.stringify(info) + '\n');
      }
    });
    const stat = fs.statSync(target);
    return { mode: 'real', path: target, bytes: stat.size, version, versionDesc };
  }

  // dry-run 的二维码承载一段稳定的体验版地址，只含版本号，纯 ASCII，
  // 保证编码器恒定能容纳；版本描述留在标准输出的日志里，不塞进二维码。
  const payload = buildPreviewPayload(version);
  const info = writeQrCodePng(payload, target, { scale: 10, quietZone: 4 });
  return {
    mode: 'dry-run',
    path: target,
    bytes: info.bytes,
    version,
    versionDesc,
    payload,
    qrVersion: info.version,
    qrModules: info.modules,
    qrEcLevel: info.ecLevel
  };
}

/** 上传入参。 */
export interface UploadOptions {
  repoRoot: string;
  version: string;
  versionDesc: string;
  outputPath: string;
  execute: boolean;
  env: EnvLike;
}

/** 上传结果摘要。 */
export interface UploadSummary {
  mode: 'real' | 'dry-run';
  appid: string;
  privateKey: string;
  version: string;
  versionDesc: string;
  artifact: string;
}

/**
 * 上传指定版本。
 * 默认 dry-run：只打印将要使用的版本号、版本描述与产物路径。
 * execute 为 true 且环境变量齐备时才真正调用 miniprogram-ci。
 */
export async function uploadVersion(options: UploadOptions): Promise<UploadSummary> {
  const { repoRoot, version, versionDesc, outputPath, execute, env } = options;
  const project = readProjectConfig(repoRoot);
  const target = path.resolve(repoRoot, outputPath);
  const summary: UploadSummary = {
    mode: execute ? 'real' : 'dry-run',
    appid: execute ? 'from-env' : 'not-required',
    privateKey: execute ? 'from-env' : 'not-required',
    version,
    versionDesc,
    artifact: path.relative(repoRoot, target).split(path.sep).join('/')
  };
  if (!execute) return summary;

  const ci = await import('miniprogram-ci');
  const appid = String(env.MINI_APPID ?? '').trim();
  const privateKeyPath = String(env.MINI_CI_PRIVATE_KEY_PATH ?? '').trim();
  if (!appid || !privateKeyPath) {
    throw new Error('真实上传模式需要 MINI_APPID 与 MINI_CI_PRIVATE_KEY_PATH 两个环境变量');
  }
  const projectPath = path.join(repoRoot, project.miniprogramRoot);
  await ci.upload({
    project: new ci.Project({
      projectPath,
      type: 'miniProgram',
      appid,
      privateKeyPath
    }),
    version,
    desc: versionDesc,
    robot: 1,
    onProgressUpdate: (info: unknown) => {
      process.stdout.write('[upload] ' + JSON.stringify(info) + '\n');
    }
  });
  return summary;
}
