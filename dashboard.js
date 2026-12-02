'use strict';

const P = MagpieParser;
const I = MagpieIcons;
const U = MagpieUi;
const $view = document.getElementById('dashboard-view');
const $title = document.getElementById('page-title');
const $updated = document.getElementById('updated-at');
const $headerDot = document.getElementById('header-dot');
const $headerState = document.getElementById('header-state');
const COLORS = ['#1763f6', '#10a58f', '#9a67da', '#f0a42c', '#e15b70', '#3888c8', '#7b8cb7'];
const POLL_INTERVALS = [[0, '关闭'], [5, '5 秒'], [10, '10 秒'], [30, '30 秒'], [60, '1 分钟'], [300, '5 分钟'], [900, '15 分钟'], [1800, '30 分钟']];
const USAGE_THRESHOLDS = Object.freeze({ warning: 60, critical: 85 });
const ACCOUNT_SEARCH_ICON = '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';

let cfg = { url: '', pollSeconds: 5, rotateSeconds: 5, pinned: true, launchAtStartup: false, hasKey: false, connectionVersion: 0 };
let cards = [];
let quotaHistory = [];
let fetchedAt = 0;
let lastError = '';
let activePage = 'overview';
let accountQuery = '';
let refreshing = false;
let refreshRequest = 0;
let connectionAttempt = 0;
let connecting = false;
let savingConnection = 0;
let openingMagpie = false;
const pendingPreferences = {};
const failedPreferences = {};
let preferenceFlight = null;
let preferenceError = '';
let preferencesSaved = false;
const selectedPeriod = new Map();
let trendHoverPoints = [];
let trendPlotBounds = null;
let lastRenderedFingerprint = '';
let fetchedViewRendered = false;
let trendPointer = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function number(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(value));
}

function selectedWindow(card) {
  return card.windows.find((window) => window.label === selectedPeriod.get(card.id)) || P.defaultWindow(card);
}

function severity(pct) {
  if (!Number.isFinite(pct)) return '';
  return pct >= USAGE_THRESHOLDS.critical ? 'crit' : pct >= USAGE_THRESHOLDS.warning ? 'warn' : '';
}

function hasQuotaAmounts(window) {
  return Number.isFinite(window?.used) && Number.isFinite(window?.limit) && window.limit > 0;
}

function percentageQuota(window) {
  if (!Number.isFinite(window?.pct)) return null;
  const used = window.pct.toFixed(1);
  return { used, remaining: (100 - Number(used)).toFixed(1) };
}

function quotaDescription(window) {
  return window?.display && !/^unknown$/i.test(window.display) ? window.display : '暂未提供用量';
}

function resetText(at) {
  if (!at) return '';
  const remaining = Number(at) - Date.now();
  if (remaining <= 0) return '已重置';
  if (remaining < 3600000) return `${Math.ceil(remaining / 60000)} 分钟后重置`;
  if (remaining < 86400000) return `${Math.ceil(remaining / 3600000)} 小时后重置`;
  const date = new Date(Number(at));
  return `重置 ${date.getMonth() + 1}/${date.getDate()} ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)}`;
}

function resetDateText(at) {
  if (!at) return '—';
  if (Number(at) <= Date.now()) return '已重置';
  const date = new Date(Number(at));
  return `${date.getMonth() + 1}月${date.getDate()}日 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)}`;
}

function updateResetLabels() {
  for (const [attribute, format] of [['resetRelative', resetText], ['resetDate', resetDateText]]) {
    const selector = attribute === 'resetRelative' ? '[data-reset-relative]' : '[data-reset-date]';
    for (const node of $view.querySelectorAll(selector)) {
      const text = format(Number(node.dataset[attribute]));
      if (node.textContent !== text) node.textContent = text;
    }
  }
}

function setConnection(kind, label) {
  $headerDot.className = `status-dot ${kind}`.trim();
  $headerState.textContent = label;
}

function setPage(page) {
  closePollMenu();
  document.getElementById('external-open-error').hidden = true;
  const next = ['overview', 'suppliers', 'settings'].includes(page) ? page : 'overview';
  if (activePage === 'settings' && next !== 'settings') cancelConnection();
  if (activePage === 'settings' && next === 'settings' && $view.querySelector('#settings-url')) {
    renderChrome();
    return;
  }
  activePage = next;
  document.querySelectorAll('.nav-item').forEach((button) => {
    const selected = button.dataset.page === activePage;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $title.textContent = activePage === 'settings' ? '设置' : activePage === 'suppliers' ? '账户明细' : '额度总览';
  render();
}

function publishSnapshot() {
  window.magpie.publishSnapshot({ cards, history: quotaHistory, fetchedAt, error: lastError, connected: !!cfg.hasKey && !!fetchedAt && !lastError, connectionVersion: cfg.connectionVersion });
}

function trendCards() {
  return cards.map((card) => ({ card, window: selectedWindow(card) })).filter((item) => item.window);
}

function historyLine(card, window) {
  const expectedUser = String(card.user || '').toLowerCase();
  let records = quotaHistory.filter((entry) => entry.provider === card.provider);
  if (expectedUser) {
    const byUser = records.find((entry) => String(entry.user || '').toLowerCase() === expectedUser);
    records = byUser ? [byUser] : [];
  } else if (records.length !== 1) {
    records = [];
  }
  const lines = records.flatMap((entry) => Array.isArray(entry.lines) ? entry.lines : []);
  let line = lines.find((item) => item.name === window.label);
  if (!line && card.windows.length === 1 && lines.length === 1) line = lines[0];
  if (!line || !Array.isArray(line.points)) return [];
  return line.points.map((point) => ({
    at: typeof point.at === 'number' ? (point.at < 1e12 ? point.at * 1000 : point.at) : Date.parse(point.at),
    used: point.left === null || point.left === undefined ? null : Math.max(0, Math.min(100, 100 - Number(point.left))),
  })).filter((point) => Number.isFinite(point.at) && point.used !== null && Number.isFinite(point.used)).sort((a, b) => a.at - b.at);
}

function renderTrend() {
  const series = trendCards().map((item, index) => ({
    supplier: item.card.name,
    account: item.card.user,
    period: P.periodName(item.window.label),
    color: COLORS[index % COLORS.length],
    points: historyLine(item.card, item.window),
  })).filter((line) => line.points.length > 1);
  if (!series.length) {
    trendHoverPoints = [];
    trendPlotBounds = null;
    return `<div class="chart-empty">额度历史采样正在积累<span>历史数据来自 Magpie Web；后续读取后会显示真实走势。</span></div>`;
  }

  const nameCounts = new Map();
  const nameIndexes = new Map();
  for (const line of series) nameCounts.set(line.supplier, (nameCounts.get(line.supplier) || 0) + 1);
  for (const line of series) {
    const count = nameCounts.get(line.supplier);
    if (count < 2) {
      line.legend = `${line.supplier} · ${line.period}`;
      continue;
    }
    const index = (nameIndexes.get(line.supplier) || 0) + 1;
    nameIndexes.set(line.supplier, index);
    line.legend = `${line.supplier} · ${line.period} · ${line.account || `账户 ${index}`}`;
  }

  const allPoints = series.flatMap((line) => line.points);
  const minAt = Math.min(...allPoints.map((point) => point.at));
  const maxAt = Math.max(...allPoints.map((point) => point.at));
  const rangeAt = Math.max(1, maxAt - minAt);
  // Match SVG coordinates to CSS pixels so text and strokes stay sharp at any window width.
  const host = $view.querySelector('.trend-card');
  const width = Math.max(320, Math.floor(host ? host.clientWidth - 48 : $view.clientWidth - 100));
  const height = 240;
  const left = 46;
  const right = width - 12;
  const top = 17;
  const bottom = height - 22;
  const y = (used) => top + (100 - used) / 100 * (bottom - top);
  const x = (at) => left + (at - minAt) / rangeAt * (right - left);
  trendPlotBounds = { width, height, left, right, top, bottom };
  trendHoverPoints = series.flatMap((line) => line.points.map((point) => ({
    ...point,
    x: x(point.at),
    y: y(point.used),
    supplier: line.supplier,
    account: line.account,
    period: line.period,
    color: line.color,
    key: `${line.supplier}|${line.period}|${line.account || ''}`,
  })));
  const grid = [0, 50, 100].map((value) => {
    const py = y(value);
    return `<line class="chart-grid" x1="${left}" y1="${py}" x2="${right}" y2="${py}"/><text class="chart-axis-label" x="0" y="${py + 4}">${value}%</text>`;
  }).join('');
  const paths = series.map((line) => {
    const d = line.points.map((point, index) => `${index ? 'L' : 'M'}${x(point.at).toFixed(1)},${y(point.used).toFixed(1)}`).join(' ');
    const key = `${line.supplier}|${line.period}|${line.account || ''}`;
    const last = line.points[line.points.length - 1];
    const first = line.points[0];
    const area = `${d} L${x(last.at).toFixed(1)},${bottom} L${x(first.at).toFixed(1)},${bottom} Z`;
    return `<path class="chart-area" data-series="${esc(key)}" fill="${line.color}" d="${area}"/><path class="chart-line" data-series="${esc(key)}" stroke="${line.color}" d="${d}"/><circle class="chart-point" fill="${line.color}" cx="${x(last.at).toFixed(1)}" cy="${y(last.used).toFixed(1)}" r="4"/>`;
  }).join('');
  const legend = series.map((line) => {
    const key = `${line.supplier}|${line.period}|${line.account || ''}`;
    return `<span class="legend-item" data-series="${esc(key)}" title="${esc(`${line.supplier}${line.account ? ` · ${line.account}` : ''} · ${line.period}`)}"><i class="legend-dot" style="background:${line.color}"></i><span>${esc(line.legend)}</span></span>`;
  }).join('');
  const dateLabel = (at) => {
    const date = new Date(at);
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  };
  return `<div class="chart-head"><div><h2>额度使用趋势</h2><p>近 45 天 · 跟随上方周期选择 · 已用比例（%）</p></div><div class="chart-legend">${legend}</div></div>
    <svg class="quota-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="额度使用趋势图，纵轴为已用比例">
      ${paths}${grid}
      <rect class="chart-hit-area" x="${left}" y="${top}" width="${right - left}" height="${bottom - top}"/>
      <line class="chart-hover-guide" x1="0" y1="${top}" x2="0" y2="${bottom}"/>
      <circle class="chart-hover-halo" cx="0" cy="0" r="10"/>
      <circle class="chart-hover-marker" cx="0" cy="0" r="5"/>
    </svg>
    <div class="chart-foot"><span>${dateLabel(minAt)}</span><span>${dateLabel(minAt + rangeAt / 2)}</span><span>${dateLabel(maxAt)}</span></div>
    <div class="chart-tooltip" hidden></div>`;
}

function bindTrendHover(host) {
  const svg = host.querySelector('.quota-chart');
  const tooltip = host.querySelector('.chart-tooltip');
  const guide = host.querySelector('.chart-hover-guide');
  const halo = host.querySelector('.chart-hover-halo');
  const marker = host.querySelector('.chart-hover-marker');
  const points = trendHoverPoints;
  const plot = trendPlotBounds;
  if (!svg || !tooltip || !guide || !halo || !marker || !plot || !points.length) return;

  const formatTime = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const highlight = (key) => {
    svg.classList.toggle('is-focused', key !== null);
    for (const node of svg.querySelectorAll('[data-series]')) node.classList.toggle('is-muted', key !== null && node.dataset.series !== key);
    for (const item of host.querySelectorAll('.legend-item')) item.classList.toggle('is-active', key !== null && item.dataset.series === key);
  };
  const hide = () => {
    trendPointer = null;
    tooltip.hidden = true;
    guide.classList.remove('visible');
    halo.classList.remove('visible');
    marker.classList.remove('visible');
    highlight(null);
  };
  const show = (event) => {
    trendPointer = { clientX: event.clientX, clientY: event.clientY };
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scaleX = rect.width / plot.width;
    const scaleY = rect.height / plot.height;
    const px = (event.clientX - rect.left) / scaleX;
    const py = (event.clientY - rect.top) / scaleY;
    if (px < plot.left || px > plot.right || py < plot.top || py > plot.bottom) {
      hide();
      return;
    }

    let nearest = null;
    let distance = Infinity;
    for (const point of points) {
      const candidate = Math.hypot((point.x - px) * scaleX, (point.y - py) * scaleY);
      if (candidate < distance) {
        distance = candidate;
        nearest = point;
      }
    }
    if (!nearest || distance > 20) {
      hide();
      return;
    }

    highlight(nearest.key);
    const title = nearest.account ? `${nearest.supplier} · ${nearest.account}` : nearest.supplier;
    tooltip.innerHTML = `<strong><i style="background:${nearest.color}"></i>${esc(title)}</strong>
      <small>${esc(nearest.period)} · ${esc(formatTime.format(new Date(nearest.at)))}</small>
      <span><b>已用比例</b><em>${nearest.used.toFixed(1)}%</em></span>
      <span><b>剩余比例</b><em>${(100 - nearest.used).toFixed(1)}%</em></span>`;
    tooltip.hidden = false;
    guide.setAttribute('x1', nearest.x);
    guide.setAttribute('x2', nearest.x);
    guide.classList.add('visible');
    halo.setAttribute('cx', nearest.x);
    halo.setAttribute('cy', nearest.y);
    halo.setAttribute('fill', nearest.color);
    halo.classList.add('visible');
    marker.setAttribute('cx', nearest.x);
    marker.setAttribute('cy', nearest.y);
    marker.setAttribute('fill', nearest.color);
    marker.classList.add('visible');

    const hostRect = host.getBoundingClientRect();
    const pointX = rect.left - hostRect.left + nearest.x * scaleX;
    const pointY = rect.top - hostRect.top + nearest.y * scaleY;
    let tipX = pointX + 14;
    if (tipX + tooltip.offsetWidth > host.clientWidth - 8) tipX = pointX - tooltip.offsetWidth - 14;
    tipX = Math.max(8, Math.min(tipX, host.clientWidth - tooltip.offsetWidth - 8));
    let tipY = pointY - tooltip.offsetHeight - 12;
    if (tipY < rect.top - hostRect.top) tipY = pointY + 12;
    tipY = Math.max(8, Math.min(tipY, host.clientHeight - tooltip.offsetHeight - 8));
    tooltip.style.left = `${Math.round(tipX)}px`;
    tooltip.style.top = `${Math.round(tipY)}px`;
  };
  svg.onpointermove = show;
  svg.onpointerleave = hide;
  svg.onpointercancel = hide;
  for (const item of host.querySelectorAll('.legend-item')) {
    item.onpointerenter = () => highlight(item.dataset.series);
    item.onpointerleave = () => highlight(null);
  }
  if (trendPointer) show(trendPointer);
}

function renderWindowRow(window) {
  const pct = window.pct;
  const level = severity(pct);
  const percentage = percentageQuota(window);
  const hasAmounts = hasQuotaAmounts(window);
  const usedText = hasAmounts
    ? `已用 ${number(window.used)} / ${number(window.limit)}${window.unit ? ` ${esc(window.unit)}` : ''}`
    : percentage ? `剩余 ${percentage.remaining}%` : esc(quotaDescription(window));
  return `<div class="window-row">
    <div class="window-row-head"><span>${esc(P.periodName(window.label))}</span><strong class="${level}">${percentage ? `${hasAmounts ? '' : '已用 '}${percentage.used}%` : '—'}</strong></div>
    ${pct !== null ? `<div class="provider-bar"><i class="${level}" style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>` : ''}
    <div class="window-row-foot"><span>${usedText}</span><span data-reset-relative="${window.resetAt || ''}">${esc(resetText(window.resetAt))}</span></div>
  </div>`;
}

function periodControl(card, featured) {
  if (card.windows.length < 2) return `<span class="period-label">${esc(featured ? P.periodName(featured.label) : '额度')}</span>`;
  const options = card.windows.map((window) => `<option value="${esc(window.label)}" ${window === featured ? 'selected' : ''}>${esc(P.periodName(window.label))}</option>`).join('');
  return `<label class="period-control"><span class="sr-only">${esc(card.name)}的额度周期</span><select class="provider-select" data-card-id="${esc(card.id)}">${options}</select>${I.icon('chevronDown')}</label>`;
}

function renderProviderCard(card, index) {
  const featured = selectedWindow(card);
  const windows = featured ? [featured, ...card.windows.filter((window) => window !== featured)] : [];
  const pct = featured && featured.pct !== null ? featured.pct : null;
  const level = severity(pct);
  const percentage = percentageQuota(featured);
  const hasAmounts = hasQuotaAmounts(featured);
  const ratioOnly = !!percentage && !hasAmounts;
  const hero = hasAmounts
    ? `<span class="quota-used">${number(featured.used)}</span><small>/ ${number(featured.limit)}${featured.unit ? ` ${esc(featured.unit)}` : ''}</small>`
    : ratioOnly ? `<span class="quota-used">${percentage.used}%</span><small> 已用</small>` : esc(quotaDescription(featured));
  const foot = ratioOnly ? '' : featured && featured.remaining !== null
    ? `剩余 ${number(featured.remaining)}${featured.unit ? ` ${esc(featured.unit)}` : ''}`
    : featured ? P.periodName(featured.label) : '';
  const period = periodControl(card, featured);
  const points = featured ? historyLine(card, featured) : [];
  const sparkline = points.length > 1 ? (() => {
    const min = points[0].at;
    const span = Math.max(1, points[points.length - 1].at - min);
    const d = points.map((point, i) => `${i ? 'L' : 'M'}${(point.at - min) / span * 240},${46 - point.used * .4}`).join(' ');
    return `<svg class="provider-sparkline" viewBox="0 0 240 50" preserveAspectRatio="none" role="img" aria-label="历史使用比例走势"><path class="spark-area" d="${d} L240,50 L0,50 Z"/><path class="spark-line" d="${d}"/></svg>`;
  })() : '<span class="spark-empty">等待历史采样</span>';
  const primary = featured ? `<div class="provider-primary ${ratioOnly ? 'percentage-usage' : ''}">
      <div class="primary-top"><span class="primary-total">${hero}</span>${percentage ? `<span class="primary-pct ${level}">${ratioOnly ? `剩余 ${percentage.remaining}%` : `已用 ${percentage.used}%`}</span>` : ''}</div>
      ${pct === null ? '' : `<div class="provider-bar"><i class="${level}" style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`}
      ${foot ? `<div class="primary-caption"><span>${esc(foot)}</span></div>` : ''}
      <div class="provider-bottom"><div class="spark-wrap"><span>额度使用走势</span>${sparkline}</div><div class="reset-wrap"><span>重置于</span><strong data-reset-date="${featured.resetAt || ''}">${esc(resetDateText(featured.resetAt))}</strong></div></div>
    </div>` : card.balance !== null ? `<div class="provider-primary"><div class="primary-top"><span class="primary-total">账户余额 ${esc(card.balance)}</span></div></div>` : '';
  return `<article class="provider-card" data-ui-key="provider-${esc(card.id)}">
    <div class="provider-head">${I.supplier(card, index)}
      <span class="provider-identity"><span class="provider-name" title="${esc(card.name)}">${esc(card.name)}</span>${card.user ? `<span class="provider-account" title="${esc(card.user)}">${esc(card.user)}</span>` : ''}</span>${period}</div>
    ${card.error ? `<div class="card-error">${esc(card.error)}</div>` : ''}
    ${primary}
    ${activePage === 'suppliers' ? `<div class="window-list">${windows.slice(featured ? 1 : 0).length ? windows.slice(featured ? 1 : 0).map(renderWindowRow).join('') : !featured ? `<div class="window-row-foot">${card.balance === null ? '暂无可用额度明细' : '当前供应商没有额外周期'}</div>` : ''}</div>` : ''}
  </article>`;
}

function renderQuotaTableRow(card, index) {
  const featured = selectedWindow(card);
  const pct = featured && featured.pct !== null ? featured.pct : null;
  const level = severity(pct);
  const percentage = percentageQuota(featured);
  const hasAmounts = hasQuotaAmounts(featured);
  const ratioOnly = !!percentage && !hasAmounts;
  const value = hasAmounts
    ? `<span class="quota-used">${number(featured.used)}</span><small>/ ${number(featured.limit)}${featured.unit ? ` ${esc(featured.unit)}` : ''}</small>`
    : ratioOnly ? `<span class="quota-used">已用 ${percentage.used}%</span><small>剩余 ${percentage.remaining}%</small>`
      : featured ? esc(quotaDescription(featured))
      : card.balance !== null ? `余额 ${esc(card.balance)}` : '—';
  const reset = featured ? resetDateText(featured.resetAt) : '—';
  const remaining = featured ? resetText(featured.resetAt) : '';
  return `<div class="quota-table-row" role="row" data-ui-key="row-${esc(card.id)}">
    <div class="quota-table-supplier" role="cell">${I.supplier(card, index)}<span class="provider-identity"><span class="provider-name" title="${esc(card.name)}">${esc(card.name)}</span>${card.user ? `<span class="provider-account" title="${esc(card.user)}">${esc(card.user)}</span>` : ''}</span>${card.error ? `<span class="quota-table-error" title="${esc(card.error)}">读取异常</span>` : ''}</div>
    <div class="quota-table-period" role="cell">${periodControl(card, featured)}</div>
    <div class="quota-table-value ${ratioOnly ? 'percentage-usage' : ''}" role="cell">${value}</div>
    <div class="quota-table-usage" role="cell"><strong class="${level}">${pct === null ? '—' : `${pct.toFixed(1)}%`}</strong><span class="quota-table-bar"><i class="${level}" style="width:${pct === null ? 0 : Math.max(0, Math.min(100, pct))}%"></i></span></div>
    <div class="quota-table-reset" role="cell"><strong data-reset-date="${featured?.resetAt || ''}">${esc(reset)}</strong>${remaining ? `<small data-reset-relative="${featured.resetAt}">${esc(remaining)}</small>` : ''}</div>
  </div>`;
}

function selectedUsageSummary() {
  const periods = cards.map((card) => ({ card, window: selectedWindow(card) })).filter((item) => item.window);
  const measured = periods.filter((item) => Number.isFinite(item.window.pct));
  const top = measured.reduce((best, item) => !best || item.window.pct > best.window.pct ? item : best, null);
  return {
    accountCount: cards.length,
    periodCount: periods.length,
    measuredCount: measured.length,
    average: measured.length ? measured.reduce((sum, item) => sum + item.window.pct, 0) / measured.length : null,
    highest: top ? top.window.pct : null,
    highestCard: top?.card || null,
    warningCount: measured.filter((item) => severity(item.window.pct) === 'warn').length,
    criticalCount: measured.filter((item) => severity(item.window.pct) === 'crit').length,
  };
}

function renderStats() {
  const { accountCount, periodCount, measuredCount, average, highest, highestCard, warningCount, criticalCount } = selectedUsageSummary();
  const tone = !measuredCount ? '' : criticalCount ? 'has-alert critical' : warningCount ? 'has-alert' : 'good';
  const scope = measuredCount === periodCount ? `当前 ${measuredCount} 个周期` : `${measuredCount} / ${periodCount} 个周期可统计`;
  const hints = `按各账户当前选中的周期统计。关注：${USAGE_THRESHOLDS.warning}% ≤ 使用率 < ${USAGE_THRESHOLDS.critical}%；紧张：使用率 ≥ ${USAGE_THRESHOLDS.critical}%。`;
  const stat = (key, label, value, sub, icon, extra = '') => `<div class="stat-card ${extra}" data-stat="${key}"><div><div class="stat-label" title="${esc(hints)}">${label}</div><div class="stat-value">${value}</div></div><span class="stat-icon">${I.icon(icon)}</span>${sub ? `<div class="stat-sub">${sub}</div>` : ''}</div>`;
  return `<div class="stats-grid" data-ui-key="stats">
    ${stat('accounts', '账户数', `${accountCount}<small>个</small>`, `${periodCount} 个当前周期`, 'suppliers')}
    ${stat('average', '平均使用率', average === null ? '—' : `${average.toFixed(1)}<small>%</small>`, measuredCount ? scope : '所选周期暂无比例', 'chart')}
    ${stat('highest', '最高使用率', highest === null ? '—' : `${highest.toFixed(1)}<small>%</small>`, highestCard ? esc(highestCard.user ? `${highestCard.name} · ${highestCard.user}` : highestCard.name) : '', 'alert', criticalCount ? 'has-alert critical' : warningCount ? 'has-alert' : '')}
    ${stat('attention', '高用量周期', measuredCount ? `${criticalCount + warningCount}<small>项</small>` : '—', measuredCount ? [criticalCount ? `紧张 ${criticalCount}` : '', warningCount ? `关注 ${warningCount}` : ''].filter(Boolean).join(' · ') || '暂无高用量周期' : '所选周期暂无比例', 'alert', tone)}
  </div>`;
}

function accountToolbar(visibleCount) {
  const count = accountQuery.trim() ? `${visibleCount} / ${cards.length} 个账户` : activePage === 'suppliers' ? `${cards.length} 个账户` : '';
  return `<div class="account-toolbar" data-ui-key="account-toolbar"><label class="account-search">${ACCOUNT_SEARCH_ICON}<input id="account-search" type="search" autocomplete="off" spellcheck="false" placeholder="搜索供应商或账号" aria-label="搜索供应商或账号" value="${esc(accountQuery)}"></label>${count ? `<span class="account-result-count" role="status">${count}</span>` : ''}</div>`;
}

function renderOverview() {
  const query = accountQuery.trim().toLocaleLowerCase();
  const visibleCards = cards.filter((card) => !query || `${card.name} ${card.provider} ${card.user || ''}`.toLocaleLowerCase().includes(query));
  const noMatches = `<div class="filter-empty"><span class="filter-empty-icon">${ACCOUNT_SEARCH_ICON}</span><strong>没有匹配的账户</strong><p>试试其他供应商名称或账号。</p><button class="section-link" type="button" data-clear-search>清空搜索</button></div>`;
  const warning = lastError ? `<div class="banner-error" data-ui-key="sync-warning">刷新失败，已保留上次数据：${esc(lastError)}</div>` : '';
  const empty = `<div class="empty-state"><div><strong>${!cfg.hasKey ? '尚未连接 Magpie' : fetchedAt ? '暂无额度账户' : '正在同步额度'}</strong><p>${!cfg.hasKey ? '填写服务地址和 Web 密钥即可连接。' : fetchedAt ? '请在 Magpie Web 中检查账户配置。' : '首次同步完成后显示账户用量。'}</p><button class="primary-button" data-go-settings="1">连接设置</button></div></div>`;
  if (activePage === 'overview') {
    U.patchContent($view, `${warning}${cards.length ? renderStats() : ''}<section class="overview-section" data-ui-key="overview">
      <div class="section-heading"><h2>账户用量</h2><button type="button" class="section-link" data-page-link="suppliers">查看明细 ${I.icon('chevronRight')}</button></div>
      ${cards.length ? `${accountToolbar(visibleCards.length)}<div class="quota-table" role="table" aria-label="账户用量"><div class="quota-table-head" role="row"><span role="columnheader">账户</span><span role="columnheader">额度周期</span><span role="columnheader">用量</span><span role="columnheader">使用率</span><span role="columnheader">重置时间</span></div>${visibleCards.map((card) => renderQuotaTableRow(card, cards.indexOf(card))).join('')}</div>${visibleCards.length ? '' : noMatches}` : empty}
    </section>${cards.length ? '<section class="surface-card trend-card" data-ui-key="trend"></section>' : ''}`, { preserveChildren: '.trend-card' });
  } else {
    U.patchContent($view, `${warning}<section class="provider-section" data-ui-key="suppliers" aria-label="账户明细">${cards.length ? `${accountToolbar(visibleCards.length)}${visibleCards.length ? `<div class="provider-grid">${visibleCards.map((card) => renderProviderCard(card, cards.indexOf(card))).join('')}</div>` : noMatches}` : empty}</section>`);
  }
  const trend = $view.querySelector('.trend-card');
  if (trend) {
    U.patchContent(trend, renderTrend());
    bindTrendHover(trend);
  }
  const settingsButton = $view.querySelector('[data-go-settings]');
  if (settingsButton) settingsButton.onclick = () => setPage('settings');
  const suppliersLink = $view.querySelector('[data-page-link="suppliers"]');
  if (suppliersLink) suppliersLink.onclick = () => setPage('suppliers');
  const search = $view.querySelector('#account-search');
  if (search) {
    search.oninput = (event) => { if (!event.isComposing) { accountQuery = event.target.value; renderOverview(); } };
    search.oncompositionend = (event) => { accountQuery = event.target.value; renderOverview(); };
  }
  const clearSearch = $view.querySelector('[data-clear-search]');
  if (clearSearch) clearSearch.onclick = () => {
    accountQuery = '';
    renderOverview();
    const input = $view.querySelector('#account-search');
    if (input) { input.value = ''; input.focus(); }
  };
  $view.querySelectorAll('.provider-select').forEach((select) => { select.onchange = () => {
    selectedPeriod.set(select.dataset.cardId, select.value);
    render();
  }; });
}

function renderSettings() {
  $view.innerHTML = `<div class="settings-layout">
    <div class="settings-main-column">
      <div class="settings-section-title"><h2>服务连接</h2></div>
      <section class="settings-card connection-settings">
        <div class="settings-card-head"><span class="settings-card-icon">${I.icon('shield')}</span><h3>Magpie Web</h3><span class="settings-state ${cfg.hasKey ? 'configured' : ''}">${I.icon(cfg.hasKey ? 'check' : 'info')}${cfg.hasKey ? '已配置' : '未配置'}</span></div>
        <div class="form-grid">
          <div class="form-field full"><label for="settings-url">服务地址</label><input id="settings-url" type="url" spellcheck="false" value="${esc(cfg.url)}" aria-describedby="settings-url-hint"><p id="settings-url-hint" class="field-hint">支持 HTTP / HTTPS</p></div>
          <div class="form-field full"><label for="settings-key">Web 密钥</label><div class="input-wrap"><input id="settings-key" type="password" autocomplete="new-password" spellcheck="false" placeholder="${cfg.hasKey ? '已保存，留空沿用' : '粘贴 Web 登录密钥'}" aria-describedby="settings-key-hint"><button id="toggle-key-visibility" type="button" aria-label="显示密钥" title="显示密钥">${I.icon('eye')}</button></div><p id="settings-key-hint" class="field-hint">取登录链接中 <code>?k=</code> 后的密钥，在本机加密保存。</p></div>
        </div>
        <div class="settings-notice">${I.icon('info')}<span>共享设置中的网关密钥不能用于登录。</span></div>
        <div id="settings-error" class="settings-error" role="alert" hidden></div>
        <div class="settings-actions">${cfg.hasKey ? '<button id="disconnect-settings" class="secondary-button danger-button" type="button">断开并清除密钥</button>' : ''}<button id="cancel-settings" class="secondary-button" type="button">返回总览</button><button id="save-settings" class="primary-button" type="button">${cfg.hasKey ? '更新连接' : '连接'}</button></div>
      </section>
    </div>
    <div class="settings-side-column">
      <div class="settings-section-title"><h2>应用设置</h2></div>
      <section class="settings-card behavior-settings">
        <label class="startup-toggle"><span class="startup-copy"><span class="startup-icon">${I.icon('power')}</span><strong>开机启动</strong></span><input id="settings-startup" type="checkbox" ${preferenceValue('launchAtStartup') ? 'checked' : ''}><span class="switch-track" aria-hidden="true"></span></label>
        <p id="behavior-feedback" class="behavior-feedback" role="status">自动保存</p>
      </section>
    </div>
  </div>
  `;
  $view.querySelector('#cancel-settings').addEventListener('click', () => setPage('overview'));
  $view.querySelector('#save-settings').addEventListener('click', connect);
  $view.querySelector('#settings-startup').addEventListener('change', (event) => savePreferences({ launchAtStartup: event.target.checked }));
  for (const id of ['settings-url', 'settings-key']) $view.querySelector(`#${id}`).addEventListener('input', () => {
    if (connecting && !savingConnection) { cancelConnection(); renderChrome(); }
    updateSaveButton();
  });
  const disconnect = $view.querySelector('#disconnect-settings');
  if (disconnect) disconnect.addEventListener('click', async () => {
    cancelConnection();
    invalidateRefresh();
    disconnect.disabled = true;
    try {
      const saved = await window.magpie.saveConfig({ clearKey: true, url: '' });
      if (!saved.ok) throw new Error(saved.error);
      applyConfig(saved.config);
      if (activePage === 'settings') renderSettings();
    } catch (error) {
      showSettingsError(error.message || '断开连接失败。');
    } finally {
      disconnect.disabled = false;
    }
  });
  $view.querySelector('#toggle-key-visibility').addEventListener('click', (event) => {
    const input = $view.querySelector('#settings-key');
    input.type = input.type === 'password' ? 'text' : 'password';
    const visible = input.type === 'text';
    event.currentTarget.innerHTML = I.icon(visible ? 'eyeOff' : 'eye');
    event.currentTarget.setAttribute('aria-label', visible ? '隐藏密钥' : '显示密钥');
    event.currentTarget.title = visible ? '隐藏密钥' : '显示密钥';
  });
  renderPreferenceControls();
  updateSaveButton();
}

function preferenceValue(key) {
  return Object.hasOwn(pendingPreferences, key) ? pendingPreferences[key] : cfg[key];
}

function renderPreferenceControls() {
  const poll = Number(preferenceValue('pollSeconds'));
  const label = POLL_INTERVALS.find(([seconds]) => seconds === poll)?.[1] || '5 秒';
  document.getElementById('poll-label').textContent = label;
  document.getElementById('poll-toggle').title = poll === 0 ? '自动刷新已关闭；仍可点击左侧图标刷新' : `每 ${label}自动刷新额度`;
  document.querySelectorAll('[data-poll-seconds]').forEach((option) => {
    option.setAttribute('aria-selected', String(Number(option.dataset.pollSeconds) === poll));
  });
  const startup = $view.querySelector('#settings-startup');
  if (startup) startup.checked = !!preferenceValue('launchAtStartup');
  const failed = Object.keys(failedPreferences).length > 0;
  const pending = Object.keys(pendingPreferences).length > 0;
  const feedback = $view.querySelector('#behavior-feedback');
  if (feedback) {
    feedback.textContent = pending ? '保存中…' : failed ? '保存失败，请重试' : preferencesSaved ? '已保存' : '自动保存';
    feedback.classList.toggle('is-error', failed && !pending);
    feedback.dataset.state = pending ? 'saving' : failed ? 'error' : preferencesSaved ? 'saved' : 'idle';
  }
  document.getElementById('preference-error').hidden = !failed;
  document.getElementById('preference-error-message').textContent = `设置未能保存，相关选项已恢复。${preferenceError}`;
}

function savePreferences(patch) {
  Object.assign(pendingPreferences, patch);
  for (const key of Object.keys(patch)) delete failedPreferences[key];
  renderPreferenceControls();
  if (!preferenceFlight) {
    preferenceFlight = persistPreferences().finally(() => {
      preferenceFlight = null;
      if (Object.keys(pendingPreferences).length) savePreferences({});
    });
  }
  return preferenceFlight;
}

async function persistPreferences() {
  // Keep the latest selection visible while ordered writes complete. Send only
  // preferences so an unfinished connection form is never committed here.
  while (Object.keys(pendingPreferences).length) {
    const patch = { ...pendingPreferences };
    try {
      const saved = await window.magpie.saveConfig(patch);
      if (!saved.ok) throw new Error(saved.error || '请重试。');
      applyConfig(saved.config);
      preferencesSaved = true;
      for (const [key, value] of Object.entries(patch)) {
        if (pendingPreferences[key] === value) delete pendingPreferences[key];
      }
    } catch (error) {
      preferenceError = error.message || '请重试。';
      for (const [key, value] of Object.entries(patch)) {
        if (pendingPreferences[key] === value) {
          delete pendingPreferences[key];
          failedPreferences[key] = value;
        }
      }
    }
    renderPreferenceControls();
  }
}

function connectionEdited() {
  return !cfg.hasKey || $view.querySelector('#settings-url').value.trim() !== cfg.url
    || !!$view.querySelector('#settings-key').value.trim();
}

function updateSaveButton() {
  const button = $view.querySelector('#save-settings');
  if (button && !connecting) {
    button.textContent = cfg.hasKey ? '更新连接' : '连接';
    button.disabled = !connectionEdited();
  }
}

function showSettingsError(message) {
  const error = $view.querySelector('#settings-error');
  if (error) { error.textContent = message; error.hidden = false; }
}

function cancelConnection() {
  connectionAttempt++;
  connecting = false;
  const cancel = $view.querySelector('#cancel-settings');
  if (cancel) cancel.textContent = '返回总览';
  const button = $view.querySelector('#save-settings');
  if (button) { button.disabled = false; updateSaveButton(); }
}

function invalidateRefresh() {
  refreshRequest++;
  refreshing = false;
  updateRefreshButton();
}

function applyConfig(next) {
  if (next?.connectionVersion !== undefined && next.connectionVersion < cfg.connectionVersion) return;
  const merged = { ...cfg, ...(next || {}) };
  const changed = merged.connectionVersion !== cfg.connectionVersion || merged.url !== cfg.url || merged.hasKey !== cfg.hasKey;
  cfg = merged;
  if (changed) {
    if (!savingConnection) cancelConnection();
    invalidateRefresh();
    cards = [];
    quotaHistory = [];
    fetchedAt = 0;
    lastError = '';
    selectedPeriod.clear();
    accountQuery = '';
    lastRenderedFingerprint = '';
    fetchedViewRendered = false;
    trendPointer = null;
  }
  if (activePage === 'settings') renderChrome();
  else render();
}

async function connect() {
  if (connecting) return;
  const attempt = ++connectionAttempt;
  const version = cfg.connectionVersion;
  const button = $view.querySelector('#save-settings');
  const cancel = $view.querySelector('#cancel-settings');
  const url = $view.querySelector('#settings-url').value.trim();
  const key = $view.querySelector('#settings-key').value.trim();
  const fields = [$view.querySelector('#settings-url'), $view.querySelector('#settings-key')];
  const edited = connectionEdited();
  if (!edited) { setPage('overview'); return; }
  connecting = true;
  button.disabled = true;
  button.textContent = '正在验证并读取额度…';
  cancel.textContent = '取消验证';
  $view.querySelector('#settings-error').hidden = true;
  setConnection('busy', '正在验证 Web 密钥');
  try {
    const result = await window.magpie.testConnection({ url, key });
    if (attempt !== connectionAttempt || activePage !== 'settings' || version !== cfg.connectionVersion) return;
    if (!result.ok || result.obsolete) throw new Error(result.error || '连接失败，请检查地址和 Web 密钥。');
    // Validation can be cancelled. Once this brief local write begins, finish
    // the commit before allowing another connection operation.
    savingConnection = attempt;
    for (const field of fields) field.disabled = true;
    cancel.disabled = true;
    const disconnect = $view.querySelector('#disconnect-settings');
    if (disconnect) disconnect.disabled = true;
    const saved = await window.magpie.saveConfig({ url, key });
    if (!saved.ok) throw new Error(saved.error || '保存失败。');
    if (attempt !== connectionAttempt || saved.config.connectionVersion < cfg.connectionVersion) return;
    applyConfig(saved.config);
    cards = P.normalizeCards(result.cards);
    quotaHistory = Array.isArray(result.history) ? result.history : [];
    fetchedAt = Number(result.fetchedAt) || Date.now();
    lastError = '';
    publishSnapshot();
    setPage('overview');
  } catch (error) {
    if (attempt === connectionAttempt) {
      showSettingsError(error.message || '保存失败，请重试。');
      renderChrome();
    }
  } finally {
    if (savingConnection === attempt) {
      savingConnection = 0;
      for (const field of fields) field.disabled = false;
    }
    if (attempt === connectionAttempt) {
      connecting = false;
      button.disabled = false;
      updateSaveButton();
    }
    if (attempt === connectionAttempt || (!connecting && !savingConnection)) {
      cancel.disabled = false;
      cancel.textContent = '返回总览';
      const disconnect = $view.querySelector('#disconnect-settings');
      if (disconnect) disconnect.disabled = false;
    }
  }
}

async function refresh() {
  if (!cfg.hasKey || refreshing) {
    if (!cfg.hasKey) setPage('settings');
    return;
  }
  refreshing = true;
  const request = ++refreshRequest;
  const version = cfg.connectionVersion;
  const fetchedBeforeRequest = fetchedAt;
  updateRefreshButton();
  setConnection('busy', '正在刷新额度');
  let result;
  try { result = await window.magpie.fetchData(); }
  catch (error) { result = { ok: false, error: error.message || '额度刷新失败。' }; }
  if (request !== refreshRequest || version !== cfg.connectionVersion || !cfg.hasKey
    || result.obsolete || (result.connectionVersion !== undefined && result.connectionVersion !== version)
    || (result.ok ? Number(result.fetchedAt) < fetchedAt : fetchedAt > fetchedBeforeRequest)) {
    if (request === refreshRequest) { invalidateRefresh(); renderChrome(); }
    return;
  }
  if (!result.ok) {
    lastError = result.error || '额度刷新失败。';
    setConnection('err', '连接异常');
    publishSnapshot();
  } else {
    cards = P.normalizeCards(result.cards);
    quotaHistory = Array.isArray(result.history) ? result.history : quotaHistory;
    fetchedAt = Number(result.fetchedAt) || Date.now();
    lastError = '';
    setConnection('ok', '已连接');
    publishSnapshot();
  }
  refreshing = false;
  if (activePage === 'settings') renderChrome();
  else render();
}

function renderChrome() {
  $updated.textContent = fetchedAt ? `更新于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(fetchedAt))}` : '尚未同步';
  document.getElementById('nav-count').textContent = String(cards.length);
  const badge = document.getElementById('key-badge');
  badge.classList.toggle('configured', !!cfg.hasKey);
  document.getElementById('key-state').textContent = cfg.hasKey ? '密钥已配置' : '密钥未配置';
  updateRefreshButton();
  renderPreferenceControls();
  updateMagpieLink();
  if (activePage === 'settings') updateSaveButton();
  setConnection(connecting || refreshing ? 'busy' : lastError ? 'err' : cfg.hasKey && fetchedAt ? 'ok' : cfg.hasKey ? 'busy' : '', connecting ? '正在验证 Web 密钥' : refreshing ? '正在刷新额度' : lastError ? '连接异常' : cfg.hasKey && fetchedAt ? '已连接' : cfg.hasKey ? '等待额度' : '未连接');
}

function updateRefreshButton() {
  const button = document.getElementById('refresh-all');
  button.disabled = refreshing || !cfg.hasKey;
  button.classList.toggle('is-loading', refreshing);
  button.setAttribute('aria-busy', String(refreshing));
  const label = !cfg.hasKey ? '请先连接 Magpie Web' : refreshing ? '正在刷新额度' : '刷新额度';
  button.title = label;
  button.setAttribute('aria-label', label);
}

function closePollMenu(focus = false) {
  document.getElementById('poll-menu').hidden = true;
  document.getElementById('poll-toggle').setAttribute('aria-expanded', 'false');
  if (focus) document.getElementById('poll-toggle').focus();
}

function openPollMenu() {
  const menu = document.getElementById('poll-menu');
  menu.hidden = false;
  document.getElementById('poll-toggle').setAttribute('aria-expanded', 'true');
  menu.querySelector('[aria-selected="true"]')?.focus();
}

function magpieWebBase() {
  try {
    const value = /^https?:\/\//i.test(cfg.url) ? cfg.url : `http://${cfg.url}`;
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
    return url.href;
  } catch { return ''; }
}

function canOpenMagpie() {
  return !!cfg.hasKey && !!fetchedAt && !lastError && !!magpieWebBase();
}

function updateMagpieLink() {
  const link = document.getElementById('open-magpie');
  const available = canOpenMagpie();
  link.hidden = !available;
  if (available) link.href = magpieWebBase();
  else link.removeAttribute('href');
  link.title = `在默认浏览器打开 ${available ? magpieWebBase() : 'Magpie 网页'}`;
  link.setAttribute('aria-disabled', String(openingMagpie));
}

async function openMagpiePage(event) {
  event?.preventDefault();
  if (!canOpenMagpie() || openingMagpie) return;
  openingMagpie = true;
  updateMagpieLink();
  const error = document.getElementById('external-open-error');
  error.hidden = true;
  try {
    const opened = await window.magpie.openMagpieWeb();
    if (!opened.ok) throw new Error(opened.error || '无法打开 Magpie 网页。');
  } catch (failure) {
    error.textContent = failure.message || '无法打开 Magpie 网页，请重试。';
    error.hidden = false;
  } finally {
    openingMagpie = false;
    updateMagpieLink();
  }
}

function render() {
  renderChrome();
  if (activePage === 'settings') renderSettings();
  else renderOverview();
}

let chartResizeFrame = 0;
window.addEventListener('resize', () => {
  if (chartResizeFrame) cancelAnimationFrame(chartResizeFrame);
  chartResizeFrame = requestAnimationFrame(() => {
    chartResizeFrame = 0;
    const chart = activePage === 'overview' && $view.querySelector('.trend-card');
    if (chart) {
      U.patchContent(chart, renderTrend());
      bindTrendHover(chart);
    }
  });
});

document.querySelectorAll('[data-icon]').forEach((element) => { element.innerHTML = I.icon(element.dataset.icon); });
setInterval(updateResetLabels, 30000);
window.addEventListener('focus', updateResetLabels);
document.querySelectorAll('[data-window-action]').forEach((button) => button.addEventListener('click', () => window.magpie.windowAction(button.dataset.windowAction)));
window.magpie.onWindowState((state) => {
  const button = document.getElementById('maximize-window');
  const maximized = !!state.maximized;
  button.querySelector('[data-icon]').innerHTML = I.icon(maximized ? 'restore' : 'maximize');
  button.setAttribute('aria-label', maximized ? '还原窗口' : '最大化');
  button.title = maximized ? '还原窗口' : '最大化';
});
document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => setPage(button.dataset.page)));
const widgetLaunch = document.getElementById('open-widget');
widgetLaunch.addEventListener('click', () => window.magpie.sendCommand('toggle-widget'));
function renderUiState(state) {
  widgetLaunch.innerHTML = `${I.icon('window')}${state.widgetVisible ? '隐藏桌面小窗' : '显示桌面小窗'}`;
  widgetLaunch.setAttribute('aria-pressed', String(!!state.widgetVisible));
}
window.magpie.onUiState(renderUiState);
window.magpie.getUiState().then(renderUiState);
document.getElementById('refresh-all').addEventListener('click', refresh);
document.getElementById('poll-options').innerHTML = POLL_INTERVALS.map(([seconds, label]) => `<button class="poll-option" type="button" role="option" tabindex="-1" data-poll-seconds="${seconds}" aria-selected="false">${I.icon('check')}<span>${label}</span></button>`).join('');
const pollToggle = document.getElementById('poll-toggle');
pollToggle.addEventListener('click', () => {
  if (document.getElementById('poll-menu').hidden) openPollMenu();
  else closePollMenu();
});
pollToggle.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openPollMenu(); }
});
document.getElementById('poll-menu').addEventListener('click', (event) => {
  const option = event.target.closest('[data-poll-seconds]');
  if (!option) return;
  closePollMenu(true);
  savePreferences({ pollSeconds: Number(option.dataset.pollSeconds) });
});
document.getElementById('poll-menu').addEventListener('keydown', (event) => {
  const options = [...document.querySelectorAll('[data-poll-seconds]')];
  const current = options.indexOf(document.activeElement);
  let next;
  if (event.key === 'ArrowDown') next = (current + 1) % options.length;
  else if (event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = options.length - 1;
  else if (event.key === 'Escape') { event.preventDefault(); closePollMenu(true); }
  else if (event.key === 'Tab') closePollMenu();
  if (next !== undefined) { event.preventDefault(); options[next].focus(); }
});
document.addEventListener('click', (event) => {
  if (!document.getElementById('refresh-controls').contains(event.target)) closePollMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !document.getElementById('poll-menu').hidden) closePollMenu(true);
});
window.addEventListener('blur', () => closePollMenu());
document.getElementById('retry-preferences').addEventListener('click', () => savePreferences({ ...failedPreferences }));
document.getElementById('open-magpie').addEventListener('click', openMagpiePage);
document.getElementById('open-magpie').addEventListener('auxclick', (event) => {
  event.preventDefault();
  if (event.button === 1) openMagpiePage(event);
});
window.magpie.onSnapshot((snapshot) => {
  if (!snapshot || !Array.isArray(snapshot.cards)) return;
  if (snapshot.connectionVersion !== undefined && snapshot.connectionVersion !== cfg.connectionVersion) return;
  if (!cfg.hasKey && snapshot.cards.length) return;
  if ((Number(snapshot.fetchedAt) || 0) < fetchedAt) return;
  cards = snapshot.cards;
  if (Array.isArray(snapshot.history)) quotaHistory = snapshot.history;
  fetchedAt = Number(snapshot.fetchedAt) || 0;
  lastError = snapshot.error || '';
  if (activePage === 'settings') { renderChrome(); return; }
  const fingerprint = JSON.stringify([cards, quotaHistory, lastError]);
  if (fingerprint !== lastRenderedFingerprint || !fetchedViewRendered) {
    lastRenderedFingerprint = fingerprint;
    fetchedViewRendered = true;
    render();
  } else {
    renderChrome();
    updateResetLabels();
  }
});
window.magpie.onConfig(applyConfig);
$view.addEventListener('focusout', () => {
  if (activePage !== 'settings') setTimeout(() => { if (activePage !== 'settings') render(); }, 0);
});
window.magpie.onCommand((command) => {
  if (command === 'overview' || command === 'settings') setPage(command);
  else if (command === 'refresh') refresh();
});

(async function init() {
  const initialConfig = await window.magpie.loadConfig();
  if ((Number(initialConfig.connectionVersion) || 0) >= cfg.connectionVersion) cfg = { ...cfg, ...initialConfig };
  const snapshot = await window.magpie.getSnapshot();
  if (snapshot && Array.isArray(snapshot.cards)
    && (snapshot.connectionVersion === undefined || snapshot.connectionVersion === cfg.connectionVersion)
    && (Number(snapshot.fetchedAt) || 0) >= fetchedAt && (cfg.hasKey || !snapshot.cards.length)) {
    cards = snapshot.cards;
    quotaHistory = Array.isArray(snapshot.history) ? snapshot.history : [];
    fetchedAt = Number(snapshot.fetchedAt) || 0;
    lastError = snapshot.error || '';
  }
  if (cfg.hasKey) render();
  else setPage('settings');
})();
