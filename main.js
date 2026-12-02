'use strict';

const {
  app,
  BrowserWindow,
  Tray,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  shell,
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { bindTrayActions } = require('./tray-actions');
const { canProtectWebKey, setAutoStart } = require('./platform-support');

// Keep existing encrypted settings and the single-instance identity after the UI rename.
app.setName('QuotaNest');
const userDataDir = path.join(app.getPath('appData'), 'magpie-quota-widget');
fs.mkdirSync(userDataDir, { recursive: true });
app.setPath('userData', userDataDir);

const POLL_INTERVALS = [0, 5, 10, 30, 60, 300, 900, 1800];
const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ICON_BYTES = 256 * 1024;
const ICON_CACHE_MS = 60 * 1000;
const HISTORY_CACHE_MS = 15 * 60 * 1000;
const WIDGET_WIDTH = 360;
const WIDGET_MIN_HEIGHT = 160;
let win = null;
let dashboardWin = null;
let trayMenuWin = null;
let tray = null;
let disposeTrayActions = null;
let pinned = true;
let launchAtStartup = false;
let quitting = false;
let pendingCommand = null;
let positionSaveTimer = null;
let connectionVersion = 1;
let lastSnapshot = emptySnapshot();
let quotaHistoryCache = { identity: '', fetchedAt: 0, history: [] };
let webSessionCache = { identity: '', cookie: '', expiresAt: 0 };
const historyRequests = new Map();
const quotaRequests = new Map();
let historyRetry = { identity: '', at: 0 };
const iconCache = new Map();
const iconRequests = new Map();
const iconUpdates = new Set();
let pendingDashboardCommand = 'overview';

function emptySnapshot() {
  return { cards: [], history: [], fetchedAt: 0, error: '', connected: false, connectionVersion };
}

function connectionIdentity(url, key) {
  return `${normalizeBase(url)}\n${crypto.createHash('sha256').update(key).digest('hex')}`;
}

function storedConnectionIdentity() {
  const raw = readStoredConfig();
  const key = readWebKey(raw);
  try { return key ? connectionIdentity(raw.url, key) : ''; } catch { return ''; }
}

function readStoredConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeStoredConfig(next) {
  const file = CONFIG_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch { /* rename already removed the temporary file */ }
  }
}

function readWebKey(raw = readStoredConfig()) {
  const encrypted = raw.encryptedWebKey || raw.encryptedApiKey;
  if (!encrypted) return '';
  try {
    if (!canProtectWebKey(safeStorage)) return '';
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  } catch {
    return '';
  }
}

async function openMagpieWeb() {
  const config = publicConfig();
  if (!config.hasKey || !lastSnapshot.connected || !!lastSnapshot.error || !lastSnapshot.fetchedAt
    || lastSnapshot.connectionVersion !== connectionVersion) {
    return { ok: false, error: '请先成功连接 Magpie Web，再打开网页。' };
  }
  try {
    const target = endpointUrl(normalizeBase(config.url), '/');
    target.username = '';
    target.password = '';
    // The browser has its own cookies. Use the saved Web login key here,
    // without exposing it in the renderer's link or the IPC response.
    target.searchParams.set('k', readWebKey());
    await shell.openExternal(target.href);
    return { ok: true };
  } catch {
    return { ok: false, error: '无法打开 Magpie 网页，请检查默认浏览器设置后重试。' };
  }
}

function publicConfig() {
  const raw = readStoredConfig();
  let pollSeconds = Number(raw.pollSeconds);
  if (!POLL_INTERVALS.includes(pollSeconds) || raw.pollSeconds === undefined) {
    const legacyMinutes = Number(raw.pollMinutes);
    // The old fastest setting (1 minute) follows Magpie's 5-second default.
    pollSeconds = raw.pollMinutes !== undefined && Number.isFinite(legacyMinutes) && legacyMinutes > 0
      ? (legacyMinutes === 1 ? 5 : POLL_INTERVALS.find((seconds) => seconds >= legacyMinutes * 60) || 1800)
      : 5;
  }
  return {
    connectionVersion,
    url: typeof raw.url === 'string' ? raw.url : '',
    pollSeconds,
    rotateSeconds: Number.isFinite(Number(raw.rotateSeconds)) ? Number(raw.rotateSeconds) : 5,
    pinned: raw.pinned !== false,
    launchAtStartup: !!raw.launchAtStartup,
    hasKey: !!(raw.encryptedWebKey || raw.encryptedApiKey) && !!readWebKey(raw),
    position: raw.position && Number.isFinite(raw.position.x) && Number.isFinite(raw.position.y)
      ? { x: raw.position.x, y: raw.position.y }
      : null,
  };
}

function saveConfig(patch = {}) {
  const raw = readStoredConfig();
  const next = { ...raw };

  if (typeof patch.url === 'string') next.url = patch.url.trim();
  if (patch.pollSeconds !== undefined) {
    const seconds = Number(patch.pollSeconds);
    if (!POLL_INTERVALS.includes(seconds)) throw new Error('请选择有效的额度刷新间隔。');
    next.pollSeconds = seconds;
    delete next.pollMinutes;
  }
  if (patch.rotateSeconds !== undefined) {
    next.rotateSeconds = Number(patch.rotateSeconds) === 0 ? 0 : Math.max(3, Math.min(60, Number(patch.rotateSeconds) || 5));
  }
  if (typeof patch.pinned === 'boolean') next.pinned = patch.pinned;
  if (typeof patch.launchAtStartup === 'boolean') next.launchAtStartup = patch.launchAtStartup;
  if (patch.position && Number.isFinite(patch.position.x) && Number.isFinite(patch.position.y)) {
    next.position = { x: Math.round(patch.position.x), y: Math.round(patch.position.y) };
  }
  if (typeof patch.key === 'string' && patch.key.trim()) {
    if (!canProtectWebKey(safeStorage)) {
      throw new Error(process.platform === 'linux'
        ? '请先启用系统密钥环（GNOME Keyring 或 KWallet），再保存 Web 密钥。'
        : '当前系统无法启用系统级加密，密钥没有保存。');
    }
    next.encryptedWebKey = safeStorage.encryptString(patch.key.trim()).toString('base64');
    delete next.encryptedApiKey;
  }
  if (patch.clearKey === true) {
    delete next.encryptedWebKey;
    delete next.encryptedApiKey;
  }

  const connectionChanged = (next.url || '') !== (raw.url || '')
    || (patch.clearKey === true && !!(raw.encryptedWebKey || raw.encryptedApiKey))
    || (typeof patch.key === 'string' && !!patch.key.trim() && patch.key.trim() !== readWebKey(raw));
  const nextPinned = next.pinned !== false;
  const nextStartup = !!next.launchAtStartup;
  const rollback = [];
  try {
    if (app.isReady() && nextStartup !== !!raw.launchAtStartup) {
      rollback.push(() => setAutoStart({ app, enabled: !!raw.launchAtStartup }));
      setAutoStart({ app, enabled: nextStartup });
    }
    if (app.isReady() && win && !win.isDestroyed() && nextPinned !== pinned) {
      const browser = win;
      const previousPinned = pinned;
      rollback.push(() => { if (!browser.isDestroyed()) browser.setAlwaysOnTop(previousPinned); });
      browser.setAlwaysOnTop(nextPinned);
    }
    writeStoredConfig(next);
  } catch (error) {
    for (const restore of rollback.reverse()) {
      try { restore(); } catch (restoreError) { logStartupError(restoreError); }
    }
    throw error;
  }
  pinned = nextPinned;
  launchAtStartup = nextStartup;
  if (connectionChanged) {
    connectionVersion++;
    lastSnapshot = emptySnapshot();
    const identity = storedConnectionIdentity();
    if (webSessionCache.identity !== identity) webSessionCache = { identity: '', cookie: '', expiresAt: 0 };
    if (quotaHistoryCache.identity !== identity) quotaHistoryCache = { identity: '', fetchedAt: 0, history: [] };
    historyRetry = { identity: '', at: 0 };
    iconCache.clear();
    broadcastConfig();
    pushSnapshot();
  }
  if (app.isReady()) updateTrayMenu();
  return publicConfig();
}

function updateLoginItem() {
  setAutoStart({ app, enabled: launchAtStartup });
}

function normalizeBase(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('请填写 Magpie Web 服务地址。');
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('服务地址格式不正确。'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('服务地址必须使用 HTTP 或 HTTPS。');
  return value.replace(/\/+$/, '');
}

function endpointUrl(base, pathname) {
  const target = new URL(base);
  const requested = new URL(pathname, 'http://magpie.local');
  const prefix = target.pathname.replace(/\/+$/, '');
  target.pathname = `${prefix}${requested.pathname}` || '/';
  target.search = requested.search;
  target.hash = '';
  return target;
}

function webRequest(target, headers = {}, timeoutMs = 30000, options = {}, depth = 0) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const chunks = [];
    let size = 0;
    const url = target instanceof URL ? target : new URL(target);
    const transport = url.protocol === 'https:' ? https : http;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let request;
    try {
      request = transport.request(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'QuotaNest/1.0',
          ...headers,
        },
      }, (res) => {
      // Keep the response that establishes the login session. API redirects
      // must also stay visible so an expired session can be authenticated again.
      const sessionRedirect = options.login && [302, 303].includes(res.statusCode) && res.headers['set-cookie'];
      if (options.followRedirects !== false && !sessionRedirect
        && [301, 302, 303, 307, 308].includes(res.statusCode || 0) && res.headers.location && depth < 5) {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, url); } catch { /* fall through as an error below */ }
        if (next && ['http:', 'https:'].includes(next.protocol)) {
          const nextHeaders = { ...headers };
          if (next.origin !== url.origin) {
            // Credentials are host-scoped; never forward them cross-host.
            delete nextHeaders.Authorization;
            delete nextHeaders.Cookie;
          }
          request.destroy();
          finish(webRequest(next, nextHeaders, timeoutMs, options, depth + 1));
          return;
        }
      }
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > (options.maxBytes || MAX_RESPONSE_BYTES)) {
          request.destroy();
          finish({ status: res.statusCode, body: '', error: '服务返回内容过大，已停止读取。' });
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => finish({
        status: res.statusCode,
        body: options.binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'),
        headers: res.headers,
        url: url.href,
      }));
      res.on('error', () => finish({ status: res.statusCode, body: '', error: '读取服务响应失败。' }));
      });
    } catch {
      finish({ status: 0, body: '', error: '服务地址无效。' });
      return;
    }

    timer = setTimeout(() => {
      request.destroy(new Error('timeout'));
      finish({ status: 0, body: '', error: '请求超时，请检查网络或服务地址。' });
    }, timeoutMs);

    request.on('error', (error) => {
      finish({ status: 0, body: '', error: error.message === 'timeout' ? '请求超时，请检查网络或服务地址。' : '无法连接到 Magpie Web，请检查网络或服务地址。' });
    });
    request.end();
  });
}

async function magpieIcon(base, cookie, identity, name) {
  const key = `${identity}\n${name}`;
  if (iconRequests.has(key)) return iconRequests.get(key);
  const request = loadMagpieIcon(base, cookie, identity, name);
  iconRequests.set(key, request);
  try { return await request; }
  finally { if (iconRequests.get(key) === request) iconRequests.delete(key); }
}

async function loadMagpieIcon(base, cookie, identity, name) {
  if (typeof name !== 'string' || !name || name === 'generic' || name.length > 160) return null;
  const custom = name.startsWith('file:');
  if (custom && !name.slice(5)) return null;
  if (!custom && !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return null;
  const key = `${identity}\n${name}`;
  const cached = iconCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.asset;

  const paths = custom
    ? [`/api/icons/${encodeURIComponent(name.slice(5))}`]
    : [`/icons/${name}.svg`, `/icons/${name}.png`];
  let asset = null;
  for (const pathname of paths) {
    const response = await webRequest(endpointUrl(base, pathname), {
      Cookie: cookie,
      Accept: 'image/svg+xml,image/png,image/jpeg,image/webp',
    }, 5000, { binary: true, maxBytes: MAX_ICON_BYTES });
    if (response.status !== 200 || !Buffer.isBuffer(response.body) || !response.body.length) continue;
    const mime = String(response.headers?.['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    if (!['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'].includes(mime)) continue;
    asset = {
      src: `data:${mime};base64,${response.body.toString('base64')}`,
      mode: mime === 'image/svg+xml' && !custom && !name.endsWith('-color') ? 'mask' : 'image',
    };
    break;
  }
  iconCache.set(key, { asset, expiresAt: Date.now() + (asset ? ICON_CACHE_MS : 60 * 1000) });
  if (iconCache.size > 200) iconCache.delete(iconCache.keys().next().value);
  return asset;
}

async function withMagpieIcons(cards, base, cookie, identity) {
  const names = [...new Set(cards.map((card) => card && card.icon).filter(Boolean))];
  const assets = new Map(await Promise.all(names.map(async (name) => [
    name, await magpieIcon(base, cookie, identity, name).catch(() => null),
  ])));
  return cards.map((card) => ({ ...card, iconAsset: assets.get(card?.icon) || null }));
}

function withCachedIcons(cards, identity, preserveExisting = false) {
  return cards.map((card) => ({
    ...card,
    iconAsset: iconCache.get(`${identity}\n${card?.icon}`)?.asset
      || (preserveExisting ? card?.iconAsset : null) || null,
  }));
}

function refreshQuotaIcons(cards, base, cookie, identity, version) {
  const update = withMagpieIcons(cards, base, cookie, identity).then(() => {
    if (version !== connectionVersion || storedConnectionIdentity() !== identity
      || !lastSnapshot.fetchedAt || lastSnapshot.connectionVersion !== version) return;
    // Enrich the latest quotas, never the older cards that started this download.
    const enriched = withCachedIcons(lastSnapshot.cards, identity, true);
    if (!enriched.some((card, index) => card.iconAsset?.src !== lastSnapshot.cards[index].iconAsset?.src
      || card.iconAsset?.mode !== lastSnapshot.cards[index].iconAsset?.mode)) return;
    lastSnapshot = { ...lastSnapshot, cards: enriched };
    pushSnapshot();
  }).catch(() => {}).finally(() => iconUpdates.delete(update));
  iconUpdates.add(update);
}

async function loginWeb(base, webKey) {
  const loginUrl = endpointUrl(base, '/');
  loginUrl.searchParams.set('k', webKey);
  const login = await webRequest(loginUrl, {}, 30000, { login: true });
  if (login.error) return { ok: false, error: login.error, phase: 'connect' };
  if (login.status === 401 || login.status === 403) {
    return { ok: false, error: 'Magpie Web 密钥被拒绝。请填写 Web 控制台登录链接中 ?k= 后的密钥；「设置 → 共享」里的网关密钥不能用于此处。', phase: 'auth' };
  }
  const setCookies = login.headers && login.headers['set-cookie'];
  const cookie = (Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [])
    .map((value) => String(value).split(';', 1)[0])
    .filter(Boolean)
    .join('; ');
  if (![200, 302, 303].includes(login.status) || !cookie) {
    return { ok: false, error: `Magpie Web 登录失败（HTTP ${login.status}）。请检查服务地址和 Web 密钥。`, phase: 'auth' };
  }
  const effectiveBase = new URL(login.url || loginUrl);
  effectiveBase.search = '';
  effectiveBase.hash = '';
  return { ok: true, cookie, base: effectiveBase.href.replace(/\/+$/, '') };
}

function refreshQuotaHistory(base, cookie, identity, version) {
  const requestKey = `${version}\n${identity}`;
  if (historyRequests.has(requestKey)) return historyRequests.get(requestKey);
  if (quotaHistoryCache.identity === identity && Date.now() - quotaHistoryCache.fetchedAt < HISTORY_CACHE_MS) return;
  if (historyRetry.identity === identity && historyRetry.at > Date.now()) return;
  const request = (async () => {
    try {
      const response = await webRequest(endpointUrl(base, '/api/usage/quotas/history?days=45'), { Cookie: cookie }, 10000, { followRedirects: false });
      if (version !== connectionVersion) return;
      if (response.status !== 200 || response.error) throw new Error('History unavailable');
      const history = JSON.parse(response.body);
      if (!Array.isArray(history)) throw new Error('Invalid history');
      quotaHistoryCache = { identity, fetchedAt: Date.now(), history };
      if (storedConnectionIdentity() === identity && lastSnapshot.fetchedAt && lastSnapshot.connectionVersion === version) {
        lastSnapshot = { ...lastSnapshot, history };
        pushSnapshot();
      }
    } catch {
      if (version === connectionVersion) historyRetry = { identity, at: Date.now() + 30000 };
    } finally {
      historyRequests.delete(requestKey);
    }
  })();
  historyRequests.set(requestKey, request);
  return request;
}

async function fetchData(args = {}) {
  const version = connectionVersion;
  let url;
  try { url = normalizeBase(args.url === undefined ? publicConfig().url : args.url); }
  catch (error) { return { ok: false, error: error.message, phase: 'connect', connectionVersion: version }; }
  const key = String(args.key || readWebKey()).trim();
  const requestKey = `${version}\n${connectionIdentity(url, key)}`;
  if (quotaRequests.has(requestKey)) return quotaRequests.get(requestKey);
  const request = fetchQuotaData({ url, key }, version).then((result) => ({
    ...result, connectionVersion: version, obsolete: version !== connectionVersion,
  }));
  quotaRequests.set(requestKey, request);
  try { return await request; }
  finally { if (quotaRequests.get(requestKey) === request) quotaRequests.delete(requestKey); }
}

async function fetchQuotaData({ url, key } = {}, version) {
  let base;
  try { base = normalizeBase(url === undefined ? publicConfig().url : url); }
  catch (error) { return { ok: false, error: error.message, phase: 'connect' }; }

  const webKey = String(key || readWebKey()).trim();
  if (!webKey) return { ok: false, error: '请在设置中填写 Magpie Web 密钥。', phase: 'auth' };
  const identity = connectionIdentity(base, webKey);
  const cached = webSessionCache.identity === identity && webSessionCache.expiresAt > Date.now();
  let session = cached ? { ok: true, cookie: webSessionCache.cookie, base: webSessionCache.base } : await loginWeb(base, webKey);
  if (!session.ok) return session;
  if (version !== connectionVersion) return { ok: false, obsolete: true };
  if (!cached) webSessionCache = { identity, cookie: session.cookie, base: session.base, expiresAt: Date.now() + 5 * 60 * 1000 };

  let requestBase = session.base || base;
  let response = await webRequest(endpointUrl(requestBase, '/api/usage/quotas?asked=1'), { Cookie: session.cookie }, 60000, { followRedirects: false });
  if (version !== connectionVersion) return { ok: false, obsolete: true };
  if (cached && [301, 302, 303, 307, 308, 401, 403].includes(response.status)) {
    webSessionCache = { identity: '', cookie: '', expiresAt: 0 };
    session = await loginWeb(base, webKey);
    if (!session.ok) return session;
    if (version !== connectionVersion) return { ok: false, obsolete: true };
    webSessionCache = { identity, cookie: session.cookie, base: session.base, expiresAt: Date.now() + 5 * 60 * 1000 };
    requestBase = session.base || base;
    response = await webRequest(endpointUrl(requestBase, '/api/usage/quotas?asked=1'), { Cookie: session.cookie }, 60000, { followRedirects: false });
  }
  if (version !== connectionVersion) return { ok: false, obsolete: true };
  if (response.error) return { ok: false, error: response.error, phase: 'cards' };
  if ([301, 302, 303, 307, 308, 401, 403].includes(response.status)) {
    webSessionCache = { identity: '', cookie: '', expiresAt: 0 };
    return { ok: false, error: 'Web 登录成功，但额度接口拒绝了当前会话。请确认服务地址指向 Magpie Web 控制台。', phase: 'auth' };
  }
  if (response.status !== 200) {
    return { ok: false, error: `读取额度失败（HTTP ${response.status}）。`, phase: 'cards' };
  }

  let cards;
  try { cards = JSON.parse(response.body); }
  catch { return { ok: false, error: '额度响应不是有效的 JSON。', phase: 'cards' }; }
  if (!Array.isArray(cards)) return { ok: false, error: '额度接口返回了未知的数据格式。', phase: 'cards' };

  // Optional history and icons are published separately and never block quotas.
  refreshQuotaHistory(requestBase, session.cookie, identity, version);
  refreshQuotaIcons(cards, requestBase, session.cookie, identity, version);
  const cardsWithIcons = withCachedIcons(cards, identity);
  const history = quotaHistoryCache.identity === identity ? quotaHistoryCache.history : [];
  return { ok: true, name: 'QuotaNest', cards: cardsWithIcons, history, fetchedAt: Date.now() };
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.setAlwaysOnTop(pinned);
  win.moveTop();
  win.focus();
  pushUiState();
  console.info(`[QuotaNest] 显示小窗：visible=${win.isVisible()} bounds=${JSON.stringify(win.getBounds())}`);
}

function hideWindow() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  pushUiState();
  console.info(`[QuotaNest] 隐藏小窗：visible=${win.isVisible()}`);
}

function showDashboard(command = 'overview') {
  hideTrayMenu();
  pendingDashboardCommand = command;
  if (!dashboardWin || dashboardWin.isDestroyed()) {
    createDashboardWindow();
    return;
  }
  if (dashboardWin.isMinimized()) dashboardWin.restore();
  if (!dashboardWin.webContents.isLoadingMainFrame()) {
    dashboardWin.webContents.send('dashboard-command', command);
  }
  if (!dashboardWin.isVisible()) dashboardWin.show();
  dashboardWin.focus();
}

function toggleWindow() {
  hideTrayMenu();
  if (win && !win.isDestroyed() && win.isVisible()) hideWindow();
  else showWindow();
}

function sendRendererCommand(command) {
  if (!win || win.isDestroyed()) return;
  if (win.webContents.isLoadingMainFrame()) pendingCommand = command;
  else win.webContents.send('app-command', command);
}

function sendCommand(command) {
  if (command === 'overview' || command === 'settings') {
    showDashboard(command);
    return;
  }
  if (command === 'refresh') sendRendererCommand(command);
}

function setPinned(value) {
  saveConfig({ pinned: !!value });
  broadcastConfig();
  pushUiState();
}

function updateTrayMenu() {
  pushUiState();
}

function uiState() {
  return { widgetVisible: !!win && !win.isDestroyed() && win.isVisible(), pinned, launchAtStartup };
}

function pushUiState() {
  const state = uiState();
  for (const browser of [dashboardWin, trayMenuWin]) {
    if (browser && !browser.isDestroyed() && !browser.webContents.isLoadingMainFrame()) {
      browser.webContents.send('ui-state-updated', state);
    }
  }
}

function broadcastConfig() {
  const config = publicConfig();
  for (const browser of [win, dashboardWin]) {
    if (browser && !browser.isDestroyed() && !browser.webContents.isLoadingMainFrame()) {
      browser.webContents.send('config-updated', config);
    }
  }
}

function trayMenuBounds(iconBounds) {
  const bounds = iconBounds && iconBounds.width > 0 ? iconBounds : tray && tray.getBounds();
  const point = bounds && bounds.width > 0
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
    : screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const width = 184;
  const height = 130;
  const wantedX = bounds && bounds.width > 0 ? bounds.x + bounds.width - width : point.x - width / 2;
  const wantedY = bounds && bounds.width > 0 ? bounds.y - height - 8 : point.y - height - 8;
  return {
    x: Math.round(Math.max(area.x + 6, Math.min(wantedX, area.x + area.width - width - 6))),
    y: Math.round(Math.max(area.y + 6, Math.min(wantedY, area.y + area.height - height - 6))),
    width,
    height,
  };
}

function createTrayMenuWindow() {
  if (trayMenuWin && !trayMenuWin.isDestroyed()) return trayMenuWin;
  trayMenuWin = new BrowserWindow({
    ...trayMenuBounds(),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    roundedCorners: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  trayMenuWin.loadFile(path.join(__dirname, 'tray-menu.html'));
  trayMenuWin.webContents.on('did-finish-load', pushUiState);
  trayMenuWin.on('blur', () => setTimeout(() => {
    if (trayMenuWin && !trayMenuWin.isDestroyed() && !quitting) trayMenuWin.hide();
  }, 120));
  trayMenuWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      trayMenuWin.hide();
    }
  });
  return trayMenuWin;
}

function toggleTrayMenu(iconBounds) {
  const popup = createTrayMenuWindow();
  if (popup.isVisible()) {
    popup.hide();
    return;
  }
  popup.setBounds(trayMenuBounds(iconBounds));
  popup.show();
  popup.focus();
  pushUiState();
}

function pushSnapshot(exceptSender = null) {
  for (const browser of [win, dashboardWin]) {
    if (browser && !browser.isDestroyed() && browser.webContents !== exceptSender && !browser.webContents.isLoadingMainFrame()) {
      browser.webContents.send('snapshot-updated', lastSnapshot);
    }
  }
}

function hideTrayMenu() {
  if (trayMenuWin && !trayMenuWin.isDestroyed()) trayMenuWin.hide();
}

function createTray() {
  let icon = nativeImage.createFromPath(path.join(__dirname, 'magpie.png'));
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  if (icon.isEmpty()) throw new Error('托盘图标文件无法读取。');
  icon = icon.resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(icon);
  tray.setToolTip('QuotaNest · 供应商额度');
  disposeTrayActions = bindTrayActions(tray, {
    toggleWidget: toggleWindow,
    showOverview: () => showDashboard('overview'),
    showMenu: toggleTrayMenu,
    hideMenu: hideTrayMenu,
  });
  updateTrayMenu();
  setTimeout(() => {
    if (!tray || tray.isDestroyed()) return;
    const bounds = tray.getBounds();
    if (bounds.width > 0 && bounds.height > 0) {
      console.info(`[QuotaNest] 托盘图标已注册，位置：${JSON.stringify(bounds)}`);
    } else {
      console.error('[QuotaNest] 未检测到托盘图标，请检查当前桌面的托盘支持及启动日志。');
    }
  }, 1500);
}

function clampWindowBounds(x, y, width, height) {
  const workArea = screen.getDisplayNearestPoint({ x, y }).workArea;
  return {
    x: Math.max(workArea.x, Math.min(Math.round(x), workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(Math.round(y), workArea.y + workArea.height - height)),
    width,
    height,
  };
}

function resizeWindow(size = {}) {
  if (!win || win.isDestroyed()) return;
  const current = win.getBounds();
  const width = WIDGET_WIDTH;
  const display = screen.getDisplayMatching(current).workArea;
  const height = Math.min(Math.max(WIDGET_MIN_HEIGHT, Math.ceil(Number(size.height) || WIDGET_MIN_HEIGHT)), 420, display.height - 16);
  if (current.width === width && current.height === height) return;
  const right = current.x + current.width;
  const bottom = current.y + current.height;
  const x = Math.max(display.x, Math.min(right - width, display.x + display.width - width));
  const y = Math.max(display.y, Math.min(bottom - height, display.y + display.height - height));
  win.setBounds({ x, y, width, height }, true);
}

function savePositionSoon() {
  if (!win || win.isDestroyed()) return;
  clearTimeout(positionSaveTimer);
  positionSaveTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const { x, y } = win.getBounds();
    try { saveConfig({ position: { x, y } }); } catch { /* position is optional */ }
  }, 350);
}

function createWindow() {
  const cfg = publicConfig();
  const display = screen.getPrimaryDisplay().workArea;
  const width = WIDGET_WIDTH;
  const height = WIDGET_MIN_HEIGHT;
  const position = cfg.position || {
    x: display.x + display.width - width - 18,
    y: display.y + display.height - height - 18,
  };
  const bounds = clampWindowBounds(position.x, position.y, width, height);

  win = new BrowserWindow({
    ...bounds,
    icon: path.join(__dirname, 'magpie.png'),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: pinned,
    backgroundColor: '#00000000',
    roundedCorners: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => win && !win.isDestroyed() && win.show());
  win.webContents.on('did-finish-load', () => {
    if (pendingCommand) {
      const command = pendingCommand;
      pendingCommand = null;
      win.webContents.send('app-command', command);
    }
  });
  win.on('move', savePositionSoon);
  win.on('show', pushUiState);
  win.on('hide', pushUiState);
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      hideWindow();
    }
  });
}

function createDashboardWindow() {
  if (dashboardWin && !dashboardWin.isDestroyed()) return dashboardWin;
  const area = screen.getPrimaryDisplay().workArea;
  const width = 980;
  const height = 680;
  dashboardWin = new BrowserWindow({
    x: area.x + Math.max(0, Math.round((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.round((area.height - height) / 2)),
    width,
    height,
    minWidth: 980,
    minHeight: 680,
    icon: path.join(__dirname, 'magpie.png'),
    show: false,
    frame: false,
    resizable: true,
    maximizable: true,
    minimizable: true,
    skipTaskbar: false,
    backgroundColor: '#f4f7fc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  dashboardWin.loadFile(path.join(__dirname, 'dashboard.html'));
  dashboardWin.once('ready-to-show', () => {
    if (!dashboardWin || dashboardWin.isDestroyed()) return;
    dashboardWin.show();
    dashboardWin.focus();
  });
  dashboardWin.webContents.on('did-finish-load', () => {
    if (dashboardWin && !dashboardWin.isDestroyed()) {
      dashboardWin.webContents.send('dashboard-command', pendingDashboardCommand);
      dashboardWin.webContents.send('snapshot-updated', lastSnapshot);
      dashboardWin.webContents.send('dashboard-window-state', { maximized: dashboardWin.isMaximized() });
    }
  });
  dashboardWin.on('maximize', () => dashboardWin && !dashboardWin.isDestroyed() && dashboardWin.webContents.send('dashboard-window-state', { maximized: true }));
  dashboardWin.on('unmaximize', () => dashboardWin && !dashboardWin.isDestroyed() && dashboardWin.webContents.send('dashboard-window-state', { maximized: false }));
  dashboardWin.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      dashboardWin.hide();
    }
  });
  return dashboardWin;
}

function logStartupError(error) {
  try {
    const directory = app.getPath('userData');
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(path.join(directory, 'startup-error.log'), `${new Date().toISOString()} ${error && error.stack || error}\n`);
  } catch { /* startup logging must not prevent the tray or either window */ }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showDashboard(publicConfig().hasKey ? 'overview' : 'settings'));
  app.whenReady().then(() => {
    const cfg = publicConfig();
    pinned = cfg.pinned !== false;
    launchAtStartup = !!cfg.launchAtStartup;
    pendingDashboardCommand = cfg.hasKey ? 'overview' : 'settings';
    try { updateLoginItem(); } catch (error) { logStartupError(error); }
    try { createTray(); } catch (error) { logStartupError(error); }
    try { createWindow(); } catch (error) { logStartupError(error); }
    try { createDashboardWindow(); } catch (error) { logStartupError(error); }
    app.on('activate', () => showDashboard('overview'));
  }).catch(logStartupError);
}

app.on('before-quit', () => {
  quitting = true;
  disposeTrayActions?.();
  disposeTrayActions = null;
});
app.on('window-all-closed', () => {});

ipcMain.handle('load-config', () => publicConfig());
ipcMain.handle('save-config', (_event, patch) => {
  try {
    const config = saveConfig(patch || {});
    broadcastConfig();
    return { ok: true, config };
  }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('test-connection', (_event, args) => fetchData(args || {}));
ipcMain.handle('fetch-data', () => fetchData());
ipcMain.handle('open-magpie-web', () => openMagpieWeb());
ipcMain.handle('resize-window', (_event, size) => { resizeWindow(size); return true; });
ipcMain.handle('set-pinned', (_event, value) => { setPinned(value); return pinned; });
ipcMain.handle('dashboard-window-action', (event, action) => {
  if (!dashboardWin || dashboardWin.isDestroyed() || event.sender !== dashboardWin.webContents) return false;
  if (action === 'minimize') dashboardWin.minimize();
  else if (action === 'maximize') {
    if (dashboardWin.isMaximized()) dashboardWin.unmaximize();
    else dashboardWin.maximize();
  } else if (action === 'close') dashboardWin.close();
  else return false;
  return true;
});
ipcMain.handle('get-snapshot', () => lastSnapshot);
ipcMain.handle('get-ui-state', () => uiState());
ipcMain.on('publish-snapshot', (event, snapshot) => {
  if (!snapshot || !Array.isArray(snapshot.cards)) return;
  if (snapshot.connectionVersion !== connectionVersion) return;
  if (!publicConfig().hasKey && (snapshot.cards.length || snapshot.connected)) return;
  if (Number(snapshot.fetchedAt) < lastSnapshot.fetchedAt) return;
  const identity = storedConnectionIdentity();
  lastSnapshot = {
    connectionVersion,
    cards: withCachedIcons(snapshot.cards, identity, true),
    history: quotaHistoryCache.identity === identity ? quotaHistoryCache.history
      : Array.isArray(snapshot.history) ? snapshot.history : lastSnapshot.history,
    fetchedAt: Number(snapshot.fetchedAt) || 0,
    error: String(snapshot.error || ''),
    connected: !!snapshot.connected,
  };
  pushSnapshot();
});
ipcMain.on('ui-command', (_event, command) => {
  if (command === 'overview' || command === 'settings' || command === 'refresh') sendCommand(command);
  else if (command === 'toggle-widget') toggleWindow();
  else if (command === 'hide-widget') hideWindow();
});
ipcMain.on('tray-menu-command', (event, command) => {
  if (!trayMenuWin || trayMenuWin.isDestroyed() || event.sender !== trayMenuWin.webContents) return;
  trayMenuWin.hide();
  if (command === 'toggle-widget') toggleWindow();
  else if (command === 'settings') showDashboard('settings');
  else if (command === 'quit') { quitting = true; app.quit(); }
});
ipcMain.on('open-dashboard', (_event, command) => showDashboard(command === 'settings' ? 'settings' : 'overview'));
ipcMain.on('open-widget', showWindow);
ipcMain.on('config-updated', broadcastConfig);
