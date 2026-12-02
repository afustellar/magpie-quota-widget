'use strict';

const { execFileSync } = require('node:child_process');

function getTrayClickDelay() {
  if (process.platform === 'win32') {
    try {
      const output = execFileSync('reg.exe', ['query', 'HKCU\\Control Panel\\Mouse', '/v', 'DoubleClickSpeed'], {
        encoding: 'utf8', windowsHide: true, timeout: 1000,
      });
      const speed = Number(output.match(/DoubleClickSpeed\s+REG_SZ\s+(\d+)/i)?.[1]);
      if (Number.isFinite(speed) && speed >= 100 && speed <= 5000) return speed + 30;
    } catch { /* use a short default when the system preference cannot be read */ }
  }
  return 530;
}

function bindTrayActions(tray, actions, delay = getTrayClickDelay()) {
  let pending = null;
  let suppressUntil = 0;
  const cancelPending = () => { clearTimeout(pending); pending = null; };
  const click = () => {
    if (Date.now() < suppressUntil || pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      actions.hideMenu();
      actions.toggleWidget();
    }, delay);
  };
  const doubleClick = () => {
    cancelPending();
    // Windows can deliver another click when the second press is released.
    suppressUntil = Date.now() + delay;
    actions.hideMenu();
    actions.showOverview();
  };
  const rightClick = (_event, bounds) => {
    cancelPending();
    actions.showMenu(bounds);
  };
  tray.on('click', click);
  tray.on('double-click', doubleClick);
  tray.on('right-click', rightClick);
  return () => {
    cancelPending();
    tray.removeListener('click', click);
    tray.removeListener('double-click', doubleClick);
    tray.removeListener('right-click', rightClick);
  };
}

module.exports = { getTrayClickDelay, bindTrayActions };
