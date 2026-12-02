'use strict';

(function (root) {
  const paths = {
    overview: '<path d="M4 19v-5m5 5V9m5 10V5m5 14V3"/>',
    suppliers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 10 9 5 9-5M3 18l9 5 9-5"/>',
    settings: '<path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z"/><path d="m19.4 15.4 1.1 1.9-2.2 2.2-1.9-1.1a8 8 0 0 1-1.7.7l-.6 2.1h-3.2l-.6-2.1a8 8 0 0 1-1.7-.7l-1.9 1.1-2.2-2.2 1.1-1.9a8 8 0 0 1-.7-1.7l-2.1-.6v-3.2l2.1-.6a8 8 0 0 1 .7-1.7L4.5 6.7l2.2-2.2 1.9 1.1a8 8 0 0 1 1.7-.7l.6-2.1h3.2l.6 2.1a8 8 0 0 1 1.7.7l1.9-1.1 2.2 2.2-1.1 1.9a8 8 0 0 1 .7 1.7l2.1.6v3.2l-2.1.6a8 8 0 0 1-.7 1.7Z"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.1 6.6M20 4v7h-7"/>',
    window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18m-12 4h8m-8 4h5"/>',
    externalLink: '<path d="M14 3h7v7m0-7L10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
    pin: '<path d="m16 3 5 5-2.5 1-3.3 3.3.3 4.2-1.3 1.3-4.2-4.2L4 20l6.2-6.2L6 9.6l1.3-1.3 4.2.3L14.8 5 16 3Z"/>',
    pinOff: '<path d="m16 3 5 5-2.5 1-3.3 3.3.3 4.2-1.3 1.3-4.2-4.2L4 20l6.2-6.2L6 9.6l1.3-1.3 4.2.3L14.8 5 16 3Z"/><path d="M3 3l18 18"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    exit: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M14 7l5 5-5 5m5-5H8"/>',
    more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
    chevronLeft: '<path d="m15 5-7 7 7 7"/>',
    chevronRight: '<path d="m9 5 7 7-7 7"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    close: '<path d="M5 5 19 19M19 5 5 19"/>',
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
    restore: '<path d="M8 5h11v11M5 8h11v11H5z"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 2 2-2 2 1.5 1.5-2 2L17 10l-3 3"/>',
    chart: '<path d="M3 19V5m0 14h18M7 15l4-4 3 2 6-7"/>',
    alert: '<path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="m3 3 18 18M10 6.2A12 12 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3.3 3.7M6 7.7C3.4 9.3 2 12 2 12s3.5 6 10 6c1.3 0 2.5-.2 3.5-.6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    power: '<path d="M12 3v8m-5-6a9 9 0 1 0 10 0"/>',
    shield: '<path d="M12 2 20 5v6c0 5-3.3 8.5-8 11-4.7-2.5-8-6-8-11V5l8-3Z"/><path d="m9 12 2 2 4-4"/>',
    mountain: '<path d="m2 20 5-14 3 8 3-12 5 18H2Z" fill="#087CFF" stroke="none"/><path d="m8 20 4-18 6 18H8Z" fill="#164AFF" stroke="none"/><path d="m16 20 3-10 3 10h-6Z" fill="#15C5EF" stroke="none"/>',
    stack: '<path d="m12 2 9 5-9 5-9-5 9-5Zm-9 10 9 5 9-5M3 17l9 5 9-5"/>',
    cube: '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5m-9 5v10"/>',
    chatgpt: '<path d="M12 3c3-1 6 1 6.7 3.5 2.8 1.2 3.7 4.8 2.2 7.1.3 3.1-2.1 5.6-5 5.8-2 2.3-5.5 2.1-7.5.2-3 .1-5.2-2.5-5.1-5.4-1.5-2.3-1-5.8 1.2-7.4.4-2.9 3.4-4.6 6.4-3.8Z"/><path d="m8 8 8 4-7 4m7-9-1 9m-9-5 9-4"/>',
    trae: '<path d="M24 20.5H3.5V17H0V3.5h24ZM3.5 17h17V7h-17Zm8.5-5-2.5 2.5L7 12l2.5-2.5Zm7 0-2.5 2.5L14 12l2.5-2.5z" fill="currentColor" stroke="none"/>',
  };

  function icon(name, className = '') {
    return `<svg class="ui-icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
  }

  function supplier(card, index = 0) {
    const name = [card && card.provider, card && card.name].filter(Boolean).join(' ').toLowerCase();
    let kind = index % 2 ? 'stack' : 'cube';
    let tone = `tone-${index % 4}`;
    if (/volc|ark|火山/.test(name)) { kind = 'mountain'; tone = 'tone-ark'; }
    else if (/chatgpt|openai/.test(name)) { kind = 'chatgpt'; tone = 'tone-chatgpt'; }
    else if (/trae/.test(name)) { kind = 'trae'; }
    const asset = card && card.iconAsset;
    if (asset && typeof asset.src === 'string'
      && /^data:image\/(?:svg\+xml|png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(asset.src)) {
      const logo = asset.mode === 'mask'
        ? `<span class="magpie-logo magpie-logo-mask" style="-webkit-mask-image:url(${asset.src});mask-image:url(${asset.src})"></span>`
        : `<img class="magpie-logo" src="${asset.src}" alt="">`;
      return `<span class="provider-symbol ${tone}" aria-hidden="true">${logo}</span>`;
    }
    return `<span class="provider-symbol ${tone}" aria-hidden="true">${kind === 'chatgpt' ? `<img class="provider-logo" src="${root.magpieAssetBase || ''}openai-blossom.svg" alt="">` : icon(kind)}</span>`;
  }

  const api = { icon, supplier };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MagpieIcons = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
