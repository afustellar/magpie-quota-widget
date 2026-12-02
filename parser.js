'use strict';

(function (root) {
  function firstOf(object, keys) {
    for (const key of keys) {
      if (object && object[key] !== undefined && object[key] !== null && object[key] !== '') return object[key];
    }
    return null;
  }

  function numeric(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string') return null;
    const normalized = value.trim().replace(/,/g, '').replace(/[^\d.+-]/g, '');
    if (!normalized) return null;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function resetAt(object) {
    const value = firstOf(object, ['resetsAt', 'resetAt', 'resets_at', 'reset', 'renewedAt', 'resetTime']);
    if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
    if (typeof value === 'string') {
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  }

  function startedAt(object) {
    const value = firstOf(object, ['startsAt', 'startAt', 'startedAt', 'starts_at']);
    if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
    if (typeof value === 'string') {
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  }

  function percent(object, used, limit) {
    let value = firstOf(object, ['percent', 'usedPercent', 'used_percent', 'percentage']);
    if (typeof value === 'string' && value.includes('%')) value = numeric(value);
    else value = numeric(value);
    if (value === null) {
      value = numeric(firstOf(object, ['utilization', 'ratio', 'usedRatio']));
      if (value !== null && value <= 1) value *= 100;
    }
    // Magpie Web's /api/usage/quotas uses `used` as a percentage and
    // `amount` as the consumed count (for example, 2.6% and 51.76 / 2000).
    if (value === null && Object.hasOwn(object, 'used')
      && (Object.hasOwn(object, 'amount') || Object.hasOwn(object, 'resetsAt') || Object.hasOwn(object, 'period'))) {
      value = numeric(object.used);
    }
    if (value === null && used !== null && limit !== null && limit > 0) value = used / limit * 100;
    return value === null ? null : Math.max(0, Math.min(100, value));
  }

  function normalizeWindow(window, index) {
    if (!window || typeof window !== 'object') window = { percent: window };
    const used = numeric(firstOf(window, ['amount', 'usedTokens', 'usage', 'consumed', 'usedAmount', 'spent', 'used']));
    const limit = numeric(firstOf(window, ['limit', 'total', 'quota', 'max', 'allocated', 'budget']));
    let remaining = numeric(firstOf(window, ['remaining', 'left', 'available', 'remainingAmount']));
    if (remaining === null && used !== null && limit !== null && limit >= used) remaining = limit - used;
    const pct = percent(window, used, limit);
    const until = resetAt(window);
    const label = firstOf(window, ['name', 'window', 'label', 'title', 'kind', 'period']) || `额度 ${index + 1}`;
    if (pct === null && until === null && used === null && limit === null && remaining === null) return null;
    return {
      label: String(label),
      pct,
      used,
      limit,
      remaining,
      resetAt: until,
      startAt: startedAt(window),
      period: numeric(window.period),
      unit: firstOf(window, ['unit']) === null ? '' : String(window.unit),
      display: firstOf(window, ['display']) === null ? '' : String(window.display),
    };
  }

  function toWindowList(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      return Object.entries(value).map(([name, item]) => (
        item && typeof item === 'object' ? { name, ...item } : { name, percent: item }
      ));
    }
    return [];
  }

  function normalizeCard(card, index) {
    if (!card || typeof card !== 'object') return null;
    const provider = firstOf(card, ['provider', 'slug']);
    const user = firstOf(card, ['user', 'account', 'login']);
    const plan = firstOf(card, ['plan']);
    const id = firstOf(card, ['id', 'key']) || (provider
      ? `${provider}:${user || plan || index}`
      : String(index));
    const name = firstOf(card, ['name', 'title', 'label', 'provider', 'account']) || id;
    const icon = firstOf(card, ['icon']);
    const iconAsset = card.iconAsset && typeof card.iconAsset.src === 'string'
      && card.iconAsset.src.length <= 350000
      && /^data:image\/(?:svg\+xml|png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(card.iconAsset.src)
      ? { src: card.iconAsset.src, mode: card.iconAsset.mode === 'mask' ? 'mask' : 'image' }
      : null;
    const error = firstOf(card, ['error', 'quotaError', 'message']);
    const balance = firstOf(card, ['balance', 'balanceText', 'credit', 'remainingBalance']);
    let windowSource = firstOf(card, ['windows', 'windows0', 'quotas', 'limits', 'usageWindows']);
    const usageData = card.usage;
    if (windowSource === null && Array.isArray(usageData)) windowSource = usageData;
    if (windowSource === null && usageData && typeof usageData === 'object') {
      const nested = firstOf(usageData, ['windows', 'quotas']);
      const isOneWindow = firstOf(usageData, ['percent', 'usedPercent', 'used_percent', 'ratio', 'utilization', 'used', 'usedTokens', 'limit', 'total', 'quota', 'remaining']) !== null;
      windowSource = nested !== null ? nested : isOneWindow ? [usageData] : usageData;
    }
    let windows = toWindowList(windowSource).map(normalizeWindow).filter(Boolean);
    if (!windows.length) {
      const fallback = normalizeWindow(usageData && typeof usageData === 'object' && !Array.isArray(usageData) ? usageData : card, 0);
      if (fallback) windows = [fallback];
    }
    return {
      id: String(id),
      name: String(name),
      provider: provider ? String(provider) : '',
      icon: icon ? String(icon) : '',
      iconAsset,
      user: user ? String(user) : '',
      plan: plan ? String(plan) : '',
      error: error ? String(error) : null,
      balance: balance === null ? null : String(balance),
      windows,
    };
  }

  function normalizeCards(json) {
    if (json && !Array.isArray(json) && typeof json === 'object' && json.data && typeof json.data === 'object') {
      return normalizeCards(json.data);
    }
    let list = null;
    if (Array.isArray(json)) list = json;
    else if (json && Array.isArray(json.cards)) list = json.cards;
    else if (json && Array.isArray(json.quotaCards)) list = json.quotaCards;
    else if (json && Array.isArray(json.providers)) list = json.providers;
    else if (json && typeof json === 'object') {
      const values = Object.values(json).filter((value) => value && typeof value === 'object' && !Array.isArray(value));
      if (values.length && values.every((value) => value.name || value.provider || value.windows || value.quotas || value.error)) {
        list = values;
      }
    }
    return list ? list.map(normalizeCard).filter(Boolean) : [];
  }

  function defaultWindow(card) {
    const windows = card && Array.isArray(card.windows) ? card.windows : [];
    if (!windows.length) return null;
    const fiveHour = windows.find((window) => Number(window.period) === 5 * 60 * 60
      || /^5\s*(?:hours?|hrs?|h|小时)$/i.test(String(window.label || '').trim()));
    if (fiveHour) return fiveHour;
    return [...windows].sort((a, b) => {
      const span = (Number(b.period) || 0) - (Number(a.period) || 0);
      if (span) return span;
      const score = (window) => /month|月/i.test(window.label) ? 3 : /week|周|星期/i.test(window.label) ? 2 : /day|日/i.test(window.label) ? 1 : 0;
      return score(b) - score(a);
    })[0];
  }

  function periodName(label) {
    if (/^5\s*hours?$/i.test(label)) return '5 小时';
    if (/^7\s*days?$/i.test(label)) return '7 天';
    if (/^month(?:ly)?$/i.test(label)) return '本月';
    if (/^week(?:ly)?$/i.test(label)) return '每周';
    return String(label || '额度');
  }

  const api = { normalizeCards, normalizeCard, defaultWindow, periodName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MagpieParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
