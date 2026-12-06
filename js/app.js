import { PROVIDERS, FALLBACK_ORDER } from './providers/index.js';
import { escapeHtml, safeUrl, slugify, wrapLng, prefersDark, loadScript } from './util.js';

// Colors assigned to categories in alphabetical order.
const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
                 '#0fa3b1', '#f032e6', '#9a6324', '#808000', '#000075'];

/* ---------- Settings (config.js) ---------- */
// Loaded here with a cache-busting query so edits show up immediately,
// and so a typo in config.js can be reported instead of silently ignored.
const configProblem = await loadConfig();
const userCfg = window.ATLAS_CONFIG || {};
const cfg = {
  title: 'World Atlas',
  defaultProvider: 'google',
  defaultView: 'globe',
  ...userCfg,
  google: { ...(userCfg.google || {}) }
};
cfg.google.apiKey = String(cfg.google.apiKey || '').trim();

/* ---------- Map styles (config.js: google.styles) ---------- */
// Falls back to a single style built from the old google.mapId setting.
const styles = (Array.isArray(cfg.google.styles) ? cfg.google.styles : [])
  .filter(s => s && s.id && s.mapId)
  .map(s => ({ overlays: true, scheme: 'auto', name: s.id, ...s, id: String(s.id) }));
if (!styles.length) styles.push({ id: 'default', name: 'Default', mapId: cfg.google.mapId || 'DEMO_MAP_ID', scheme: 'auto', overlays: true });
const styleById = new Map(styles.map(s => [s.id, s]));

async function loadConfig() {
  let syntaxError = null;
  const onError = e => {
    if (e.filename && e.filename.includes('config.js')) {
      syntaxError = `${e.message} (line ${e.lineno})`;
      e.preventDefault();
    }
  };
  window.addEventListener('error', onError);
  try {
    await loadScript('config.js?v=' + Date.now());
  } catch {
    return 'config.js could not be found next to index.html, so default settings are in use.';
  } finally {
    window.removeEventListener('error', onError);
  }
  if (syntaxError) {
    return `config.js has a typo, so its settings were ignored: ${syntaxError}. ` +
      'Check for a missing quote or comma, or curly “smart” quotes around your key.';
  }
  if (!window.ATLAS_CONFIG) return 'config.js loaded but did not set window.ATLAS_CONFIG, so default settings are in use.';
  return null;
}

const $ = id => document.getElementById(id);
const mapEl = $('map'), listEl = $('poi-list'), searchEl = $('search'),
      filtersEl = $('filters'), countEl = $('count'), sidebar = $('sidebar'),
      noticeEl = $('notice'), cardEl = $('card'), cardBody = $('card-body'),
      pickBtn = $('pick-btn');

document.title = cfg.title;
$('site-title').textContent = cfg.title;

/* ---------- State ---------- */
const params = new URLSearchParams(location.search);
const state = {
  provider: params.get('provider') || pref('provider') || cfg.defaultProvider,
  view: params.get('view') || pref('view') || cfg.defaultView,
  style: [params.get('style'), pref('style'), cfg.google.defaultStyle, styles[0].id].find(id => styleById.has(id)),
  selectedId: null,
  picking: false
};
if (!PROVIDERS[state.provider]) state.provider = FALLBACK_ORDER[0];
if (!['map', 'globe'].includes(state.view)) state.view = 'globe';

const failed = new Set();     // providers that errored this session
let adapter = null, activeProvider = null, switchSeq = 0;

/* ---------- Load data ---------- */
let raw;
try {
  const res = await fetch('points.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  raw = await res.json();
  if (!Array.isArray(raw)) throw new Error('points.json must contain a [ list ] of places');
} catch (err) {
  console.error(err);
  listEl.innerHTML = '<li class="empty">Could not load points.json (' + escapeHtml(err.message) + '). ' +
    'If you opened index.html straight from your disk, run a local server instead (see README).</li>';
  throw err;
}

const valid = raw.filter((p, i) => {
  const ok = p && typeof p.lat === 'number' && typeof p.lng === 'number' && p.name &&
             Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
  if (!ok) console.warn('Skipping invalid point at index ' + i, p);
  return ok;
});

const categories = [...new Set(valid.map(p => p.category || 'Other'))].sort();
const colorOf = Object.fromEntries(categories.map((c, i) => [c, PALETTE[i % PALETTE.length]]));
const activeCats = new Set(categories);

const usedIds = new Set();
const points = valid.map((p, i) => {
  let id = slugify(p.id) || slugify(p.name) || 'point-' + i;
  while (usedIds.has(id)) id += '-' + i;
  usedIds.add(id);
  const cat = p.category || 'Other';
  return {
    id, cat, color: colorOf[cat], name: String(p.name), lat: p.lat, lng: p.lng, data: p,
    text: [p.name, p.description, cat, (p.tags || []).join(' ')].join(' ').toLowerCase()
  };
});
const byId = new Map(points.map(p => [p.id, p]));

/* ---------- Sidebar: filters, search, list ---------- */
categories.forEach(cat => {
  const label = document.createElement('label');
  label.className = 'filter-chip';
  label.innerHTML = `<input type="checkbox" checked><span class="dot" style="background:${colorOf[cat]}"></span>${escapeHtml(cat)}`;
  label.querySelector('input').addEventListener('change', e => {
    e.target.checked ? activeCats.add(cat) : activeCats.delete(cat);
    renderList();
  });
  filtersEl.appendChild(label);
});
searchEl.addEventListener('input', renderList);

function visiblePoints() {
  const q = searchEl.value.trim().toLowerCase();
  return points.filter(p => activeCats.has(p.cat) && (!q || p.text.includes(q)));
}

function renderList() {
  const visible = visiblePoints();
  listEl.innerHTML = '';
  [...visible].sort((a, b) => a.name.localeCompare(b.name)).forEach(p => {
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.dataset.id = p.id;
    li.classList.toggle('selected', p.id === state.selectedId);
    li.innerHTML = `<span class="dot" style="background:${p.color}"></span>
      <div><div class="name">${escapeHtml(p.name)}</div><div class="cat">${escapeHtml(p.cat)}</div></div>`;
    li.addEventListener('click', () => selectPlace(p.id, { fly: true }));
    li.addEventListener('keydown', ev => { if (ev.key === 'Enter') selectPlace(p.id, { fly: true }); });
    listEl.appendChild(li);
  });
  if (!visible.length) listEl.innerHTML = '<li class="empty">No places match.</li>';
  countEl.textContent = `${visible.length} of ${points.length} places`;

  const ids = new Set(visible.map(p => p.id));
  adapter?.setVisible(ids);
  if (state.selectedId && !ids.has(state.selectedId)) closeCard();
}

/* ---------- Selection + detail card ---------- */
function selectPlace(id, { fly = false } = {}) {
  const p = byId.get(id);
  if (!p) return;
  if (state.picking) return;          // clicks place pins, not select, while picking
  state.selectedId = id;
  sidebar.classList.remove('open');
  showCard(placeHtml(p));
  history.replaceState(null, '', location.pathname + location.search + '#' + id);
  listEl.querySelectorAll('li').forEach(li => li.classList.toggle('selected', li.dataset.id === id));
  if (fly) adapter?.focus(id);
}

function placeHtml(p) {
  const d = p.data;
  let html = `<h3>${escapeHtml(p.name)}</h3><span class="tag" style="background:${p.color}">${escapeHtml(p.cat)}</span>`;
  if (d.image && safeUrl(d.image)) html += `<img src="${escapeHtml(d.image)}" alt="${escapeHtml(p.name)}" loading="lazy">`;
  if (d.description) html += `<p>${escapeHtml(d.description)}</p>`;
  if (d.link && safeUrl(d.link)) html += `<p><a href="${escapeHtml(d.link)}" target="_blank" rel="noopener">Learn more →</a></p>`;
  html += `<p class="coords">${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}</p>`;
  return html;
}

function showCard(html) { cardBody.innerHTML = html; cardEl.hidden = false; }

function closeCard() {
  cardEl.hidden = true;
  if (state.selectedId) {
    state.selectedId = null;
    history.replaceState(null, '', location.pathname + location.search);
    listEl.querySelectorAll('li.selected').forEach(li => li.classList.remove('selected'));
  }
}
$('card-close').addEventListener('click', closeCard);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !cardEl.hidden) closeCard(); });

/* ---------- Coordinate picker ---------- */
pickBtn.addEventListener('click', () => setPicking(!state.picking));

function setPicking(on) {
  state.picking = on;
  pickBtn.setAttribute('aria-pressed', String(on));
  pickBtn.textContent = on ? '📍 Click the map… (click to stop)' : '📍 Pick coordinates';
  document.body.classList.toggle('picking', on);
  sidebar.classList.remove('open');
  if (on) { closeCard(); notice('Click anywhere on the map to get its coordinates.'); }
}

function onMapClick({ lat, lng }) {
  if (!state.picking) return;
  lng = wrapLng(lng);
  const snippet = JSON.stringify({
    id: 'new-place', name: 'New place',
    lat: +lat.toFixed(5), lng: +lng.toFixed(5),
    category: categories[0] || 'Other', description: ''
  }, null, 2);
  showCard(`<h3>${lat.toFixed(5)}, ${lng.toFixed(5)}</h3>
    <p>Paste this into <code>points.json</code>:</p>
    <pre>${escapeHtml(snippet)}</pre>
    <button type="button" class="copy-btn">Copy JSON</button>`);
  const btn = cardBody.querySelector('.copy-btn');
  btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(snippet + ','); btn.textContent = 'Copied!'; }
    catch { btn.textContent = 'Copy failed: select the text instead'; }
  });
}

/* ---------- Notices ---------- */
let noticeTimer;
function notice(msg, { error = false, persist = false } = {}) {
  clearTimeout(noticeTimer);
  noticeEl.textContent = msg;
  noticeEl.classList.toggle('error', error);
  noticeEl.hidden = false;
  if (!persist) noticeTimer = setTimeout(() => { noticeEl.hidden = true; }, error ? 9000 : 5000);
}
function hideNotice() { clearTimeout(noticeTimer); noticeEl.hidden = true; }

/* ---------- Provider / view switching ---------- */
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
  if (state.view === b.dataset.view) return;
  state.view = b.dataset.view; savePref('view', state.view); activate();
}));
document.querySelectorAll('[data-provider]').forEach(b => {
  const missing = PROVIDERS[b.dataset.provider]?.missing(cfg);
  if (missing) { b.disabled = true; b.title = missing; }
  b.addEventListener('click', () => {
    if (state.provider === b.dataset.provider && activeProvider === state.provider) return;
    state.provider = b.dataset.provider; savePref('provider', state.provider);
    failed.delete(state.provider);    // let the person retry a source that failed earlier
    activate();
  });
});

/* ---------- Style switcher ---------- */
const styleSeg = $('style-seg');
if (styles.length > 1) {
  for (const s of styles) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.style = s.id;
    b.textContent = s.name;
    b.title = s.scheme === 'dark' ? 'Dark only' : s.scheme === 'light' ? 'Light only' : 'Follows your system, with Google\'s dark/light control';
    b.addEventListener('click', () => {
      if (state.style === s.id) return;
      state.style = s.id; savePref('style', s.id); activate();
    });
    styleSeg.appendChild(b);
  }
}

function usable(key) {
  const p = PROVIDERS[key];
  return p && !failed.has(key) && !p.missing(cfg) && p.views.includes(state.view);
}

/** Pick the provider to show, plus an explanation if it isn't the one requested. */
function resolveProvider() {
  const want = state.provider;
  if (usable(want)) return { key: want };
  const p = PROVIDERS[want];
  // A failed load already explains itself in the message passed to activate().
  const reason = failed.has(want) ? null : (p.missing(cfg) || `${p.label} doesn't offer this view`);
  const key = FALLBACK_ORDER.find(k => k !== want && usable(k));
  if (!key) return { key, note: reason || 'No other map source is available.' };
  const label = PROVIDERS[key].label;
  return { key, note: reason ? `${reason}, so you're seeing ${label}.` : `Showing ${label} instead.` };
}

function updateButtons() {
  document.querySelectorAll('[data-view]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  document.querySelectorAll('[data-provider]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.provider === activeProvider)));
  // Styles are Google Map IDs, so the switcher only shows while Google is on screen.
  styleSeg.hidden = !(styles.length > 1 && activeProvider === 'google');
  styleSeg.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.style === state.style)));
}

async function activate(extraNote) {
  const seq = ++switchSeq;
  const { key, note } = resolveProvider();
  const message = [extraNote, note].filter(Boolean).join(' ');

  if (adapter) { try { adapter.destroy(); } catch (e) { console.warn(e); } adapter = null; }
  mapEl.replaceChildren();
  activeProvider = key || null;
  updateButtons();

  if (!key) { notice(message || 'No map source is available.', { error: true, persist: true }); return; }

  const container = document.createElement('div');
  container.className = `map-canvas provider-${key} view-${state.view}`;
  mapEl.appendChild(container);
  notice(`Loading ${PROVIDERS[key].label}…`, { persist: true });

  const style = styleById.get(state.style);
  try {
    const mod = await PROVIDERS[key].load();
    const a = await mod.create(container, {
      view: state.view,
      points,
      config: cfg,
      style,
      dark: style.scheme === 'dark' ? true : style.scheme === 'light' ? false : prefersDark(),
      onSelect: id => selectPlace(id),
      onMapClick,
      onError: msg => {
        if (seq !== switchSeq) return;
        failed.add(key);
        activate(msg);
      }
    });
    if (seq !== switchSeq) { a.destroy(); return; }   // the person switched again meanwhile
    adapter = a;
    const visible = visiblePoints();
    adapter.setVisible(new Set(visible.map(p => p.id)));
    if (state.selectedId) adapter.focus(state.selectedId);
    else adapter.fitAll(visible.length ? visible : points);
    message ? notice(message, { error: Boolean(extraNote) }) : hideNotice();
  } catch (err) {
    if (seq !== switchSeq) return;
    console.error(err);
    failed.add(key);
    container.remove();
    activate(`${PROVIDERS[key].label} couldn't load (${err.message}).`);
  }
}

/* ---------- Mobile sidebar ---------- */
$('open-sidebar').addEventListener('click', () => sidebar.classList.add('open'));
$('close-sidebar').addEventListener('click', () => sidebar.classList.remove('open'));

/* ---------- Start ---------- */
renderList();
const fromHash = decodeURIComponent(location.hash.slice(1));
if (byId.has(fromHash)) selectPlace(fromHash);
if (configProblem) console.error(configProblem);
activate(configProblem);

// Follow #place links clicked or typed while the page is already open.
window.addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (byId.has(id) && id !== state.selectedId) {
    if (state.picking) setPicking(false);
    selectPlace(id, { fly: true });
  }
});

/* ---------- Preferences (per browser, optional) ---------- */
function pref(k) { try { return localStorage.getItem('atlas.' + k); } catch { return null; } }
function savePref(k, v) { try { localStorage.setItem('atlas.' + k, v); } catch { /* ignore */ } }
