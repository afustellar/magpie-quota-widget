'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const projectDir = __dirname;
const electronDir = path.dirname(require.resolve('electron/package.json'));
const electronVersion = require('electron/package.json').version;
const executableName = fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf8').trim();
const sourceDir = path.join(electronDir, 'dist');
const sourceExecutable = path.join(sourceDir, executableName);

function windowsRuntime() {
  const localData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheDir = path.join(localData, 'MagpieQuotaWidget', 'electron-runtime', `${electronVersion}-${process.arch}`);
  const cachedExecutable = path.join(cacheDir, executableName);
  const marker = path.join(cacheDir, '.source.json');
  const sourceStat = fs.statSync(sourceExecutable);
  const sourceId = {
    version: electronVersion,
    size: sourceStat.size,
    modified: sourceStat.mtimeMs,
  };

  let ready = false;
  try {
    const cachedId = JSON.parse(fs.readFileSync(marker, 'utf8'));
    ready = fs.existsSync(cachedExecutable)
      && Object.keys(sourceId).every((key) => cachedId[key] === sourceId[key]);
  } catch { /* the runtime has not been cached yet */ }

  if (!ready) {
    console.log('[QuotaNest] 正在准备当前用户的 Electron 运行文件（首次启动需要复制一次）。');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.cpSync(sourceDir, cacheDir, { recursive: true, force: true });
    fs.writeFileSync(marker, JSON.stringify(sourceId));
  }

  return cachedExecutable;
}

try {
  const executable = process.platform === 'win32' ? windowsRuntime() : sourceExecutable;
  const child = spawn(executable, [projectDir, ...process.argv.slice(2)], { stdio: 'inherit' });
  child.on('error', (error) => {
    console.error(`[QuotaNest] 启动 Electron 失败：${error.message}`);
    process.exitCode = 1;
  });
  child.on('close', (code) => { process.exitCode = code === null ? 1 : code; });
} catch (error) {
  console.error(`[QuotaNest] 准备 Electron 运行文件失败：${error.message}`);
  process.exitCode = 1;
}
