'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createLinuxArchives } = require('./linux-package');

async function main() {
  const projectDir = __dirname;
  const pkg = require('./package.json');
  const cacheRoot = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const buildDir = path.join(cacheRoot, 'QuotaNestLinuxBuild');
  fs.mkdirSync(buildDir, { recursive: true });
  const cli = path.join(path.dirname(require.resolve('electron-builder/package.json')), 'cli.js');
  const result = spawnSync(process.execPath, [cli, '--linux', 'dir', '--x64',
    `--config.directories.output=${buildDir.replace(/\\/g, '/')}`], { cwd: projectDir, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
  const artifacts = await createLinuxArchives({ appDir: path.join(buildDir, 'linux-unpacked'),
    outputDir: buildDir, projectDir, version: pkg.version });
  const releaseDir = path.join(projectDir, 'release', 'linux');
  fs.mkdirSync(releaseDir, { recursive: true });
  for (const artifact of artifacts) {
    fs.copyFileSync(artifact.file, path.join(releaseDir, path.basename(artifact.file)));
    fs.copyFileSync(`${artifact.file}.sha256`, path.join(releaseDir, `${path.basename(artifact.file)}.sha256`));
    process.stdout.write(`Linux 包：${artifact.file}\nSHA-256：${artifact.sha256}\n`);
  }
  process.stdout.write(`归档目录：${releaseDir}\n`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
