/**
 * scripts/ci.ts 命令行入口的单元测试。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs, readReleaseMetadata } from '../scripts/ci.ts';
import { generatePreviewQrCode, readProjectConfig, uploadVersion } from '../scripts/lib/miniprogram-ci.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseArgs 解析命令与开关', () => {
  const parsed = parseArgs(['preview', '--real']);
  assert.equal(parsed.command, 'preview');
  assert.ok(parsed.flags.has('--real'));
});

test('parseArgs 无参数时命令为空', () => {
  const parsed = parseArgs([]);
  assert.equal(parsed.command, '');
  assert.equal(parsed.flags.size, 0);
});

test('readReleaseMetadata 读出版本号与版本描述', () => {
  const meta = readReleaseMetadata(REPO_ROOT);
  assert.match(meta.version, /^\d+\.\d+\.\d+/);
  assert.ok(meta.versionDesc.length > 0);
});

test('版本号与 package.json 的 version 一致', () => {
  const meta = readReleaseMetadata(REPO_ROOT);
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };
  assert.equal(meta.version, pkg.version);
});

test('仓库内不存在私钥文件', () => {
  const ignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
  assert.ok(ignore.includes('*.key'));
  assert.ok(ignore.includes('private.*'));
  const keyFiles: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.key$/i.test(entry.name) || /^private\./i.test(entry.name)) keyFiles.push(p);
    }
  };
  walk(REPO_ROOT);
  assert.deepEqual(keyFiles, []);
});

test('readProjectConfig 读取小程序项目配置', () => {
  const config = readProjectConfig(REPO_ROOT);
  assert.equal(config.miniprogramRoot, 'miniprogram/');
});

test('uploadVersion 默认 dry-run 不读取任何凭据', async () => {
  const summary = await uploadVersion({
    repoRoot: REPO_ROOT,
    version: '1.0.0',
    versionDesc: 'demo',
    outputPath: 'dist/preview-qrcode.png',
    execute: false,
    env: {}
  });
  assert.equal(summary.mode, 'dry-run');
  assert.equal(summary.appid, 'not-required');
  assert.equal(summary.privateKey, 'not-required');
  assert.equal(summary.version, '1.0.0');
});

test('generatePreviewQrCode dry-run 产出大于 1KB 的 PNG', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-ci-preview-'));
  try {
    const result = await generatePreviewQrCode({
      repoRoot: dir,
      version: '1.0.0',
      versionDesc: 'demo commit',
      outputPath: 'dist/preview-qrcode.png',
      dryRun: true,
      env: {}
    });
    assert.equal(result.mode, 'dry-run');
    assert.ok(result.bytes > 1024);
    assert.ok(fs.existsSync(result.path));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
