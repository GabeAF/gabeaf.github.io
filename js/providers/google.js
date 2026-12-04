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

// Shared session cache for fetched & parsed GeoJSON objects by URL
const geojsonCache = new globalThis.Map();

function fetchGeoJsonCached(url) {
  if (geojsonCache.has(url)) {
    return geojsonCache.get(url);
  }

  const promise = fetch(url, { cache: 'no-cache' })
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.json();
    })
    .catch(err => {
      // Allow retries if a transient network error occurred
      geojsonCache.delete(url);
      throw err;
    });

  geojsonCache.set(url, promise);
  return promise;
}

function preloadCoastlineTiers(urls, priorityTier) {
  const order = [priorityTier, 'low', 'mid', 'high'].filter(
    (tier, idx, arr) => tier && urls[tier] && arr.indexOf(tier) === idx
  );

  // Start priority tier immediately; stagger background tiers slightly so initial render stays smooth
  const [firstTier, ...restTiers] = order;
  if (firstTier) fetchGeoJsonCached(urls[firstTier]).catch(() => {});

  const timer = setTimeout(() => {
    for (const tier of restTiers) {
      fetchGeoJsonCached(urls[tier]).catch(() => {});
    }
  }, 400);

  return () => clearTimeout(timer);
}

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

function toHexColor(color, fallback = '#00ffcc') {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color.trim())) {
    return color.trim();
  }
  return fallback;
}

function getCoastlineConfig(config, dark) {
  const coastlineCfg = config.google?.coastlines || {};
  const strokeColor = coastlineCfg.strokeColor || (dark ? '#00ffcc' : '#0088cc');
  const baseStrokeWeight = coastlineCfg.strokeWeight ?? 1.5;
  const strokeOpacity = coastlineCfg.strokeOpacity ?? 0.95;
  const glowColor = coastlineCfg.glowColor || strokeColor;
  const glowWeight = coastlineCfg.glowWeight ?? baseStrokeWeight * 3.6;
  const glowOpacity = coastlineCfg.glowOpacity ?? (dark ? 0.22 : 0.14);

  return {
    enabled: coastlineCfg.enabled !== false,
    urls: {
      low: coastlineCfg.lowZoomUrl || coastlineCfg.urls?.low || DEFAULT_COASTLINE_URLS.low,
      mid: coastlineCfg.midZoomUrl || coastlineCfg.urls?.mid || DEFAULT_COASTLINE_URLS.mid,
      high: coastlineCfg.highZoomUrl || coastlineCfg.urls?.high || DEFAULT_COASTLINE_URLS.high
    },
    midZoomThreshold: coastlineCfg.midZoomThreshold ?? 4,
    highZoomThreshold: coastlineCfg.highZoomThreshold ?? 7,
    glowMaxZoom: coastlineCfg.glowMaxZoom ?? ((coastlineCfg.midZoomThreshold ?? 4) - 1),
    midRangeThreshold: coastlineCfg.midRangeThreshold ?? 6000000,
    highRangeThreshold: coastlineCfg.highRangeThreshold ?? 1500000,
    glowMaxRange: coastlineCfg.glowMaxRange ?? (coastlineCfg.midRangeThreshold ?? 6000000),
    strokeColor,
    baseStrokeWeight,
    strokeOpacity,
    glowColor,
    glowWeight,
    glowOpacity
  };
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

function getTierForRange(range, midRangeThreshold, highRangeThreshold) {
  if (range <= highRangeThreshold) return 'high';
  if (range <= midRangeThreshold) return 'mid';
  return 'low';
}

function extractLinePaths(geojson) {
  const paths = [];
  const toLatLngPath = coords => {
    if (!Array.isArray(coords) || coords.length < 2) return null;
    const path = coords
      .filter(pt => Array.isArray(pt) && typeof pt[0] === 'number' && typeof pt[1] === 'number')
      .map(([lng, lat]) => ({ lat, lng }));
    return path.length >= 2 ? path : null;
  };

  const visitGeometry = geom => {
    if (!geom) return;
    if (geom.type === 'LineString') {
      const path = toLatLngPath(geom.coordinates);
      if (path) paths.push(path);
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      for (const line of geom.coordinates) {
        const path = toLatLngPath(line);
        if (path) paths.push(path);
      }
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach(visitGeometry);
    }
  };

  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    for (const f of geojson.features) visitGeometry(f?.geometry);
  } else if (geojson?.type === 'Feature') {
    visitGeometry(geojson.geometry);
  } else {
    visitGeometry(geojson);
  }

  return paths;
}

function addCoastlineLayer(map, maps, config, dark) {
  const cfg = getCoastlineConfig(config, dark);
  if (!cfg.enabled) return () => {};

  const glowLayer = new maps.Data({ map });

  let activeTier = null; // 'low' | 'mid' | 'high'
  let loadToken = 0;
  let disposed = false;

  function applyStylesForZoom(zoom) {
    const weightByTier = {
      low: cfg.baseStrokeWeight,
      mid: Math.max(1, cfg.baseStrokeWeight * 0.85),
      high: Math.max(0.8, cfg.baseStrokeWeight * 0.7)
    };
    const effectiveWeight = weightByTier[activeTier] ?? cfg.baseStrokeWeight;

    map.data.setStyle({
      strokeColor: cfg.strokeColor,
      strokeWeight: effectiveWeight,
      strokeOpacity: cfg.strokeOpacity,
      fillOpacity: 0,
      clickable: false,
      zIndex: 2
    });

    const showGlow = cfg.glowOpacity > 0 && zoom <= cfg.glowMaxZoom;
    glowLayer.setStyle({
      strokeColor: cfg.glowColor,
      strokeWeight: cfg.glowWeight,
      strokeOpacity: showGlow ? cfg.glowOpacity : 0,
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
      const geojson = await fetchGeoJsonCached(url);
      if (disposed || token !== loadToken) return;
      map.data.addGeoJson(geojson);

      const currentZoom = map.getZoom() ?? 2;
      applyStylesForZoom(currentZoom);
      if (currentZoom <= cfg.glowMaxZoom && cfg.glowOpacity > 0) {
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
    const desiredTier = getTierForZoom(zoom, cfg.midZoomThreshold, cfg.highZoomThreshold);
    const targetUrl = cfg.urls[desiredTier];

    if (desiredTier !== activeTier) {
      activeTier = desiredTier;
      const token = ++loadToken;
      clearDataLayer(map.data);
      clearDataLayer(glowLayer);
      applyStylesForZoom(zoom);
      loadTierIntoMain(desiredTier, targetUrl, token);
    } else {
      applyStylesForZoom(zoom);
      if (zoom <= cfg.glowMaxZoom && cfg.glowOpacity > 0 && glowLayer.getMap()) {
        let hasGlow = false;
        glowLayer.forEach(() => { hasGlow = true; });
        if (!hasGlow) syncGlowFeaturesFromMain(loadToken);
      }
    }
  }

  const initialTier = getTierForZoom(map.getZoom() ?? 2, cfg.midZoomThreshold, cfg.highZoomThreshold);
  const stopPreload = preloadCoastlineTiers(cfg.urls, initialTier);

  syncForCurrentView();
  const zoomListener = map.addListener('zoom_changed', syncForCurrentView);

  return () => {
    disposed = true;
    loadToken++;
    stopPreload();
    maps.event.removeListener(zoomListener);
    glowLayer.setMap(null);
    clearDataLayer(map.data);
  };
}

function addGlobeCoastlineLayer(globe, Polyline3DElement, config, dark) {
  const cfg = getCoastlineConfig(config, dark);
  if (!cfg.enabled || !Polyline3DElement) return () => {};

  const hexStroke = toHexColor(cfg.strokeColor, dark ? '#00ffcc' : '#0088cc');
  const hexOuter = toHexColor(cfg.glowColor, hexStroke);

  let activeTier = null; // 'low' | 'mid' | 'high'
  let polylines = [];
  let loadToken = 0;
  let disposed = false;

  function clearPolylines() {
    for (const pl of polylines) pl.remove();
    polylines = [];
  }

  function styleForRange(range) {
    const widthByTier = {
      low: Math.max(2, cfg.baseStrokeWeight * 1.5),
      mid: Math.max(1.5, cfg.baseStrokeWeight * 1.2),
      high: Math.max(1.2, cfg.baseStrokeWeight)
    };
    const strokeWidth = widthByTier[activeTier] ?? cfg.baseStrokeWeight;
    const showOuter = cfg.glowOpacity > 0 && range <= cfg.glowMaxRange;

    return {
      strokeColor: hexStroke,
      strokeWidth,
      outerColor: showOuter ? hexOuter : hexStroke,
      outerWidth: showOuter ? 0.35 : 0
    };
  }

  function applyStylesToCurrentRange() {
    if (disposed) return;
    const range = globe.range ?? 20000000;
    const style = styleForRange(range);
    for (const pl of polylines) {
      pl.strokeColor = style.strokeColor;
      pl.strokeWidth = style.strokeWidth;
      pl.outerColor = style.outerColor;
      pl.outerWidth = style.outerWidth;
    }
  }

  async function loadTierIntoGlobe(tier, url, range, token) {
    try {
      const geojson = await fetchGeoJsonCached(url);
      if (disposed || token !== loadToken) return;

      const paths = extractLinePaths(geojson);
      const style = styleForRange(range);
      const nextPolylines = [];

      for (const path of paths) {
        const pl = new Polyline3DElement({
          strokeColor: style.strokeColor,
          strokeWidth: style.strokeWidth,
          outerColor: style.outerColor,
          outerWidth: style.outerWidth,
          altitudeMode: 'CLAMP_TO_GROUND',
          drawsOccludedSegments: true
        });
        pl.path = path;
        globe.append(pl);
        nextPolylines.push(pl);
      }

      if (disposed || token !== loadToken) {
        for (const pl of nextPolylines) pl.remove();
        return;
      }
      polylines = nextPolylines;
    } catch (err) {
      if (!disposed && token === loadToken) {
        console.warn(`[coastlines:globe] Failed to load "${tier}" tier from "${url}":`, err);
      }
    }
  }

  function syncForCurrentRange() {
    if (disposed) return;
    const range = globe.range ?? 20000000;
    const desiredTier = getTierForRange(range, cfg.midRangeThreshold, cfg.highRangeThreshold);
    const targetUrl = cfg.urls[desiredTier];

    if (desiredTier !== activeTier) {
      activeTier = desiredTier;
      const token = ++loadToken;
      clearPolylines();
      loadTierIntoGlobe(desiredTier, targetUrl, range, token);
    } else {
      applyStylesToCurrentRange();
    }
  }

  const initialTier = getTierForRange(globe.range ?? 20000000, cfg.midRangeThreshold, cfg.highRangeThreshold);
  const stopPreload = preloadCoastlineTiers(cfg.urls, initialTier);

  syncForCurrentRange();
  globe.addEventListener('gmp-rangechange', syncForCurrentRange);

  return () => {
    disposed = true;
    loadToken++;
    stopPreload();
    globe.removeEventListener('gmp-rangechange', syncForCurrentRange);
    clearPolylines();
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
      content: pin
    });
    marker.addEventListener('gmp-click', () => onSelect(p.id));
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
async function createGlobe(container, maps, { points, config, dark, onSelect, onMapClick }) {
  const { Map3DElement, Marker3DInteractiveElement, Polyline3DElement } = await maps.importLibrary('maps3d');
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

  const cleanupCoastlines = addGlobeCoastlineLayer(globe, Polyline3DElement, config, dark);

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
    destroy() {
      cleanupCoastlines();
      globe.remove();
    }
  };
}
```[cite: 4, 6]

### What Changed
* **`geojsonCache` & `fetchGeoJsonCached`:** Stores each tier's fetch/parse promise by URL so `ne_110m_coastline.geojson`, `ne_50m_coastline.geojson`, and `ne_10m_coastline.geojson` are only downloaded and parsed once per session across both flat map and 3D globe views[cite: 4].
* **`preloadCoastlineTiers`:** Loads the starting tier immediately and queues the remaining two tiers 400 ms later so subsequent zoom tier switches don't wait on network fetches.
* **Cleanup safety:** Cancels the background preload timer when `cleanupCoastlines()` runs (such as when switching views or providers).

<FollowUp label="Want to check how quickly tier switches feel once preloaded, or adjust the preload delay?" query="How can I adjust the background preload delay or only preload the mid tier first if my 10m file is large?"/>