'use strict';

const P = MagpieParser;
const I = MagpieIcons;
const U = MagpieUi;
const $app = document.getElementById('app');
const $view = document.getElementById('view');

let cfg = { url: '', pollSeconds: 5, rotateSeconds: 5, pinned: true, launchAtStartup: false, hasKey: false, connectionVersion: 0 };
let cards = [];
let quotaHistory = [];
let currentIndex = 0;
const selectedWindowByCard = new Map();
let activeMode = 'widget';
let pollTimer = null;
let refreshFlight = null;
let manualRefreshing = false;
let refreshRequest = 0;
let rotateTimer = null;
let rotationIntervalMs = 0;
let rotationPaused = false;
let rotationPending = null;
let rotationSaveFlight = null;
let rotationSaveError = '';
let rotationRetrySeconds = null;
let lastFetchedAt = 0;
let lastError = '';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function setStatus(kind, label) {
  $app.dataset.connection = kind || '';
  $app.setAttribute('aria-label', label);
}

function publishSnapshot() {
  window.magpie.publishSnapshot({
    connectionVersion: cfg.connectionVersion,
    cards,
    history: quotaHistory,
    fetchedAt: lastFetchedAt,
    error: lastError,
    connected: !!cfg.hasKey && !!lastFetchedAt && !lastError,
  });
}

function fmtNumber(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(value));
}

function fmtReset(at) {
  if (!at) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const remaining = at - Date.now();
  if (remaining <= 0) return '已重置';
  if (remaining < 60 * 60 * 1000) return `${Math.max(1, Math.ceil(remaining / 60000))} 分钟后重置`;
  if (remaining < 24 * 60 * 60 * 1000) return `${Math.ceil(remaining / 3600000)} 小时后重置`;
  const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  return `重置 ${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

function fmtUpdated(at) {
  if (!at) return '等待更新';
  const date = new Date(at);
  return `更新于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)}`;
}

function updateResetLabels() {
  for (const node of $view.querySelectorAll('[data-reset-relative]')) {
    const text = fmtReset(Number(node.dataset.resetRelative));
    if (node.textContent !== text) node.textContent = text;
  }
}

function selectedWindow(card) {
  return card.windows.find((window) => window.label === selectedWindowByCard.get(card.id)) || P.defaultWindow(card);
}

function compactQuota(window) {
  if (!window) return '额度读取中';
  if (window.used !== null && window.limit !== null) return `${fmtNumber(window.used)} / ${fmtNumber(window.limit)}`;
  if (window.pct !== null) return `${window.pct.toFixed(1)}% 已用`;
  return window.display || '额度详情';
}

function levelClass(pct) {
  if (pct >= 85) return 'crit';
  if (pct >= 60) return 'warn';
  return '';
}

function quotaValue(window) {
  if (window.used !== null && window.limit !== null) return `已用 ${fmtNumber(window.used)} / ${fmtNumber(window.limit)}`;
  if (window.remaining !== null) return `剩余 ${fmtNumber(window.remaining)}`;
  return window.pct !== null ? `${window.pct.toFixed(1)}% 已用` : '额度详情';
}

function quotaRow(window, compact = false) {
  const pct = window.pct;
  const level = pct === null ? '' : levelClass(pct);
  const reset = fmtReset(window.resetAt);
  return `<div class="quota-row ${compact ? 'compact' : ''}">
    <div class="quota-top">
      <span class="quota-label" title="${esc(window.label)}">${esc(P.periodName(window.label))}</span>
      ${pct !== null ? `<span class="quota-pct ${level}">${pct.toFixed(1)}%</span>` : ''}
    </div>
    ${pct !== null ? `<div class="bar"><div class="bar-fill ${level}" style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>` : ''}
    <div class="quota-meta">
      <span class="quota-value">${esc(quotaValue(window))}</span>
      ${reset ? `<span class="quota-reset">${esc(reset)}</span>` : ''}
    </div>
  </div>`;
}

function syncWindowSize() {
  const content = $view.firstElementChild;
  if (!content) return;
  const padding = getComputedStyle($view);
  const height = Math.ceil(content.getBoundingClientRect().height
    + parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom));
  window.magpie.resizeWindow({ height }).catch(() => {});
}

function stopRotation() {
  clearTimeout(rotateTimer);
  rotateTimer = null;
  rotationIntervalMs = 0;
}

function scheduleRotation() {
  if (activeMode !== 'widget' || rotationPaused || cards.length < 2
    || rotationSeconds() === 0 || document.activeElement?.closest('#widget-period-select, #widget-rotation-select')) {
    stopRotation();
    return;
  }
  const interval = Math.max(3, rotationSeconds()) * 1000;
  if (rotateTimer && rotationIntervalMs === interval) return;
  stopRotation();
  rotationIntervalMs = interval;
  rotateTimer = setTimeout(() => {
    rotateTimer = null;
    rotationIntervalMs = 0;
    moveTo(currentIndex + 1);
  }, interval);
}

function rotationSeconds() {
  const value = rotationPending === null ? Number(cfg.rotateSeconds) : rotationPending;
  return Number.isFinite(value) && (value === 0 || value >= 3 && value <= 60) ? value : 5;
}

function rotationControl() {
  const seconds = rotationSeconds();
  const values = [...new Set([0, 3, 5, 8, 10, 15, 30, seconds])].sort((a, b) => a - b);
  return `<label class="widget-rotation" title="自动切换供应商；关闭后仍可手动翻页，不影响额度刷新"><span>轮播</span><select id="widget-rotation-select" aria-label="供应商轮播间隔" aria-busy="${rotationPending !== null}"><optgroup label="供应商轮播">${values.map(value => `<option value="${value}" ${value === seconds ? 'selected' : ''}>${value === 0 ? '关闭' : `${value} 秒`}</option>`).join('')}</optgroup></select>${I.icon('chevronDown')}</label>`;
}

function updateRotationControl() {
  const select = $view.querySelector('#widget-rotation-select');
  if (select) {
    select.value = String(rotationSeconds());
    select.setAttribute('aria-busy', String(rotationPending !== null));
  }
}

function saveRotation(seconds) {
  rotationPending = Number(seconds);
  rotationSaveError = '';
  rotationRetrySeconds = null;
  updateRotationControl();
  scheduleRotation();
  if (!rotationSaveFlight) {
    rotationSaveFlight = persistRotation().finally(() => {
      rotationSaveFlight = null;
      if (rotationPending !== null) saveRotation(rotationPending);
    });
  }
  return rotationSaveFlight;
}

async function persistRotation() {
  while (rotationPending !== null) {
    const seconds = rotationPending;
    try {
      const saved = await window.magpie.saveConfig({ rotateSeconds: seconds });
      if (!saved.ok) throw new Error(saved.error || '请重试。');
      applyConfig(saved.config);
      if (rotationPending === seconds) rotationPending = null;
    } catch (error) {
      if (rotationPending === seconds) {
        rotationPending = null;
        rotationRetrySeconds = seconds;
        rotationSaveError = error.message || '请重试。';
      }
    }
    renderWidget();
    updateRotationControl();
  }
}

function moveTo(index) {
  if (!cards.length) return;
  stopRotation();
  currentIndex = (index + cards.length) % cards.length;
  renderWidget();
}

function replaceCards(nextCards) {
  const currentId = cards[currentIndex] && cards[currentIndex].id;
  cards = nextCards;
  const matchingIndex = cards.findIndex((card) => card.id === currentId);
  currentIndex = matchingIndex >= 0 ? matchingIndex : Math.min(currentIndex, Math.max(0, cards.length - 1));
}

function cardActions() {
  return `<div class="card-actions">
    <button id="btn-refresh" class="icon-btn refresh-btn ${manualRefreshing ? 'is-loading' : ''}" type="button" title="${!cfg.hasKey ? '连接后可刷新额度' : manualRefreshing ? '正在刷新额度' : '刷新额度'}" aria-label="${manualRefreshing ? '正在刷新额度' : '刷新额度'}" aria-busy="${manualRefreshing}" ${manualRefreshing || !cfg.hasKey ? 'disabled' : ''}>${I.icon('refresh')}</button>
    <button id="btn-pin" class="icon-btn pin-btn ${cfg.pinned ? 'on' : ''}" type="button" title="${cfg.pinned ? '取消置顶' : '置顶到桌面'}" aria-label="${cfg.pinned ? '取消小窗置顶' : '将小窗置顶'}" aria-pressed="${!!cfg.pinned}">${I.icon(cfg.pinned ? 'pin' : 'pinOff')}</button>
    <button id="btn-hide" class="icon-btn hide-btn" type="button" title="隐藏到托盘" aria-label="隐藏到托盘">${I.icon('close')}</button>
  </div>`;
}

function bindCardActions() {
  $view.querySelector('#btn-refresh').onclick = () => refresh({ manual: true });
  const pin = $view.querySelector('#btn-pin');
  pin.onclick = async () => {
    pin.disabled = true;
    try {
      cfg.pinned = await window.magpie.setPinned(!cfg.pinned);
      updatePinButton();
    } catch {
      pin.title = '置顶设置失败，请重试';
    } finally {
      pin.disabled = false;
    }
  };
  $view.querySelector('#btn-hide').onclick = () => window.magpie.sendCommand('hide-widget');
}

function renderWidget() {
  activeMode = 'widget';
  $app.dataset.mode = activeMode;
  $view.dataset.mode = activeMode;
  if (!cards.length) {
    let message;
    if (lastError) {
      message = `<div><strong>暂时没有额度数据</strong><p>${esc(lastError)}</p><button class="text-btn" id="empty-settings" type="button">检查连接设置</button></div>`;
    } else if (!cfg.hasKey || lastFetchedAt) {
      message = `<div><strong>${cfg.hasKey ? '暂无供应商额度' : '先连接 Magpie Web'}</strong><p>${cfg.hasKey ? '连接成功，当前没有可显示的额度账户。' : '在设置中填写 Web 控制台地址和密钥。'}</p><button class="text-btn" id="empty-settings" type="button">打开连接设置</button></div>`;
    } else {
      message = `<div><div class="spinner"></div><strong>正在读取额度</strong><p>首次连接后，供应商额度会在这里轮播。</p></div>`;
    }
    U.patchContent($view, `<section class="widget-card empty-card" data-ui-key="empty"><div class="supplier-head"><span class="empty-brand">QuotaNest</span>${cardActions()}</div><div class="empty-state">${message}</div></section>`);
    const settings = $view.querySelector('#empty-settings');
    if (settings) settings.onclick = openSettings;
    bindCardActions();
    syncWindowSize();
    scheduleRotation();
    return;
  }

  currentIndex = Math.max(0, Math.min(currentIndex, cards.length - 1));
  const card = cards[currentIndex];
  const featured = selectedWindow(card);
  const periodControl = card.windows.length > 1
    ? `<label class="widget-period"><span class="sr-only">${esc(card.name)}的额度周期</span><select id="widget-period-select" aria-label="${esc(card.name)}的额度周期">${card.windows.map((window) => `<option value="${esc(window.label)}" ${window === featured ? 'selected' : ''}>${esc(P.periodName(window.label))}</option>`).join('')}</select>${I.icon('chevronDown')}</label>`
    : '';
  const dotStart = Math.max(0, Math.min(currentIndex - 3, cards.length - 7));
  const dots = cards.slice(dotStart, dotStart + 7).map((item, offset) => {
    const index = dotStart + offset;
    return `<button type="button" class="page-dot ${index === currentIndex ? 'active' : ''}" data-ui-key="dot-${esc(item.id)}" data-index="${index}" title="${esc(item.name + (item.user ? ` · ${item.user}` : ''))}" aria-label="第 ${index + 1} 个供应商" aria-current="${index === currentIndex}"></button>`;
  }).join('');
  const remaining = featured && featured.remaining !== null ? fmtNumber(featured.remaining) : '';
  const featuredPct = featured && featured.pct !== null ? featured.pct : null;
  const remainingText = remaining ? `${remaining}${featured.unit ? ` ${esc(featured.unit)}` : ''}` : (featuredPct === null ? '—' : `${(100 - featuredPct).toFixed(1)}%`);

  U.patchContent($view, `<section class="widget-card" data-ui-key="card-${esc(card.id)}">
    <div class="supplier-head">
      ${I.supplier(card, currentIndex)}
      <span class="supplier-identity"><span class="supplier-name" title="${esc(card.name)}">${esc(card.name)}</span>${card.user ? `<span class="supplier-account" title="${esc(card.user)}">${esc(card.user)}</span>` : ''}</span>
      ${cardActions()}
    </div>
    ${card.error ? `<div class="card-error" data-ui-key="card-error" title="${esc(card.error)}">${esc(card.error)}</div>` : ''}
    ${card.balance !== null ? `<div class="widget-hero"><span>账户余额</span><strong>${esc(card.balance)}</strong><em>${featuredPct === null ? '' : `${(100 - featuredPct).toFixed(1)}% 可用`}</em></div>` : `<div class="widget-hero">
      <div class="hero-remaining"><span>剩余</span><strong>${remainingText}</strong></div>
      <strong class="hero-used ${featuredPct === null ? '' : levelClass(featuredPct)}">${featuredPct === null ? '额度状态' : `${featuredPct.toFixed(1)}% 已用`}</strong>
    </div>`}
    ${featuredPct !== null ? `<div class="hero-bar"><div class="bar-fill ${levelClass(featuredPct)}" style="width:${Math.max(0, Math.min(100, featuredPct))}%"></div></div>` : ''}
    <div class="widget-primary-meta"><span class="quota-summary">${periodControl}<span class="quota-summary-text">${esc(featured ? `${periodControl ? '' : `${P.periodName(featured.label)} · `}${compactQuota(featured)}` : '暂无额度明细')}</span></span><span class="quota-reset" data-reset-relative="${featured?.resetAt || ''}">${esc(fmtReset(featured && featured.resetAt))}</span></div>
    <div class="widget-footer">
      <button id="prev-card" class="step-btn" type="button" aria-label="上一个供应商">${I.icon('chevronLeft')}</button>
      <div class="page-dots">${dots}</div>
      <span class="page-count">${currentIndex + 1} / ${cards.length}</span>
      <span class="updated">${esc(fmtUpdated(lastFetchedAt))}</span>
      ${rotationControl()}
      <button id="next-card" class="step-btn" type="button" aria-label="下一个供应商">${I.icon('chevronRight')}</button>
    </div>
    ${rotationSaveError ? `<p class="rotation-save-error" role="alert">轮播设置未保存：${esc(rotationSaveError)}<button id="retry-rotation" type="button">重试</button></p>` : ''}
    ${lastError ? `<p class="sync-warning" data-ui-key="sync-warning" title="${esc(lastError)}">刷新失败，当前显示上次成功读取的额度：${esc(lastError)}</p>` : ''}
    <button id="open-overview" class="widget-all" type="button"><span>打开额度总览</span><span aria-hidden="true">›</span></button>
  </section>`);

  bindCardActions();
  $view.querySelector('#prev-card').onclick = () => moveTo(currentIndex - 1);
  $view.querySelector('#next-card').onclick = () => moveTo(currentIndex + 1);
  $view.querySelectorAll('.page-dot').forEach((dot) => { dot.onclick = () => moveTo(Number(dot.dataset.index)); });
  const periodSelect = $view.querySelector('#widget-period-select');
  if (periodSelect) periodSelect.onchange = () => {
    selectedWindowByCard.set(card.id, periodSelect.value);
    renderWidget();
  };
  const rotationSelect = $view.querySelector('#widget-rotation-select');
  let pointerSelection = false;
  rotationSelect.onpointerdown = () => { pointerSelection = true; };
  rotationSelect.onkeydown = () => { pointerSelection = false; };
  rotationSelect.onchange = () => {
    const seconds = Number(rotationSelect.value);
    if (pointerSelection) { pointerSelection = false; rotationSelect.blur(); }
    saveRotation(seconds);
  };
  const retryRotation = $view.querySelector('#retry-rotation');
  if (retryRotation) retryRotation.onclick = () => saveRotation(rotationRetrySeconds);
  const overviewButton = $view.querySelector('#open-overview');
  if (overviewButton) overviewButton.onclick = () => window.magpie.openDashboard('overview');
  syncWindowSize();
  scheduleRotation();
}

function schedulePoll() {
  clearInterval(pollTimer);
  pollTimer = null;
  if (!cfg.hasKey || Number(cfg.pollSeconds) === 0) return;
  pollTimer = setInterval(refresh, Math.max(5, Number(cfg.pollSeconds) || 5) * 1000);
}

function refresh({ manual = false } = {}) {
  if (!cfg.hasKey) {
    openSettings();
    return Promise.resolve();
  }
  if (manual) {
    manualRefreshing = true;
    updateRefreshButton();
  }
  // A manual click can join a background read without starting another one.
  if (refreshFlight) return refreshFlight;
  const request = ++refreshRequest;
  const version = cfg.connectionVersion;
  setStatus('busy', '正在刷新');
  const flight = fetchAndRender(request, version).finally(() => {
    if (request === refreshRequest) {
      refreshFlight = null;
      manualRefreshing = false;
      updateRefreshButton();
    }
  });
  refreshFlight = flight;
  return flight;
}

async function fetchAndRender(request, version) {
  const fetchedBeforeRequest = lastFetchedAt;
  let result;
  try { result = await window.magpie.fetchData(); }
  catch (error) { result = { ok: false, error: error.message || '额度刷新失败。' }; }
  if (request !== refreshRequest || version !== cfg.connectionVersion || !cfg.hasKey
    || result.obsolete || (result.connectionVersion !== undefined && result.connectionVersion !== version)
    || (result.ok ? Number(result.fetchedAt) < lastFetchedAt : lastFetchedAt > fetchedBeforeRequest)) return;
  if (!result.ok) {
    lastError = result.error || '额度刷新失败。';
    publishSnapshot();
    setStatus('err', '连接异常');
    renderWidget();
    return;
  }
  replaceCards(P.normalizeCards(result.cards));
  quotaHistory = Array.isArray(result.history) ? result.history : quotaHistory;
  lastFetchedAt = result.fetchedAt;
  lastError = '';
  publishSnapshot();
  setStatus('ok', '已连接');
  renderWidget();
}

function openSettings() {
  window.magpie.openDashboard('settings');
}

function applyConfig(config) {
  if (config?.connectionVersion !== undefined && config.connectionVersion < cfg.connectionVersion) return;
  const next = { ...cfg, ...(config || {}) };
  const changed = next.connectionVersion !== cfg.connectionVersion || next.url !== cfg.url || next.hasKey !== cfg.hasKey;
  const pollChanged = changed || next.pollSeconds !== cfg.pollSeconds;
  cfg = next;
  if (changed) {
    refreshRequest++;
    refreshFlight = null;
    manualRefreshing = false;
    cards = [];
    quotaHistory = [];
    lastFetchedAt = 0;
    lastError = '';
    currentIndex = 0;
    selectedWindowByCard.clear();
    setStatus('', cfg.hasKey ? '等待更新' : '等待连接');
    renderWidget();
    if (cfg.hasKey) refresh();
  }
  updatePinButton();
  updateRotationControl();
  if (pollChanged) schedulePoll();
  scheduleRotation();
}

function updatePinButton() {
  const button = document.getElementById('btn-pin');
  if (!button) return;
  button.classList.toggle('on', !!cfg.pinned);
  button.title = cfg.pinned ? '取消置顶' : '置顶到桌面';
  button.setAttribute('aria-label', cfg.pinned ? '取消小窗置顶' : '将小窗置顶');
  button.setAttribute('aria-pressed', String(!!cfg.pinned));
  button.innerHTML = I.icon(cfg.pinned ? 'pin' : 'pinOff');
}

function updateRefreshButton() {
  const button = document.getElementById('btn-refresh');
  if (!button) return;
  button.disabled = manualRefreshing || !cfg.hasKey;
  button.classList.toggle('is-loading', manualRefreshing);
  button.title = !cfg.hasKey ? '连接后可刷新额度' : manualRefreshing ? '正在刷新额度' : '刷新额度';
  button.setAttribute('aria-label', manualRefreshing ? '正在刷新额度' : '刷新额度');
  button.setAttribute('aria-busy', String(manualRefreshing));
}

function handleCommand(command) {
  if (command === 'overview') window.magpie.openDashboard('overview');
  else if (command === 'settings') openSettings();
  else if (command === 'refresh') refresh({ manual: true });
}

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = I.icon(element.dataset.icon); });
setInterval(updateResetLabels, 30000);
window.addEventListener('focus', updateResetLabels);
$view.addEventListener('mouseenter', () => { rotationPaused = true; stopRotation(); });
$view.addEventListener('mouseleave', () => { rotationPaused = false; scheduleRotation(); });
$view.addEventListener('focusin', scheduleRotation);
$view.addEventListener('focusout', () => setTimeout(() => { renderWidget(); scheduleRotation(); }, 0));
window.magpie.onCommand(handleCommand);
window.magpie.onSnapshot((snapshot) => {
  if (!snapshot || !Array.isArray(snapshot.cards)) return;
  if (snapshot.connectionVersion !== undefined && snapshot.connectionVersion !== cfg.connectionVersion) return;
  if (!cfg.hasKey && snapshot.cards.length) return;
  const incomingAt = Number(snapshot.fetchedAt) || 0;
  if (incomingAt < lastFetchedAt) return;
  replaceCards(snapshot.cards);
  if (Array.isArray(snapshot.history)) quotaHistory = snapshot.history;
  lastFetchedAt = incomingAt;
  lastError = snapshot.error || '';
  setStatus(lastError ? 'err' : snapshot.connected ? 'ok' : '', lastError ? '连接异常' : snapshot.connected ? '已连接' : '等待连接');
  renderWidget();
});
window.magpie.onConfig(applyConfig);

(async function init() {
  const initialConfig = await window.magpie.loadConfig();
  if ((Number(initialConfig.connectionVersion) || 0) >= cfg.connectionVersion) cfg = { ...cfg, ...initialConfig };
  const snapshot = await window.magpie.getSnapshot();
  if (snapshot && Array.isArray(snapshot.cards)
    && (snapshot.connectionVersion === undefined || snapshot.connectionVersion === cfg.connectionVersion)
    && (Number(snapshot.fetchedAt) || 0) >= lastFetchedAt && (cfg.hasKey || !snapshot.cards.length)) {
    cards = snapshot.cards;
    quotaHistory = Array.isArray(snapshot.history) ? snapshot.history : [];
    lastFetchedAt = Number(snapshot.fetchedAt) || 0;
    lastError = snapshot.error || '';
  }
  updatePinButton();
  if (cfg.hasKey) {
    activeMode = 'widget';
    setStatus('busy', '正在读取额度');
    renderWidget();
    refresh();
    schedulePoll();
  } else {
    activeMode = 'widget';
    renderWidget();
    openSettings();
    setStatus('', '等待连接');
  }
})();
