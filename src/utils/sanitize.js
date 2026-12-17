/**
 * HUB_POSTS_ICODE — Zero-XSS Sanitization & Safe DOM Utilities
 * Never passes untrusted strings to innerHTML. Uses textContent and allowlisted URL checks.
 */

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '/': '&#x2F;',
});

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'/]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Validates that a URL uses https: (or http: only for localhost dev) and blocks javascript:/data: XSS vectors.
 */
export function isSafeHttpUrl(rawUrl, { allowBlob = false, allowLocalHttp = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (allowBlob && trimmed.startsWith('blob:')) return true;

  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === 'https:') return true;
    if (
      allowLocalHttp &&
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Safe DOM element builder. Automatically assigns text via textContent to prevent XSS.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') {
      node.className = String(val);
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dKey, dVal] of Object.entries(val)) {
        node.dataset[dKey] = String(dVal);
      }
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'href' || key === 'src') {
      if (isSafeHttpUrl(String(val), { allowBlob: key === 'src', allowLocalHttp: true })) {
        node.setAttribute(key, String(val));
      }
    } else if (typeof val === 'boolean') {
      if (val) node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(val));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * Redacts sensitive headers/tokens before storing or displaying in the Audit Log.
 */
export function redactHeaders(headers = {}) {
  const sensitive = new Set(['authorization', 'x-csrf-token', 'cookie', 'set-cookie', 'x-api-key']);
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = sensitive.has(k.toLowerCase()) ? '[REDACTED]' : String(v);
  }
  return out;
}
