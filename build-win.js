'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.platform !== 'win32') throw new Error('Windows 安装包需要在 Windows 上构建。');

const projectDir = __dirname;
const packageInfo = require('./package.json');
const builderDir = path.dirname(require.resolve('electron-builder/package.json'));
const builderCli = path.join(builderDir, 'cli.js');
// NSIS runs an intermediate installer while building. Keep that executable on
// the local Windows drive because this workspace drive can block execution.
const localData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const buildDir = path.join(localData, 'QuotaNestBuild');
fs.mkdirSync(buildDir, { recursive: true });

const builderArgs = [
  builderCli,
  '--win', 'nsis', '--x64',
  `--config.directories.output=${buildDir.replace(/\\/g, '/')}`,
];
const result = spawnSync(process.execPath, builderArgs, { cwd: projectDir, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);

const installerName = `QuotaNest-Setup-${packageInfo.version}-x64.exe`;
const source = path.join(buildDir, installerName);
const releaseDir = path.join(projectDir, 'release');
const target = path.join(releaseDir, installerName);
fs.mkdirSync(releaseDir, { recursive: true });
fs.copyFileSync(source, target);
const hash = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
fs.writeFileSync(`${target}.sha256`, `${hash}  ${installerName}\n`, 'utf8');
process.stdout.write(`安装包（C 盘）：${source}\n归档副本：${target}\nSHA-256：${hash}\n`);
