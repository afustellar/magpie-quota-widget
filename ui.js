'use strict';

(function (root) {
  const key = (node) => node.nodeType === 1 ? node.id || node.getAttribute('data-ui-key') || '' : '';
  const compatible = (a, b) => a && a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b);

  // Keep existing controls in the document so refreshes do not close native
  // select popups, reset keyboard focus, or discard an in-progress selection.
  function syncNode(current, next, options) {
    if (current.nodeType !== 1) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
      return;
    }
    if (current.tagName === 'SELECT' && current.ownerDocument.activeElement === current) return;
    for (const attribute of Array.from(current.attributes)) {
      if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
    }
    for (const attribute of Array.from(next.attributes)) {
      if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
    }
    if (options.preserveChildren && current.matches(options.preserveChildren)) return;
    syncChildren(current, next, options);
    if (current.tagName === 'SELECT' && current.value !== next.value) current.value = next.value;
  }

  function syncChildren(host, next, options) {
    const keyed = new Map(Array.from(host.childNodes).filter(key).map((node) => [key(node), node]));
    let cursor = host.firstChild;
    for (const fresh of Array.from(next.childNodes)) {
      const candidate = key(fresh) ? keyed.get(key(fresh)) : cursor;
      let current;
      if (compatible(candidate, fresh)) {
        current = candidate;
        if (current !== cursor) host.insertBefore(current, cursor);
        syncNode(current, fresh, options);
      } else {
        current = fresh.cloneNode(true);
        host.insertBefore(current, cursor);
      }
      keyed.delete(key(fresh));
      cursor = current.nextSibling;
    }
    while (cursor) {
      const nextNode = cursor.nextSibling;
      host.removeChild(cursor);
      cursor = nextNode;
    }
  }

  function patchContent(host, html, options = {}) {
    const template = host.ownerDocument.createElement('template');
    template.innerHTML = html;
    syncChildren(host, template.content, options);
  }

  const api = { patchContent };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MagpieUi = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
