'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const tar = require('tar');
const { quoteDesktopArg } = require('./platform-support');

const PACKAGE_NAME = 'quotanest';
const DESKTOP_NAME = 'com.quotanest.widget';

async function fileHash(file, algorithm = 'sha256') {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function linuxFileMode(entry) {
  if (entry.type === 'Directory') return 0o755;
  const name = path.posix.basename(entry.path.replace(/\\/g, '/'));
  if (name === 'chrome-sandbox') return 0o4755;
  return new Set(['quotanest', 'chrome_crashpad_handler', 'run-quotanest.sh', 'postinst', 'postrm']).has(name)
    ? 0o755 : 0o644;
}

async function writeLinuxTar(root, file, prefix) {
  await tar.create({ cwd: root, file, gzip: { level: 9 }, portable: true, noMtime: true,
    ...(prefix ? { prefix } : {}),
    onWriteEntry(entry) { entry.mode = linuxFileMode(entry); },
  }, ['.']);
}

async function writeDeb(file, members) {
  async function* contents() {
    yield Buffer.from('!<arch>\n');
    for (const [name, source] of members) {
      if (!/^[a-z.-]{1,15}$/.test(name)) throw new Error('Invalid Debian member name');
      const size = fs.statSync(source).size;
      const header = `${(name + '/').padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(size).padEnd(10)}\x60\n`;
      yield Buffer.from(header, 'ascii');
      for await (const chunk of fs.createReadStream(source)) yield chunk;
      if (size % 2) yield Buffer.from('\n');
    }
  }
  await pipeline(Readable.from(contents()), fs.createWriteStream(file));
}

function regularFiles(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? regularFiles(path.join(directory, entry.name), relative) : [relative];
  });
}

async function createLinuxArchives({ appDir, outputDir, projectDir, version }) {
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) throw new Error('Invalid package version');
  const executable = fs.readFileSync(path.join(appDir, 'quotanest')).subarray(0, 20);
  if (executable.toString('hex', 0, 4) !== '7f454c46' || executable[4] !== 2 || executable.readUInt16LE(18) !== 62) {
    throw new Error('Expected a Linux x86-64 ELF executable');
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(outputDir, 'linux-stage-'));
  try {
    const portableRoot = path.join(stage, 'portable');
    fs.cpSync(appDir, portableRoot, { recursive: true });
    fs.copyFileSync(path.join(projectDir, 'LINUX.md'), path.join(portableRoot, 'README-Linux.md'));
    fs.writeFileSync(path.join(portableRoot, 'run-quotanest.sh'), '#!/bin/sh\nset -eu\napp_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$app_dir/quotanest" "$@"\n');
    const archiveBase = `QuotaNest-${version}-linux-x64`;
    const portable = path.join(outputDir, `${archiveBase}.tar.gz`);
    await writeLinuxTar(portableRoot, portable, archiveBase);

    const payload = path.join(stage, 'data');
    const installed = path.join(payload, 'opt', PACKAGE_NAME);
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.cpSync(portableRoot, installed, { recursive: true });
    const applications = path.join(payload, 'usr', 'share', 'applications');
    const icons = path.join(payload, 'usr', 'share', 'icons', 'hicolor', 'scalable', 'apps');
    const binaries = path.join(payload, 'usr', 'bin');
    for (const directory of [applications, icons, binaries]) fs.mkdirSync(directory, { recursive: true });
    fs.copyFileSync(path.join(projectDir, 'magpie.svg'), path.join(icons, `${DESKTOP_NAME}.svg`));
    fs.writeFileSync(path.join(binaries, 'quotanest'), '#!/bin/sh\nexec /opt/quotanest/quotanest "$@"\n');
    fs.writeFileSync(path.join(applications, `${DESKTOP_NAME}.desktop`), ['[Desktop Entry]',
      'Type=Application', 'Name=QuotaNest', 'Comment=Magpie quota monitor',
      `Exec=${quoteDesktopArg('/opt/quotanest/quotanest')}`, 'Terminal=false',
      `Icon=${DESKTOP_NAME}`, `StartupWMClass=${DESKTOP_NAME}`, 'Categories=Utility;', ''].join('\n'));

    const control = path.join(stage, 'control');
    fs.mkdirSync(control);
    const files = regularFiles(payload);
    const installedSize = Math.ceil(files.reduce((size, file) => size + fs.statSync(path.join(payload, file)).size, 0) / 1024);
    const dependencies = ['libc6', 'libgtk-3-0 | libgtk-3-0t64', 'libnss3', 'libnspr4',
      'libasound2 | libasound2t64', 'libx11-6', 'libxcomposite1', 'libxdamage1', 'libxext6',
      'libxfixes3', 'libxrandr2', 'libgbm1', 'libdrm2', 'libxkbcommon0',
      'libcups2 | libcups2t64', 'libatspi2.0-0 | libatspi2.0-0t64', 'libsecret-1-0', 'xdg-utils'];
    fs.writeFileSync(path.join(control, 'control'), [`Package: ${PACKAGE_NAME}`, `Version: ${version}`,
      'Architecture: amd64', 'Maintainer: QuotaNest <noreply@quotanest.invalid>',
      `Installed-Size: ${installedSize}`, `Depends: ${dependencies.join(', ')}`, 'Section: utils',
      'Priority: optional', 'Description: Magpie supplier quota desktop monitor',
      ' Desktop dashboard and compact quota widget for Magpie Web.', ''].join('\n'));
    const refreshDesktop = 'if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q || true; fi\nif command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true; fi\n';
    fs.writeFileSync(path.join(control, 'postinst'), '#!/bin/sh\nset -e\nif [ "$1" = configure ]; then\n  chown root:root /opt/quotanest/chrome-sandbox\n  chmod 4755 /opt/quotanest/chrome-sandbox\nfi\n' + refreshDesktop + 'exit 0\n');
    fs.writeFileSync(path.join(control, 'postrm'), '#!/bin/sh\nset -e\n' + refreshDesktop + 'exit 0\n');
    const sums = [];
    for (const file of files) sums.push(`${await fileHash(path.join(payload, file), 'md5')}  ${file}`);
    fs.writeFileSync(path.join(control, 'md5sums'), sums.join('\n') + '\n');
    const dataTar = path.join(stage, 'data.tar.gz');
    const controlTar = path.join(stage, 'control.tar.gz');
    await writeLinuxTar(payload, dataTar);
    await writeLinuxTar(control, controlTar);
    const marker = path.join(stage, 'debian-binary');
    fs.writeFileSync(marker, '2.0\n');
    const deb = path.join(outputDir, `QuotaNest-${version}-linux-x64.deb`);
    await writeDeb(deb, [['debian-binary', marker], ['control.tar.gz', controlTar], ['data.tar.gz', dataTar]]);
    const artifacts = [];
    for (const file of [deb, portable]) {
      const sha256 = await fileHash(file);
      fs.writeFileSync(`${file}.sha256`, `${sha256}  ${path.basename(file)}\n`);
      artifacts.push({ file, sha256 });
    }
    return artifacts;
  } finally {
    const resolvedStage = fs.realpathSync(stage);
    if (path.dirname(resolvedStage) !== fs.realpathSync(outputDir) || !path.basename(resolvedStage).startsWith('linux-stage-')) {
      throw new Error('Unexpected Linux staging directory');
    }
    fs.rmSync(resolvedStage, { recursive: true, force: true });
  }
}

module.exports = { createLinuxArchives, writeLinuxTar, writeDeb, linuxFileMode, fileHash };
