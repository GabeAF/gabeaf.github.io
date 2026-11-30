(async function () {
  // Colors assigned to categories in the order they appear (alphabetical).
  const PALETTE = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
                   '#0fa3b1', '#f032e6', '#9a6324', '#808000', '#000075'];

  // ---------- Map ----------
  const map = L.map('map', { worldCopyJump: true }).setView([20, 0], 2);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  const listEl = document.getElementById('poi-list');
  const searchEl = document.getElementById('search');
  const filtersEl = document.getElementById('filters');
  const countEl = document.getElementById('count');
  const sidebar = document.getElementById('sidebar');

  // ---------- Load data ----------
  let raw = [];
  try {
    const res = await fetch('points.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    raw = await res.json();
  } catch (err) {
    console.error(err);
    listEl.innerHTML = '<li class="empty">Could not load points.json. ' +
      'If you opened index.html directly from your disk, run a local server instead (see README).</li>';
    return;
  }

  const points = raw.filter((p, i) => {
    const ok = p && typeof p.lat === 'number' && typeof p.lng === 'number' && p.name;
    if (!ok) console.warn('Skipping invalid point at index ' + i, p);
    return ok;
  });

  const categories = [...new Set(points.map(p => p.category || 'Other'))].sort();
  const colorOf = {};
  categories.forEach((c, i) => { colorOf[c] = PALETTE[i % PALETTE.length]; });
  const activeCats = new Set(categories);

  // ---------- Markers ----------
  const markerLayer = L.featureGroup().addTo(map);
  const usedIds = new Set();

  const entries = points.map((p, i) => {
    const cat = p.category || 'Other';
    let id = p.id || slugify(p.name) || 'point-' + i;
    while (usedIds.has(id)) id += '-' + i;
    usedIds.add(id);

    const marker = L.circleMarker([p.lat, p.lng], {
      radius: 8, color: '#ffffff', weight: 2,
      fillColor: colorOf[cat], fillOpacity: 0.9
    });
    marker.bindPopup(popupHtml(p, cat), { maxWidth: 280 });
    marker.bindTooltip(escapeHtml(p.name), { direction: 'top', offset: [0, -6] });
    marker.on('popupopen', () => history.replaceState(null, '', '#' + id));
    marker.on('popupclose', () => {
      if (location.hash === '#' + id) history.replaceState(null, '', location.pathname + location.search);
    });

    const text = [p.name, p.description, cat, (p.tags || []).join(' ')].join(' ').toLowerCase();
    return { p, id, cat, marker, text };
  });

  // ---------- Category filters ----------
  categories.forEach(cat => {
    const label = document.createElement('label');
    label.className = 'filter-chip';
    label.innerHTML = `<input type="checkbox" checked><span class="dot" style="background:${colorOf[cat]}"></span>${escapeHtml(cat)}`;
    label.querySelector('input').addEventListener('change', e => {
      e.target.checked ? activeCats.add(cat) : activeCats.delete(cat);
      render();
    });
    filtersEl.appendChild(label);
  });

  searchEl.addEventListener('input', render);

  // ---------- Render list + markers ----------
  function visibleEntries() {
    const q = searchEl.value.trim().toLowerCase();
    return entries.filter(e => activeCats.has(e.cat) && (!q || e.text.includes(q)));
  }

  function render() {
    const visible = visibleEntries();
    markerLayer.clearLayers();
    listEl.innerHTML = '';

    visible
      .slice()
      .sort((a, b) => a.p.name.localeCompare(b.p.name))
      .forEach(e => {
        markerLayer.addLayer(e.marker);
        const li = document.createElement('li');
        li.tabIndex = 0;
        li.innerHTML = `<span class="dot" style="background:${colorOf[e.cat]}"></span>
          <div><div class="name">${escapeHtml(e.p.name)}</div><div class="cat">${escapeHtml(e.cat)}</div></div>`;
        li.addEventListener('click', () => focusEntry(e));
        li.addEventListener('keydown', ev => { if (ev.key === 'Enter') focusEntry(e); });
        listEl.appendChild(li);
      });

    if (!visible.length) listEl.innerHTML = '<li class="empty">No places match.</li>';
    countEl.textContent = `${visible.length} of ${entries.length} places`;
  }

  function focusEntry(e) {
    sidebar.classList.remove('open');
    if (!markerLayer.hasLayer(e.marker)) markerLayer.addLayer(e.marker);
    map.flyTo(e.marker.getLatLng(), Math.max(map.getZoom(), 6), { duration: 0.8 });
    map.once('moveend', () => e.marker.openPopup());
  }

  render();

  // Open a shared link like .../#machu-picchu, otherwise fit all points.
  const fromHash = entries.find(e => '#' + e.id === decodeURIComponent(location.hash));
  if (fromHash) {
    map.setView(fromHash.marker.getLatLng(), 6);
    fromHash.marker.openPopup();
  } else if (markerLayer.getLayers().length) {
    map.fitBounds(markerLayer.getBounds(), { padding: [40, 40], maxZoom: 5 });
  }

  // ---------- Mobile sidebar ----------
  document.getElementById('open-sidebar').addEventListener('click', () => sidebar.classList.add('open'));
  document.getElementById('close-sidebar').addEventListener('click', () => sidebar.classList.remove('open'));

  // ---------- Coordinate picker (for adding new points) ----------
  const pickBtn = document.getElementById('pick-btn');
  let picking = false;
  pickBtn.addEventListener('click', () => {
    picking = !picking;
    pickBtn.setAttribute('aria-pressed', String(picking));
    pickBtn.textContent = picking ? '📍 Click the map… (tap to stop)' : '📍 Pick coordinates';
    document.body.classList.toggle('picking', picking);
    sidebar.classList.remove('open');
  });

  map.on('click', ev => {
    if (!picking) return;
    const { lat, lng } = ev.latlng.wrap();
    const snippet = JSON.stringify({
      id: 'new-place',
      name: 'New place',
      lat: +lat.toFixed(5),
      lng: +lng.toFixed(5),
      category: categories[0] || 'Other',
      description: ''
    }, null, 2);

    const div = document.createElement('div');
    div.className = 'popup';
    div.innerHTML = `<strong>${lat.toFixed(5)}, ${lng.toFixed(5)}</strong>
      <pre>${escapeHtml(snippet)}</pre><button type="button">Copy JSON</button>`;
    const btn = div.querySelector('button');
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(snippet + ','); btn.textContent = 'Copied!'; }
      catch { btn.textContent = 'Copy failed – select the text'; }
    });
    L.popup().setLatLng(ev.latlng).setContent(div).openOn(map);
  });

  // ---------- Helpers ----------
  function popupHtml(p, cat) {
    let html = `<div class="popup"><h3>${escapeHtml(p.name)}</h3>
      <span class="tag" style="background:${colorOf[cat]}">${escapeHtml(cat)}</span>`;
    if (p.image && safeUrl(p.image)) {
      html += `<img src="${escapeAttr(p.image)}" alt="${escapeAttr(p.name)}" loading="lazy">`;
    }
    if (p.description) html += `<p>${escapeHtml(p.description)}</p>`;
    if (p.link && safeUrl(p.link)) {
      html += `<p><a href="${escapeAttr(p.link)}" target="_blank" rel="noopener">Learn more →</a></p>`;
    }
    return html + '</div>';
  }

  function safeUrl(u) {
    try { return ['http:', 'https:'].includes(new URL(u, location.href).protocol); }
    catch { return false; }
  }

  function slugify(s) {
    return String(s || '').toLowerCase().normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function escapeAttr(s) { return escapeHtml(s); }
})();
