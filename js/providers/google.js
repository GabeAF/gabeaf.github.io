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

  // Default HTTP caching: the coastline data never changes, so after the first
  // visit the browser reuses its copy instead of re-checking with the server.
  // (If you ever replace the file, rename it or add ?v=2 to its URL.)
  const promise = fetch(url)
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

function toRgbHex(color, fallback = '#00ffcc') {
  if (typeof color === 'string') {
    const trimmed = color.trim();
    const match6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
    if (match6) return `#${match6[1]}`;
    const match8 = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})$/.exec(trimmed);
    if (match8) return `#${match8[1]}`;
  }
  return fallback;
}

function withAlphaHex(rgbHex, alpha01) {
  const clamped = Math.max(0, Math.min(1, alpha01));
  const byte = Math.round(clamped * 255).toString(16).padStart(2, '0');
  return `${rgbHex}${byte}`;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function quantizeToSteps(factor, stepCount = 4) {
  const clamped = clamp01(factor);
  if (clamped <= 0) return 0;
  if (clamped >= 1) return 1;
  const steps = Math.max(1, Math.round(stepCount));
  return Math.round(clamped * steps) / steps;
}

function computeFadeFactor(current, startThreshold, endThreshold, lowerIsCloser, stepCount = 4) {
  let raw = 1;
  if (startThreshold === endThreshold) {
    raw = current <= endThreshold ? 0 : 1;
  } else if (lowerIsCloser) {
    if (current >= startThreshold) raw = 1;
    else if (current <= endThreshold) raw = 0;
    else raw = (current - endThreshold) / (startThreshold - endThreshold);
  } else {
    if (current <= startThreshold) raw = 1;
    else if (current >= endThreshold) raw = 0;
    else raw = (endThreshold - current) / (endThreshold - startThreshold);
  }
  return quantizeToSteps(raw, stepCount);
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
    fadeStartZoom: coastlineCfg.fadeStartZoom ?? 7.8,
    fadeEndZoom: coastlineCfg.fadeEndZoom ?? 10.8,
    fadeStartRange: coastlineCfg.fadeStartRange ?? 600000,
    fadeEndRange: coastlineCfg.fadeEndRange ?? 140000,
    opacitySteps: coastlineCfg.opacitySteps ?? 4,
    // Globe performance options (all optional, see config.js)
    globeCulling: coastlineCfg.globeCulling !== false,
    globeChunkPoints: coastlineCfg.globeChunkPoints ?? 400,
    globeCullAboveRange: coastlineCfg.globeCullAboveRange ?? 4000000,
    globeAltitudeMode: coastlineCfg.globeAltitudeMode ?? 'CLAMP_TO_GROUND',
    // Globe line widths are in device pixels, flat-map widths in screen pixels, so
    // by default widths are multiplied by the display's pixel ratio (2 on Retina)
    // to make both views match. Set a number (e.g. 1) to override.
    globeWidthScale: typeof coastlineCfg.globeWidthScale === 'number'
      ? coastlineCfg.globeWidthScale
      : (globalThis.devicePixelRatio || 1),
    // 1 = same glow strength as the flat map; raise it to make the globe glow stronger.
    globeGlowBoost: coastlineCfg.globeGlowBoost ?? 1,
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

function pointsMatch(a, b, eps = 1e-6) {
  return Math.abs(a.lat - b.lat) <= eps && Math.abs(a.lng - b.lng) <= eps;
}

function mergeConnectedPaths(rawPaths) {
  if (rawPaths.length <= 1) return rawPaths;

  const startIndex = new globalThis.Map();
  const endIndex = new globalThis.Map();
  const keyOf = pt => `${pt.lat.toFixed(5)},${pt.lng.toFixed(5)}`;

  const registerEndpoint = (map, pt, pathIdx) => {
    const k = keyOf(pt);
    let list = map.get(k);
    if (!list) {
      list = [];
      map.set(k, list);
    }
    list.push(pathIdx);
  };

  const segments = rawPaths.map(p => ({ pts: p, active: true }));
  for (let i = 0; i < segments.length; i++) {
    registerEndpoint(startIndex, segments[i].pts[0], i);
    registerEndpoint(endIndex, segments[i].pts[segments[i].pts.length - 1], i);
  }

  const merged = [];
  for (let i = 0; i < segments.length; i++) {
    const cur = segments[i];
    if (!cur.active) continue;
    cur.active = false;

    // Points are appended with plain loops, never `push(...bigArray)`: spreading
    // a very long array into arguments throws RangeError (limit ~100k points),
    // which long coastlines such as Eurasia can exceed at 10m detail.
    const chain = cur.pts.slice();

    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const candidates = startIndex.get(keyOf(tail)) || [];
      for (const idx of candidates) {
        const cand = segments[idx];
        if (!cand || !cand.active) continue;
        if (pointsMatch(tail, cand.pts[0])) {
          cand.active = false;
          for (let k = 1; k < cand.pts.length; k++) chain.push(cand.pts[k]);
          extended = true;
          break;
        }
      }
    }

    // Segments that come before the chain are collected and joined once at the
    // end; `unshift` would re-copy the whole chain every time (quadratic).
    const before = [];
    let head = chain[0];
    extended = true;
    while (extended) {
      extended = false;
      const candidates = endIndex.get(keyOf(head)) || [];
      for (const idx of candidates) {
        const cand = segments[idx];
        if (!cand || !cand.active) continue;
        if (pointsMatch(cand.pts[cand.pts.length - 1], head)) {
          cand.active = false;
          before.push(cand.pts);
          head = cand.pts[0];
          extended = true;
          break;
        }
      }
    }

    if (before.length) {
      const joined = [];
      for (let b = before.length - 1; b >= 0; b--) {
        const part = before[b];
        for (let k = 0; k < part.length - 1; k++) joined.push(part[k]);
      }
      for (let k = 0; k < chain.length; k++) joined.push(chain[k]);
      merged.push(joined);
    } else {
      merged.push(chain);
    }
  }

  return merged;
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

  return mergeConnectedPaths(paths);
}

/**
 * Groups the main coastline layer and glow layer into a single overlay object
 * so opacity changes update the overlay together without reloading GeoJSON.
 */
function createCoastlineOverlay(map, maps, cfg) {
  const mainLayer = map.data;
  const glowLayer = cfg.glowOpacity > 0 ? new maps.Data({ map }) : null;
  let loaded = false;
  let disposed = false;
  let lastOpacityKey = null;

  function setOpacity(factor, force = false) {
    if (disposed || !loaded) return;
    const clamped = clamp01(factor);
    const strokeOpacity = Number((cfg.strokeOpacity * clamped).toFixed(3));
    const glowOpacity = glowLayer ? Number((cfg.glowOpacity * clamped).toFixed(3)) : 0;
    const key = `${strokeOpacity}|${glowOpacity}`;
    if (!force && key === lastOpacityKey) return;
    lastOpacityKey = key;

    mainLayer.setStyle({
      strokeColor: cfg.strokeColor,
      strokeWeight: cfg.baseStrokeWeight,
      strokeOpacity,
      fillOpacity: 0,
      clickable: false,
      // Once fully faded out, stop drawing instead of drawing at 0% opacity.
      visible: clamped > 0,
      zIndex: 2
    });

    if (glowLayer) {
      glowLayer.setStyle({
        strokeColor: cfg.glowColor,
        strokeWeight: cfg.glowWeight,
        strokeOpacity: glowOpacity,
        fillOpacity: 0,
        clickable: false,
        visible: clamped > 0,
        zIndex: 1
      });
    }
  }

  function load(geojson) {
    if (disposed || loaded) return;
    mainLayer.addGeoJson(geojson);
    if (glowLayer) glowLayer.addGeoJson(geojson);
    loaded = true;
  }

  function destroy() {
    disposed = true;
    if (glowLayer) {
      glowLayer.setMap(null);
      clearDataLayer(glowLayer);
    }
    clearDataLayer(mainLayer);
  }

  return { load, setOpacity, destroy };
}

function addCoastlineLayer(map, maps, config, dark) {
  const cfg = getCoastlineConfig(config, dark);
  if (!cfg.enabled) return () => {};

  const overlay = createCoastlineOverlay(map, maps, cfg);
  let disposed = false;

  function syncForZoom() {
    if (disposed) return;
    const zoom = map.getZoom() ?? 2;
    const factor = computeFadeFactor(zoom, cfg.fadeStartZoom, cfg.fadeEndZoom, false, cfg.opacitySteps);
    overlay.setOpacity(factor);
  }

  fetchGeoJsonCached(cfg.url)
    .then(geojson => {
      if (disposed) return;
      overlay.load(geojson);
      const zoom = map.getZoom() ?? 2;
      overlay.setOpacity(
        computeFadeFactor(zoom, cfg.fadeStartZoom, cfg.fadeEndZoom, false, cfg.opacitySteps),
        true
      );
    })
    .catch(err => {
      if (!disposed) {
        console.warn(`[coastlines] Failed to load 50m coastlines from "${cfg.url}":`, err);
      }
    });

  const zoomListener = map.addListener('zoom_changed', syncForZoom);

  return () => {
    disposed = true;
    maps.event.removeListener(zoomListener);
    overlay.destroy();
  };
}

/* ---- Globe coastlines: only keep what is near the camera on the globe ---- */

const EARTH_KM = 6371;

function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Splits long coastlines into pieces of at most `maxPoints` points and records
 * where each piece is (centre + radius). A single line such as Eurasia would
 * otherwise be all-or-nothing; as pieces, the parts that are off-screen can be
 * left out of the scene.
 */
function chunkPaths(paths, maxPoints) {
  const chunks = [];
  const add = pts => {
    const c = centerOf(pts);
    let radiusKm = 0;
    for (const p of pts) radiusKm = Math.max(radiusKm, haversineKm(c.lat, c.lng, p.lat, p.lng));
    chunks.push({ path: pts, lat: c.lat, lng: c.lng, radiusKm, el: null, attached: false });
  };
  const size = Math.max(10, Math.round(maxPoints));
  for (const path of paths) {
    if (path.length <= size) { add(path); continue; }
    for (let i = 0; i < path.length - 1; i += size - 1) {   // pieces share their end point
      add(path.slice(i, Math.min(path.length, i + size)));
    }
  }
  return chunks;
}

function addGlobeCoastlineLayer(globe, Polyline3DElement, config, dark) {
  const cfg = getCoastlineConfig(config, dark);
  if (!cfg.enabled || !Polyline3DElement) return () => {};

  const rgbStroke = toRgbHex(cfg.strokeColor, dark ? '#00ffcc' : '#0088cc');
  const rgbOuter = toRgbHex(cfg.glowColor, rgbStroke);
  // Same recipe as the flat map: a thin bright line drawn over a wide, faint
  // copy of itself. (The 3D line's built-in "outer" band stays inside the line's
  // own width, so it can't make a wide glow by itself.)
  const coreWidth = Math.max(1, cfg.baseStrokeWeight * cfg.globeWidthScale);
  const glowWidth = cfg.glowOpacity > 0 ? cfg.glowWeight * cfg.globeWidthScale : 0;
  const BATCH_SIZE = 250;            // pieces handled per frame while loading
  const MAX_ATTACH_PER_UPDATE = 150; // pieces added per frame when many return at once

  let chunks = [];
  let disposed = false;
  let batchRafId = null;
  let updateRafId = null;
  let pollId = null;
  let batchComplete = false;
  let lastStep = null;

  function computeGlobeColors(range) {
    const step = computeFadeFactor(range, cfg.fadeStartRange, cfg.fadeEndRange, true, cfg.opacitySteps);
    return {
      step,
      strokeColor: withAlphaHex(rgbStroke, step * cfg.strokeOpacity),
      glowColor: withAlphaHex(rgbOuter, Math.min(0.9, step * cfg.glowOpacity * cfg.globeGlowBoost))
    };
  }

  function readCamera() {
    const c = globe.center;
    return { range: globe.range ?? 20000000, lat: c?.lat ?? 0, lng: c?.lng ?? 0 };
  }

  // How far from the camera's centre point (in km along the surface) we still
  // keep coastlines. Generous on purpose so nothing pops in at the screen edge
  // when the camera is tilted; never more than the distance to the horizon.
  function viewRadiusKm(rangeM) {
    const rangeKm = rangeM / 1000;
    const horizonKm = EARTH_KM * Math.acos(EARTH_KM / (EARTH_KM + rangeKm));
    return Math.min(horizonKm, rangeKm * 2.5 + 300);
  }

  function cullingFor(cam) {
    const on = cfg.globeCulling && cam.range < cfg.globeCullAboveRange;
    return { on, radius: on ? viewRadiusKm(cam.range) : Infinity };
  }

  // A piece that is already on the globe is kept until it is clearly out of
  // view (25% further out), so panning back and forth doesn't flicker pieces.
  function wants(chunk, cam, cull) {
    if (!cull.on) return true;
    const gap = haversineKm(cam.lat, cam.lng, chunk.lat, chunk.lng) - chunk.radiusKm;
    return gap <= (chunk.attached ? cull.radius * 1.25 : cull.radius);
  }

  function attach(chunk, colors) {
    if (!chunk.el) {                       // elements are created only when first needed
      const make = (color, width) => {
        const el = new Polyline3DElement({
          strokeColor: color,
          strokeWidth: width,
          altitudeMode: cfg.globeAltitudeMode,
          drawsOccludedSegments: false
        });
        el.path = chunk.path;
        return el;
      };
      chunk.glow = glowWidth > 0 ? make(colors.glowColor, glowWidth) : null;
      chunk.el = make(colors.strokeColor, coreWidth);
    } else {
      chunk.el.strokeColor = colors.strokeColor;
      if (chunk.glow) chunk.glow.strokeColor = colors.glowColor;
    }
    chunk.attached = true;
    if (chunk.glow) globe.append(chunk.glow);   // glow first so the bright line sits on top
    globe.append(chunk.el);
  }

  function detach(chunk) {
    if (!chunk.attached) return;
    chunk.attached = false;
    chunk.glow?.remove();
    chunk.el.remove();
  }

  function update(force = false) {
    if (disposed || !batchComplete) return;
    const cam = readCamera();
    const colors = computeGlobeColors(cam.range);
    const restyle = force || colors.step !== lastStep;
    lastStep = colors.step;

    // Fully faded out: take every line off the globe.
    if (colors.step === 0) {
      for (const c of chunks) detach(c);
      return;
    }

    const cull = cullingFor(cam);
    let added = 0;
    let deferred = false;
    for (const c of chunks) {
      const want = wants(c, cam, cull);
      if (want && !c.attached) {
        if (added < MAX_ATTACH_PER_UPDATE) { attach(c, colors); added++; }
        else deferred = true;
      } else if (!want && c.attached) {
        detach(c);
      } else if (want && restyle) {          // only pieces on the globe get restyled
        c.el.strokeColor = colors.strokeColor;
        if (c.glow) c.glow.strokeColor = colors.glowColor;
      }
    }
    if (deferred) scheduleUpdate();
  }

  function scheduleUpdate() {
    if (disposed || !batchComplete || updateRafId !== null) return;
    updateRafId = requestAnimationFrame(() => {
      updateRafId = null;
      update(false);
    });
  }

  fetchGeoJsonCached(cfg.url)
    .then(geojson => {
      if (disposed) return;
      chunks = chunkPaths(extractLinePaths(geojson), cfg.globeChunkPoints);

      let index = 0;
      const step = () => {
        if (disposed) return;
        batchRafId = null;
        const cam = readCamera();
        const colors = computeGlobeColors(cam.range);
        const cull = cullingFor(cam);

        const end = Math.min(index + BATCH_SIZE, chunks.length);
        for (; index < end; index++) {
          if (colors.step > 0 && wants(chunks[index], cam, cull)) attach(chunks[index], colors);
        }

        if (index < chunks.length) {
          batchRafId = requestAnimationFrame(step);
        } else {
          batchComplete = true;
          update(true);                      // catch up with any camera movement during loading
        }
      };

      batchRafId = requestAnimationFrame(step);
    })
    .catch(err => {
      if (!disposed) {
        console.warn(`[coastlines:globe] Failed to load coastlines from "${cfg.url}":`, err);
      }
    });

  const onCameraChange = () => scheduleUpdate();
  const cameraEvents = ['gmp-rangechange', 'gmp-centerchange', 'gmp-animationend'];
  for (const name of cameraEvents) globe.addEventListener(name, onCameraChange);
  // Safety net in case a camera event isn't delivered (cheap: it only compares and exits).
  pollId = setInterval(scheduleUpdate, 300);

  return () => {
    disposed = true;
    if (batchRafId !== null) cancelAnimationFrame(batchRafId);
    if (updateRafId !== null) cancelAnimationFrame(updateRafId);
    clearInterval(pollId);
    for (const name of cameraEvents) globe.removeEventListener(name, onCameraChange);
    for (const c of chunks) { c.glow?.remove(); c.el?.remove(); }
    chunks = [];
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
