# miniprogram-ci 预览与上传流水线

会员空间小程序的发版工具链：用 [miniprogram-ci](https://www.npmjs.com/package/miniprogram-ci) 包出两条命令与一条流水线。

- `preview`：生成体验版二维码图片
- `upload`：把构建产物上传为指定版本

版本号取 `package.json` 的 `version` 字段，版本描述取最近一次提交说明。appid 与上传私钥路径只从环境变量读取，仓库内不放任何私钥文件。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `scripts/ci.ts` | CI 入口，提供 preview / upload / version 三条命令 |
| `scripts/lib/config.ts` | 版本号与版本描述解析、环境变量读取与校验 |
| `scripts/lib/size.ts` | 主包体积统计与目录聚合排行 |
| `scripts/lib/qrcode.ts` | 自包含的二维码 PNG 生成器（ISO/IEC 18004） |
| `scripts/lib/miniprogram-ci.ts` | miniprogram-ci 封装，真实模式与 dry-run 模式 |
| `scripts/check-main-package-size.ts` | 主包体积检查脚本，支持自检与 JSON 输出 |
| `scripts/verify-qrcode.ts` | 二维码 PNG 回读校验器：从像素还原矩阵、校验格式信息与 Reed-Solomon、解回原文 |
| `scripts/build-npm.ts` | 构建小程序主包到 `dist/` |
| `scripts/run-pipeline.ts` | 本地按 CI 顺序跑完整流水线 |
| `.github/workflows/mini-ci.yml` | GitHub Actions 流水线配置 |
| `test/` | 单元测试，JUnit XML 报告产出到 `docs/checks/junit.xml` |
| `docs/checks/` | 交付证据：流水线日志、体积超限日志、密钥扫描输出、测试日志、JUnit XML |

## 运行环境

- Node.js 22 及以上（实测 26.13.1）
- npm 10 及以上
- 依赖只用到 `miniprogram-ci` 一个运行时包，其余是 TypeScript 与 ESLint 工具链

## 安装

```bash
npm ci
```

## 流水线配置

CI 配置为 GitHub Actions（`.github/workflows/mini-ci.yml`），步骤顺序与需求一致：

1. `npm ci --no-audit --no-fund` 安装依赖
2. `npm run lint` 静态检查
3. `npm run typecheck` 类型检查
4. `npm run test` 单元测试（JUnit XML 报告作为构建产物上传）
5. `npm run build:npm` 构建 npm 产物到 `dist/`
6. `npm run check:size` 主包体积检查，超过阈值则失败
7. `npm run preview` 生成体验版二维码

main 分支打 `v` 开头的 tag 时，在最后追加 `upload` 步骤，调用 `npm run upload -- --real` 真正上传。

## 主包体积检查

阈值口径：1.8MB 按 1MB = 1024 * 1024 计算得 1887436.8 字节，脚本里取字节常量 **1887436**。

- 总字节数 ≤ 1887436 通过（退出码 0）
- 总字节数 ≥ 1887437 失败（退出码 1），即阈值 +1 字节必然失败

边界可复现：

```bash
npm run check:size:selfcheck
```

该命令在临时目录里造两份负载，一份恰好 1887436 字节、一份 1887437 字节，断言前者通过后者失败，并打印 `limit_bytes=1887436`、`exact_case_pass=true`、`over_case_fail=true`。

检查失败时会输出目录体积排行表（按字节数降序，含目录、文件数、字节数、占比），以及最大的若干文件：

```bash
npm run check:size
```

其他用法：

```bash
node scripts/check-main-package-size.ts --dir <目录>
node scripts/check-main-package-size.ts --limit <字节>
node scripts/check-main-package-size.ts --json
```

## 二维码回读校验

`preview` 产出的 PNG 不是只写了个文件头。仓库自带一个完全独立的回读校验器，把 PNG 从磁盘读回来再解一遍：

```bash
node scripts/verify-qrcode.ts --file dist/preview-qrcode.png --expect "https://example.com/miniprogram/preview?version=1.0.0"
```

它依次做这些事：

1. 解析 PNG 的 chunk 与 IDAT，还原像素阵列
2. 按暗像素外接框推断模块边长与版本号，逐模块中心采样回 0/1 矩阵
3. 校验三个定位图案与横纵定时图形
4. 解出两份格式信息（纠错等级与掩码编号），要求两份一致
5. 按标准之字形路径读码字并去掩码
6. 对每个纠错块做 Reed-Solomon 余式校验，要求全零
7. 解析字节模式头部，取出原始文本并与 `--expect` 比对

预期输出：

```text
二维码回读校验
  版本      : 6（41x41 模块，模块边长 10px）
  纠错等级  : H
  掩码      : 4
  功能图形  : OK
  RS 校验   : OK（所有块的纠错码字与数据自洽）
  解出内容  : https://example.com/miniprogram/preview?version=1.0.0
  RESULT: PASS
```

## 命令行用法

```bash
npm run preview          # 生成体验版二维码（dry-run）
npm run upload           # 打印将要上传的版本信息（dry-run）
npm run version:info     # 打印版本号、版本描述与环境变量存在状态
```

### preview

dry-run 模式（默认）不发起任何网络请求，用自包含的二维码生成器产出一张真实 PNG，落在 `dist/preview-qrcode.png`。二维码内容是本地 mock 的体验版地址，不含任何真实 appid 或令牌。

```bash
npm run preview
```

预期输出：

```text
命令: preview
版本号: 1.0.0 （来自 package.json 的 version）
版本描述: feat: 补二维码回读校验器与格式信息修正 （来自最近一次提交说明）
预览模式: dry-run
二维码文件: dist/preview-qrcode.png
二维码字节数: 1668
```

真实模式（`--real`）调用 miniprogram-ci 的 `preview` 接口，需要发单方注入 appid 与私钥：

```bash
npm run preview -- --real
```

### upload

默认 dry-run，只打印将要使用的版本号、版本描述与产物路径，不发起任何网络请求。真实上传需要显式 `--real`：

```bash
npm run upload -- --real
```

## 环境变量

| 变量名 | 用途 | 说明 |
| --- | --- | --- |
| `MINI_APPID` | 小程序 appid | 只从环境变量读取，仓库内不写死真实值 |
| `MINI_CI_PRIVATE_KEY_PATH` | 上传私钥文件路径 | 只从环境变量读取，脚本不硬编码任何绝对路径 |

两个变量缺失时，脚本以非 0 退出码结束，错误信息只包含变量名，不回显变量值或私钥路径内容。

仓库内的 `.gitignore` 覆盖 `*.key`、`*.pem`、`*.p12`、`private.*`、`secrets/`、`.env*`，私钥文件不会进入版本库。

### CI Secret 申请路径

发单方在自己的 GitHub 仓库里配置两个仓库级 Secret：

1. `MINI_APPID`：小程序 appid，取自微信公众平台的小程序账号设置
2. `MINI_CI_PRIVATE_KEY`：上传私钥文件内容，取自微信公众平台「开发管理 → 开发设置 → 小程序代码上传」下载的私钥文件

工作流在 tag 上传步骤里把 `MINI_CI_PRIVATE_KEY` 写到 runner 临时目录，再把 `MINI_CI_PRIVATE_KEY_PATH` 指向它；私钥不进仓库、不进日志。

## 本地跑完整流水线

```bash
npm run pipeline
```

该命令按 CI 声明的顺序依次执行，每一步打印命令、退出码与耗时，步骤名后标记 `... PASS` 或 `... FAIL`。任一步失败即以非 0 退出码结束。已装好依赖时可用 `npm run pipeline:no-install` 跳过安装步骤。

## 测试

```bash
npm run test
```

测试用 Node 内置 test runner，JUnit XML 报告输出到 `docs/checks/junit.xml`，CI 里作为构建产物上传。

Node 内置的 junit reporter 会把 testcase 的 `file` 属性写成执行机的绝对路径。报告要公开保存，所以在写盘之后由 `scripts/run-tests.ts` 调 `scripts/normalize-junit.ts` 做一次归一化，把 `file` 改成仓库相对路径（例如 `test/ci-cli.test.ts`）。归一化脚本同时断言五类执行机痕迹零命中：盘符加反斜杠的路径前缀、本工作区的中文目录名、仓库名前缀、以及两种 Unix 家目录前缀。命中任何一类都以非 0 退出，报告不会被悄悄放行。

测试覆盖范围：

- 版本号解析（正常值、缺字段、非法 semver、仓库自身版本）
- 版本描述解析（取提交说明首行、为空时回落到版本号）
- 环境变量校验（齐备、缺失、私钥文件不存在，且错误信息不回显值）
- 体积阈值边界（恰好 1887436 字节通过、1887437 字节失败）
- 目录聚合排行（按字节降序、占比、忽略 node_modules）
- 二维码生成（PNG 文件头合法、体积大于 1KB、版本选择、容量边界）
- 命令行解析与 dry-run 行为（不读取任何凭据）
- 仓库内无私钥文件、`.gitignore` 覆盖规则

## 失败排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 体积检查退出码 1 | 主包超过 1887436 字节 | 看目录体积排行，优先压缩字节数最大的目录 |
| 缺环境变量报错 | `MINI_APPID` 或 `MINI_CI_PRIVATE_KEY_PATH` 未注入 | 在 CI Secret 里配置，或本地导出这两个变量 |
| 私钥文件不存在报错 | 环境变量指向的路径不存在 | 检查 Secret 写入步骤，或本地确认私钥文件位置 |
| 预览二维码未生成 | `dist/` 目录不可写 | 检查目录权限，先跑一次构建步骤 |
| 测试步骤找不到 junit.xml | `docs/checks/` 目录不存在 | 目录已随仓库提交；若被清理，先手动创建该目录 |

## 交付证据（docs/checks/）

五个证据文件全部由脚本或测试器直接写盘，没有一份是手工誊抄的。随时可以原样重跑：

| 证据文件 | 对应验收项 | 重新生成命令 |
| --- | --- | --- |
| `docs/checks/pipeline-success.log` | 第一次验收：lint、typecheck、test、preview 四步均通过 | `npm run pipeline:log` |
| `docs/checks/size-check-failed.log` | 第二次验收：放入 2MB 资源后体积检查失败并输出目录排行 | `npm run evidence:size` |
| `docs/checks/secret-scan.log` | 第三次验收：无私钥文件、私钥只走环境变量 | `npm run evidence:secret` |
| `docs/checks/test-report.log` | 单元测试逐条结果 | `npm run test`（同时写 junit） |
| `docs/checks/junit.xml` | 单元测试报告的 JUnit XML 形式，作为构建产物保存 | `npm run test` |

### 日志怎么保证是真实输出

`scripts/run-pipeline.ts` 的 `--log` 参数由 Node 自己用 `fs.createWriteStream` 以 UTF-8 打开文件，每写一行同时写标准输出和文件；子进程的 stdout 与 stderr 由 `spawnSync` 捕获后逐行回放。终端看到什么，日志里就是什么。

`scripts/reproduce-size-failure.ts` 与 `scripts/secret-scan.ts` 用同一套写法：先执行真实命令，把命令串、标准输出、退出码原样写进日志，最后一行写断言结论。

### 体积超限那一次的完整流程

`npm run evidence:size` 会：

1. 跑 `npm run build:npm` 得到干净的 `dist/`
2. 往 `dist/assets/demo-membership-photo.bin` 写入 2097152 字节（2MB）
3. 跑 `node scripts/check-main-package-size.ts`，捕获它的输出与退出码
4. 断言退出码非 0、输出含「目录体积排行」、排行首位是 `assets` 目录
5. 删掉注入的文件，恢复干净状态

注入文件会被自动清理，重跑任意多次结果一致。

### 密钥卫生那次扫描查了什么

`npm run evidence:secret` 依次查六项，任何一项命中都以非 0 退出：

1. `git ls-files` 里有没有 `*.key`、`private.*`、`*.pem`、`*.p12`
2. 工作区文本里有没有私钥块标记
3. `.gitignore` 是否逐行写了 `*.key` 与 `private.*`
4. 代码里有没有硬编码的私钥路径或内联私钥
5. `git log -p --all` 里有没有平台 key 前缀或授权头
6. 禁词粗查（本机回环地址、占位词）

扫描只跳过 `docs/checks` 目录：那份日志本身是扫描结果的转录，必然含有被检索的标记词，不跳过就会自己命中自己。文件名扫描不受影响，`git ls-files` 查的是全仓库。

历史那一步用的是 `git log -p --all`，口径是提交差异而不是每个提交的最终快照：某个提交里新增过含凭据的行，即便后面的提交又把它删掉，diff 里仍然留得下加号行，扫描照样能命中。这个口径比只看当前内容更严，代价是同一段内容可能被重复计数。

## 与其它工单的接口桩约定

本单是纯工程工具链，不连接任何后端服务，也不连数据库。

- 演示用的 `miniprogram/` 目录是最小骨架，页面数据全部由 `packages/membership-kit` 在本地生成
- `packages/membership-kit` 只提供本地虚构数据生成函数，接口形状与会员列表接口一致，接入真实后端时替换该函数的实现即可
- `project.config.json` 里的 `appid` 是 `touristappid`（微信开发者工具游客模式的固定值），真实值由 CI 的 `MINI_APPID` 注入
