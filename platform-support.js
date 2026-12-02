'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function canProtectWebKey(storage, platform = process.platform) {
  if (!storage.isEncryptionAvailable()) return false;
  if (platform !== 'linux') return true;
  const backend = storage.getSelectedStorageBackend?.();
  return !!backend && backend !== 'basic_text' && backend !== 'unknown';
}

// Desktop Entry escaping is applied before Exec argument parsing. Literal
// backslashes therefore need a second escaping pass; '%' is a field code.
function quoteDesktopArg(value) {
  if (typeof value !== 'string' || /[\0\r\n]/.test(value)) throw new Error('启动路径无效。');
  const escaped = value.replace(/%/g, '%%').replace(/[\\"`$]/g, '\\$&');
  return `"${escaped.replace(/\\/g, '\\\\')}"`;
}

function setAutoStart({ app, enabled, platform = process.platform, env = process.env, home = os.homedir() }) {
  if (platform === 'linux') {
    const configHome = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME : path.join(home, '.config');
    const directory = path.join(configHome, 'autostart');
    const file = path.join(directory, 'com.quotanest.widget.desktop');
    if (!enabled) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    const executable = app.isPackaged && env.APPIMAGE && path.isAbsolute(env.APPIMAGE)
      ? env.APPIMAGE : app.getPath('exe');
    const args = app.isPackaged ? [executable] : [executable, app.getAppPath()];
    const entry = ['[Desktop Entry]', 'Type=Application', 'Name=QuotaNest',
      `Exec=${args.map(quoteDesktopArg).join(' ')}`, 'Terminal=false',
      'Icon=com.quotanest.widget', 'X-GNOME-Autostart-enabled=true', ''].join('\n');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file, entry, { encoding: 'utf8', mode: 0o644 });
    return;
  }
  const settings = { openAtLogin: !!enabled };
  // Electron escapes each Windows argument when building the Run command.
  // Pre-quoting the app path would pass literal quote characters to Electron.
  if (platform === 'win32' && !app.isPackaged) settings.args = [app.getAppPath()];
  app.setLoginItemSettings(settings);
}

module.exports = { canProtectWebKey, quoteDesktopArg, setAutoStart };
