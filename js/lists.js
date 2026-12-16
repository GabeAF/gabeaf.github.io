/*
 * Saved places and lists (the "+" and star buttons on the place card).
 *
 * LOCAL-FIRST: everything is kept in this browser (localStorage) and the UI reads only from here, so it is instant and works
 * offline. With `workerUrl` set, changes are also backed up through the lists Worker (worker/lists-worker.js) under an ANONYMOUS
 * DEVICE IDENTITY: a random id + secret created in this browser (the Worker keeps only a hash of the secret). No sign-in.
 *
 * MERGING (this is also what a later "sign in" will use to merge a device's lists into an account):
 *   - every list and every saved place is a record with `updatedAt` (ms); when two copies of a record meet, the newer one wins
 *   - a delete is a record too (`deletedAt` set) so it travels to the other copies instead of being "forgotten"
 *   - records changed locally are remembered as dirty until the Worker has acknowledged them
 *
 * Data model (what is stored per saved place is a SNAPSHOT, so a list renders without any Places API call):
 *   list = { id, name, color, emoji, kind ('favorites' | ''), sort, createdAt, updatedAt, deletedAt }
 *   item = { listId, placeId, name, lat, lng, address, type, note, sources, addedAt, updatedAt, deletedAt }     key = listId|placeId
 *
 * NOTE AND SOURCES BELONG TO THE PLACE, not to one list: they are written to every list-entry of the place (so the Worker needs no
 * new table) and read back from the most recently changed entry. `sources` = [{ url, platform, kind }] (see parseSource).
 */

export const FAVORITES_ID = 'favorites';
export const LIST_COLORS = ['#e6194b', '#f58231', '#f4b400', '#3cb44b', '#0fa3b1', '#4363d8', '#911eb4', '#f032e6', '#9a6324', '#5f6368'];
const DEFAULT_COLOR = LIST_COLORS[5];
const FAVORITES_COLOR = '#f4b400';
const NAME_MAX = 60, NOTE_MAX = 500, FIELD_MAX = 200, SOURCES_MAX = 8, SOURCE_URL_MAX = 300;
const DOC_KEY = 'atlas.lists.v1', DEVICE_KEY = 'atlas.device.v1', HIDDEN_KEY = 'atlas.lists.hidden', BACKUP_KEY = 'atlas.lists.backup';
const BATCH = 40;                     // records sent per request
const FUTURE_SLACK_MS = 10 * 60 * 1000;   // a record dated further ahead than this is clamped (a wrong clock must not win forever)
const TOMBSTONE_KEEP_MS = 90 * 24 * 3600 * 1000;

/* ---------- small helpers ---------- */
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const clip = (v, max) => String(v ?? '').slice(0, max);
const emojiClip = v => [...String(v ?? '').trim()].slice(0, 4).join('');
const keyOf = (listId, placeId) => listId + '|' + placeId;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/, PLACE_RE = /^[A-Za-z0-9_-]{1,200}$/;

/* ---------- social links ("Source(s)" on the place card) ---------- */
const PLATFORMS = ['instagram', 'tiktok', 'youtube', 'facebook', 'twitter', 'reddit', 'bluesky'];
export const PLATFORM_NAMES = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', twitter: 'X', reddit: 'Reddit', bluesky: 'Bluesky', link: 'Link' };

/**
 * Reads a pasted link: which platform it is, and whether it points at an ACCOUNT (a profile / channel / page / subreddit) or a POST
 * (one post, reel, video, tweet...). Anything else is a plain 'link'. Returns { url, platform, kind, label } or null if it is not a web link.
 */
export function parseSource(input) {
  let text = String(input ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'https://' + text;
  let u;
  try { u = new URL(text); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null;
  u.protocol = 'https:'; u.hash = '';
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|web|touch)\./, '');
  const seg = u.pathname.split('/').filter(Boolean).map(x => decodeURIComponent(x.replace(/%(?![0-9a-f]{2})/gi, '%25')));
  const first = (seg[0] || '').toLowerCase(), second = (seg[1] || '').toLowerCase();
  let platform = 'link', kind = 'link', label = host;
  const is = (...hosts) => hosts.some(h => host === h || host.endsWith('.' + h));

  if (is('instagram.com', 'instagr.am')) {
    platform = 'instagram';
    if (['p', 'reel', 'reels', 'tv', 'stories'].includes(first) && seg.length > 1) { kind = 'post'; label = 'Instagram post'; }
    else if (seg.length && !['explore', 'accounts', 'direct', 'about', 'developer'].includes(first)) { kind = 'account'; label = '@' + seg[0]; }
  } else if (is('tiktok.com')) {
    platform = 'tiktok';
    if (host.split('.')[0] === 'vm' || host.split('.')[0] === 'vt' || first === 't') { kind = 'post'; label = 'TikTok post'; }
    else if (first.startsWith('@')) { kind = ['video', 'photo'].includes(second) ? 'post' : 'account'; label = kind === 'post' ? 'TikTok post' : seg[0]; }
  } else if (is('youtube.com', 'youtu.be', 'youtube-nocookie.com')) {
    platform = 'youtube';
    if (host === 'youtu.be' || ['watch', 'shorts', 'live', 'embed', 'playlist', 'clip'].includes(first)) { kind = 'post'; label = 'YouTube video'; }
    else if (first.startsWith('@') || ['channel', 'c', 'user'].includes(first)) { kind = 'account'; label = first.startsWith('@') ? seg[0] : (seg[1] || 'YouTube channel'); }
  } else if (is('facebook.com', 'fb.com', 'fb.watch', 'fb.me')) {
    platform = 'facebook';
    if (host === 'fb.watch') { kind = 'post'; label = 'Facebook video'; }
    else if (['watch', 'reel', 'reels', 'photo', 'photo.php', 'permalink.php', 'story.php', 'share', 'video', 'videos', 'photos'].includes(first)
      || ['posts', 'videos', 'photos', 'reel', 'reels'].includes(second)) { kind = 'post'; label = 'Facebook post'; }
    else if (first === 'profile.php' || (seg.length && !['sharer', 'sharer.php', 'login', 'dialog', 'help', 'policies', 'events', 'marketplace'].includes(first))) { kind = 'account'; label = seg[0] === 'profile.php' ? 'Facebook profile' : seg[0]; }
  } else if (is('twitter.com', 'x.com', 't.co')) {
    platform = 'twitter';
    if (second === 'status' || second === 'statuses' || host === 't.co') { kind = 'post'; label = 'X post'; }
    else if (seg.length && !['i', 'home', 'explore', 'search', 'intent', 'share', 'hashtag', 'settings', 'login'].includes(first)) { kind = 'account'; label = '@' + seg[0]; }
  } else if (is('reddit.com', 'redd.it')) {
    platform = 'reddit';
    if (host === 'redd.it' || seg.includes('comments') || seg[2] === 's' || first === 'gallery') { kind = 'post'; label = 'Reddit post'; }
    else if (['r', 'u', 'user'].includes(first) && seg[1]) { kind = 'account'; label = `${first === 'r' ? 'r' : 'u'}/${seg[1]}`; }
  } else if (is('bsky.app')) {
    platform = 'bluesky';
    if (first === 'profile' && seg[1]) { if (second && seg[2] === 'post') { kind = 'post'; label = 'Bluesky post'; } else { kind = 'account'; label = '@' + seg[1]; } }
  }
  const url = u.toString();
  if (url.length > SOURCE_URL_MAX) return null;
  return { url, platform, kind, label };
}

function cleanSources(v) {
  let arr = v;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch { arr = []; } }
  if (!Array.isArray(arr)) return [];
  const out = [], seen = new Set();
  for (const x of arr) {
    const p = parseSource(typeof x === 'string' ? x : x?.url);
    if (!p || seen.has(p.url)) continue;
    seen.add(p.url);
    out.push({ url: p.url, platform: p.platform, kind: p.kind });
    if (out.length >= SOURCES_MAX) break;
  }
  return out;
}

function cleanList(r, now) {
  if (!r || typeof r !== 'object') return null;
  const id = String(r.id ?? '');
  const name = clip(r.name, NAME_MAX).trim();
  const updatedAt = Math.min(Number(r.updatedAt), now + FUTURE_SLACK_MS);
  if (!ID_RE.test(id) || !name || !(updatedAt > 0)) return null;
  const deletedAt = r.deletedAt ? Math.min(Number(r.deletedAt) || updatedAt, now + FUTURE_SLACK_MS) : null;
  return {
    id, name,
    color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color.toLowerCase() : DEFAULT_COLOR,
    emoji: emojiClip(r.emoji),
    kind: r.kind === 'favorites' || id === FAVORITES_ID ? 'favorites' : '',
    sort: Number.isFinite(Number(r.sort)) ? Math.trunc(Number(r.sort)) : 0,
    createdAt: Number(r.createdAt) > 0 ? Number(r.createdAt) : updatedAt,
    updatedAt, deletedAt
  };
}

function cleanItem(r, now) {
  if (!r || typeof r !== 'object') return null;
  const listId = String(r.listId ?? ''), placeId = String(r.placeId ?? '');
  const updatedAt = Math.min(Number(r.updatedAt), now + FUTURE_SLACK_MS);
  if (!ID_RE.test(listId) || !PLACE_RE.test(placeId) || !(updatedAt > 0)) return null;
  const deletedAt = r.deletedAt ? Math.min(Number(r.deletedAt) || updatedAt, now + FUTURE_SLACK_MS) : null;
  const lat = Number(r.lat), lng = Number(r.lng);
  const hasPos = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (!hasPos && !deletedAt) return null;                 // a live place needs a position; a delete marker does not
  return {
    listId, placeId,
    name: clip(r.name, 120).trim() || 'Saved place',
    lat: hasPos ? lat : 0, lng: hasPos ? lng : 0,
    address: clip(r.address, FIELD_MAX), type: clip(r.type, 80), note: clip(r.note, NOTE_MAX), sources: cleanSources(r.sources),
    addedAt: Number(r.addedAt) > 0 ? Number(r.addedAt) : updatedAt,
    updatedAt, deletedAt
  };
}

/** The newer record wins; on an exact tie a delete wins, otherwise the copy already here stays. */
function remoteWins(local, remote) {
  if (!local) return true;
  if (remote.updatedAt !== local.updatedAt) return remote.updatedAt > local.updatedAt;
  return Boolean(remote.deletedAt) && !local.deletedAt;
}

/** A saved-place snapshot from a Google Place (or any object with the same fields). */
export function placeSnapshot(place) {
  const loc = place?.location;
  return {
    placeId: String(place?.id || ''),
    name: String(place?.displayName || place?.name || ''),
    lat: typeof loc?.lat === 'function' ? loc.lat() : loc?.lat ?? place?.lat,
    lng: typeof loc?.lng === 'function' ? loc.lng() : loc?.lng ?? place?.lng,
    address: String(place?.formattedAddress || place?.address || ''),
    type: String(place?.primaryTypeDisplayName || place?.type || '')
  };
}

export class ListStore {
  constructor({ workerUrl = '', maxLists = 50, maxPlaces = 2000, storage = null, fetchImpl = null, now = () => Date.now(), syncDelayMs = 1500 } = {}) {
    this.workerUrl = /^https:\/\//i.test(workerUrl || '') ? String(workerUrl).replace(/\/+$/, '') : '';
    this.maxLists = maxLists; this.maxPlaces = maxPlaces;
    this.storage = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    this.fetchImpl = fetchImpl ?? ((...a) => fetch(...a));
    this.now = now; this.syncDelayMs = syncDelayMs;
    this.listeners = { change: new Set(), status: new Set() };
    this.persistent = true;
    this.doc = { lists: {}, items: {}, dirtyLists: [], dirtyItems: [], since: 0 };
    this.hidden = new Set();
    this.backupOn = true;
    this.device = null;
    this.status = { state: this.workerUrl ? 'idle' : 'off', last: null, message: '' };
    this._syncing = false; this._again = false; this._timer = 0; this._retry = 0; this._index = null;
  }

  /* ----- start / persistence ----- */
  start() {
    this._load();
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', e => { if (e.key === DOC_KEY) { this._load(); this._changed(false); } });
      window.addEventListener('online', () => this.sync());
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.sync(); });
    }
    if (this._enabled()) setTimeout(() => this.sync(), 300);
    return this;
  }

  _read(key) { try { return this.storage?.getItem(key) ?? null; } catch { return null; } }
  _write(key, value) {
    try { this.storage?.setItem(key, value); return true; }
    catch { this.persistent = false; this._setStatus({ message: 'This browser is not letting the page save data, so lists will be lost when it is closed.' }); return false; }
  }

  _load() {
    let doc = null;
    try { doc = JSON.parse(this._read(DOC_KEY) || 'null'); } catch { doc = null; }
    const now = this.now();
    const lists = {}, items = {};
    for (const r of Object.values(doc?.lists || {})) { const c = cleanList(r, now); if (c) lists[c.id] = c; }
    for (const r of Object.values(doc?.items || {})) { const c = cleanItem(r, now); if (c) items[keyOf(c.listId, c.placeId)] = c; }
    this.doc = {
      lists, items,
      dirtyLists: (doc?.dirtyLists || []).filter(id => lists[id]),
      dirtyItems: (doc?.dirtyItems || []).filter(k => items[k]),
      since: Number(doc?.since) > 0 ? Number(doc.since) : 0
    };
    if (!lists[FAVORITES_ID]) {        // the built-in list; updatedAt 1 so any real edit, here or elsewhere, wins over this seed
      lists[FAVORITES_ID] = { id: FAVORITES_ID, name: 'Favorites', color: FAVORITES_COLOR, emoji: '⭐', kind: 'favorites', sort: -1, createdAt: 1, updatedAt: 1, deletedAt: null };
    }
    try { this.hidden = new Set(JSON.parse(this._read(HIDDEN_KEY) || '[]')); } catch { this.hidden = new Set(); }
    this.backupOn = this._read(BACKUP_KEY) !== '0';
    this.device = this._readDevice();
    this._index = null;
  }

  _save() {
    this._write(DOC_KEY, JSON.stringify(this.doc));
  }

  _readDevice() {
    try {
      const d = JSON.parse(this._read(DEVICE_KEY) || 'null');
      if (d && /^[A-Za-z0-9_-]{16,64}$/.test(d.id) && /^[A-Za-z0-9_-]{32,128}$/.test(d.secret)) return d;
    } catch { /* make a new one */ }
    return null;
  }

  _ensureDevice() {
    if (!this.device) {
      this.device = { id: randomToken(12), secret: randomToken(32) };
      this._write(DEVICE_KEY, JSON.stringify(this.device));
    }
    return this.device;
  }

  /* ----- events ----- */
  on(type, fn) { this.listeners[type].add(fn); return () => this.listeners[type].delete(fn); }
  _emit(type) { for (const f of [...this.listeners[type]]) { try { f(); } catch (e) { console.warn(e); } } }
  _changed(save = true) { this._index = null; if (save) this._save(); this._emit('change'); }
  _setStatus(patch) { this.status = { ...this.status, ...patch }; this._emit('status'); }

  /* ----- reading ----- */
  _liveList(id) { const l = this.doc.lists[id]; return l && !l.deletedAt ? l : null; }

  getLists() {
    const counts = {};
    for (const it of Object.values(this.doc.items)) if (!it.deletedAt && this._liveList(it.listId)) counts[it.listId] = (counts[it.listId] || 0) + 1;
    return Object.values(this.doc.lists).filter(l => !l.deletedAt)
      .sort((a, b) => (a.kind === 'favorites' ? -1 : 0) - (b.kind === 'favorites' ? -1 : 0) || a.sort - b.sort || a.createdAt - b.createdAt)
      .map(l => ({ ...l, count: counts[l.id] || 0 }));
  }
  getList(id) { return this._liveList(id) ? { ...this.doc.lists[id] } : null; }
  getItems(listId) {
    if (!this._liveList(listId)) return [];
    return Object.values(this.doc.items).filter(it => it.listId === listId && !it.deletedAt).sort((a, b) => b.addedAt - a.addedAt).map(it => ({ ...it }));
  }
  _byPlace() {
    if (!this._index) {
      const m = new Map();
      for (const it of Object.values(this.doc.items)) {
        if (it.deletedAt || !this._liveList(it.listId)) continue;
        if (!m.has(it.placeId)) m.set(it.placeId, new Set());
        m.get(it.placeId).add(it.listId);
      }
      this._index = m;
    }
    return this._index;
  }
  listIdsOf(placeId) { return [...(this._byPlace().get(placeId) || [])]; }
  isSaved(placeId) { return this._byPlace().has(placeId); }
  isInList(listId, placeId) { return Boolean(this._byPlace().get(placeId)?.has(listId)); }
  isFavorite(placeId) { return this.isInList(FAVORITES_ID, placeId); }
  totalPlaces() { return this._byPlace().size; }

  isVisible(listId) { return !this.hidden.has(listId); }
  setVisible(listId, on) {
    on ? this.hidden.delete(listId) : this.hidden.add(listId);
    this._write(HIDDEN_KEY, JSON.stringify([...this.hidden]));
    this._changed(false);
  }

  /** One map pin per saved place in a visible list; its colour is that of the first visible list (in display order) that holds it.
 *  `lists` = every visible list holding it ({ id, color, rank }); the map uses it to colour a group of close pins. */
  pins() {
    const seen = new Map();
    for (const [rank, list] of this.getLists().entries()) {          // rank = position in the sidebar (used to break ties between lists)
      if (!this.isVisible(list.id)) continue;
      for (const it of this.getItems(list.id)) {
        const pin = seen.get(it.placeId);
        const info = { id: list.id, color: list.color, rank };
        if (pin) { pin.listIds.push(list.id); pin.lists.push(info); }
        else seen.set(it.placeId, { id: it.placeId, name: it.name, lat: it.lat, lng: it.lng, color: list.color, favorite: list.kind === 'favorites', listIds: [list.id], lists: [info] });
      }
    }
    return [...seen.values()];
  }

  /* ----- writing ----- */
  _stamp(prev) { return Math.max(this.now(), (prev || 0) + 1); }
  _touchList(l) { l.updatedAt = this._stamp(l.updatedAt); if (!this.doc.dirtyLists.includes(l.id)) this.doc.dirtyLists.push(l.id); }
  _touchItem(it) { it.updatedAt = this._stamp(it.updatedAt); const k = keyOf(it.listId, it.placeId); if (!this.doc.dirtyItems.includes(k)) this.doc.dirtyItems.push(k); }
  _after() { this._changed(); this.scheduleSync(); }

  createList({ name, color, emoji } = {}) {
    name = clip(name, NAME_MAX).trim();
    if (!name) throw new Error('Give the list a name.');
    if (this.getLists().length >= this.maxLists) throw new Error(`You can have up to ${this.maxLists} list${this.maxLists === 1 ? '' : 's'}.`);
    const sort = this.getLists().reduce((m, l) => Math.max(m, l.sort), 0) + 1;
    const t = this._stamp(0);
    const list = { id: randomToken(9), name, color: /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : LIST_COLORS[sort % LIST_COLORS.length],
      emoji: emojiClip(emoji), kind: '', sort, createdAt: t, updatedAt: t, deletedAt: null };
    this.doc.lists[list.id] = list;
    this._touchList(list);
    this._after();
    return { ...list };
  }

  updateList(id, patch = {}) {
    const l = this._liveList(id);
    if (!l) return null;
    if (patch.name !== undefined && l.kind !== 'favorites') {
      const name = clip(patch.name, NAME_MAX).trim();
      if (!name) throw new Error('Give the list a name.');
      l.name = name;
    }
    if (patch.color !== undefined && /^#[0-9a-f]{6}$/i.test(patch.color)) l.color = patch.color.toLowerCase();
    if (patch.emoji !== undefined) l.emoji = emojiClip(patch.emoji);
    this._touchList(l);
    this._after();
    return { ...l };
  }

  deleteList(id) {
    const l = this._liveList(id);
    if (!l || l.kind === 'favorites') return false;
    const t = this._stamp(l.updatedAt);
    for (const it of Object.values(this.doc.items)) if (it.listId === id && !it.deletedAt) { it.deletedAt = t; this._touchItem(it); }
    l.deletedAt = t;
    this._touchList(l);
    this.hidden.delete(id);
    this._after();
    return true;
  }

  addPlace(listId, snap) {
    if (!this._liveList(listId)) throw new Error('That list no longer exists.');
    const placeId = String(snap?.placeId || '');
    const probe = cleanItem({ ...snap, listId, placeId, updatedAt: 1 }, this.now());
    if (!probe) throw new Error('This place cannot be saved (no usable id or position).');
    const k = keyOf(listId, placeId), cur = this.doc.items[k];
    if (cur && !cur.deletedAt) return { ...cur };
    if (this.totalItems() >= this.maxPlaces) throw new Error(`You can save up to ${this.maxPlaces} place${this.maxPlaces === 1 ? '' : 's'}.`);
    const t = this._stamp(cur?.updatedAt);
    const known = this._placeFields(placeId);            // a place already saved elsewhere brings its note and sources along
    const it = { ...probe, note: known ? known.note : cur?.note || '', sources: known ? known.sources : cur?.sources || [], addedAt: t, updatedAt: t, deletedAt: null };
    this.doc.items[k] = it;
    this._touchItem(it);
    this._after();
    return { ...it };
  }

  removePlace(listId, placeId) {
    const it = this.doc.items[keyOf(listId, placeId)];
    if (!it || it.deletedAt) return false;
    it.deletedAt = this._stamp(it.updatedAt);
    this._touchItem(it);
    this._after();
    return true;
  }

  /* ----- note, sources and bookmarks of a PLACE (shared by all the lists it is in) ----- */
  _placeItems(placeId) {
    const out = [];
    for (const it of Object.values(this.doc.items)) if (it.placeId === placeId && !it.deletedAt && this._liveList(it.listId)) out.push(it);
    return out;
  }
  /** { note, sources } as last written (from the most recently changed list-entry of the place), or null if the place is not saved. */
  _placeFields(placeId) {
    const items = this._placeItems(placeId);
    if (!items.length) return null;
    const it = items.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
    return { note: it.note || '', sources: (it.sources || []).map(x => ({ ...x })) };
  }
  getNote(placeId) { return this._placeFields(placeId)?.note || ''; }
  getSources(placeId) { return this._placeFields(placeId)?.sources || []; }

  _setPlaceField(placeId, patch) {
    const items = this._placeItems(placeId);
    if (!items.length) return false;
    for (const it of items) { Object.assign(it, patch); this._touchItem(it); }
    this._after();
    return true;
  }
  setPlaceNote(placeId, note) {
    note = clip(note, NOTE_MAX);
    if (this.getNote(placeId) === note) return false;
    return this._setPlaceField(placeId, { note });
  }
  /** Adds a link (any web address; it is recognised as Instagram, TikTok, ... account or post). Throws a readable error if it cannot. */
  addSource(placeId, input) {
    const p = parseSource(input);
    if (!p) throw new Error('That does not look like a web link.');
    const cur = this.getSources(placeId);
    if (cur.some(x => x.url === p.url)) throw new Error('That link is already added.');
    if (cur.length >= SOURCES_MAX) throw new Error(`You can add up to ${SOURCES_MAX} links.`);
    if (!this._setPlaceField(placeId, { sources: [...cur, { url: p.url, platform: p.platform, kind: p.kind }] })) throw new Error('Save the place to a list first.');
    return p;
  }
  removeSource(placeId, url) {
    const cur = this.getSources(placeId);
    const next = cur.filter(x => x.url !== url);
    return next.length !== cur.length && this._setPlaceField(placeId, { sources: next });
  }

  /**
   * The ribbons on the card (at most `max`, default 3), left to right. They are the lists the place was added to FIRST, newest of
   * those on the left and the oldest rightmost; Favorites, if the place is in it, is always the gold ribbon at the far right (it takes
   * one of the places, pushing out the leftmost). `more` = the lists that did not fit (the "+3").
   */
  bookmarks(placeId, max = 3) {
    const rows = [];
    for (const it of Object.values(this.doc.items)) {
      if (it.placeId !== placeId || it.deletedAt) continue;
      const l = this._liveList(it.listId);
      if (l) rows.push({ l, at: it.addedAt });
    }
    const fav = rows.find(r => r.l.id === FAVORITES_ID);
    const others = rows.filter(r => r.l.id !== FAVORITES_ID).sort((a, b) => a.at - b.at || a.l.createdAt - b.l.createdAt);
    const shown = others.slice(0, fav ? max - 1 : max).reverse().map(r => r.l);
    if (fav) shown.push(fav.l);
    return { shown: shown.map(l => ({ id: l.id, name: l.name, color: l.color, emoji: l.emoji, favorite: l.kind === 'favorites' })), more: rows.length - shown.length, total: rows.length };
  }

  /** Saves the place in the list, or removes it if it is already there. Returns true when it is now saved. */
  togglePlace(listId, snap) {
    if (this.isInList(listId, String(snap?.placeId || ''))) { this.removePlace(listId, snap.placeId); return false; }
    this.addPlace(listId, snap);
    return true;
  }
  toggleFavorite(snap) { return this.togglePlace(FAVORITES_ID, snap); }
  totalItems() { return Object.values(this.doc.items).filter(it => !it.deletedAt && this._liveList(it.listId)).length; }

  /* ----- merging records that come from elsewhere (the Worker, a restored backup, an imported file) ----- */
  _mergeIn(lists = [], items = [], { markDirty = false } = {}) {
    const now = this.now();
    let changed = 0;
    for (const raw of lists) {
      const r = cleanList(raw, now);
      if (!r) continue;
      if (r.id === FAVORITES_ID) r.deletedAt = null;          // the built-in list cannot be deleted, wherever the record came from
      if (!remoteWins(this.doc.lists[r.id], r)) continue;
      this.doc.lists[r.id] = r; changed++;
      if (markDirty && !this.doc.dirtyLists.includes(r.id)) this.doc.dirtyLists.push(r.id);
      else if (!markDirty) this.doc.dirtyLists = this.doc.dirtyLists.filter(id => id !== r.id);   // the newer copy came from elsewhere: nothing left to send
    }
    for (const raw of items) {
      const r = cleanItem(raw, now);
      if (!r) continue;
      const k = keyOf(r.listId, r.placeId);
      if (!remoteWins(this.doc.items[k], r)) continue;
      this.doc.items[k] = r; changed++;
      if (markDirty && !this.doc.dirtyItems.includes(k)) this.doc.dirtyItems.push(k);
      else if (!markDirty) this.doc.dirtyItems = this.doc.dirtyItems.filter(x => x !== k);
    }
    // old delete markers are not kept forever
    const cutoff = now - TOMBSTONE_KEEP_MS;
    for (const [k, it] of Object.entries(this.doc.items)) if (it.deletedAt && it.deletedAt < cutoff && !this.doc.dirtyItems.includes(k)) delete this.doc.items[k];
    for (const [k, l] of Object.entries(this.doc.lists)) if (l.deletedAt && l.deletedAt < cutoff && !this.doc.dirtyLists.includes(k)) delete this.doc.lists[k];
    return changed;
  }

  /* ----- backup file ----- */
  exportJson() {
    return {
      app: 'atlas-lists', version: 1, exportedAt: new Date(this.now()).toISOString(),
      lists: Object.values(this.doc.lists).filter(l => !l.deletedAt),
      items: Object.values(this.doc.items).filter(it => !it.deletedAt && this._liveList(it.listId))
    };
  }

  /** Merges a file made by exportJson (newer copies win). Returns how many lists and places it added or changed. */
  importJson(obj) {
    if (!obj || obj.app !== 'atlas-lists' || !Array.isArray(obj.lists) || !Array.isArray(obj.items)) throw new Error('This file is not a World Atlas lists backup.');
    const before = { l: this.getLists().length, p: this.totalItems() };
    const n = this._mergeIn(obj.lists.slice(0, 500), obj.items.slice(0, 20000), { markDirty: true });
    this._enforceLimits();
    this._after();
    return { changed: n, lists: this.getLists().length - before.l, places: this.totalItems() - before.p };
  }

  _enforceLimits() {
    // after an import: drop the newest lists / places beyond the limits rather than refusing the whole file
    const lists = this.getLists().filter(l => l.kind !== 'favorites');
    for (const l of lists.slice(this.maxLists - 1)) this.deleteList(l.id);
    const live = Object.values(this.doc.items).filter(it => !it.deletedAt && this._liveList(it.listId)).sort((a, b) => a.addedAt - b.addedAt);
    for (const it of live.slice(this.maxPlaces)) { it.deletedAt = this._stamp(it.updatedAt); this._touchItem(it); }
  }

  /* ----- backup to the Worker ----- */
  _enabled() { return Boolean(this.workerUrl) && this.backupOn; }
  backupConfigured() { return Boolean(this.workerUrl); }
  backupEnabled() { return this._enabled(); }

  scheduleSync(delay = this.syncDelayMs) {
    if (!this._enabled()) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.sync(), delay);
  }

  async _post(path, body, { restore = false } = {}) {
    const d = this._ensureDevice();
    const res = await this.fetchImpl(this.workerUrl + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${d.id}.${d.secret}`, ...(restore ? { 'X-Atlas-Restore': '1' } : {}) },
      body: JSON.stringify(body)
    });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) { const e = new Error(data?.error || 'HTTP ' + res.status); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  /** Sends dirty records and receives what changed elsewhere, until both sides are up to date. */
  async sync({ restore = false } = {}) {
    if (!this._enabled()) return false;
    if (this._syncing) { this._again = true; return false; }
    this._syncing = true;
    this._setStatus({ state: 'syncing', message: '' });
    try {
      for (let round = 0; round < 60; round++) {
        const sentLists = this.doc.dirtyLists.map(id => this.doc.lists[id]).filter(Boolean).slice(0, BATCH);
        const sentItems = this.doc.dirtyItems.map(k => this.doc.items[k]).filter(Boolean).slice(0, BATCH - sentLists.length);
        const res = await this._post('/sync', { since: this.doc.since, lists: sentLists, items: sentItems }, { restore: restore && round === 0 });
        restore = false;
        const changed = this._mergeIn(res.lists, res.items);
        for (const l of sentLists) if (this.doc.lists[l.id]?.updatedAt === l.updatedAt) this.doc.dirtyLists = this.doc.dirtyLists.filter(id => id !== l.id);
        for (const it of sentItems) { const k = keyOf(it.listId, it.placeId); if (this.doc.items[k]?.updatedAt === it.updatedAt) this.doc.dirtyItems = this.doc.dirtyItems.filter(x => x !== k); }
        if (res.rejected) this._setStatus({ message: `${res.rejected} change(s) were not backed up: the backup storage limit was reached.` });
        this.doc.since = res.more ? res.cursor : res.rev;
        this._save();
        if (changed) this._changed(false);
        if (!res.more && !this.doc.dirtyLists.length && !this.doc.dirtyItems.length) break;
      }
      this._retry = 0;
      this._setStatus({ state: 'idle', last: this.now() });
      return true;
    } catch (err) {
      const offline = !err.status;
      this._setStatus({ state: offline ? 'offline' : 'error', message: offline ? '' : String(err.message || err) });
      if (err.status === 404 && restore) throw err;
      if (offline || err.status >= 500 || err.status === 429) {
        this._retry = Math.min(this._retry ? this._retry * 2 : 15000, 5 * 60 * 1000);
        this.scheduleSync(this._retry);
      }
      return false;
    } finally {
      this._syncing = false;
      if (this._again) { this._again = false; this.scheduleSync(500); }
    }
  }

  /* ----- moving to another device / turning backup off ----- */
  recoveryCode() { const d = this._ensureDevice(); return `atlas1.${d.id}.${d.secret}`; }

  /** Adopts the identity in a recovery code and merges this device's lists with that backup (newer copies win). */
  async restoreFromCode(code) {
    const m = /^atlas1\.([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{32,128})$/.exec(String(code || '').trim());
    if (!m) throw new Error('That does not look like a recovery code.');
    if (!this.workerUrl) throw new Error('Backup is not set up for this site.');
    const previous = this.device, previousSince = this.doc.since;
    this.device = { id: m[1], secret: m[2] };
    this.doc.since = 0;
    this.doc.dirtyLists = Object.keys(this.doc.lists);       // everything here is sent too, so the two sets of lists end up merged
    this.doc.dirtyItems = Object.keys(this.doc.items);
    this.backupOn = true; this._write(BACKUP_KEY, '1');
    try {
      const ok = await this.sync({ restore: true });
      if (!ok) throw new Error(this.status.message || 'Could not reach the backup service.');
      this._write(DEVICE_KEY, JSON.stringify(this.device));
      this._save();
      this._changed(false);
    } catch (err) {
      this.device = previous; this.doc.since = previousSince;
      if (err.status === 404) err.message = 'No backup was found for that code.';
      throw err;
    }
  }

  setBackup(on) {
    this.backupOn = Boolean(on);
    this._write(BACKUP_KEY, on ? '1' : '0');
    if (on) {
      this.doc.since = 0;
      this.doc.dirtyLists = Object.keys(this.doc.lists);
      this.doc.dirtyItems = Object.keys(this.doc.items);
      this._save();
      this.scheduleSync(100);
    }
    this._setStatus({ state: this.workerUrl ? (on ? 'idle' : 'off') : 'off', message: '' });
  }

  /** Deletes the Worker's copy of this device's lists and turns backup off here (the lists on this device stay). */
  async forgetCloud() {
    if (!this.workerUrl) return;
    await this._post('/forget', {});
    this.setBackup(false);
  }
}

export function createListStore(opts) { return new ListStore(opts); }
