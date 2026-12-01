// Small shared helpers used by the app and the map providers.

const scriptCache = new Map();

/** Load a classic <script> once; resolves when it has executed. */
export function loadScript(src, attrs = {}) {
  if (scriptCache.has(src)) return scriptCache.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    s.onload = () => resolve();
    s.onerror = () => {
      scriptCache.delete(src);
      s.remove();
      reject(new Error('could not download ' + new URL(src).host));
    };
    document.head.appendChild(s);
  });
  scriptCache.set(src, p);
  return p;
}

/** Load a stylesheet once; resolves when applied (or after 5 s, so a slow CDN can't block the map). */
export function loadCss(href) {
  if (document.querySelector(`link[href="${href}"]`)) return Promise.resolve();
  return new Promise(resolve => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    l.onload = l.onerror = () => resolve();
    setTimeout(resolve, 5000);
    document.head.appendChild(l);
  });
}

/** Geographic midpoint of a set of {lat,lng} (handles the antimeridian). */
export function centerOf(points) {
  if (!points.length) return { lat: 20, lng: 0 };
  let x = 0, y = 0, z = 0;
  for (const p of points) {
    const la = p.lat * Math.PI / 180, lo = p.lng * Math.PI / 180;
    x += Math.cos(la) * Math.cos(lo);
    y += Math.cos(la) * Math.sin(lo);
    z += Math.sin(la);
  }
  const n = points.length;
  x /= n; y /= n; z /= n;
  const lng = Math.atan2(y, x) * 180 / Math.PI;
  const lat = Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI;
  return { lat, lng };
}

/** Bounding box as {south, west, north, east}. */
export function boundsOf(points) {
  return points.reduce((b, p) => ({
    south: Math.min(b.south, p.lat), north: Math.max(b.north, p.lat),
    west: Math.min(b.west, p.lng), east: Math.max(b.east, p.lng)
  }), { south: 90, north: -90, west: 180, east: -180 });
}

export function wrapLng(lng) {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export function prefersDark() {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function safeUrl(u) {
  try { return ['http:', 'https:'].includes(new URL(u, location.href).protocol); }
  catch { return false; }
}

export function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD')
    .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
