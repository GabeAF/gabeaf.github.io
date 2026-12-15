/*
 * Interface for saved places and lists: the "My lists" sidebar, the "Save to..." picker opened by the card's + button,
 * the list editor, and the backup / restore dialog. It only talks to a ListStore (js/lists.js) and to the callbacks below,
 * so it knows nothing about Google Maps.
 *
 *   createListsUI({ store, listHost, footerHost, onOpenPlace(item), onFitList(listId), notify(message) })
 *     -> { openPicker(anchorElement, snapshot), openBackup(), destroy() }
 */
import { LIST_COLORS, FAVORITES_ID } from './lists.js';

const QUICK_EMOJI = ['📍', '🍽️', '☕', '🍺', '🏨', '🏛️', '🌳', '🛍️', '✈️', '❤️'];

/** Tiny DOM builder: h('button', { class: 'x', onclick: fn }, 'text', child...) */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'style') node.style.cssText = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null && c !== false) node.append(c);
  return node;
}

const SVG = {
  eye: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><path d="M3 3l18 18"/></svg>',
  more: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};
const icon = name => { const s = document.createElement('span'); s.className = 'ico'; s.innerHTML = SVG[name]; return s; };

const isPhone = () => window.matchMedia?.('(max-width: 700px)').matches ?? false;

export function createListsUI({ store, listHost, footerHost, onOpenPlace = () => {}, onFitList = () => {}, notify = () => {} }) {
  const expanded = new Set();
  let sheet = null;

  /* ============================== sheets (picker, menus, dialogs) ============================== */
  function closeSheet() {
    if (!sheet) return;
    const s = sheet; sheet = null;
    document.removeEventListener('keydown', s.onKey, true);
    window.removeEventListener('resize', s.place);
    s.unsub?.();
    s.scrim.remove();
    try { s.prevFocus?.focus?.({ preventScroll: true }); } catch { /* the opener is gone */ }
    s.onClose?.();
  }

  /** Opens a panel over the page. With an anchor (desktop) it floats next to it; on phones it is a bottom sheet; otherwise it is centred. */
  function openSheet({ anchor = null, title = '', className = '', onClose } = {}) {
    closeSheet();
    const floating = Boolean(anchor) && !isPhone();
    const scrim = h('div', { class: `lm-scrim ${floating ? 'lm-scrim--float' : 'lm-scrim--dim'}` });
    const panel = h('div', { class: `lm-panel ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    scrim.append(panel);
    document.body.append(scrim);
    const place = () => {
      if (!floating) { panel.style.cssText = ''; return; }
      const r = anchor.getBoundingClientRect(), w = panel.offsetWidth, ph = panel.offsetHeight, m = 8;
      let left = Math.min(Math.max(m, r.right - w), window.innerWidth - w - m);
      let top = r.bottom + 8;
      if (top + ph > window.innerHeight - m) top = r.top - ph - 8;
      top = Math.min(Math.max(m, top), Math.max(m, window.innerHeight - ph - m));
      panel.style.left = left + 'px'; panel.style.top = top + 'px';
    };
    const onKey = ev => {
      if (ev.key === 'Escape') { ev.stopPropagation(); closeSheet(); }
      else if (ev.key === 'Tab') {                     // keep keyboard focus inside the panel
        const f = [...panel.querySelectorAll('button, input, select, textarea, a[href]')].filter(x => !x.disabled && x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      }
    };
    scrim.addEventListener('pointerdown', ev => { if (ev.target === scrim) closeSheet(); });
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    sheet = { scrim, panel, place, onKey, onClose, prevFocus: document.activeElement, unsub: null };
    return sheet;
  }
  const finishOpen = (s, focusSelector) => { s.place(); (s.panel.querySelector(focusSelector) || s.panel.querySelector('button, input'))?.focus({ preventScroll: true }); };

  /* ============================== list form (new / edit) ============================== */
  function listForm({ list = null, submitLabel = 'Save', onSubmit, onCancel }) {
    let color = list?.color || LIST_COLORS[(store.getLists().length) % LIST_COLORS.length];
    const isFav = list?.kind === 'favorites';
    const name = h('input', { class: 'lm-input', name: 'name', maxlength: 60, placeholder: 'List name', value: list?.name || '', 'aria-label': 'List name', required: true, disabled: isFav });
    const emoji = h('input', { class: 'lm-input lm-emoji', name: 'emoji', maxlength: 8, placeholder: '🙂', value: list?.emoji || '', 'aria-label': 'Icon (optional)' });
    const error = h('div', { class: 'lm-error', role: 'alert' });
    const swatches = LIST_COLORS.map(c => {
      const b = h('button', { type: 'button', class: 'lm-swatch', style: `background:${c}`, role: 'radio', 'aria-label': `Colour ${c}`, 'aria-checked': String(c === color) });
      b.addEventListener('click', () => { color = c; swatches.forEach(s => s.setAttribute('aria-checked', String(s === b))); });
      return b;
    });
    const quick = QUICK_EMOJI.map(e => h('button', { type: 'button', class: 'lm-quick', 'aria-label': `Use ${e}`, onclick: () => { emoji.value = e; } }, e));
    const form = h('form', { class: 'lm-form', novalidate: true },
      h('label', { class: 'lm-label' }, 'Name', name),
      h('div', { class: 'lm-label' }, 'Icon (optional)', h('div', { class: 'lm-emojirow' }, emoji, h('div', { class: 'lm-quicks' }, quick))),
      h('div', { class: 'lm-label' }, 'Colour', h('div', { class: 'lm-swatches', role: 'radiogroup', 'aria-label': 'Colour' }, swatches)),
      error,
      h('div', { class: 'lm-actions' },
        h('button', { type: 'button', class: 'lm-btn', onclick: () => onCancel?.() }, 'Cancel'),
        h('button', { type: 'submit', class: 'lm-btn lm-btn--primary' }, submitLabel)));
    form.addEventListener('submit', ev => {
      ev.preventDefault();
      error.textContent = '';
      try { onSubmit({ name: name.value, emoji: emoji.value, color }); }
      catch (err) { error.textContent = err.message || String(err); }
    });
    return form;
  }

  function openListEditor(list = null) {
    const s = openSheet({ title: list ? 'Edit list' : 'New list', className: 'lm-dialog' });
    s.panel.append(h('h3', { class: 'lm-title' }, list ? 'Edit list' : 'New list'),
      listForm({
        list, submitLabel: list ? 'Save' : 'Create list',
        onSubmit: v => { if (list) store.updateList(list.id, v); else store.createList(v); closeSheet(); },
        onCancel: closeSheet
      }));
    finishOpen(s, 'input[name=name]:not(:disabled), input[name=emoji]');
  }

  function confirmDelete(list) {
    const n = store.getItems(list.id).length;
    const s = openSheet({ title: 'Delete list', className: 'lm-dialog' });
    s.panel.append(h('h3', { class: 'lm-title' }, `Delete “${list.name}”?`),
      h('p', { class: 'lm-text' }, n ? `Its ${n} saved place${n === 1 ? '' : 's'} will be removed from this list (places also in other lists stay there).` : 'This list is empty.'),
      h('div', { class: 'lm-actions' },
        h('button', { type: 'button', class: 'lm-btn', onclick: closeSheet }, 'Cancel'),
        h('button', { type: 'button', class: 'lm-btn lm-btn--danger', onclick: () => { store.deleteList(list.id); closeSheet(); } }, 'Delete list')));
    finishOpen(s, '.lm-btn');
  }

  function openListMenu(anchor, list) {
    const s = openSheet({ anchor, title: 'List options', className: 'lm-menu' });
    const item = (label, fn, cls = '') => h('button', { type: 'button', class: `lm-menuitem ${cls}`, onclick: () => { closeSheet(); fn(); } }, label);
    s.panel.append(item('Edit list…', () => openListEditor(list)));
    if (list.kind !== 'favorites') s.panel.append(item('Delete list…', () => confirmDelete(list), 'lm-menuitem--danger'));
    finishOpen(s, '.lm-menuitem');
  }

  /* ============================== the picker ("Save to...") ============================== */
  function openPicker(anchor, snap) {
    const s = openSheet({ anchor, title: 'Save to a list', className: 'lm-picker' });
    const rows = h('ul', { class: 'lm-rows' });
    const summary = h('div', { class: 'lm-summary', 'aria-live': 'polite' });
    const error = h('div', { class: 'lm-error', role: 'alert' });
    const newHost = h('div', { class: 'lm-newhost' });
    let shownIds = '';
    const swatch = l => h('span', { class: 'lm-swatchdot', style: `background:${l.color}` }, l.emoji || '');

    function render() {
      const lists = store.getLists();
      shownIds = lists.map(l => l.id).join();
      rows.replaceChildren(...lists.map(l => {
        const box = h('input', { type: 'checkbox', 'data-id': l.id, checked: store.isInList(l.id, snap.placeId) });
        box.checked = store.isInList(l.id, snap.placeId);
        box.addEventListener('change', () => {
          error.textContent = '';
          try { store.togglePlace(l.id, snap); }
          catch (err) { error.textContent = err.message || String(err); box.checked = store.isInList(l.id, snap.placeId); }
        });
        return h('li', {}, h('label', { class: 'lm-row' }, box, swatch(l), h('span', { class: 'lm-rowname' }, l.name), h('span', { class: 'lm-rowcount', 'data-count': l.id }, String(l.count))));
      }));
      refresh();
    }
    function refresh() {
      const lists = store.getLists();
      if (lists.map(l => l.id).join() !== shownIds) { render(); return; }
      for (const l of lists) {
        const box = rows.querySelector(`input[data-id="${CSS.escape(l.id)}"]`);
        if (box) box.checked = store.isInList(l.id, snap.placeId);
        const c = rows.querySelector(`[data-count="${CSS.escape(l.id)}"]`);
        if (c) c.textContent = String(l.count);
      }
      const n = store.listIdsOf(snap.placeId).length;
      summary.textContent = n ? `Saved in ${n} list${n === 1 ? '' : 's'}` : 'Not saved yet';
    }
    const showNew = () => {
      newHost.replaceChildren(listForm({
        submitLabel: 'Create and save',
        onSubmit: v => { const l = store.createList(v); store.addPlace(l.id, snap); newHost.replaceChildren(newBtn); },
        onCancel: () => newHost.replaceChildren(newBtn)
      }));
      newHost.querySelector('input[name=name]')?.focus();
      s.place();
    };
    const newBtn = h('button', { type: 'button', class: 'lm-newbtn', onclick: showNew }, '＋ New list');
    newHost.append(newBtn);

    s.panel.append(
      h('div', { class: 'lm-head' }, h('h3', { class: 'lm-title' }, 'Save to…'), h('div', { class: 'lm-place' }, snap.name || 'This place')),
      rows, error, newHost,
      h('div', { class: 'lm-foot' }, summary, h('button', { type: 'button', class: 'lm-btn lm-btn--primary', onclick: closeSheet }, 'Done')));
    s.unsub = store.on('change', () => { refresh(); s.place(); });
    render();
    finishOpen(s, 'input[type=checkbox]');
  }

  /* ============================== backup & restore ============================== */
  function statusText() {
    const st = store.status;
    if (!store.persistent) return { text: 'Not saved: this browser blocks storage', warn: true };
    if (!store.backupConfigured()) return { text: 'Saved on this device' };
    if (!store.backupEnabled()) return { text: 'Backup off · saved on this device' };
    if (st.state === 'syncing') return { text: 'Backing up…' };
    if (st.state === 'offline') return { text: 'Offline · will back up when connected' };
    if (st.state === 'error') return { text: 'Backup problem' + (st.message ? ': ' + st.message : ''), warn: true };
    return { text: st.message ? st.message : 'Backed up', warn: Boolean(st.message) };
  }

  function openBackup() {
    const s = openSheet({ title: 'Backup and restore', className: 'lm-dialog lm-dialog--wide' });
    const msg = h('div', { class: 'lm-note', role: 'status', 'aria-live': 'polite' });
    const say = (t, bad = false) => { msg.textContent = t; msg.classList.toggle('lm-note--bad', bad); };
    const configured = store.backupConfigured();
    const sections = [h('h3', { class: 'lm-title' }, 'Backup and restore')];

    sections.push(h('p', { class: 'lm-text' }, configured
      ? 'Your lists are saved in this browser and backed up online under a random code that stays on this device. No account is needed.'
      : 'Your lists are saved in this browser only. (Online backup is not set up for this site.)'));

    if (configured) {
      const toggle = h('button', { type: 'button', class: 'lm-btn', onclick: () => { store.setBackup(!store.backupEnabled()); closeSheet(); openBackup(); } },
        store.backupEnabled() ? 'Turn backup off' : 'Turn backup on');
      const code = h('input', { class: 'lm-input lm-code', readonly: true, value: store.recoveryCode(), 'aria-label': 'Recovery code' });
      const copy = h('button', { type: 'button', class: 'lm-btn', onclick: async () => {
        try { await navigator.clipboard.writeText(code.value); say('Recovery code copied.'); }
        catch { code.select(); say('Select the code and copy it.'); }
      } }, 'Copy');
      const restoreIn = h('input', { class: 'lm-input lm-code', placeholder: 'Paste a recovery code', 'aria-label': 'Recovery code to restore' });
      const restoreBtn = h('button', { type: 'button', class: 'lm-btn lm-btn--primary', onclick: async () => {
        restoreBtn.disabled = true; say('Restoring…');
        try { await store.restoreFromCode(restoreIn.value); notify('Lists restored and merged.'); closeSheet(); }
        catch (err) { say(err.message || String(err), true); }
        finally { restoreBtn.disabled = false; }
      } }, 'Restore');
      let armed = false;
      const forget = h('button', { type: 'button', class: 'lm-btn lm-btn--danger', onclick: async () => {
        if (!armed) { armed = true; forget.textContent = 'Click again to delete the online copy'; return; }
        try { await store.forgetCloud(); notify('Online backup deleted. Your lists stay on this device.'); closeSheet(); }
        catch (err) { say(err.message || String(err), true); }
      } }, 'Delete online backup');
      sections.push(
        h('div', { class: 'lm-block' }, h('div', { class: 'lm-sub' }, 'Move to another browser or device'),
          h('p', { class: 'lm-text lm-text--small' }, 'This code is the key to your lists: anyone who has it can read and change them. Keep it private.'),
          h('div', { class: 'lm-inline' }, code, copy),
          h('div', { class: 'lm-sub lm-sub--gap' }, 'Restore from a code'),
          h('div', { class: 'lm-inline' }, restoreIn, restoreBtn),
          h('p', { class: 'lm-text lm-text--small' }, 'Lists already in this browser are merged with the restored ones; the newer change wins.')),
        h('div', { class: 'lm-block lm-block--row' }, toggle, store.backupEnabled() ? forget : null));
    }

    const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files?.[0]; file.value = '';
      if (!f) return;
      try {
        const r = store.importJson(JSON.parse(await f.text()));
        say(`Imported: ${r.lists} new list${r.lists === 1 ? '' : 's'}, ${r.places} new place${r.places === 1 ? '' : 's'}.`);
      } catch (err) { say(err.message || 'That file could not be read.', true); }
    });
    sections.push(
      h('div', { class: 'lm-block lm-block--row' },
        h('button', { type: 'button', class: 'lm-btn', onclick: () => {
          const blob = new Blob([JSON.stringify(store.exportJson(), null, 2)], { type: 'application/json' });
          const a = h('a', { href: URL.createObjectURL(blob), download: `atlas-lists-${new Date().toISOString().slice(0, 10)}.json` });
          document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        } }, 'Download a copy (.json)'),
        h('button', { type: 'button', class: 'lm-btn', onclick: () => file.click() }, 'Import a copy…'), file),
      msg,
      h('div', { class: 'lm-actions' }, h('button', { type: 'button', class: 'lm-btn lm-btn--primary', onclick: closeSheet }, 'Close')));
    s.panel.append(...sections);
    finishOpen(s, '.lm-btn');
  }

  /* ============================== sidebar ============================== */
  function renderLists() {
    const lists = store.getLists();
    const frag = document.createDocumentFragment();
    frag.append(h('div', { class: 'lists-head' },
      h('h2', { class: 'lists-title' }, 'My lists'),
      h('button', { type: 'button', class: 'lists-new', onclick: () => openListEditor() }, '＋ New list')));

    const ul = h('ul', { class: 'lists' });
    for (const l of lists) {
      const open = expanded.has(l.id);
      const vis = store.isVisible(l.id);
      const eye = h('button', { type: 'button', class: 'list-eye', 'aria-pressed': String(vis), 'aria-label': `${vis ? 'Hide' : 'Show'} “${l.name}” on the map`, title: vis ? 'Shown on the map' : 'Hidden from the map',
        onclick: () => store.setVisible(l.id, !vis) }, icon(vis ? 'eye' : 'eyeOff'));
      const main = h('button', { type: 'button', class: 'list-main', 'aria-expanded': String(open),
        onclick: () => { open ? expanded.delete(l.id) : expanded.add(l.id); renderLists(); } },
        h('span', { class: 'list-swatch', style: `background:${l.color}` }, l.emoji || ''),
        h('span', { class: 'list-name' }, l.name),
        h('span', { class: 'list-count' }, String(l.count)),
        h('span', { class: 'list-chev', 'aria-hidden': 'true' }));
      const more = h('button', { type: 'button', class: 'list-more', 'aria-label': `Options for “${l.name}”`, 'aria-haspopup': 'menu', onclick: ev => openListMenu(ev.currentTarget, l) }, icon('more'));
      const li = h('li', { class: `list-item${vis ? '' : ' list-item--hidden'}`, 'data-id': l.id }, h('div', { class: 'list-row' }, eye, main, more));

      if (open) {
        const items = store.getItems(l.id);
        const pl = h('ul', { class: 'list-places' });
        if (!items.length) pl.append(h('li', { class: 'place-empty' }, 'No places yet. Open a place on the map and tap + to save it here.'));
        for (const it of items) {
          pl.append(h('li', { class: 'place-row' },
            h('button', { type: 'button', class: 'place-main', onclick: () => onOpenPlace(it) },
              h('span', { class: 'place-name' }, it.name), it.type || it.address ? h('span', { class: 'place-sub' }, it.type || it.address) : null),
            h('button', { type: 'button', class: 'place-del', 'aria-label': `Remove “${it.name}” from this list`, title: 'Remove from this list', onclick: () => store.removePlace(l.id, it.placeId) }, icon('close'))));
        }
        if (items.length > 1) pl.append(h('li', { class: 'place-actions' }, h('button', { type: 'button', class: 'place-zoom', onclick: () => onFitList(l.id) }, 'Zoom to this list')));
        li.append(pl);
      }
      ul.append(li);
    }
    frag.append(ul);
    if (!store.totalPlaces()) frag.append(h('p', { class: 'lists-hint' }, 'Search for a place, or click one on the map, then tap + on its card to save it. The star adds it to Favorites.'));
    listHost.replaceChildren(frag);
  }

  function renderFooter() {
    const st = statusText();
    footerHost.replaceChildren(
      h('div', { class: `lists-status${st.warn ? ' lists-status--warn' : ''}`, role: 'status', 'aria-live': 'polite' }, st.text),
      h('button', { type: 'button', class: 'lists-backup', onclick: openBackup }, 'Backup & restore'));
  }

  const offChange = store.on('change', renderLists);
  const offStatus = store.on('status', renderFooter);
  renderLists();
  renderFooter();

  return {
    openPicker, openBackup,
    destroy() { offChange(); offStatus(); closeSheet(); }
  };
}
