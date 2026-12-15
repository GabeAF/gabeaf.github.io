import { prefersDark, loadScript } from './util.js';
import { createListStore, placeSnapshot } from './lists.js';
import { createListsUI } from './lists-ui.js';

/* ---------- Settings (config.js) ---------- */
// Loaded here with a cache-busting query so edits show up immediately,
// and so a typo in config.js can be reported instead of silently ignored.
const configProblem = await loadConfig();
const userCfg = window.ATLAS_CONFIG || {};
const cfg = {
  title: 'World Atlas',
  defaultView: 'globe',
  ...userCfg,
  google: { ...(userCfg.google || {}) },
  lists: { workerUrl: '', maxLists: 50, maxPlaces: 2000, ...(userCfg.lists || {}) }   // saved places and lists (see config.js)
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
const mapEl = $('map'), searchHost = $('search-box'), sidebar = $('sidebar'), noticeEl = $('notice');

document.title = cfg.title;
$('site-title').textContent = cfg.title;

/* ---------- State ---------- */
const params = new URLSearchParams(location.search);
const state = {
  view: params.get('view') || pref('view') || cfg.defaultView,
  style: [params.get('style'), pref('style'), cfg.google.defaultStyle, styles[0].id].find(id => styleById.has(id))
};
if (!['map', 'globe'].includes(state.view)) state.view = 'globe';

let adapter = null, switchSeq = 0;

/* ---------- Saved places and lists ---------- */
// Everything lives in this browser first (js/lists.js); with lists.workerUrl set it is also backed up (worker/lists-worker.js).
const store = createListStore({ workerUrl: cfg.lists.workerUrl, maxLists: cfg.lists.maxLists, maxPlaces: cfg.lists.maxPlaces }).start();

const ui = createListsUI({
  store,
  listHost: $('lists'),
  footerHost: $('lists-footer'),
  // A saved place was clicked in the sidebar: fly there; its card opens on arrival (the same as picking a search result).
  onOpenPlace: it => {
    sidebar.classList.remove('open');
    adapter?.flyTo?.({ id: it.placeId, name: it.name, address: it.address, lat: it.lat, lng: it.lng, viewport: null });
  },
  onFitList: id => {
    sidebar.classList.remove('open');
    adapter?.fitAll?.(store.getItems(id), { animate: true });
  },
  notify: msg => notice(msg)
});

// What the place card needs for its + and star buttons.
const listsApi = {
  snapshot: placeSnapshot,
  isSaved: id => store.isSaved(id),
  isFavorite: id => store.isFavorite(id),
  toggleFavorite: snap => {
    try { return store.toggleFavorite(snap); }
    catch (err) { notice(err.message || String(err), { error: true }); return null; }
  },
  openPicker: (anchor, snap) => ui.openPicker(anchor, snap),
  // the ribbons, note and links shown on the card (note and links belong to the place, whichever lists it is in)
  bookmarks: id => store.bookmarks(id),
  getNote: id => store.getNote(id),
  setNote: (id, text) => store.setPlaceNote(id, text),
  getSources: id => store.getSources(id),
  addSource: (id, url) => store.addSource(id, url),       // throws a readable message if the link is not usable
  removeSource: (id, url) => store.removeSource(id, url),
  subscribe: fn => store.on('change', fn)
};

// Pins on the map follow the lists (and which lists are switched on).
store.on('change', () => adapter?.setPins(store.pins()));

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

/* ---------- View / style switching ---------- */
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
  if (state.view === b.dataset.view) return;
  state.view = b.dataset.view; savePref('view', state.view); activate();
}));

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

function updateButtons() {
  document.querySelectorAll('[data-view]').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
  styleSeg.hidden = styles.length < 2;
  styleSeg.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.style === state.style)));
}

async function activate(extraNote) {
  const seq = ++switchSeq;
  const style = styleById.get(state.style);

  if (adapter) { try { adapter.destroy(); } catch (e) { console.warn(e); } adapter = null; }
  mapEl.replaceChildren();
  document.body.classList.toggle('grid', Boolean(style.grid));   // HUD grid overlay: only on styles that ask for it
  document.body.classList.toggle('paper', Boolean(style.paper)); // wrinkled-paper overlay
  // `paper: 'images/my-paper.jpg'` uses your own image instead of the built-in texture.
  if (typeof style.paper === 'string') {
    document.body.style.setProperty('--paper-texture', `url("${style.paper.replace(/["\\]/g, '')}")`);
    document.body.style.setProperty('--paper-size', 'cover');
  } else {
    document.body.style.removeProperty('--paper-texture');
    document.body.style.removeProperty('--paper-size');
  }
  updateButtons();

  if (!cfg.google.apiKey) {
    notice([extraNote, 'No Google Maps API key in config.js yet.'].filter(Boolean).join(' '), { error: true, persist: true });
    return;
  }

  const container = document.createElement('div');
  container.className = `map-canvas view-${state.view}`;
  mapEl.appendChild(container);
  notice('Loading Google Maps…', { persist: true });

  try {
    const mod = await import('./providers/google.js');
    const a = await mod.create(container, {
      view: state.view,
      config: cfg,
      style,
      dark: style.scheme === 'dark' ? true : style.scheme === 'light' ? false : prefersDark(),
      lists: listsApi,
      onError: msg => { if (seq === switchSeq) notice(msg, { error: true, persist: true }); }
    });
    if (seq !== switchSeq) { a.destroy(); return; }   // the person switched again meanwhile
    adapter = a;
    const pins = store.pins();
    adapter.setPins(pins);
    adapter.fitAll(pins);
    extraNote ? notice(extraNote, { error: true }) : hideNotice();
    mountSearch(mod);
  } catch (err) {
    if (seq !== switchSeq) return;
    console.error(err);
    container.remove();
    notice(`Google Maps couldn't load (${err.message}).`, { error: true, persist: true });
  }
}

/* ---------- Place search (Google) ---------- */
// The search box is created once, after Google has loaded. Picking a result flies the current map there.
let searchMounted = false;
function mountSearch(mod) {
  if (searchMounted) return;
  searchMounted = true;
  mod.createSearch(searchHost, {
    onPick: place => {
      sidebar.classList.remove('open');
      adapter?.flyTo?.(place);
    }
  }).catch(err => {
    searchMounted = false;
    console.warn('Search unavailable:', err);
    const box = searchHost.querySelector('input');
    if (box) { box.placeholder = 'Search unavailable'; box.title = String(err.message || err); }
  });
}

/* ---------- Mobile sidebar ---------- */
$('open-sidebar').addEventListener('click', () => sidebar.classList.add('open'));
$('close-sidebar').addEventListener('click', () => sidebar.classList.remove('open'));

/* ---------- Start ---------- */
if (configProblem) console.error(configProblem);
activate(configProblem);

/* ---------- Preferences (per browser, optional) ---------- */
function pref(k) { try { return localStorage.getItem('atlas.' + k); } catch { return null; } }
function savePref(k, v) { try { localStorage.setItem('atlas.' + k, v); } catch { /* ignore */ } }
