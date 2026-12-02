/**
 * 版本号与版本描述解析的单元测试。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENV_APPID,
  ENV_KEY_PATH,
  describeEnvPresence,
  readLatestCommitMessage,
  readPackageVersion,
  readUploadEnv,
  resolveVersionDescription
} from '../scripts/lib/config.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-config-'));
}

test('readPackageVersion 读取 package.json 的 version', () => {
  const dir = tmpDir();
  try {
    const pkgPath = path.join(dir, 'package.json');
    fs.writeFileSync(pkgPath, JSON.stringify({ name: 'demo', version: '2.3.4' }), 'utf8');
    assert.equal(readPackageVersion(pkgPath), '2.3.4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPackageVersion 拒绝缺少 version 的 package.json', () => {
  const dir = tmpDir();
  try {
    const pkgPath = path.join(dir, 'package.json');
    fs.writeFileSync(pkgPath, JSON.stringify({ name: 'demo' }), 'utf8');
    assert.throws(() => readPackageVersion(pkgPath), /缺少 version 字段/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPackageVersion 拒绝非法 semver', () => {
  const dir = tmpDir();
  try {
    const pkgPath = path.join(dir, 'package.json');
    fs.writeFileSync(pkgPath, JSON.stringify({ name: 'demo', version: 'not-a-version' }), 'utf8');
    assert.throws(() => readPackageVersion(pkgPath), /不是合法的 semver/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readPackageVersion 读取仓库自身版本号', () => {
  const version = readPackageVersion(path.join(REPO_ROOT, 'package.json'));
  assert.match(version, /^\d+\.\d+\.\d+/);
});

test('readLatestCommitMessage 返回字符串', () => {
  const dir = tmpDir();
  try {
    const message = readLatestCommitMessage(dir);
    assert.equal(typeof message, 'string');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveVersionDescription 取提交说明首行', () => {
  assert.equal(resolveVersionDescription('feat: 增加体积守卫\n\n详细说明', '1.0.0'), 'feat: 增加体积守卫');
});

test('resolveVersionDescription 提交说明为空时回落到版本号', () => {
  assert.equal(resolveVersionDescription('', '1.0.0'), '1.0.0');
  assert.equal(resolveVersionDescription('\n\n', '2.0.0'), '2.0.0');
});

test('readUploadEnv 在两个环境变量齐备时返回 appid 与私钥路径', () => {
  const dir = tmpDir();
  try {
    const keyPath = path.join(dir, 'private.key');
    fs.writeFileSync(keyPath, 'local test key material', 'utf8');
    const env = { [ENV_APPID]: 'wx-local-demo-appid', [ENV_KEY_PATH]: keyPath };
    const result = readUploadEnv(env);
    assert.equal(result.appid, 'wx-local-demo-appid');
    assert.equal(result.keyPath, path.resolve(keyPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readUploadEnv 缺失环境变量时报错且只提变量名', () => {
  const env = { [ENV_APPID]: 'wx-local-demo-appid' };
  assert.throws(
    () => readUploadEnv(env),
    (err: Error) => {
      assert.ok(err.message.includes(ENV_KEY_PATH));
      assert.ok(!err.message.includes('wx-local-demo-appid'));
      return true;
    }
  );
});

test('readUploadEnv 私钥文件不存在时报错且不回显路径内容', () => {
  const env = { [ENV_APPID]: 'wx-local-demo-appid', [ENV_KEY_PATH]: '/nonexistent/private.key' };
  assert.throws(
    () => readUploadEnv(env),
    (err: Error) => {
      assert.ok(err.message.includes(ENV_KEY_PATH));
      assert.ok(!err.message.includes('/nonexistent/private.key'));
      return true;
    }
  );
});

test('describeEnvPresence 只输出变量名与存在状态', () => {
  const line = describeEnvPresence({ [ENV_APPID]: 'wx-local-demo-appid' });
  assert.ok(line.includes(ENV_APPID + '=present'));
  assert.ok(line.includes(ENV_KEY_PATH + '=absent'));
  assert.ok(!line.includes('wx-local-demo-appid'));
});
