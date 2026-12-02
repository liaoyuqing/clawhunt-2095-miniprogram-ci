/**
 * 版本元数据与环境变量读取。
 *
 * 版本号取 package.json 的 version 字段；版本描述取最近一次提交说明。
 * 上传私钥路径与 appid 只从环境变量读取，仓库内不得出现私钥文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const ENV_APPID = 'MINI_APPID';
export const ENV_KEY_PATH = 'MINI_CI_PRIVATE_KEY_PATH';

/** 环境变量集合类型。 */
export type EnvLike = Record<string, string | undefined>;

/** 读取 package.json 的 version 字段，做 semver 三段式形状校验。 */
export function readPackageVersion(packageJsonPath: string): string {
  let raw: string;
  try {
    raw = fs.readFileSync(packageJsonPath, 'utf8');
  } catch {
    throw new Error('读取 package.json 失败: ' + path.basename(packageJsonPath));
  }
  let pkg: { version?: unknown };
  try {
    pkg = JSON.parse(raw) as { version?: unknown };
  } catch {
    throw new Error('package.json 不是合法 JSON');
  }
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!version) {
    throw new Error('package.json 缺少 version 字段');
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('package.json 的 version 不是合法的 semver: ' + version);
  }
  return version;
}

/**
 * 取最近一次提交说明。git 不可用时返回空串，不让流水线因为环境缺 git 而崩。
 */
export function readLatestCommitMessage(repoRoot: string): string {
  try {
    const out = execFileSync('git', ['log', '-1', '--pretty=%B'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return out.trim();
  } catch {
    return '';
  }
}

/** 提交说明取首行作为上传描述，空则回落到版本号。 */
export function resolveVersionDescription(commitMessage: string, fallback: string): string {
  const firstLine = String(commitMessage || '').split(/\r?\n/).find((line) => line.trim().length > 0);
  const trimmed = firstLine ? firstLine.trim() : '';
  return trimmed.length > 0 ? trimmed : fallback;
}

/** 上传所需的环境变量解析结果。 */
export interface UploadEnv {
  appid: string;
  keyPath: string;
}

/**
 * 读取上传所需的环境变量。只认 MINI_APPID 与 MINI_CI_PRIVATE_KEY_PATH 两个名字。
 * 缺失时抛出的错误信息只含变量名，绝不回显变量值或私钥路径内容。
 */
export function readUploadEnv(env: EnvLike): UploadEnv {
  const source = env || process.env;
  const appid = String(source[ENV_APPID] || '').trim();
  const keyPath = String(source[ENV_KEY_PATH] || '').trim();
  const missing: string[] = [];
  if (!appid) missing.push(ENV_APPID);
  if (!keyPath) missing.push(ENV_KEY_PATH);
  if (missing.length > 0) {
    throw new Error('缺少必需的环境变量: ' + missing.join(', ') + '（请在 CI Secret 中注入，仓库内不存放凭据）');
  }
  const resolved = path.resolve(keyPath);
  if (!fs.existsSync(resolved)) {
    throw new Error('环境变量 ' + ENV_KEY_PATH + ' 指向的文件不存在（只检查是否存在，不回显路径内容）');
  }
  return { appid, keyPath: resolved };
}

/** 只打印变量名，不打印值，用于日志确认注入成功。 */
export function describeEnvPresence(env: EnvLike): string {
  const source = env || process.env;
  return [
    ENV_APPID + '=' + (String(source[ENV_APPID] || '').trim() ? 'present' : 'absent'),
    ENV_KEY_PATH + '=' + (String(source[ENV_KEY_PATH] || '').trim() ? 'present' : 'absent')
  ].join(' ');
}
