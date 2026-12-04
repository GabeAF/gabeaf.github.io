// Google Maps via the Maps JavaScript API — flat map (google.maps.Map)
// and 3D globe (Map3DElement from the "maps3d" library).
import { centerOf } from '../util.js';

let googlePromise = null;
let reportError = () => {};

// Resolved relative to index.html for files stored in /js/providers/data/
const DEFAULT_50M_URL = './js/providers/data/ne_50m_coastline.geojson';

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
      geojsonCache.delete(url);
      throw err;
    });

  geojsonCache.set(url, promise);
  return promise;
}

function loadGoogle(key) {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  if (googlePromise) return googlePromise;

  googlePromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out loading Google Maps')), 20000);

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

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function computeFadeFactor(current, startThreshold, endThreshold, lowerIsCloser) {
  if (startThreshold === endThreshold) return current <= endThreshold ? 0 : 1;
  if (lowerIsCloser) {
    // Globe range decreases as you zoom in (e.g., 1,000,000m -> 200,000m)
    if (current >= startThreshold) return 1;
    if (current <= endThreshold) return 0;
    return clamp01((current - endThreshold) / (startThreshold - endThreshold));
  }
  // Flat map zoom increases as you zoom in (e.g., zoom 7.5 -> 10.5)
  if (current <= startThreshold) return 1;
  if (current >= endThreshold) return 0;
  return clamp01((endThreshold - current) / (endThreshold - startThreshold));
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
    url: coastlineCfg.url || coastlineCfg.midZoomUrl || coastlineCfg.urls?.mid || DEFAULT_50M_URL,
    fadeStartZoom: coastlineCfg.fadeStartZoom ?? 7.5,
    fadeEndZoom: coastlineCfg.fadeEndZoom ?? 10.5,
    fadeStartRange: coastlineCfg.fadeStartRange ?? 1000000,
    fadeEndRange: coastlineCfg.fadeEndRange ?? 200000,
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
  let disposed = false;
  let loaded = false;
  let lastStyleKey = null;

  function applyFadeForZoom(zoom, force = false) {
    if (disposed || !loaded) return;
    const factor = computeFadeFactor(zoom, cfg.fadeStartZoom, cfg.fadeEndZoom, false);
    const effectiveStrokeOpacity = Number((cfg.strokeOpacity * factor).toFixed(3));
    const effectiveGlowOpacity = Number((cfg.glowOpacity * factor).toFixed(3));
    const styleKey = `${effectiveStrokeOpacity}|${effectiveGlowOpacity}`;
    if (!force && styleKey === lastStyleKey) return;
    lastStyleKey = styleKey;

    const visible = effectiveStrokeOpacity > 0;
    map.data.setMap(visible ? map : null);
    if (visible) {
      map.data.setStyle({
        strokeColor: cfg.strokeColor,
        strokeWeight: cfg.baseStrokeWeight,
        strokeOpacity: effectiveStrokeOpacity,
        fillOpacity: 0,
        clickable: false,
        zIndex: 2
      });
    }

    const glowVisible = effectiveGlowOpacity > 0;
    glowLayer.setMap(glowVisible ? map : null);
    if (glowVisible) {
      glowLayer.setStyle({
        strokeColor: cfg.glowColor,
        strokeWeight: cfg.glowWeight,
        strokeOpacity: effectiveGlowOpacity,
        fillOpacity: 0,
        clickable: false,
        zIndex: 1
      });
    }
  }

  fetchGeoJsonCached(cfg.url)
    .then(geojson => {
      if (disposed) return;
      map.data.addGeoJson(geojson);
      if (cfg.glowOpacity > 0) glowLayer.addGeoJson(geojson);
      loaded = true;
      applyFadeForZoom(map.getZoom() ?? 2, true);
    })
    .catch(err => {
      if (!disposed) {
        console.warn(`[coastlines] Failed to load 50m coastlines from "${cfg.url}":`, err);
      }
    });

  const zoomListener = map.addListener('zoom_changed', () => {
    applyFadeForZoom(map.getZoom() ?? 2);
  });

  return () => {
    disposed = true;
    maps.event.removeListener(zoomListener);
    glowLayer.setMap(null);
    map.data.setMap(null);
    clearDataLayer(glowLayer);
    clearDataLayer(map.data);
  };
}

function addGlobeCoastlineLayer(globe, Polyline3DElement, config, dark) {
  const cfg = getCoastlineConfig(config, dark);
  if (!cfg.enabled || !Polyline3DElement) return () => {};

  const hexStroke = toHexColor(cfg.strokeColor, dark ? '#00ffcc' : '#0088cc');
  const hexOuter = toHexColor(cfg.glowColor, hexStroke);
  const BATCH_SIZE = 200;

  let polylines = [];
  let disposed = false;
  let rafId = null;
  let lastFactorBucket = null;

  function applyFadeForRange(range, force = false) {
    if (disposed) return;
    const factor = computeFadeFactor(range, cfg.fadeStartRange, cfg.fadeEndRange, true);
    // Quantize to 0.02 steps so smooth range changes don't churn styles every micro-tick
    const bucket = Math.round(factor * 50) / 50;
    if (!force && bucket === lastFactorBucket) return;
    lastFactorBucket = bucket;

    const showOuter = cfg.glowOpacity > 0 && bucket > 0.15;
    const outerWidth = showOuter ? Number((0.35 * bucket).toFixed(3)) : 0;

    for (const pl of polylines) {
      const shouldAttach = bucket > 0;
      if (shouldAttach && !pl.isConnected) {
        globe.append(pl);
      } else if (!shouldAttach && pl.isConnected) {
        pl.remove();
        continue;
      }
      pl.strokeColor = hexStroke;
      pl.strokeWidth = cfg.baseStrokeWeight;
      pl.outerColor = showOuter ? hexOuter : hexStroke;
      pl.outerWidth = outerWidth;
    }
  }

  fetchGeoJsonCached(cfg.url)
    .then(geojson => {
      if (disposed) return;
      const paths = extractLinePaths(geojson);
      const initialRange = globe.range ?? 20000000;
      const initialFactor = computeFadeFactor(initialRange, cfg.fadeStartRange, cfg.fadeEndRange, true);
      lastFactorBucket = Math.round(initialFactor * 50) / 50;

      let index = 0;
      const step = () => {
        if (disposed) return;
        rafId = null;
        const currentRange = globe.range ?? 20000000;
        const factor = computeFadeFactor(currentRange, cfg.fadeStartRange, cfg.fadeEndRange, true);
        const showOuter = cfg.glowOpacity > 0 && factor > 0.15;
        const outerWidth = showOuter ? Number((0.35 * factor).toFixed(3)) : 0;

        const end = Math.min(index + BATCH_SIZE, paths.length);
        for (; index < end; index++) {
          const pl = new Polyline3DElement({
            strokeColor: hexStroke,
            strokeWidth: cfg.baseStrokeWeight,
            outerColor: showOuter ? hexOuter : hexStroke,
            outerWidth,
            altitudeMode: 'CLAMP_TO_GROUND',
            drawsOccludedSegments: true
          });
          pl.path = paths[index];
          if (factor > 0) globe.append(pl);
          polylines.push(pl);
        }

        if (index < paths.length) {
          rafId = requestAnimationFrame(step);
        }
      };

      rafId = requestAnimationFrame(step);
    })
    .catch(err => {
      if (!disposed) {
        console.warn(`[coastlines:globe] Failed to load 50m coastlines from "${cfg.url}":`, err);
      }
    });

  const onRangeChange = () => applyFadeForRange(globe.range ?? 20000000);
  globe.addEventListener('gmp-rangechange', onRangeChange);

  return () => {
    disposed = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    globe.removeEventListener('gmp-rangechange', onRangeChange);
    for (const pl of polylines) pl.remove();
    polylines = [];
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
    mapId: config.google.mapId || 'DEMO_MAP_ID',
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
    range: 20000000,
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
