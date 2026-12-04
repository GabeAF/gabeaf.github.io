// Google Maps via the Maps JavaScript API — flat map (google.maps.Map)
// and 3D globe (Map3DElement from the "maps3d" library).
import { centerOf } from '../util.js';

let googlePromise = null;
let reportError = () => {};

// Resolved relative to index.html for files stored in /js/providers/data/
const DEFAULT_COASTLINE_URLS = {
  low: './js/providers/data/ne_110m_coastline.geojson',
  mid: './js/providers/data/ne_50m_coastline.geojson',
  high: './js/providers/data/ne_10m_coastline.geojson'
};

function loadGoogle(key) {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  if (googlePromise) return googlePromise;

  googlePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out loading Google Maps')), 20000);

    // Google calls this global when the key is invalid or not allowed for this site.
    window.gm_authFailure = () => reportError(
      'Google rejected the API key. Check that the key allows this website and that the Maps JavaScript API is enabled.');

    window.__atlasGoogleReady = () => { clearTimeout(timer); resolve(window.google.maps); };

    const params = new URLSearchParams({
      key, v: 'weekly', loading: 'async', callback: '__atlasGoogleReady'
    });
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?' + params;
    s.async = true;
    s.onerror = () => { clearTimeout(timer); reject(new Error('could not reach maps.googleapis.com')); };
    document.head.appendChild(s);
  });

  googlePromise.catch(() => { googlePromise = null; });
  return googlePromise;
}

function clearDataLayer(dataLayer) {
  const toRemove = [];
  dataLayer.forEach(feature => toRemove.push(feature));
  for (const feature of toRemove) dataLayer.remove(feature);
}

function getTierForZoom(zoom, midThreshold, highThreshold) {
  if (zoom >= highThreshold) return 'high';
  if (zoom >= midThreshold) return 'mid';
  return 'low';
}

function addCoastlineLayer(map, maps, config, dark) {
  const coastlineCfg = config.google?.coastlines || {};
  if (coastlineCfg.enabled === false) return () => {};

  const urls = {
    low: coastlineCfg.lowZoomUrl || coastlineCfg.urls?.low || DEFAULT_COASTLINE_URLS.low,
    mid: coastlineCfg.midZoomUrl || coastlineCfg.urls?.mid || DEFAULT_COASTLINE_URLS.mid,
    high: coastlineCfg.highZoomUrl || coastlineCfg.urls?.high || DEFAULT_COASTLINE_URLS.high
  };

  const midZoomThreshold = coastlineCfg.midZoomThreshold ?? 4;
  const highZoomThreshold = coastlineCfg.highZoomThreshold ?? 7;
  const glowMaxZoom = coastlineCfg.glowMaxZoom ?? (midZoomThreshold - 1);

  const strokeColor = coastlineCfg.strokeColor || (dark ? '#00ffcc' : '#0088cc');
  const baseStrokeWeight = coastlineCfg.strokeWeight ?? 1.5;
  const strokeOpacity = coastlineCfg.strokeOpacity ?? 0.95;

  const glowColor = coastlineCfg.glowColor || strokeColor;
  const glowWeight = coastlineCfg.glowWeight ?? baseStrokeWeight * 3.6;
  const glowOpacity = coastlineCfg.glowOpacity ?? (dark ? 0.22 : 0.14);

  const glowLayer = new maps.Data({ map });

  let activeTier = null; // 'low' | 'mid' | 'high'
  let loadToken = 0;
  let disposed = false;

  function applyStylesForZoom(zoom) {
    const weightByTier = {
      low: baseStrokeWeight,
      mid: Math.max(1, baseStrokeWeight * 0.85),
      high: Math.max(0.8, baseStrokeWeight * 0.7)
    };
    const effectiveWeight = weightByTier[activeTier] ?? baseStrokeWeight;

    map.data.setStyle({
      strokeColor,
      strokeWeight: effectiveWeight,
      strokeOpacity,
      fillOpacity: 0,
      clickable: false,
      zIndex: 2
    });

    const showGlow = glowOpacity > 0 && zoom <= glowMaxZoom;
    glowLayer.setStyle({
      strokeColor: glowColor,
      strokeWeight: glowWeight,
      strokeOpacity: showGlow ? glowOpacity : 0,
      fillOpacity: 0,
      clickable: false,
      zIndex: 1
    });
  }

  function syncGlowFeaturesFromMain(token) {
    if (disposed || token !== loadToken) return;
    clearDataLayer(glowLayer);

    const features = [];
    map.data.forEach(f => {
      let geometry = null;
      f.toGeoJson(g => { geometry = g; });
      if (geometry) {
        features.push({
          type: 'Feature',
          properties: {},
          geometry
        });
      }
    });

    if (features.length) {
      glowLayer.addGeoJson({
        type: 'FeatureCollection',
        features
      });
    }
  }

  async function loadTierIntoMain(tier, url, token) {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const geojson = await res.json();
      if (disposed || token !== loadToken) return;
      map.data.addGeoJson(geojson);

      const currentZoom = map.getZoom() ?? 2;
      applyStylesForZoom(currentZoom);
      if (currentZoom <= glowMaxZoom && glowOpacity > 0) {
        syncGlowFeaturesFromMain(token);
      }
    } catch (err) {
      if (!disposed && token === loadToken) {
        console.warn(`[coastlines] Failed to load "${tier}" tier from "${url}":`, err);
      }
    }
  }

  function syncForCurrentView() {
    if (disposed) return;
    const zoom = map.getZoom() ?? 2;
    const desiredTier = getTierForZoom(zoom, midZoomThreshold, highZoomThreshold);
    const targetUrl = urls[desiredTier];

    if (desiredTier !== activeTier) {
      activeTier = desiredTier;
      const token = ++loadToken;
      clearDataLayer(map.data);
      clearDataLayer(glowLayer);
      applyStylesForZoom(zoom);
      loadTierIntoMain(desiredTier, targetUrl, token);
    } else {
      applyStylesForZoom(zoom);
      if (zoom <= glowMaxZoom && glowOpacity > 0 && glowLayer.getMap()) {
        let hasGlow = false;
        glowLayer.forEach(() => { hasGlow = true; });
        if (!hasGlow) syncGlowFeaturesFromMain(loadToken);
      }
    }
  }

  syncForCurrentView();
  const zoomListener = map.addListener('zoom_changed', syncForCurrentView);

  return () => {
    disposed = true;
    loadToken++;
    maps.event.removeListener(zoomListener);
    glowLayer.setMap(null);
    clearDataLayer(map.data);
  };
}

export async function create(container, opts) {
  reportError = opts.onError;
  const maps = await loadGoogle(opts.config.google.apiKey);
  return opts.view === 'globe' ? createGlobe(container, maps, opts) : createFlat(container, maps, opts);
}

/* ---------- Flat map ---------- */
async function createFlat(container, maps, { points, config, dark, onSelect, onMapClick }) {
  const { Map } = await maps.importLibrary('maps');
  const { AdvancedMarkerElement, PinElement } = await maps.importLibrary('marker');

  const map = new Map(container, {
    center: { lat: 20, lng: 0 },
    zoom: 2,
    mapId: config.google.mapId || 'DEMO_MAP_ID',   // Advanced Markers require a Map ID
    colorScheme: dark ? 'DARK' : 'LIGHT',
    gestureHandling: 'greedy',
    streetViewControl: false,
    fullscreenControl: false,
    mapTypeControlOptions: { position: maps.ControlPosition.TOP_RIGHT }
  });

  const cleanupCoastlines = addCoastlineLayer(map, maps, config, dark);

  const byId = new globalThis.Map();
  for (const p of points) {
    const pin = new PinElement({ background: p.color, borderColor: '#ffffff', glyphColor: '#ffffff' });
    const marker = new AdvancedMarkerElement({
      position: { lat: p.lat, lng: p.lng },
      title: p.name,
      content: pin.element ?? pin
    });
    marker.addListener('click', () => onSelect(p.id));
    byId.set(p.id, marker);
  }

  map.addListener('click', e => {
    if (e.latLng) onMapClick({ lat: e.latLng.lat(), lng: e.latLng.lng() });
  });

  return {
    setVisible(ids) {
      for (const [id, m] of byId) m.map = ids.has(id) ? map : null;
    },
    focus(id) {
      const m = byId.get(id);
      if (!m) return;
      map.panTo(m.position);
      if (map.getZoom() < 6) map.setZoom(6);
    },
    fitAll(pts) {
      if (pts.length > 1) {
        const b = new maps.LatLngBounds();
        pts.forEach(p => b.extend({ lat: p.lat, lng: p.lng }));
        map.fitBounds(b, 60);
      } else {
        map.setCenter(centerOf(pts));
        map.setZoom(pts.length ? 6 : 2);
      }
    },
    destroy() {
      cleanupCoastlines();
      for (const m of byId.values()) m.map = null;
      maps.event.clearInstanceListeners(map);
    }
  };
}

/* ---------- 3D globe ---------- */
async function createGlobe(container, maps, { points, config, onSelect, onMapClick }) {
  const { Map3DElement, Marker3DInteractiveElement } = await maps.importLibrary('maps3d');
  const { PinElement } = await maps.importLibrary('marker');

  const start = centerOf(points);
  const globe = new Map3DElement({
    center: { lat: start.lat, lng: start.lng, altitude: 0 },
    range: 20000000,          // ~20,000 km away shows the whole planet
    tilt: 0,
    heading: 0,
    mode: config.google.globeMode || 'ROADMAP'
  });
  container.appendChild(globe);

  const byId = new Map();
  for (const p of points) {
    const marker = new Marker3DInteractiveElement({
      position: { lat: p.lat, lng: p.lng },
      title: p.name
    });
    marker.append(new PinElement({ background: p.color, borderColor: '#ffffff', glyphColor: '#ffffff' }));
    marker.addEventListener('gmp-click', ev => { ev.stopPropagation?.(); onSelect(p.id); });
    byId.set(p.id, { marker, p });
  }

  globe.addEventListener('gmp-click', e => {
    if (e.position) onMapClick({ lat: e.position.lat, lng: e.position.lng });
  });

  return {
    setVisible(ids) {
      for (const [id, { marker }] of byId) {
        if (ids.has(id)) { if (!marker.isConnected) globe.append(marker); }
        else marker.remove();
      }
    },
    focus(id) {
      const entry = byId.get(id);
      if (!entry) return;
      globe.flyCameraTo({
        endCamera: {
          center: { lat: entry.p.lat, lng: entry.p.lng, altitude: 0 },
          range: 250000, tilt: 45, heading: 0
        },
        durationMillis: 2500
      });
    },
    fitAll(pts) {
      const c = centerOf(pts);
      globe.flyCameraTo({
        endCamera: { center: { lat: c.lat, lng: c.lng, altitude: 0 }, range: 20000000, tilt: 0, heading: 0 },
        durationMillis: 1
      });
    },
    destroy() { globe.remove(); }
  };
}