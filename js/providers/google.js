// Google Maps via the Maps JavaScript API — flat map (google.maps.Map)
// and 3D globe (Map3DElement from the "maps3d" library).
import { centerOf, boundsOf, safeUrl } from '../util.js';

let googlePromise = null;
let reportError = () => {};
let searchWantsCard = false;     // set by create(): when the place card is on, a search pick fetches the card's fields in the same request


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

/**
 * Loads one or several GeoJSON files and returns them as a single collection.
 * If one file fails to load, the others are still used (and the failure is logged);
 * only when every file fails does the layer fail.
 */
function fetchLineData(urls) {
  if (urls.length === 1) return fetchGeoJsonCached(urls[0]);
  return Promise.allSettled(urls.map(fetchGeoJsonCached)).then(results => {
    const features = [];
    results.forEach((r, i) => {
      if (r.status !== 'fulfilled') { console.warn(`Could not load "${urls[i]}":`, r.reason); return; }
      const g = r.value;
      if (g?.type === 'FeatureCollection' && Array.isArray(g.features)) features.push(...g.features);
      else if (g?.type === 'Feature') features.push(g);
    });
    if (!features.length && results.every(r => r.status !== 'fulfilled')) throw new Error('none of the files could be loaded');
    return { type: 'FeatureCollection', features };
  });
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

// Data files live next to this script, in ./data/. The address is worked out from
// the script's own location, so it works wherever the site is hosted.
const dataUrl = file => new URL(`./data/${file}`, import.meta.url).href;

/**
 * The line layers, drawn bottom to top. Each is configured under `google.<key>`
 * in config.js and inherits everything from `google.coastlines`, so changing the
 * coastline colour or fade changes the others too unless a layer overrides it.
 * `strokeScale` / `glowScale` multiply the inherited line and glow widths.
 */
// Custom map style (Google Maps Platform). Used for the flat map and the globe unless config.js sets google.mapId.
const DEFAULT_MAP_ID = '4bb5782c897c37ecf8af0b19';

const LINE_LAYERS = [
  // Filled city areas: drawn underneath the lines, same colour as the coastlines (no glow; set urbanAreas.glowOpacity to add one).
  { key: 'urbanAreas',   files: ['ne_50m_urban_areas.json'], fill: true, fillOpacity: 0.3, glowOpacity: 0,   // fill only, no glow
    // City-light yellow, and gone sooner than the lines (coastlines fade over zoom 7.8-10.8 / 600-140 km).
    fillColors: { dark: '#ffcc33', light: '#e69500' },
    fade: { fadeStartZoom: 6.3, fadeEndZoom: 8.8, fadeStartRange: 1000000, fadeEndRange: 300000 },
    dotted: false, strokeScale: 1, glowScale: 1, z: 1 },
  // Subdivisions come from two files that cover different countries, drawn together as one layer.
  { key: 'subdivisions', files: ['ne_50m_admin_1_states_provinces_lines.json', 'ne_10m_admin_1_states_provinces_lines.json'],
    dotted: false, strokeScale: 0.5, glowScale: 0.5, opacityScale: 0.5, z: 10 },
  { key: 'borders',      files: ['ne_50m_admin_0_boundary_lines_land.json'], dotted: false, strokeScale: 1, glowScale: 1, z: 20 },
  { key: 'coastlines',   files: ['ne_50m_coastline.geojson'],               dotted: false, strokeScale: 1, glowScale: 1, z: 30 }
];

// A layer's `url` setting in config.js may be one address or a list of them.
const toUrlList = value => (value == null ? null : [].concat(value).filter(Boolean));

function getLineLayerConfig(config, dark, layer) {
  const g = config.google || {};
  // Settings shared by every layer (the coastline block), minus the ones that are per layer.
  const shared = { ...(g.coastlines || {}) };
  for (const k of ['url', 'midZoomUrl', 'urls', 'enabled', 'dotted', 'minZoom', 'globeMaxRange']) delete shared[k];
  const own = g[layer.key] || {};
  const c = { ...shared, ...own };

  const strokeColor = c.strokeColor || (dark ? '#00ffcc' : '#0088cc');
  const sharedStroke = shared.strokeWeight ?? 1.5;
  const sharedGlow = shared.glowWeight ?? sharedStroke * 3.6;
  // An explicit weight on the layer wins; otherwise it is the coastline weight times the layer's scale.
  const baseStrokeWeight = own.strokeWeight ?? sharedStroke * (own.strokeScale ?? layer.strokeScale);
  const glowWeight = own.glowWeight ?? sharedGlow * (own.glowScale ?? layer.glowScale);

  const opacityScale = own.opacityScale ?? layer.opacityScale ?? 1;

  return {
    key: layer.key,
    z: layer.z,
    enabled: own.enabled !== false,
    urls: toUrlList(own.url || own.midZoomUrl || own.urls?.mid) ?? layer.files.map(dataUrl),
    fadeStartZoom: own.fadeStartZoom ?? layer.fade?.fadeStartZoom ?? c.fadeStartZoom ?? 7.8,
    fadeEndZoom: own.fadeEndZoom ?? layer.fade?.fadeEndZoom ?? c.fadeEndZoom ?? 10.8,
    fadeStartRange: own.fadeStartRange ?? layer.fade?.fadeStartRange ?? c.fadeStartRange ?? 600000,
    fadeEndRange: own.fadeEndRange ?? layer.fade?.fadeEndRange ?? c.fadeEndRange ?? 140000,
    opacitySteps: c.opacitySteps ?? 4,
    flatSimplify: c.flatSimplify === true,      // flat map: lighter copies of the lines while zoomed out (off unless you set flatSimplify: true)
    flatSimplifyPx: c.flatSimplifyPx ?? 0.6,    // ...never straying more than this many screen pixels from the real line
    minZoom: c.minZoom ?? null,                 // flat map: hide the layer when zoomed out past this
    globeMaxRange: c.globeMaxRange ?? null,     // globe: hide the layer when further away than this (metres)

    // Filled layers (urban areas)
    fill: !!layer.fill,
    fillColor: own.fillColor || (layer.fillColors ? (dark ? layer.fillColors.dark : layer.fillColors.light) : strokeColor),
    fillOpacity: own.fillOpacity ?? layer.fillOpacity ?? 0.3,   // baseline fill opacity, fades with zoom like the lines

    // Dotted lines
    dotted: own.dotted ?? layer.dotted,
    dotSpacing: c.dotSpacing ?? 6,              // screen pixels from one dot to the next
    dotLength: c.dotLength ?? 2,                // screen pixels along the line
    globeDotsMaxRange: c.globeDotsMaxRange ?? 800000,   // globe: real dots closer than this (m), faint solid line beyond
    globeMaxDashes: c.globeMaxDashes ?? 1500,   // globe: cap on dash elements per layer
    globeDashGlow: c.globeDashGlow ?? false,    // globe: also draw a glow under each dash (doubles the elements)

    // Globe performance options
    globeCulling: c.globeCulling !== false,
    globeChunkPoints: c.globeChunkPoints ?? 400,
    globeCullAboveRange: c.globeCullAboveRange ?? 4000000,
    globeMinPieceSize: c.globeMinPieceSize ?? 2,   // globe: skip pieces smaller than this many screen pixels (0 = never)
    globeAltitudeMode: c.globeAltitudeMode ?? 'CLAMP_TO_GROUND',
    // Globe line widths are in device pixels, flat-map widths in screen pixels, so by
    // default widths are multiplied by the display's pixel ratio (2 on Retina) to make
    // both views match. Set a number (e.g. 1) to override.
    globeWidthScale: typeof c.globeWidthScale === 'number' ? c.globeWidthScale : (globalThis.devicePixelRatio || 1),
    // 1 = same glow strength as the flat map; raise it to make the globe glow stronger.
    globeGlowBoost: c.globeGlowBoost ?? 1,

    strokeColor,
    baseStrokeWeight,
    // opacityScale dims the whole layer (core and glow) relative to the coastlines; it still fades with zoom.
    strokeOpacity: (c.strokeOpacity ?? 0.95) * opacityScale,
    glowColor: c.glowColor || strokeColor,
    glowWeight,
    glowOpacity: (own.glowOpacity ?? layer.glowOpacity ?? c.glowOpacity ?? (dark ? 0.22 : 0.14)) * opacityScale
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
    // Google's 3D engine can throw on lines with repeated points (zero-length
    // segments) or invalid numbers, so those are dropped here. Points closer than
    // about a metre to the previous one add nothing visible.
    const path = [];
    for (const pt of coords) {
      if (!Array.isArray(pt)) continue;
      const [lng, lat] = pt;
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      const prev = path[path.length - 1];
      if (prev && Math.abs(prev.lat - lat) < 1e-5 && Math.abs(prev.lng - lng) < 1e-5) continue;
      path.push({ lat, lng });
    }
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

/* ---------- Flat map: lighter lines while zoomed out ---------- */

const mercatorY = lat => {
  const clamped = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
  return Math.log(Math.tan(Math.PI / 4 + clamped / 2)) * 180 / Math.PI;
};

/** Douglas-Peucker: drops points that are within `tol` degrees (flat-map screen space) of the line they sit on. */
function simplifyLine(coords, tol) {
  const n = coords.length;
  if (n < 3 || tol <= 0) return coords;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let i = 0; i < n; i++) { xs[i] = coords[i][0]; ys[i] = mercatorY(coords[i][1]); }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const t2 = tol * tol;
  const stack = [0, n - 1];
  while (stack.length) {
    const hi = stack.pop(), lo = stack.pop();
    const ax = xs[lo], ay = ys[lo], dx = xs[hi] - ax, dy = ys[hi] - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = 0, idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      let t = len2 === 0 ? 0 : ((xs[i] - ax) * dx + (ys[i] - ay) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = xs[i] - (ax + t * dx), ey = ys[i] - (ay + t * dy);
      const d2 = ex * ex + ey * ey;
      if (d2 > maxD) { maxD = d2; idx = i; }
    }
    if (idx > 0 && maxD > t2) { keep[idx] = 1; stack.push(lo, idx, idx, hi); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(coords[i]);
  return out;
}

/** A copy of a line GeoJSON with every line simplified by `tol` degrees. */
function simplifyGeoJson(geojson, tol) {
  const features = [];
  const lineGeom = geom => {
    if (!geom) return;
    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      const c = simplifyLine(geom.coordinates, tol);
      if (c.length >= 2) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      const lines = geom.coordinates.map(l => simplifyLine(l, tol)).filter(l => l.length >= 2);
      if (lines.length) features.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } });
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach(lineGeom);
    }
  };
  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) geojson.features.forEach(f => lineGeom(f?.geometry));
  else if (geojson?.type === 'Feature') lineGeom(geojson.geometry);
  else lineGeom(geojson);
  return { type: 'FeatureCollection', features };
}

// Zoomed out, a screen pixel covers a lot of map, so most of a long coastline's points land on top of
// each other. Below these zooms the lines are drawn from lighter copies; from zoom 6 up, the full detail.
const FLAT_DETAIL_BANDS = [{ below: 4, atZoom: 4 }, { below: 6, atZoom: 6 }];
const flatBandFor = zoom => {
  for (let i = 0; i < FLAT_DETAIL_BANDS.length; i++) if (zoom < FLAT_DETAIL_BANDS[i].below) return i + 1;
  return 0;   // 0 = full detail
};

/* ---------- Flat map: line layers ---------- */

/** A solid line with a wide faint copy underneath (the glow), as two Data layers. */
function createSolidFlatOverlay(map, maps, cfg) {
  const mainLayer = new maps.Data({ map });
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
      zIndex: cfg.z + 5
    });

    if (glowLayer) {
      glowLayer.setStyle({
        strokeColor: cfg.glowColor,
        strokeWeight: cfg.glowWeight,
        strokeOpacity: glowOpacity,
        fillOpacity: 0,
        clickable: false,
        visible: clamped > 0,
        zIndex: cfg.z
      });
    }
  }

  // Detail band 0 is the full file; higher bands are lighter copies for lower zoom levels.
  let fullGeo = null;
  let band = null;
  const bandCache = new globalThis.Map();

  function geoFor(b) {
    if (b === 0 || !cfg.flatSimplify) return fullGeo;
    if (!bandCache.has(b)) {
      const tol = cfg.flatSimplifyPx * 360 / (256 * 2 ** FLAT_DETAIL_BANDS[b - 1].atZoom);   // degrees per screen pixel at that zoom
      bandCache.set(b, simplifyGeoJson(fullGeo, tol));
    }
    return bandCache.get(b);
  }

  function showBand(b) {
    band = b;
    const geo = geoFor(b);
    mainLayer.addGeoJson(geo);
    if (glowLayer) glowLayer.addGeoJson(geo);
  }

  function setDetail(zoom) {
    if (disposed || !loaded) return;
    const b = cfg.flatSimplify ? flatBandFor(zoom) : 0;
    if (b === band) return;
    clearDataLayer(mainLayer);
    if (glowLayer) clearDataLayer(glowLayer);
    showBand(b);
  }

  function load(geojson, zoom = 2) {
    if (disposed || loaded) return;
    fullGeo = geojson;
    showBand(cfg.flatSimplify ? flatBandFor(zoom) : 0);
    loaded = true;
  }

  function destroy() {
    disposed = true;
    if (glowLayer) {
      glowLayer.setMap(null);
      clearDataLayer(glowLayer);
    }
    mainLayer.setMap(null);
    clearDataLayer(mainLayer);
    bandCache.clear();
    fullGeo = null;
  }

  return { load, setOpacity, setDetail, destroy };
}

/**
 * A dotted line. Data layers can't be dashed, so each line is a Polyline that is
 * itself invisible and carries a repeating row of small marks ("icons") instead.
 * The marks are measured in screen pixels, so the dots stay the same size at
 * every zoom. A second, wider and fainter row underneath is the glow.
 */
function createDottedFlatOverlay(map, maps, cfg) {
  const items = [];                 // { glow, core } per line
  let applied = null;               // latest style, so lines created in later batches match
  let rafId = null;
  let loaded = false;
  let disposed = false;
  let lastOpacityKey = null;

  const dots = (color, opacity, weight, length) => [{
    icon: { path: 'M 0,-0.5 0,0.5', strokeColor: color, strokeOpacity: opacity, strokeWeight: weight, scale: length },
    offset: '0',
    repeat: `${cfg.dotSpacing}px`
  }];

  function setOpacity(factor, force = false) {
    if (disposed || !loaded) return;
    const clamped = clamp01(factor);
    const strokeOpacity = Number((cfg.strokeOpacity * clamped).toFixed(3));
    const glowOpacity = Number((cfg.glowOpacity * clamped).toFixed(3));
    const key = `${strokeOpacity}|${glowOpacity}`;
    if (!force && key === lastOpacityKey) return;
    lastOpacityKey = key;

    const visible = clamped > 0;
    const coreIcons = dots(cfg.strokeColor, strokeOpacity, cfg.baseStrokeWeight, cfg.dotLength);
    const glowIcons = dots(cfg.glowColor, glowOpacity, cfg.glowWeight,
      cfg.dotLength + Math.max(0, cfg.glowWeight - cfg.baseStrokeWeight));
    applied = { visible, coreIcons, glowIcons };
    for (const it of items) {
      it.core.setOptions({ visible, icons: coreIcons });
      it.glow?.setOptions({ visible, icons: glowIcons });
    }
  }

  // Lines are created a batch per frame so a large file doesn't freeze the page.
  function load(geojson) {
    if (disposed || loaded) return;
    loaded = true;
    const paths = extractLinePaths(geojson);
    const make = (path, zIndex) => new maps.Polyline({
      path, map, strokeOpacity: 0, clickable: false, geodesic: false, visible: false, zIndex
    });
    let i = 0;
    const step = () => {
      rafId = null;
      if (disposed) return;
      const end = Math.min(i + 150, paths.length);
      for (; i < end; i++) {
        const it = {
          glow: cfg.glowOpacity > 0 ? make(paths[i], cfg.z) : null,
          core: make(paths[i], cfg.z + 5)
        };
        if (applied) {                       // match the current zoom and fade
          it.core.setOptions({ visible: applied.visible, icons: applied.coreIcons });
          it.glow?.setOptions({ visible: applied.visible, icons: applied.glowIcons });
        }
        items.push(it);
      }
      if (i < paths.length) rafId = requestAnimationFrame(step);
    };
    step();
  }

  function destroy() {
    disposed = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    for (const it of items) {
      it.glow?.setMap(null);
      it.core.setMap(null);
    }
    items.length = 0;
  }

  return { load, setOpacity, destroy };
}

/** Filled polygons with no outline, plus a wide faint outline underneath as the glow. */
function createFillFlatOverlay(map, maps, cfg) {
  const fillLayer = new maps.Data({ map });
  const glowLayer = cfg.glowOpacity > 0 ? new maps.Data({ map }) : null;
  let loaded = false;
  let disposed = false;
  let lastKey = null;

  function setOpacity(factor, force = false) {
    if (disposed || !loaded) return;
    const clamped = clamp01(factor);
    const fillOpacity = Number((cfg.fillOpacity * clamped).toFixed(3));
    const glowOpacity = glowLayer ? Number((cfg.glowOpacity * clamped).toFixed(3)) : 0;
    const key = `${fillOpacity}|${glowOpacity}`;
    if (!force && key === lastKey) return;
    lastKey = key;

    fillLayer.setStyle({
      fillColor: cfg.fillColor,
      fillOpacity,
      strokeWeight: 0,
      clickable: false,
      visible: clamped > 0,
      zIndex: cfg.z + 1
    });
    if (glowLayer) {
      glowLayer.setStyle({
        strokeColor: cfg.glowColor,
        strokeWeight: cfg.glowWeight,
        strokeOpacity: glowOpacity,
        fillOpacity: 0,
        clickable: false,
        visible: clamped > 0,
        zIndex: cfg.z
      });
    }
  }

  function load(geojson) {
    if (disposed || loaded) return;
    fillLayer.addGeoJson(geojson);
    if (glowLayer) glowLayer.addGeoJson(geojson);
    loaded = true;
  }

  function destroy() {
    disposed = true;
    if (glowLayer) { glowLayer.setMap(null); clearDataLayer(glowLayer); }
    fillLayer.setMap(null);
    clearDataLayer(fillLayer);
  }

  return { load, setOpacity, destroy };
}

function addFlatLineLayer(map, maps, cfg) {
  const overlay = cfg.fill ? createFillFlatOverlay(map, maps, cfg)
    : cfg.dotted ? createDottedFlatOverlay(map, maps, cfg)
    : createSolidFlatOverlay(map, maps, cfg);
  let disposed = false;

  const factorForZoom = () => {
    const zoom = map.getZoom() ?? 2;
    if (cfg.minZoom != null && zoom < cfg.minZoom) return 0;
    return computeFadeFactor(zoom, cfg.fadeStartZoom, cfg.fadeEndZoom, false, cfg.opacitySteps);
  };

  fetchLineData(cfg.urls)
    .then(geojson => {
      if (disposed) return;
      overlay.load(geojson, map.getZoom() ?? 2);
      overlay.setOpacity(factorForZoom(), true);
    })
    .catch(err => {
      if (!disposed) console.warn(`[${cfg.key}] Failed to load lines from "${cfg.urls.join('", "')}":`, err);
    });

  // Zoom events arrive in a stream while a gesture runs. Restyling big line layers on every one is
  // costly, so updates are limited to a few per second, with a final one when the zoom settles.
  const MIN_GAP_MS = 150;
  let timer = null;
  let lastRun = 0;
  const run = () => {
    timer = null;
    lastRun = Date.now();
    if (disposed) return;
    overlay.setDetail?.(map.getZoom() ?? 2);
    overlay.setOpacity(factorForZoom());
  };
  const onZoom = () => {
    if (disposed || timer !== null) return;
    timer = setTimeout(run, Math.max(0, MIN_GAP_MS - (Date.now() - lastRun)));
  };
  const zoomListener = map.addListener('zoom_changed', onZoom);
  const idleListener = map.addListener('idle', onZoom);

  return () => {
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    maps.event.removeListener(zoomListener);
    maps.event.removeListener(idleListener);
    overlay.destroy();
  };
}

function addFlatLineLayers(map, maps, config, dark) {
  const cleanups = [];
  for (const layer of LINE_LAYERS) {
    const cfg = getLineLayerConfig(config, dark, layer);
    if (cfg.enabled) cleanups.push(addFlatLineLayer(map, maps, cfg));
  }
  return () => cleanups.forEach(fn => fn());
}

/* ---------- Globe: line layers ---------- */

const EARTH_KM = 6371;
const HALF_FOV_TAN = Math.tan((35 / 2) * Math.PI / 180);   // Google's 3D camera is about 35° tall

function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Splits long lines into pieces of at most `maxPoints` points and records where
 * each piece is (centre + radius), so pieces that are off-screen can be left out
 * of the scene.
 */
function chunkPaths(paths, maxPoints) {
  const chunks = [];
  const add = pts => {
    const c = centerOf(pts);
    let radiusKm = 0;
    for (const p of pts) radiusKm = Math.max(radiusKm, haversineKm(c.lat, c.lng, p.lat, p.lng));
    chunks.push({
      path: pts, lat: c.lat, lng: c.lng, radiusKm,
      parts: null, sig: null, attached: false, capped: null, dashPaths: null, dashLevel: null
    });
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

const lerpPoint = (p, q, t) => ({ lat: p.lat + (q.lat - p.lat) * t, lng: p.lng + (q.lng - p.lng) * t });

/**
 * Cuts a line into short dashes: `dashKm` drawn, then a gap, repeating every
 * `pitchKm` along the line. Google's 3D lines can't be dashed, so each dash is
 * its own short line.
 */
function dashPath(path, pitchKm, dashKm) {
  const out = [];
  // A dash shorter than a metre is a rounding leftover; Google's 3D engine can throw on it.
  const emit = d => {
    if (d.length >= 2 && haversineKm(d[0].lat, d[0].lng, d[d.length - 1].lat, d[d.length - 1].lng) > 1e-3) out.push(d);
  };
  let cur = null;     // the dash being drawn
  let pos = 0;        // distance travelled along the path so far
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    if (Math.abs(b.lng - a.lng) > 180) { cur = null; continue; }   // segment crosses the date line
    const segKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
    if (segKm < 1e-6) continue;
    let s = 0;
    while (s < segKm - 1e-9) {
      const phase = (pos + s) % pitchKm;
      const inDash = phase < dashKm - 1e-9;
      const toSwitch = Math.max(1e-6, inDash ? dashKm - phase : pitchKm - phase);
      const step = Math.min(toSwitch, segKm - s);
      if (inDash) {
        if (!cur) cur = [lerpPoint(a, b, s / segKm)];
        cur.push(lerpPoint(a, b, (s + step) / segKm));
        if (step >= toSwitch - 1e-9) { emit(cur); cur = null; }
      }
      s += step;
    }
    pos += segKm;
  }
  if (cur) emit(cur);
  return out;
}

function addGlobeLineLayer(globe, Polyline3DElement, cfg, dark) {
  if (!cfg.enabled || !Polyline3DElement) return () => {};

  const rgbStroke = toRgbHex(cfg.strokeColor, dark ? '#00ffcc' : '#0088cc');
  const rgbGlow = toRgbHex(cfg.glowColor, rgbStroke);
  // Same recipe as the flat map: a thin bright line over a wide, faint copy of it.
  const coreWidth = Math.max(0.5, cfg.baseStrokeWeight * cfg.globeWidthScale);
  const glowWidth = cfg.glowOpacity > 0 ? cfg.glowWeight * cfg.globeWidthScale : 0;
  // A dotted layer that is drawn as a continuous line (too far away for dots to
  // show) is dimmed to roughly the same amount of ink as the dots.
  const faintScale = cfg.dotted ? Math.max(0.35, cfg.dotLength / cfg.dotSpacing) : 1;
  const BATCH_SIZE = 250;            // pieces handled per frame while loading
  const MAX_NEW_ELEMENTS = 400;      // line elements created per frame

  let chunks = [];
  let disposed = false;
  let batchRafId = null;
  let updateRafId = null;
  let pollId = null;
  let batchComplete = false;
  let lastStep = null;
  let dashesOn = false;              // dotted layers: real dashes (true) or a faint continuous line (false)
  let dashLevel = null;              // dash size is re-chosen once per doubling of distance
  let dashElements = 0;              // dash elements in use, kept under cfg.globeMaxDashes

  function computeGlobeColors(range) {
    const hidden = cfg.globeMaxRange != null && range > cfg.globeMaxRange;
    const step = hidden ? 0 : computeFadeFactor(range, cfg.fadeStartRange, cfg.fadeEndRange, true, cfg.opacitySteps);
    const palette = scale => ({
      stroke: withAlphaHex(rgbStroke, step * cfg.strokeOpacity * scale),
      glow: withAlphaHex(rgbGlow, Math.min(0.9, step * cfg.glowOpacity * cfg.globeGlowBoost * scale))
    });
    return { step, full: palette(1), faint: palette(faintScale) };
  }

  function readCamera() {
    const c = globe.center;
    return { range: globe.range ?? 20000000, lat: c?.lat ?? 0, lng: c?.lng ?? 0, tilt: globe.tilt ?? 0 };
  }

  // How far from the camera's centre point (in km along the surface) we still
  // keep lines. Generous on purpose so nothing pops in at the screen edge when
  // the camera is tilted; never more than the distance to the horizon. Dashes are
  // far more numerous than plain lines, so they use a tighter radius.
  function viewRadiusKm(rangeM) {
    const rangeKm = rangeM / 1000;
    const horizonKm = EARTH_KM * Math.acos(EARTH_KM / (EARTH_KM + rangeKm));
    const generous = Math.min(horizonKm, rangeKm * 2.5 + 300);
    return cfg.dotted && dashesOn ? Math.min(generous, rangeKm * 0.9 + 50) : generous;
  }

  function cullingFor(cam) {
    // Far out, most of the planet is nearly in view, so culling only trims the far
    // side of the globe, and only while the camera looks straight down (when it is
    // tilted, the visible area is no longer centred on the camera's target).
    const far = cam.range >= cfg.globeCullAboveRange;
    const on = cfg.globeCulling && (!far || cam.tilt < 15);
    const radius = on ? viewRadiusKm(cam.range) * (far ? 1.1 : 1) : Infinity;
    // Pieces too small to be seen are left out (about how many km one screen pixel covers).
    const kmPerPx = (2 * (cam.range / 1000) * HALF_FOV_TAN) / Math.max(200, globe.clientHeight || 800);
    return { on, radius, minDiameterKm: cfg.globeMinPieceSize * kmPerPx };
  }

  // A piece that is already on the globe is kept until it is clearly out of view
  // (25% further out) or clearly too small (20% under the limit), so panning and
  // zooming back and forth doesn't flicker pieces.
  function wants(chunk, cam, cull) {
    if (chunk.radiusKm * 2 < cull.minDiameterKm * (chunk.attached ? 0.8 : 1)) return false;
    if (!cull.on) return true;
    const gap = haversineKm(cam.lat, cam.lng, chunk.lat, chunk.lng) - chunk.radiusKm;
    return gap <= (chunk.attached ? cull.radius * 1.25 : cull.radius);
  }

  // Dotted layers only: decide between real dashes and a faint continuous line,
  // and which dash size to use. Both have a little hysteresis so they don't flip-flop.
  function updateModes(cam) {
    if (!cfg.dotted) return;
    if (!dashesOn && cam.range <= cfg.globeDotsMaxRange) dashesOn = true;
    else if (dashesOn && cam.range > cfg.globeDotsMaxRange * 1.1) dashesOn = false;
    const rangeKm = Math.max(1, cam.range / 1000);
    if (dashLevel === null || Math.abs(Math.log2(rangeKm) - dashLevel) > 0.75) {
      dashLevel = Math.round(Math.log2(rangeKm));
    }
  }

  function dashSpec(level) {
    const kmPerPx = (2 * 2 ** level * HALF_FOV_TAN) / Math.max(200, globe.clientHeight || 800);
    return { pitchKm: cfg.dotSpacing * kmPerPx, dashKm: cfg.dotLength * kmPerPx };
  }

  const wantedSig = chunk => {
    if (!(cfg.dotted && dashesOn)) return 'line';
    return chunk.capped === dashLevel ? 'line' : `dashes:${dashLevel}`;
  };
  const paletteOf = (chunk, colors) => (cfg.dotted && chunk.sig === 'line' ? colors.faint : colors.full);

  function makeLine(path, color, width) {
    const el = new Polyline3DElement({
      strokeColor: color,
      strokeWidth: width,
      altitudeMode: cfg.globeAltitudeMode,
      drawsOccludedSegments: false
    });
    el.path = path;
    return el;
  }

  function dropParts(chunk) {
    if (!chunk.parts) return;
    for (const p of chunk.parts) { p.glow?.remove(); p.core.remove(); }
    if (chunk.sig?.startsWith('dashes')) dashElements -= chunk.parts.length;
    chunk.parts = null;
    chunk.sig = null;
    chunk.attached = false;
  }

  /** Puts a piece on the globe in the shape the camera currently calls for. Returns how many elements it created. */
  function show(chunk, colors) {
    let created = 0;
    const sig = wantedSig(chunk);
    if (chunk.sig !== sig) {
      dropParts(chunk);
      let finalSig = sig;
      let paths = [chunk.path];
      if (sig.startsWith('dashes')) {
        const spec = dashSpec(dashLevel);
        paths = dashPath(chunk.path, spec.pitchKm, spec.dashKm);
        if (dashElements + paths.length > cfg.globeMaxDashes) {   // over the cap: use a plain line for this piece
          finalSig = 'line';
          paths = [chunk.path];
          chunk.capped = dashLevel;
        }
      }
      chunk.sig = finalSig;
      const pal = paletteOf(chunk, colors);
      const withGlow = glowWidth > 0 && (finalSig === 'line' || cfg.globeDashGlow);
      chunk.parts = paths.map(p => ({
        glow: withGlow ? makeLine(p, pal.glow, glowWidth) : null,
        core: makeLine(p, pal.stroke, coreWidth)
      }));
      if (finalSig !== 'line') dashElements += chunk.parts.length;
      created = chunk.parts.length * (withGlow ? 2 : 1);
    } else {
      restyle(chunk, colors);
    }
    chunk.attached = true;
    for (const p of chunk.parts) {
      if (p.glow) globe.append(p.glow);   // glow first so the bright line sits on top
      globe.append(p.core);
    }
    return created;
  }

  function restyle(chunk, colors) {
    const pal = paletteOf(chunk, colors);
    for (const p of chunk.parts) {
      p.core.strokeColor = pal.stroke;
      if (p.glow) p.glow.strokeColor = pal.glow;
    }
  }

  function hide(chunk) {
    if (!chunk.attached) return;
    chunk.capped = null;                      // a piece that comes back later may get dashes again
    if (chunk.sig?.startsWith('dashes')) { dropParts(chunk); return; }   // dashes are cheap to rebuild, so free them
    chunk.attached = false;
    for (const p of chunk.parts) { p.glow?.remove(); p.core.remove(); }
  }

  function update(force = false) {
    if (disposed || !batchComplete) return;
    const cam = readCamera();
    const colors = computeGlobeColors(cam.range);
    const restyleAll = force || colors.step !== lastStep;
    lastStep = colors.step;

    // Fully faded out (or hidden by distance): take every line off the globe.
    if (colors.step === 0) {
      for (const c of chunks) hide(c);
      return;
    }

    updateModes(cam);
    const cull = cullingFor(cam);
    let created = 0;
    let deferred = false;
    // With dashes the element cap can run out, so the pieces nearest the camera go first.
    const order = cfg.dotted && dashesOn
      ? chunks
        .map(c => [haversineKm(cam.lat, cam.lng, c.lat, c.lng), c])
        .sort((a, b) => a[0] - b[0])
        .map(entry => entry[1])
      : chunks;
    for (const c of order) {
      if (!wants(c, cam, cull)) { hide(c); continue; }
      if (!c.attached || c.sig !== wantedSig(c)) {
        if (created >= MAX_NEW_ELEMENTS) { deferred = true; continue; }   // do the rest next frame
        created += show(c, colors);
      } else if (restyleAll) {
        restyle(c, colors);                   // only pieces on the globe get restyled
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

  fetchLineData(cfg.urls)
    .then(geojson => {
      if (disposed) return;
      chunks = chunkPaths(extractLinePaths(geojson), cfg.globeChunkPoints);

      let index = 0;
      const step = () => {
        if (disposed) return;
        batchRafId = null;
        const cam = readCamera();
        const colors = computeGlobeColors(cam.range);
        updateModes(cam);
        const cull = cullingFor(cam);

        const end = Math.min(index + BATCH_SIZE, chunks.length);
        // When dashes are wanted, leave them to update(), which builds the nearest pieces first.
        const deferDashes = cfg.dotted && dashesOn;
        for (; index < end; index++) {
          if (colors.step > 0 && !deferDashes && wants(chunks[index], cam, cull)) show(chunks[index], colors);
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
      if (!disposed) console.warn(`[${cfg.key}:globe] Failed to load lines from "${cfg.urls.join('", "')}":`, err);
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
    for (const c of chunks) {
      if (c.parts) for (const p of c.parts) { p.glow?.remove(); p.core.remove(); }
    }
    chunks = [];
  };
}

/** Polygons from a GeoJSON file as clean coordinate rings, each with its centre and radius. */
function extractPolygons(geojson) {
  const out = [];
  const ring = coords => {
    if (!Array.isArray(coords)) return null;
    const path = [];
    for (const pt of coords) {
      if (!Array.isArray(pt)) continue;
      const [lng, lat] = pt;
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      const prev = path[path.length - 1];
      if (prev && Math.abs(prev.lat - lat) < 1e-5 && Math.abs(prev.lng - lng) < 1e-5) continue;
      path.push({ lat, lng });
    }
    // GeoJSON rings repeat their first point at the end; Google's don't.
    while (path.length > 1 && Math.abs(path[0].lat - path[path.length - 1].lat) < 1e-5 &&
           Math.abs(path[0].lng - path[path.length - 1].lng) < 1e-5) path.pop();
    for (let i = 1; i < path.length; i++) if (Math.abs(path[i].lng - path[i - 1].lng) > 180) return null;  // crosses the date line
    return path.length >= 3 ? path : null;
  };
  const addPolygon = rings => {
    if (!Array.isArray(rings) || !rings.length) return;
    const outer = ring(rings[0]);
    if (!outer) return;
    const inner = rings.slice(1).map(ring).filter(Boolean);
    const c = centerOf(outer);
    let radiusKm = 0;
    for (const pt of outer) radiusKm = Math.max(radiusKm, haversineKm(c.lat, c.lng, pt.lat, pt.lng));
    out.push({ outer, inner, lat: c.lat, lng: c.lng, radiusKm, parts: null, attached: false });
  };
  const visit = geom => {
    if (!geom) return;
    if (geom.type === 'Polygon') addPolygon(geom.coordinates);
    else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) geom.coordinates.forEach(addPolygon);
    else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) geom.geometries.forEach(visit);
  };
  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) geojson.features.forEach(f => visit(f?.geometry));
  else if (geojson?.type === 'Feature') visit(geojson.geometry);
  else visit(geojson);
  return out;
}

/** Filled areas on the globe (Polygon3DElement) with an outline-glow underneath. Same culling idea as the lines. */
function addGlobeFillLayer(globe, Polygon3DElement, Polyline3DElement, cfg) {
  const rgbFill = toRgbHex(cfg.fillColor);
  const rgbGlow = toRgbHex(cfg.glowColor, rgbFill);
  const glowWidth = cfg.glowOpacity > 0 ? cfg.glowWeight * cfg.globeWidthScale : 0;
  const MAX_NEW_ELEMENTS = 400;

  let areas = [];
  let disposed = false;
  let ready = false;
  let updateRafId = null;
  let lastStep = null;

  const colorsFor = range => {
    const hidden = cfg.globeMaxRange != null && range > cfg.globeMaxRange;
    const step = hidden ? 0 : computeFadeFactor(range, cfg.fadeStartRange, cfg.fadeEndRange, true, cfg.opacitySteps);
    return {
      step,
      fill: withAlphaHex(rgbFill, step * cfg.fillOpacity),
      glow: withAlphaHex(rgbGlow, Math.min(0.9, step * cfg.glowOpacity * cfg.globeGlowBoost))
    };
  };

  function readCamera() {
    const c = globe.center;
    return { range: globe.range ?? 20000000, lat: c?.lat ?? 0, lng: c?.lng ?? 0, tilt: globe.tilt ?? 0 };
  }

  function cullingFor(cam) {
    const far = cam.range >= cfg.globeCullAboveRange;
    const on = cfg.globeCulling && (!far || cam.tilt < 15);
    const rangeKm = cam.range / 1000;
    const horizonKm = EARTH_KM * Math.acos(EARTH_KM / (EARTH_KM + rangeKm));
    const radius = on ? Math.min(horizonKm, rangeKm * 2.5 + 300) * (far ? 1.1 : 1) : Infinity;
    const kmPerPx = (2 * rangeKm * HALF_FOV_TAN) / Math.max(200, globe.clientHeight || 800);
    return { on, radius, minDiameterKm: cfg.globeMinPieceSize * kmPerPx };
  }

  function wants(a, cam, cull) {
    if (a.radiusKm * 2 < cull.minDiameterKm * (a.attached ? 0.8 : 1)) return false;
    if (!cull.on) return true;
    const gap = haversineKm(cam.lat, cam.lng, a.lat, a.lng) - a.radiusKm;
    return gap <= (a.attached ? cull.radius * 1.25 : cull.radius);
  }

  function build(a, colors) {
    const fill = new Polygon3DElement({
      fillColor: colors.fill,
      altitudeMode: cfg.globeAltitudeMode,
      drawsOccludedSegments: false
    });
    fill.outerCoordinates = a.outer;
    if (a.inner.length) fill.innerCoordinates = a.inner;
    let glow = null;
    if (glowWidth > 0) {
      glow = new Polyline3DElement({
        strokeColor: colors.glow,
        strokeWidth: glowWidth,
        altitudeMode: cfg.globeAltitudeMode,
        drawsOccludedSegments: false
      });
      glow.path = a.outer.concat([a.outer[0]]);
    }
    a.parts = { fill, glow };
  }

  function attach(a) {
    if (a.parts.glow) globe.append(a.parts.glow);   // glow first so the fill sits on top
    globe.append(a.parts.fill);
    a.attached = true;
  }

  function detach(a) {
    if (!a.attached) return;
    a.parts.glow?.remove();
    a.parts.fill.remove();
    a.attached = false;
  }

  function update(force = false) {
    if (disposed || !ready) return;
    const cam = readCamera();
    const colors = colorsFor(cam.range);
    const restyleAll = force || colors.step !== lastStep;
    lastStep = colors.step;
    if (colors.step === 0) { areas.forEach(detach); return; }

    const cull = cullingFor(cam);
    let created = 0;
    let deferred = false;
    for (const a of areas) {
      if (!wants(a, cam, cull)) { detach(a); continue; }
      if (!a.attached) {
        if (created >= MAX_NEW_ELEMENTS) { deferred = true; continue; }
        if (!a.parts) { build(a, colors); created += glowWidth > 0 ? 2 : 1; }
        else { a.parts.fill.fillColor = colors.fill; if (a.parts.glow) a.parts.glow.strokeColor = colors.glow; }
        attach(a);
      } else if (restyleAll) {
        a.parts.fill.fillColor = colors.fill;
        if (a.parts.glow) a.parts.glow.strokeColor = colors.glow;
      }
    }
    if (deferred) scheduleUpdate();
  }

  function scheduleUpdate() {
    if (disposed || !ready || updateRafId !== null) return;
    updateRafId = requestAnimationFrame(() => { updateRafId = null; update(false); });
  }

  fetchLineData(cfg.urls)
    .then(geojson => {
      if (disposed) return;
      areas = extractPolygons(geojson);
      ready = true;
      update(true);
    })
    .catch(err => {
      if (!disposed) console.warn(`[${cfg.key}:globe] Failed to load areas from "${cfg.urls.join('", "')}":`, err);
    });

  const onCameraChange = () => scheduleUpdate();
  const cameraEvents = ['gmp-rangechange', 'gmp-centerchange', 'gmp-animationend'];
  for (const name of cameraEvents) globe.addEventListener(name, onCameraChange);
  const pollId = setInterval(scheduleUpdate, 300);

  return () => {
    disposed = true;
    if (updateRafId !== null) cancelAnimationFrame(updateRafId);
    clearInterval(pollId);
    for (const name of cameraEvents) globe.removeEventListener(name, onCameraChange);
    for (const a of areas) detach(a);
    areas = [];
  };
}

function addGlobeLineLayers(globe, Polyline3DElement, config, dark, Polygon3DElement) {
  const cleanups = [];
  for (const layer of LINE_LAYERS) {
    const cfg = getLineLayerConfig(config, dark, layer);
    if (!cfg.enabled) continue;
    if (cfg.fill) {
      if (Polygon3DElement) cleanups.push(addGlobeFillLayer(globe, Polygon3DElement, Polyline3DElement, cfg));
      else console.warn(`[${cfg.key}] This version of the Google 3D map has no Polygon3DElement; skipping the layer.`);
    } else {
      cleanups.push(addGlobeLineLayer(globe, Polyline3DElement, cfg, dark));
    }
  }
  return () => cleanups.forEach(fn => fn());
}

/**
 * The map style to draw: the one app.js picked, or one built from the old google.mapId setting.
 * `dark` is the final light/dark choice; `locked` means the style is dark-only or light-only.
 */
function resolveStyle(config, style, systemDark) {
  const s = style || { id: 'default', name: 'Default', mapId: config.google.mapId || DEFAULT_MAP_ID, scheme: 'auto', overlays: true };
  const locked = s.scheme === 'dark' || s.scheme === 'light';
  const dark = locked ? s.scheme === 'dark' : !!systemDark;
  return { ...s, locked, dark, mapId: s.mapId || DEFAULT_MAP_ID, overlays: s.overlays === false ? false : (s.overlays ?? true) };
}

/**
 * Settings for a style's overlays. `overlays: true` uses config.js as it is; an object adjusts it for
 * this style only:  { lineColor: '#5a4636', glow: false, urbanAreas: false }
 */
function overlayConfig(config, style) {
  const o = style.overlays;
  if (!o || typeof o !== 'object') return config;
  const g = config.google || {};
  const coastlines = { ...(g.coastlines || {}) };      // the settings every line layer inherits
  if (o.lineColor) coastlines.strokeColor = o.lineColor;
  if (o.glow === false) coastlines.glowOpacity = 0;
  const google = { ...g, coastlines };
  if (o.urbanAreas === false) google.urbanAreas = { ...(g.urbanAreas || {}), enabled: false };
  return { ...config, google };
}

/* ---------- Place search (Places API (New) autocomplete) ---------- */

/**
 * Puts Google's search box into `host`. Picking a suggestion calls onPick with
 * { id, name, address, lat, lng, viewport } (viewport is {south, west, north, east} or null).
 * Needs "Places API (New)" enabled for the API key's project.
 * With the place card switched on, the pick asks for the card's fields too (one request instead of two) and keeps the answer,
 * so the card can open on arrival without fetching the place again.
 */
export async function createSearch(host, { onPick }) {
  const maps = window.google?.maps;
  if (!maps?.importLibrary) throw new Error('Google Maps is not loaded yet');
  const { PlaceAutocompleteElement } = await maps.importLibrary('places');
  const el = new PlaceAutocompleteElement({ placeholder: 'Search the map…' });
  el.addEventListener('gmp-select', async event => {
    try {
      const place = event.placePrediction.toPlace();
      const fields = searchWantsCard
        ? [...new Set([...PLACE_FIELDS, 'viewport'])]
        : ['displayName', 'formattedAddress', 'location', 'viewport'];
      await place.fetchFields({ fields });
      if (!place.location) return;
      if (searchWantsCard && place.id) getPlace(place.id, async () => place);
      onPick({
        id: place.id || '',
        name: place.displayName || '',
        address: place.formattedAddress || '',
        lat: place.location.lat(),
        lng: place.location.lng(),
        viewport: place.viewport ? place.viewport.toJSON() : null
      });
    } catch (err) {
      console.warn('Place search failed:', err);
    }
  });
  host.replaceChildren(el);
  return el;
}

// How the search result is framed, and how long its pin stays.
const SEARCH_TIGHTEN = 0.12;        // flat map: trims this share off each side of the place's area, so the view is a bit closer (about +0.4 zoom)
const SEARCH_POINT_ZOOM = 14;       // flat map: zoom for a result that has no area
const SEARCH_GLOBE_RANGE = 1.15;    // globe: camera distance as a multiple of the place's size (lower = closer)
const PIN_HOLD_MS = 1000;           // the pin stays fully visible this long after the camera arrives...
const PIN_FADE_MS = 500;            // ...then fades out over this long and is removed
const PIN_FADE_STEPS = 15;          // globe only: the pin is redrawn this many times while fading (the flat map fades smoothly)

/** Camera distance (metres) that frames a place on the globe. */
function rangeForViewport(vp) {
  if (!vp) return 3000;
  const diagKm = haversineKm(vp.south, vp.west, vp.north, vp.east);
  return Math.max(1100, Math.min(18000000, diagKm * 1000 * SEARCH_GLOBE_RANGE));
}

/** The place's area with a little trimmed off each side. */
function tightenViewport(vp) {
  const dLat = (vp.north - vp.south) * SEARCH_TIGHTEN;
  let spanLng = vp.east - vp.west;
  if (spanLng < 0) spanLng += 360;
  const dLng = spanLng * SEARCH_TIGHTEN;
  return { south: vp.south + dLat, north: vp.north - dLat, west: vp.west + dLng, east: vp.east - dLng };
}

/* ---------- Place popup (click a Google place: restaurant, museum, ...) ---------- */

// Only what the card shows is requested, because Google bills Place Details by the fields asked for.
const PLACE_FIELDS = ['displayName', 'formattedAddress', 'location', 'rating', 'userRatingCount', 'photos',
  'googleMapsURI', 'websiteURI', 'priceLevel', 'primaryTypeDisplayName', 'primaryType', 'types', 'addressComponents'];
const PRICE_LABEL = { INEXPENSIVE: '$', MODERATE: '$$', EXPENSIVE: '$$$', VERY_EXPENSIVE: '$$$$' };

// A place clicked twice is not fetched (or billed) twice.
const placeCache = new globalThis.Map();
function getPlace(id, fetchIt) {
  if (placeCache.has(id)) return placeCache.get(id);
  const promise = fetchIt().catch(err => { placeCache.delete(id); throw err; });
  placeCache.set(id, promise);
  if (placeCache.size > 80) placeCache.delete(placeCache.keys().next().value);
  return promise;
}

// How much to enlarge the card (1.125 = 12.5 % bigger than the base design), reduced when the map area is too small to hold it,
// and then made POPUP_MOBILE_FACTOR (25 % smaller) on phone-sized screens (the same 700 px breakpoint as the page layout).
const POPUP_SCALE = 1.125, POPUP_W = 360, POPUP_H = 450;
const POPUP_MOBILE_FACTOR = 0.75;
// Where the card ends up when a place opens: 1 = the card is centred in the view (so the place sits about half a card height
// below the middle); 0 = the place is centred and the card hangs above it. Anything between moves part of the way.
const POPUP_CENTERING = 1;
function isPhoneSized(container) {
  try { if (window.matchMedia) return window.matchMedia('(max-width: 700px)').matches; } catch { /* use the width below */ }
  return (container.clientWidth || 1000) <= 700;
}
const POPUP_SAVED_EXTRA_H = 100;     // a saved place's card is this much taller (the Note and Source(s) rows): it is scaled to fit with them
function popupScale(container, extraH = 0) {
  const w = container.clientWidth || 1000, h = container.clientHeight || 700;
  const fitted = Math.min(POPUP_SCALE, (w - 24) / POPUP_W, (h - 56) / (POPUP_H + extraH));
  return Math.max(0.4, fitted * (isPhoneSized(container) ? POPUP_MOBILE_FACTOR : 1));
}

const CARD_TAIL_H = 28;   // the tail tip is this far below the card's bottom edge (.pp-wrap::after in style.css; flat origin uses the same 28)
// Scrolling over the globe's place card zooms the globe (see onCardWheel): range limits in metres, and how much of the way to the
// wanted range each animation frame covers (0-1, bigger = snappier).
const CARD_ZOOM_MIN_RANGE = 30, CARD_ZOOM_MAX_RANGE = 6e7, CARD_ZOOM_EASE = 0.25;
// Zooming keeps the ground point under the cursor in place while the camera is closer than this (metres); farther out the globe's
// curvature makes that unreliable (and the cursor may be off the globe), so the view just zooms about its centre.
const CARD_ZOOM_CURSOR_MAX_RANGE = 4e6;

/** How far (px) below the middle of the view a place should sit so that its card (blockPx tall, hanging above it) is centred. */
function cardOffsetPx(blockPx, viewHeight) {
  return Math.max(0, Math.min(POPUP_CENTERING * blockPx / 2, viewHeight / 2 - 40));   // never so low that the place leaves the view
}

/** Height on screen (px) of the flat-map card plus its tail: measured once it is on the page, otherwise estimated. */
function cardBlockPx(wrap, scale) {
  const h = wrap.offsetHeight;
  return (h > 100 ? h + 28 : POPUP_H) * scale;
}

// Globe: turns "this many pixels below the middle" into metres on the ground. The camera's field of view is assumed (unverified).
const GLOBE_FOV_DEG = 35;
// Learned correction to that assumed field of view (1 = as assumed). After the first card pan the real screen movement of the
// place is measured and this is adjusted, so later pans land right the first time.
let globeFovFactor = 1;
let lastBlockPx = 0;     // height of the last card measured on the globe: a better first guess than the default size
function destinationPoint(lat, lng, bearingDeg, meters) {
  const R = 6371000, d = meters / R, br = bearingDeg * Math.PI / 180, p1 = lat * Math.PI / 180, l1 = lng * Math.PI / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(br));
  const l2 = l1 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 * 180 / Math.PI, lng: ((l2 * 180 / Math.PI + 540) % 360) - 180 };
}
// Initial bearing (degrees) and distance (metres) from the first point to the second.
function bearingDistance(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = x => x * Math.PI / 180, p1 = rad(lat1), p2 = rad(lat2), dl = rad(lng2 - lng1);
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return { bearing: Math.atan2(y, x) * 180 / Math.PI, meters: 2 * R * Math.asin(Math.min(1, Math.sqrt(h))) };
}
/** Where the globe camera should look so the place sits below the middle of the view (screen-up is the camera's heading). */
function globeCenterForCard(lat, lng, { range, tilt = 0, heading = 0 }, container) {
  const h = container.clientHeight || 700;
  const px = cardOffsetPx(popupScale(container) * POPUP_H, h);
  const metersPerPx = 2 * range * Math.tan(GLOBE_FOV_DEG * Math.PI / 360) / h * globeFovFactor;
  return destinationPoint(lat, lng, heading, px * metersPerPx / Math.max(0.5, Math.cos(tilt * Math.PI / 180)));
}

function placePopupSettings(config) {
  const pc = config.google?.placePopup || {};
  const yelp = typeof pc.yelpWorkerUrl === 'string' ? pc.yelpWorkerUrl.trim().replace(/\/+$/, '') : '';
  if (yelp && !/^https:\/\//i.test(yelp)) console.warn('placePopup.yelpWorkerUrl must start with https:// - Yelp is switched off.');
  const ta = typeof pc.tripadvisorWorkerUrl === 'string' ? pc.tripadvisorWorkerUrl.trim().replace(/\/+$/, '') : '';
  if (ta && !/^https:\/\//i.test(ta)) console.warn('placePopup.tripadvisorWorkerUrl must start with https:// - TripAdvisor is switched off.');
  return {
    enabled: pc.enabled !== false,
    maxPhotos: Math.max(0, Math.min(8, Math.round(pc.maxPhotos ?? 3))),
    yelpUrl: /^https:\/\//i.test(yelp) ? yelp : '',
    // TripAdvisor has its own Worker (worker/tripadvisor-worker.js); leave placePopup.tripadvisorWorkerUrl empty to switch it off.
    tripadvisorUrl: /^https:\/\//i.test(ta) ? ta : ''
  };
}

// Yelp / TripAdvisor score via the user's Cloudflare Workers. Slow the first time (the Worker runs scrapers), so the
// card shows immediately and this fills in later; one request per place per page visit.
const YELP_TIMEOUT_MS = 60000;   // after this a Yelp row shows "n/a" (the Worker keeps going and caches its answer for next time)
// TripAdvisor chains two actors (find the place, then verify it and read its rating), so a first lookup can run well past a minute.
// A card that gives up earlier shows "n/a" while the Worker is still working, and a Worker whose browser has gone away is only
// allowed ~30 s more by Cloudflare. Staying connected longer lets the lookup finish and show up on the card.
const TA_TIMEOUT_MS = 120000;
const yelpCache = new globalThis.Map();   // (also used for TripAdvisor: the key includes the Worker URL)
// The Worker streams its progress as it works (one JSON object per line): {"progress":{"step":1,"total":3}} while it moves
// on to fallback searches, then {"final":{...result}}. A cached answer or an older Worker replies with plain JSON instead.
async function readScore(url, signal, onProgress) {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  if (!res.body || !(res.headers.get('Content-Type') || '').includes('ndjson')) return res.json();
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let buf = '', result = null;
  const take = line => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.progress) onProgress(m.progress); else if (m.final) result = m.final;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  take(buf);
  return result;
}
const yelpProgress = new globalThis.Map();   // same keys as yelpCache: latest progress + listeners (a card reopened mid-search joins in)
function fetchScore(workerUrl, place, extra = {}, onProgress = null, timeoutMs = YELP_TIMEOUT_MS) {
  const loc = place.location;
  const lat = typeof loc?.lat === 'function' ? loc.lat() : loc?.lat;
  const lng = typeof loc?.lng === 'function' ? loc.lng() : loc?.lng;
  if (!place.displayName || !place.formattedAddress || !Number.isFinite(lat) || !Number.isFinite(lng)) return Promise.resolve(null);
  const key = `${workerUrl}|${place.id || place.displayName}`;
  if (!yelpCache.has(key)) {
    const q = new URLSearchParams({ name: place.displayName, address: place.formattedAddress, lat: lat.toFixed(5), lng: lng.toFixed(5), ...extra });
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const prog = { last: null, subs: new Set() };
    yelpProgress.set(key, prog);
    const note = p => { prog.last = p; prog.subs.forEach(f => f(p)); };
    yelpCache.set(key, readScore(`${workerUrl}/?${q}&stream=1`, ctl.signal, note)
      .catch(() => null)
      .finally(() => clearTimeout(timer))
      .then(d => {
        if (!(d && d.found && typeof d.rating === 'number')) yelpCache.delete(key);   // retry later on a miss/error
        return d && d.found ? d : null;
      }));
  }
  const prog = yelpProgress.get(key);
  if (onProgress && prog) { prog.subs.add(onProgress); if (prog.last) onProgress(prog.last); }
  return yelpCache.get(key);
}

// The TripAdvisor ID finder only knows restaurants and hotels, so other kinds of place get no TripAdvisor row.
const TA_RESTAURANT = /(^|_)(restaurant|cafe|coffee_shop|bakery|bar|pub|meal_takeaway|meal_delivery|food|diner|brunch|steak_house|pizza|sushi|ramen|ice_cream_shop|dessert|tea_house|wine_bar|fast_food|sandwich_shop|seafood|barbecue|breakfast|bistro|buffet|deli|donut|bagel|juice|brewery|gastropub)(_|$)/;
const TA_HOTEL = /(^|_)(hotel|lodging|motel|resort|inn|hostel|bed_and_breakfast|guest_house|cottage|extended_stay|campground|rv_park)(_|$)/;
// Google's first-level area ("Wales", "Texas") and country, sent so the Worker can search "<name> <region>" when a town search fails.
function areaParts(place) {
  const comps = Array.isArray(place.addressComponents) ? place.addressComponents : [];
  const pick = type => comps.find(c => Array.isArray(c.types) && c.types.includes(type))?.longText || '';
  return { region: pick('administrative_area_level_1'), country: pick('country') };
}
function tripadvisorKind(place) {
  const types = [place.primaryType, ...(Array.isArray(place.types) ? place.types : [])].filter(Boolean);
  if (types.some(t => TA_HOTEL.test(t))) return 'hotel';
  if (types.some(t => TA_RESTAURANT.test(t))) return 'restaurant';
  return '';
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function externalLink(href, text) {
  const a = el('a', null, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const STAR_POINTS = '12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26';

// "1,900" -> "1.9K", "871" -> "871", "12,345" -> "12K"
function compactCount(n) {
  n = Number(n);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000) return String(Math.round(n));
  if (n < 10000) return (Math.round(n / 100) / 10).toFixed(1).replace(/\.0$/, '') + 'K';
  if (n < 1e6) return Math.round(n / 1000) + 'K';
  return (Math.round(n / 1e5) / 10).toFixed(1).replace(/\.0$/, '') + 'M';
}

function starsSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 24');
  svg.setAttribute('width', '92');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 5; i++) {
    const p = document.createElementNS(SVG_NS, 'polygon');
    p.setAttribute('points', STAR_POINTS);
    p.setAttribute('transform', `translate(${i * 24} 0)`);
    svg.append(p);
  }
  return svg;
}

// Five outlined stars with the first `score` of them filled (partial star included).
function starsEl(score) {
  const wrap = el('span', 'pp-stars');
  wrap.setAttribute('role', 'img');
  wrap.setAttribute('aria-label', `${score.toFixed(1)} out of 5`);
  const outline = el('span', 'pp-stars-outline');
  outline.append(starsSvg());
  const fill = el('span', 'pp-stars-fill');
  fill.style.width = `${Math.max(0, Math.min(5, score)) / 5 * 100}%`;
  fill.append(starsSvg());
  wrap.append(outline, fill);
  return wrap;
}

// Provider logos live in the repo's img/ folder (resolved from this file, so it works from any page URL).
const LOGO_URL = {
  google: new URL('../../img/google_icon.svg', import.meta.url).href,
  yelp: new URL('../../img/yelp_icon.svg', import.meta.url).href,
  tripadvisor: new URL('../../img/tripadvisor_icon.svg', import.meta.url).href
};
const LOGO_LETTER = { google: 'G', yelp: 'Y', tripadvisor: 'T' };

// One line of the ratings column: [logo with review-count bubble] then "Loading..." / "n/a" / score + stars.
// A link once given an href.
function ratingRow(kind, label) {
  const row = el('a', `pp-rrow pp-rrow--${kind}`);
  const badge = el('span', 'pp-badge');
  badge.setAttribute('aria-hidden', 'true');
  const logo = el('img');
  logo.src = LOGO_URL[kind];
  logo.alt = '';
  logo.addEventListener('error', () => { logo.remove(); badge.classList.add('pp-badge--letter'); badge.prepend(LOGO_LETTER[kind] || '?'); });
  const bubble = el('span', 'pp-badge-n pp-badge-n--empty');   // empty until the count is known
  badge.append(logo, bubble);
  const status = el('span', 'pp-status', 'Searching...');
  row.append(badge, status);
  row.title = label;
  row.fill = (value, count, href) => {
    if (count) { bubble.textContent = compactCount(count); bubble.classList.remove('pp-badge-n--empty'); }
    else bubble.remove();
    status.replaceWith(el('span', 'pp-score', value.toFixed(1)), starsEl(value));
    row.setAttribute('aria-label', `${label}: ${value.toFixed(1)} out of 5${count ? `, ${Number(count).toLocaleString()} reviews` : ''}`);
    if (href) { row.href = href; row.target = '_blank'; row.rel = 'noopener noreferrer'; }
  };
  // Found on the service but nobody has reviewed it yet: bubble shows 0, text says "No reviews."
  row.noReviews = href => {
    bubble.textContent = '0'; bubble.classList.remove('pp-badge-n--empty');
    status.textContent = 'No reviews.';
    row.setAttribute('aria-label', `${label}: no reviews yet`);
    if (href) { row.href = href; row.target = '_blank'; row.rel = 'noopener noreferrer'; }
  };
  // Worker moved on to fallback search `step` of `total`, or (phase 'verifying') is checking a candidate / reading its rating.
  row.progress = (step, total, phase) => {
    if (!status.isConnected) return;
    status.textContent = phase === 'verifying' ? 'Verifying...' : `Checking sources... (${step}/${total})`;
  };
  row.unavailable = () => { bubble.remove(); status.textContent = 'n/a'; row.classList.add('pp-rrow--na'); row.setAttribute('aria-label', `${label}: not available`); };
  return row;
}

// ----- GATLAS score: ring of review counts per service + combined score -----
// Score = sum(rating x review count) / sum(review count) over the services that have a rating AND a count.
// Ring = one slice per such service sized by its review count, drawn counterclockwise from 12 o'clock, largest first.
const GATLAS_NAME = { google: 'Google', yelp: 'Yelp', tripadvisor: 'Tripadvisor' };
function gatlasTip(p, total) {   // "Tripadvisor - 16 - 0.2%"; a share below 0.1% reads "<0.1%"
  const pct = p.count / total * 100;
  return `${GATLAS_NAME[p.kind] || p.kind} - ${Math.round(p.count).toLocaleString()} - ${pct < 0.1 ? '<0.1%' : pct.toFixed(1) + '%'}`;
}
const GATLAS_MIN_SHARE = 0.015;   // a service with very few reviews still gets a visible sliver (1.5% of the ring)
function gatlasRing(parts) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  const R = 40.5, W = 19, C = 50;
  const total = parts.reduce((t, p) => t + p.count, 0);
  const draw = (cls, a0, a1, tip) => {   // angles in radians, counterclockwise from 12 o'clock
    const pt = a => `${(C - R * Math.sin(a)).toFixed(3)} ${(C - R * Math.cos(a)).toFixed(3)}`;
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', `M ${pt(a0)} A ${R} ${R} 0 ${a1 - a0 > Math.PI ? 1 : 0} 0 ${pt(a1)}`);
    path.setAttribute('class', cls);
    path.setAttribute('data-tip', tip);
    path.setAttribute('stroke-width', W);
    svg.append(path);
  };
  if (!total) {   // loading / n/a: grey track
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', C); c.setAttribute('cy', C); c.setAttribute('r', R); c.setAttribute('stroke-width', W);
    c.setAttribute('class', 'pp-gseg pp-gseg--track');
    svg.append(c);
    return svg;
  }
  const sorted = parts.slice().sort((a, b) => b.count - a.count);
  const raw = sorted.map(p => Math.max(p.count / total, GATLAS_MIN_SHARE));
  const norm = raw.reduce((t, v) => t + v, 0);
  if (sorted.length === 1) {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', C); c.setAttribute('cy', C); c.setAttribute('r', R); c.setAttribute('stroke-width', W);
    c.setAttribute('class', `pp-gseg pp-gseg--${sorted[0].kind}`);
    c.setAttribute('data-tip', gatlasTip(sorted[0], total));
    svg.append(c);
    return svg;
  }
  let a = 0;
  sorted.forEach((p, i) => {
    const sweep = raw[i] / norm * Math.PI * 2;
    draw(`pp-gseg pp-gseg--${p.kind}`, a, a + sweep, gatlasTip(p, total));
    a += sweep;
  });
  return svg;
}

// The right-hand column of the ratings area. Services register with expect(kind), then report with settle(kind, {rating, count} or null).
// It shows "Loading..." until every registered service has reported, then draws, and redraws on any later report.
function gatlasBlock() {
  const root = el('div', 'pp-gatlas');
  const pending = new Set();
  const data = {};
  let scheduled = false;
  const render = () => {
    scheduled = false;
    const parts = Object.entries(data)
      .filter(([, d]) => d && d.rating > 0 && d.rating <= 5 && d.count > 0)
      .map(([kind, d]) => ({ kind, rating: d.rating, count: d.count }));
    const waiting = pending.size > 0;
    const total = parts.reduce((t, p) => t + p.count, 0);
    const score = total ? Math.round(parts.reduce((t, p) => t + p.rating * p.count, 0) / total * 10) / 10 : null;
    root.replaceChildren(el('div', 'pp-gtitle', 'GATLAS Score'));
    const ring = el('div', 'pp-gring');
    ring.append(gatlasRing(waiting ? [] : parts));
    ring.append(el('span', `pp-gscore${waiting ? ' pp-gscore--wait' : score === null ? ' pp-gscore--na' : ''}`, waiting ? '...' : score === null ? 'n/a' : score.toFixed(1)));
    const tip = el('div', 'pp-gtip');
    tip.hidden = true;
    ring.append(tip);
    let tipTimer = 0;
    const showTip = e => {
      const seg = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!seg) { tip.hidden = true; return; }
      tip.textContent = seg.getAttribute('data-tip');
      tip.hidden = false;
      const r = ring.getBoundingClientRect();
      const k = r.width / ring.offsetWidth || 1;   // the card may be scaled
      // Centre the tip on the pointer, but keep it inside the card (the card clips anything that sticks out of it).
      const w = tip.offsetWidth, x = (e.clientX - r.left) / k;
      tip.style.left = `${Math.max(w / 2 - 72, Math.min(ring.offsetWidth + 16 - w / 2, x))}px`;
      tip.style.top = `${(e.clientY - r.top) / k - 10}px`;
      clearTimeout(tipTimer);
      if (e.pointerType === 'touch') tipTimer = setTimeout(() => { tip.hidden = true; }, 2500);
    };
    ring.addEventListener('pointerdown', showTip);
    ring.addEventListener('pointermove', showTip);
    ring.addEventListener('pointerleave', () => { tip.hidden = true; });
    root.append(ring);
    if (!waiting && score !== null) {
      root.append(starsEl(score));
      root.append(el('div', 'pp-gcount', `${total.toLocaleString()} total review${total === 1 ? '' : 's'}`));
    }
    root.setAttribute('aria-label', waiting ? 'GATLAS score loading' : score === null ? 'GATLAS score not available'
      : `GATLAS score ${score.toFixed(1)} out of 5, from ${total.toLocaleString()} reviews`);
    root.setAttribute('role', 'group');
  };
  const schedule = () => { if (!scheduled) { scheduled = true; Promise.resolve().then(render); } };   // after the card has registered every service
  schedule();
  return {
    root,
    expect(kind) { pending.add(kind); },
    settle(kind, d) { pending.delete(kind); data[kind] = d; schedule(); }
  };
}

/**
 * The place card. Layout (top to bottom):
 *   photo (close, ‹ ›, credit, dots, [actions slot]) ·
 *   name [favourite slot] · type • price · address ·
 *   ratings: Google, Yelp, TripAdvisor | GATLAS score (ring + number + stars) · links
 * The bracketed [slots] are intentionally empty for now; they only reserve the space.
 * Built with DOM calls and textContent only, so place data can never inject HTML.
 */
// Icons for the card's list buttons.
const ICON_PATH = {
  plus: '<path d="M12 4.5v15M4.5 12h15"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  star: `<polygon points="${STAR_POINTS}"/>`
};
function listIcon(kind, filled = false) {
  const span = el('span', 'pp-ico');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${kind === 'star' ? 1.7 : 2.2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATH[kind]}</svg>`;
  return span;
}

/**
 * The + (save to a list) and star (Favorites) buttons. `lists` comes from the app: { snapshot(place), isSaved(id), isFavorite(id),
 * toggleFavorite(snap), openPicker(anchor, snap), subscribe(fn) -> unsubscribe }. Both buttons follow the saved state live.
 */
function makeListButtons(place, lists) {
  const snap = () => lists.snapshot(place);
  const id = place.id || '';
  const add = el('button', 'pp-act pp-add');
  add.type = 'button';
  add.addEventListener('click', ev => { ev.stopPropagation(); lists.openPicker(add, snap()); });
  const marks = el('button', 'pp-marks');                   // the ribbons: the lists this place is in (click to edit them)
  marks.type = 'button';
  marks.addEventListener('click', ev => { ev.stopPropagation(); lists.openPicker(add, snap()); });
  const notes = makeNotes(place, lists);
  const star = el('button', 'pp-star');
  star.type = 'button';
  star.addEventListener('click', ev => {
    ev.stopPropagation();
    try { lists.toggleFavorite(snap()); } catch (err) { console.warn(err); }
  });
  const update = () => {
    const saved = lists.isSaved(id), fav = lists.isFavorite(id);
    add.replaceChildren(listIcon(saved ? 'check' : 'plus'));
    add.classList.toggle('pp-act--on', saved);
    add.setAttribute('aria-label', saved ? 'Saved: edit lists' : 'Save to a list');
    add.title = saved ? 'Saved. Click to edit lists' : 'Save to a list';
    star.replaceChildren(listIcon('star', fav));
    star.classList.toggle('pp-star--on', fav);
    star.setAttribute('aria-pressed', String(fav));
    star.setAttribute('aria-label', fav ? 'Remove from Favorites' : 'Add to Favorites');
    star.title = fav ? 'Remove from Favorites' : 'Add to Favorites';
    // ribbons
    const b = lists.bookmarks(id);
    marks.hidden = !b.total;
    marks.parentElement?.querySelector('.pp')?.classList.toggle('pp--marked', b.total > 0);
    if (b.total) {
      const names = b.shown.map(x => x.name);
      marks.replaceChildren(...b.shown.map(x => ribbonEl(x.color, x.name, x.favorite)), ...(b.more ? [el('span', 'pp-more', `+${b.more}`)] : []));
      marks.title = `Saved in: ${names.join(', ')}${b.more ? ` and ${b.more} more` : ''}`;
      marks.setAttribute('aria-label', `Saved in ${b.total} list${b.total === 1 ? '' : 's'}. Click to edit.`);
    }
    notes.update(saved);
  };
  update();
  let attached = false;
  const off = lists.subscribe(() => {
    if (!add.isConnected) { if (attached) off(); return; }    // the card was closed: stop listening
    attached = true;
    update();
  });
  return { add, star, marks, notes: notes.root, refresh: update };
}

/* ---------- Saved-place pins on the map ---------- */
// A white pin dot normally; a place whose pin is the gold Favorites one gets the same white star as the Favorites ribbon instead.
function savedPinOptions(p, forGlobe = false) {
  const opts = { background: p.color, borderColor: '#ffffff', glyphColor: '#ffffff' };
  if (p.favorite && forGlobe) {
    opts.glyphText = '\u2605';      // 3D markers draw text glyphs only (Google's `glyphText`); an SVG element glyph is not drawn there
  } else if (p.favorite) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '15'); svg.setAttribute('height', '15');
    const star = document.createElementNS(ns, 'polygon');
    star.setAttribute('points', STAR_POINTS); star.setAttribute('fill', '#ffffff');
    svg.append(star);
    opts.glyph = svg;
  }
  return opts;
}

/* ---------- Clustering saved pins that sit too close together ---------- */
// Settled after every zoom: pins closer than `distancePx` screen pixels are replaced by ONE slightly larger pin showing how many
// it stands for (in the colour of the list that has the most pins in the group). Clicking it zooms in on them.
// config.js (optional): google: { pinCluster: { enabled: true, distancePx: 44 } }
const CLUSTER_DEFAULT_PX = 44;
const CLUSTER_PIN_SCALE = 1.3;
const CLUSTER_FONT_PX = 16;        // size of the count in the pin (1-2 digits); raise it to make the number bigger
const CLUSTER_FONT_PX_WIDE = 12;   // size of "99+"
function clusterSettings(config) {
  const c = config?.google?.pinCluster || {};
  const px = Number(c.distancePx);
  return { enabled: c.enabled !== false, distancePx: px > 0 ? px : CLUSTER_DEFAULT_PX };
}

/** Greedy grouping: each pin not yet taken starts a group and takes every later free pin that is `near` it. Returns arrays of indices. */
function groupByDistance(n, near) {
  const taken = new Array(n).fill(false), groups = [];
  for (let i = 0; i < n; i++) {
    if (taken[i]) continue;
    taken[i] = true;
    const g = [i];
    for (let j = i + 1; j < n; j++) if (!taken[j] && near(i, j)) { taken[j] = true; g.push(j); }
    groups.push(g);
  }
  return groups;
}

/** The colour of the list that holds the most pins of the group; a tie goes to the list that comes first in the sidebar. */
function clusterColor(pins) {
  const tally = new globalThis.Map();
  for (const p of pins) {
    for (const l of (p.lists && p.lists.length ? p.lists : [{ id: p.color, color: p.color, rank: 0 }])) {
      const t = tally.get(l.id) || { n: 0, color: l.color, rank: l.rank ?? 0 };
      t.n++;
      tally.set(l.id, t);
    }
  }
  let best = null;
  for (const t of tally.values()) if (!best || t.n > best.n || (t.n === best.n && t.rank < best.rank)) best = t;
  return best?.color || pins[0]?.color || '#4363d8';
}

function clusterPinOptions(count, color, forGlobe = false) {
  if (forGlobe) {                                                  // 3D markers: text only (`glyphText`), so no bold/size control
    return { background: color, borderColor: '#ffffff', glyphColor: '#ffffff', glyphText: count > 99 ? '99+' : String(count), scale: CLUSTER_PIN_SCALE };
  }
  const label = document.createElement('span');                  // an element (not a plain string) so it can be bold
  label.textContent = count > 99 ? '99+' : String(count);
  label.style.cssText = `font-weight:700;color:#ffffff;line-height:1;font-size:${count > 99 ? CLUSTER_FONT_PX_WIDE : CLUSTER_FONT_PX}px;${count > 99 ? 'letter-spacing:-0.5px;' : ''}`;
  return { background: color, borderColor: '#ffffff', glyphColor: '#ffffff', glyph: label, scale: CLUSTER_PIN_SCALE };
}

const GLYPH_PATHS = {
  '0': [0.556, 'M0.515 -0.344Q0.515 -0.17 0.455 -0.08Q0.396 0.01 0.276 0.01Q0.04 0.01 0.04 -0.344Q0.04 -0.468 0.065 -0.546Q0.091 -0.624 0.143 -0.661Q0.195 -0.698 0.28 -0.698Q0.402 -0.698 0.458 -0.61Q0.515 -0.521 0.515 -0.344ZM0.377 -0.344Q0.377 -0.439 0.368 -0.492Q0.359 -0.545 0.338 -0.568Q0.318 -0.591 0.279 -0.591Q0.237 -0.591 0.216 -0.568Q0.195 -0.544 0.186 -0.492Q0.177 -0.439 0.177 -0.344Q0.177 -0.25 0.186 -0.197Q0.196 -0.144 0.217 -0.121Q0.237 -0.098 0.277 -0.098Q0.316 -0.098 0.337 -0.122Q0.358 -0.146 0.368 -0.2Q0.377 -0.253 0.377 -0.344Z'],
  '1': [0.556, 'M0.063 0V-0.102H0.233V-0.571L0.068 -0.468V-0.576L0.241 -0.688H0.371V-0.102H0.528V0Z'],
  '2': [0.556, 'M0.035 0V-0.095Q0.062 -0.154 0.111 -0.21Q0.161 -0.267 0.236 -0.328Q0.308 -0.386 0.337 -0.424Q0.366 -0.462 0.366 -0.499Q0.366 -0.589 0.276 -0.589Q0.232 -0.589 0.209 -0.565Q0.186 -0.542 0.179 -0.494L0.041 -0.502Q0.052 -0.598 0.112 -0.648Q0.172 -0.698 0.275 -0.698Q0.386 -0.698 0.446 -0.647Q0.505 -0.597 0.505 -0.505Q0.505 -0.457 0.486 -0.417Q0.467 -0.378 0.438 -0.345Q0.408 -0.312 0.371 -0.284Q0.335 -0.255 0.301 -0.228Q0.267 -0.2 0.239 -0.172Q0.21 -0.145 0.197 -0.113H0.516V0Z'],
  '3': [0.556, 'M0.52 -0.191Q0.52 -0.094 0.457 -0.042Q0.393 0.011 0.276 0.011Q0.165 0.011 0.1 -0.04Q0.034 -0.091 0.023 -0.187L0.163 -0.199Q0.176 -0.1 0.275 -0.1Q0.325 -0.1 0.352 -0.125Q0.379 -0.149 0.379 -0.199Q0.379 -0.245 0.346 -0.27Q0.313 -0.294 0.248 -0.294H0.2V-0.405H0.245Q0.304 -0.405 0.333 -0.429Q0.363 -0.453 0.363 -0.498Q0.363 -0.541 0.34 -0.565Q0.316 -0.589 0.271 -0.589Q0.228 -0.589 0.202 -0.565Q0.176 -0.542 0.172 -0.499L0.035 -0.509Q0.045 -0.598 0.108 -0.648Q0.171 -0.698 0.273 -0.698Q0.381 -0.698 0.442 -0.65Q0.502 -0.601 0.502 -0.515Q0.502 -0.451 0.465 -0.409Q0.427 -0.368 0.355 -0.354V-0.352Q0.435 -0.343 0.477 -0.3Q0.52 -0.257 0.52 -0.191Z'],
  '4': [0.556, 'M0.459 -0.14V0H0.328V-0.14H0.015V-0.243L0.306 -0.688H0.459V-0.242H0.551V-0.14ZM0.328 -0.467Q0.328 -0.494 0.33 -0.524Q0.332 -0.555 0.333 -0.564Q0.32 -0.537 0.287 -0.485L0.127 -0.242H0.328Z'],
  '5': [0.556, 'M0.528 -0.229Q0.528 -0.12 0.46 -0.055Q0.392 0.01 0.273 0.01Q0.17 0.01 0.108 -0.037Q0.045 -0.083 0.031 -0.172L0.168 -0.183Q0.179 -0.139 0.206 -0.119Q0.233 -0.099 0.275 -0.099Q0.326 -0.099 0.357 -0.132Q0.387 -0.165 0.387 -0.226Q0.387 -0.28 0.358 -0.313Q0.33 -0.345 0.278 -0.345Q0.221 -0.345 0.185 -0.301H0.051L0.075 -0.688H0.488V-0.586H0.199L0.188 -0.412Q0.238 -0.456 0.312 -0.456Q0.411 -0.456 0.469 -0.395Q0.528 -0.334 0.528 -0.229Z'],
  '6': [0.556, 'M0.52 -0.225Q0.52 -0.115 0.458 -0.053Q0.397 0.01 0.289 0.01Q0.167 0.01 0.102 -0.075Q0.037 -0.161 0.037 -0.328Q0.037 -0.512 0.103 -0.605Q0.169 -0.698 0.292 -0.698Q0.379 -0.698 0.43 -0.66Q0.48 -0.621 0.501 -0.54L0.372 -0.522Q0.354 -0.59 0.289 -0.59Q0.234 -0.59 0.202 -0.535Q0.171 -0.479 0.171 -0.367Q0.193 -0.404 0.232 -0.423Q0.271 -0.443 0.32 -0.443Q0.413 -0.443 0.466 -0.384Q0.52 -0.326 0.52 -0.225ZM0.382 -0.221Q0.382 -0.28 0.355 -0.311Q0.328 -0.342 0.281 -0.342Q0.235 -0.342 0.208 -0.313Q0.181 -0.284 0.181 -0.236Q0.181 -0.176 0.209 -0.136Q0.238 -0.097 0.284 -0.097Q0.331 -0.097 0.356 -0.13Q0.382 -0.163 0.382 -0.221Z'],
  '7': [0.556, 'M0.512 -0.579Q0.466 -0.506 0.425 -0.437Q0.383 -0.368 0.353 -0.299Q0.322 -0.229 0.304 -0.156Q0.286 -0.082 0.286 0H0.143Q0.143 -0.086 0.166 -0.166Q0.188 -0.247 0.23 -0.33Q0.273 -0.413 0.385 -0.575H0.043V-0.688H0.512Z'],
  '8': [0.556, 'M0.525 -0.194Q0.525 -0.097 0.461 -0.044Q0.397 0.01 0.279 0.01Q0.161 0.01 0.096 -0.043Q0.032 -0.097 0.032 -0.193Q0.032 -0.259 0.07 -0.304Q0.108 -0.349 0.172 -0.36V-0.362Q0.116 -0.374 0.082 -0.417Q0.048 -0.46 0.048 -0.516Q0.048 -0.601 0.108 -0.649Q0.167 -0.698 0.277 -0.698Q0.389 -0.698 0.448 -0.651Q0.508 -0.603 0.508 -0.515Q0.508 -0.459 0.474 -0.417Q0.44 -0.374 0.383 -0.363V-0.361Q0.45 -0.35 0.488 -0.306Q0.525 -0.263 0.525 -0.194ZM0.367 -0.508Q0.367 -0.557 0.345 -0.579Q0.322 -0.602 0.277 -0.602Q0.188 -0.602 0.188 -0.508Q0.188 -0.409 0.278 -0.409Q0.323 -0.409 0.345 -0.432Q0.367 -0.455 0.367 -0.508ZM0.383 -0.205Q0.383 -0.313 0.276 -0.313Q0.226 -0.313 0.199 -0.285Q0.173 -0.256 0.173 -0.203Q0.173 -0.143 0.199 -0.115Q0.226 -0.087 0.28 -0.087Q0.333 -0.087 0.358 -0.115Q0.383 -0.143 0.383 -0.205Z'],
  '9': [0.556, 'M0.519 -0.355Q0.519 -0.172 0.452 -0.081Q0.385 0.01 0.262 0.01Q0.171 0.01 0.12 -0.029Q0.068 -0.068 0.047 -0.152L0.176 -0.17Q0.195 -0.098 0.264 -0.098Q0.321 -0.098 0.352 -0.153Q0.383 -0.208 0.384 -0.317Q0.366 -0.28 0.323 -0.26Q0.281 -0.239 0.232 -0.239Q0.142 -0.239 0.088 -0.301Q0.035 -0.362 0.035 -0.468Q0.035 -0.576 0.097 -0.637Q0.16 -0.698 0.275 -0.698Q0.398 -0.698 0.459 -0.613Q0.519 -0.527 0.519 -0.355ZM0.374 -0.451Q0.374 -0.515 0.346 -0.553Q0.318 -0.591 0.271 -0.591Q0.226 -0.591 0.2 -0.558Q0.174 -0.525 0.174 -0.467Q0.174 -0.41 0.2 -0.375Q0.226 -0.341 0.272 -0.341Q0.316 -0.341 0.345 -0.371Q0.374 -0.401 0.374 -0.451Z'],
  '+': [0.584, 'M0.347 -0.278V-0.079H0.237V-0.278H0.042V-0.387H0.237V-0.586H0.347V-0.387H0.543V-0.278Z']
};

// Globe pins are drawn as inline SVG (Google's documented way to give a 3D marker its own graphic: an <svg> inside a <template>).
// The digits are outlines (paths), not text, so they never depend on a font being available to the 3D renderer.
const GLOBE_PIN_W = 30;          // width in px of a single saved pin on the globe (height = 1.3 x width); count pins are CLUSTER_PIN_SCALE x this
const GLYPH_CAP = 0.688;         // cap height of the digit outlines, in em
function glyphRun(text, cx, cy, maxCapPx, maxWidthPx) {
  let adv = 0;
  for (const ch of text) adv += (GLYPH_PATHS[ch] || [0.556])[0];
  const em = Math.min(maxCapPx / GLYPH_CAP, maxWidthPx / adv);       // font size in viewBox units
  let x = 0, out = '';
  for (const ch of text) {
    const g = GLYPH_PATHS[ch]; if (!g) continue;
    out += `<path transform="translate(${x.toFixed(3)} 0)" d="${g[1]}"/>`;
    x += g[0];
  }
  return `<g fill="#fff" transform="translate(${(cx - adv * em / 2).toFixed(2)} ${(cy + GLYPH_CAP * em / 2).toFixed(2)}) scale(${em.toFixed(3)})">${out}</g>`;
}
/** Returns a <template> holding the SVG pin, or null if the browser could not parse it. `count` draws a number, `star` a star, else a dot. */
function globeSvgPin({ color, count = 0, star = false, scale = 1 }) {
  const fill = String(color || '#4363d8').replace(/[^#a-zA-Z0-9(),.% ]/g, '');
  let glyph;
  if (count > 0) glyph = glyphRun(count > 99 ? '99+' : String(count), 20, 20, 15, 27);
  else if (star) glyph = `<polygon fill="#fff" points="${STAR_POINTS}" transform="translate(20 20) scale(0.8) translate(-12 -12)"/>`;
  else glyph = '<circle cx="20" cy="20" r="6" fill="#fff"/>';
  const w = GLOBE_PIN_W * scale, h = w * 1.3;
  const str = `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}" height="${h.toFixed(1)}" viewBox="0 0 40 52">` +
    `<path d="M20 50C20 50 3 33 3 20A17 17 0 1 1 37 20C37 33 20 50 20 50Z" fill="${fill}" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>${glyph}</svg>`;
  const el = new DOMParser().parseFromString(str, 'image/svg+xml').documentElement;
  if (!el || el.nodeName.toLowerCase() !== 'svg') return null;
  const t = document.createElement('template');
  t.content.append(el);
  return t;
}

/** A PinElement for the 3D globe. Google documents `glyphText` for 3D markers; if this Maps version ignores it, fall back to `glyph`. */
let glyphTextReported = false;
function globePin(PinElement, opts) {
  const pin = new PinElement(opts);
  if (opts.glyphText != null) {
    const ok = pin.glyphText === opts.glyphText;
    if (!ok) { try { pin.glyph = opts.glyphText; } catch (e) { console.warn('[atlas] globe pin glyph', e); } }
    if (!glyphTextReported) { glyphTextReported = true; console.info('[atlas] globe pin glyphText supported:', ok, 'maps version:', globalThis.google?.maps?.version); }
  }
  return pin;
}

/** Mean position of lat/lng points, via unit vectors so it behaves across the antimeridian and near the poles. */
function meanLatLng(pts) {
  let x = 0, y = 0, z = 0;
  for (const p of pts) {
    const la = p.lat * Math.PI / 180, lo = p.lng * Math.PI / 180;
    x += Math.cos(la) * Math.cos(lo); y += Math.cos(la) * Math.sin(lo); z += Math.sin(la);
  }
  const n = pts.length || 1;
  x /= n; y /= n; z /= n;
  return { lat: Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI, lng: Math.atan2(y, x) * 180 / Math.PI };
}

/* ---------- Ribbons (which lists a place is in) ---------- */
// A fill in the list's colour with a slightly lighter outline; it hangs from the top edge of the photo, so the top is left open.
function lighten(hex, t = 0.42) {
  const n = parseInt(hex.slice(1), 16);
  return 'rgb(' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => Math.round(v + (255 - v) * t)).join(',') + ')';
}
function ribbonEl(color, label, favorite = false) {
  const c = /^#[0-9a-f]{6}$/i.test(color) ? color : '#4363d8';
  const span = el('span', 'pp-ribbon');
  span.title = label;
  span.innerHTML = `<svg viewBox="0 0 26 40" width="26" height="40" aria-hidden="true"><path d="M1.5 0V38.2L13 29.5L24.5 38.2V0" fill="${c}" stroke="${lighten(c)}" stroke-width="2" stroke-linejoin="round"/>${favorite ? `<polygon points="${STAR_POINTS}" transform="translate(5.8 7.6) scale(0.6)" fill="#fff"/>` : ''}</svg>`;     // Favorites: a white star on the gold ribbon
  return span;
}

/* ---------- Links on a place ("Source(s)"): the platform's logo with a small @ (account) or → (post) badge ---------- */
const SOURCE_LOGO = {
  instagram: new URL('../../img/instagram_icon.svg', import.meta.url).href,   // optional: drawn inline when this file is not in the repo
  tiktok: new URL('../../img/tiktok_icon.svg', import.meta.url).href,
  youtube: new URL('../../img/youtube_icon.svg', import.meta.url).href,
  facebook: new URL('../../img/facebook_icon.svg', import.meta.url).href,
  twitter: new URL('../../img/twitter_icon.svg', import.meta.url).href,
  reddit: new URL('../../img/reddit_icon.svg', import.meta.url).href,
  bluesky: new URL('../../img/bluesky_icon.svg', import.meta.url).href
};
const SOURCE_NAME = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', twitter: 'X', reddit: 'Reddit', bluesky: 'Bluesky', link: 'Link' };
let instagramFileMissing = false;
let svgSeq = 0;
function inlineLogo(platform) {
  const span = el('span', 'pp-src-svg');
  if (platform === 'instagram') {
    const g = `ig${++svgSeq}`;
    span.innerHTML = `<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true"><defs><radialGradient id="${g}" cx="0.3" cy="1.05" r="1.2"><stop offset="0" stop-color="#fdd835"/><stop offset="0.28" stop-color="#fb8c00"/><stop offset="0.52" stop-color="#e91e63"/><stop offset="0.8" stop-color="#9c27b0"/><stop offset="1" stop-color="#5b51d8"/></radialGradient></defs><rect x="1" y="1" width="22" height="22" rx="6.2" fill="url(#${g})"/><rect x="5.1" y="5.1" width="13.8" height="13.8" rx="4.2" fill="none" stroke="#fff" stroke-width="1.9"/><circle cx="12" cy="12" r="3.3" fill="none" stroke="#fff" stroke-width="1.9"/><circle cx="16.4" cy="7.6" r="1.15" fill="#fff"/></svg>`;
  } else {      // any other web link: a chain
    span.innerHTML = '<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#5f6368"/><g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a3.5 3.5 0 0 0 5 0l2.4-2.4a3.5 3.5 0 0 0-5-5l-.9.9"/><path d="M14 10a3.5 3.5 0 0 0-5 0l-2.4 2.4a3.5 3.5 0 0 0 5 5l.9-.9"/></g></svg>';
  }
  return span;
}
function sourceLogo(platform) {
  const holder = el('span', 'pp-src-logo');
  const url = SOURCE_LOGO[platform];
  if (!url || (platform === 'instagram' && instagramFileMissing)) { holder.append(inlineLogo(platform)); return holder; }
  const img = el('img');
  img.alt = '';
  img.src = url;
  img.addEventListener('error', () => { if (platform === 'instagram') instagramFileMissing = true; holder.replaceChildren(inlineLogo(platform)); });
  holder.append(img);
  return holder;
}
function sourceBadge(kind) {
  const b = el('span', `pp-src-badge pp-src-badge--${kind}`);
  if (kind === 'account') b.textContent = '@';
  else b.innerHTML = '<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true"><path d="M3.2 8h9M8.6 4l4 4-4 4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return b;
}
function sourceChip(src, onRemove) {
  const wrap = el('span', 'pp-src');
  const a = el('a', 'pp-src-link');
  if (safeUrl(src.url)) { a.href = src.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  const what = src.kind === 'account' ? 'account' : src.kind === 'post' ? 'post' : 'link';
  const name = SOURCE_NAME[src.platform] || 'Link';
  a.title = `${name} ${what}: ${src.url.replace(/^https:\/\/(www\.)?/, '')}`;
  a.setAttribute('aria-label', `${name} ${what}`);
  a.append(sourceLogo(src.platform));
  if (src.kind !== 'link') a.append(sourceBadge(src.kind));
  const x = el('button', 'pp-src-x', '×');
  x.type = 'button';
  x.setAttribute('aria-label', `Remove this ${name} ${what}`);
  x.title = 'Remove';
  x.addEventListener('click', ev => { ev.stopPropagation(); onRemove(); });
  wrap.append(a, x);
  return wrap;
}

/** The "Note" and "Source(s)" rows. Only shown while the place is saved in at least one list. */
function makeNotes(place, lists) {
  const id = place.id;
  const root = el('div', 'pp-notes');
  root.hidden = true;
  // Typing here must not drive the map underneath (arrow keys, + and -).
  for (const t of ['keydown', 'keyup', 'keypress']) root.addEventListener(t, ev => { if (ev.key !== 'Escape') ev.stopPropagation(); });

  const row = (label, field) => { const r = el('div', 'pp-nrow'); r.append(el('div', 'pp-nlabel', label), field); return r; };

  // ----- note -----
  const note = el('textarea', 'pp-ninput');
  note.rows = 1; note.maxLength = 500; note.spellcheck = true;
  note.placeholder = 'What do you think of this place?';
  note.setAttribute('aria-label', 'Your note about this place');
  const grow = () => { note.style.height = 'auto'; if (note.scrollHeight) note.style.height = note.scrollHeight + 'px'; };    // (0 while the card is not on the page yet)
  let noteTimer = 0;
  const saveNote = () => { clearTimeout(noteTimer); try { lists.setNote(id, note.value); } catch (err) { console.warn(err); } };
  note.addEventListener('input', () => { grow(); clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); });
  note.addEventListener('blur', saveNote);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(grow).observe(note);      // re-wrap when the box is shown, resized or the font arrives
  document.fonts?.ready?.then(grow);
  note.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); note.blur(); } });

  // ----- sources -----
  const srcs = el('div', 'pp-srcs');
  const input = el('input', 'pp-sinput');
  input.type = 'text'; input.inputMode = 'url'; input.autocomplete = 'off'; input.spellcheck = false; input.autocapitalize = 'off';
  input.placeholder = 'Link a social media post/account';
  input.setAttribute('aria-label', 'Link a social media post or account');
  const addBtn = el('button', 'pp-sadd', '+');
  addBtn.type = 'button'; addBtn.title = 'Add another link'; addBtn.setAttribute('aria-label', 'Add another link');
  const err = el('div', 'pp-serr'); err.hidden = true; err.setAttribute('role', 'alert');
  const field = el('div', 'pp-sfield');
  field.append(srcs, err);
  let adding = false, sig = null;
  const showErr = msg => { err.textContent = msg || ''; err.hidden = !msg; input.classList.toggle('pp-bad', Boolean(msg)); };
  const renderSources = (force = false) => {
    const cur = lists.getSources(id);
    const key = JSON.stringify(cur) + '|' + adding;
    if (!force && key === sig) return;
    sig = key;
    const kids = cur.map(src => sourceChip(src, () => { try { lists.removeSource(id, src.url); } catch (e) { console.warn(e); } }));
    if (!cur.length || adding) kids.push(input);
    else if (cur.length < 8) kids.push(addBtn);
    srcs.replaceChildren(...kids);
  };
  const commit = () => {
    const v = input.value.trim();
    if (!v) { showErr(''); if (adding) { adding = false; renderSources(); } return; }
    try { lists.addSource(id, v); input.value = ''; showErr(''); adding = false; renderSources(); }
    catch (e) { showErr(e.message || 'That link could not be added.'); }
  };
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
    else if (ev.key === 'Escape' && lists.getSources(id).length) { ev.stopPropagation(); input.value = ''; showErr(''); adding = false; renderSources(); }
  });
  input.addEventListener('input', () => showErr(''));
  input.addEventListener('paste', () => setTimeout(commit, 0));
  input.addEventListener('blur', () => { if (input.value.trim()) commit(); else if (adding) { adding = false; renderSources(); } });
  addBtn.addEventListener('click', () => { adding = true; renderSources(true); input.focus(); });

  root.append(row('Note', note), row('Source(s)', field));
  return {
    root,
    /** Called whenever the saved state changes. */
    update(saved) {
      const wasHidden = root.hidden;
      root.hidden = !saved;
      if (!saved) return;
      if (document.activeElement !== note) note.value = lists.getNote(id);
      renderSources();
      if (wasHidden || document.activeElement !== note) grow();
    }
  };
}

// Globe only: for this long after the card is clicked or given focus, a close by Google's popover is undone (see the guard in openPlacePopup).
const CARD_TOUCH_GRACE_MS = 800;

function buildPlaceCard(place, { maxPhotos = 3, onClose, yelpUrl = '', tripadvisorUrl = '', lists = null } = {}) {
  const card = el('div', 'pp');
  card.addEventListener('click', ev => ev.stopPropagation());
  const listBtns = lists && place.id ? makeListButtons(place, lists) : null;

  const closeBtn = onClose ? el('button', 'pp-close', '✕') : null;
  if (closeBtn) {
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', onClose);
  }

  // ----- photo: one at a time, each image requested (and billed) only when first shown -----
  const photos = (place.photos || []).slice(0, maxPhotos);
  if (photos.length) {
    const box = el('div', 'pp-photos');
    const fig = el('figure', 'pp-photo');
    const img = el('img');
    img.alt = place.displayName || 'Photo of the place';
    const cap = el('figcaption');
    fig.append(img, cap);
    box.append(fig);
    if (closeBtn) box.append(closeBtn);

    const urls = [];
    let index = 0, prev = null, next = null;
    const dots = el('div', 'pp-dots');
    dots.setAttribute('aria-hidden', 'true');
    const dotEls = photos.length > 1 ? photos.map(() => dots.appendChild(el('span', 'pp-dot'))) : [];
    const show = i => {
      index = i;
      const photo = photos[i];
      if (urls[i] === undefined) {
        try { urls[i] = photo.getURI({ maxWidth: 680, maxHeight: 344 }); } catch { urls[i] = null; }
        if (!safeUrl(urls[i])) urls[i] = null;
      }
      if (urls[i]) img.src = urls[i];
      cap.replaceChildren();
      const by = photo.authorAttributions?.[0];
      if (by?.displayName) {
        cap.append('Photo: ', by.uri && safeUrl(by.uri) ? externalLink(by.uri, by.displayName) : document.createTextNode(by.displayName));
      }
      dotEls.forEach((d, k) => d.classList.toggle('pp-dot--on', k === i));
      if (prev) prev.hidden = i === 0;
      if (next) next.hidden = i === photos.length - 1;
    };
    if (photos.length > 1) {
      const arrow = (cls, label, glyph, step) => {
        const b = el('button', `pp-arrow ${cls}`, glyph);
        b.type = 'button';
        b.setAttribute('aria-label', label);
        b.addEventListener('click', ev => { ev.stopPropagation(); show(Math.min(photos.length - 1, Math.max(0, index + step))); });
        box.append(b);
        return b;
      };
      prev = arrow('pp-prev', 'Previous photo', '‹', -1);
      next = arrow('pp-next', 'Next photo', '›', 1);
      box.append(dots);
    }
    const actions = el('div', 'pp-photo-actions');                // the + button (a share button can join it later)
    if (listBtns) actions.append(listBtns.add);
    box.append(actions);
    show(0);
    card.append(box);
  } else {
    card.classList.add('pp--nophoto');
    if (closeBtn) card.append(closeBtn);
  }

  // ----- title, type, address -----
  const body = el('div', 'pp-body');
  const titleRow = el('div', 'pp-titlerow');
  const favSlot = el('div', 'pp-slot pp-slot--fav');
  if (listBtns) favSlot.append(listBtns.star);
  titleRow.append(el('h3', 'pp-name', place.displayName || 'Unnamed place'));
  if (listBtns && card.classList.contains('pp--nophoto')) { listBtns.add.classList.add('pp-act--inline'); titleRow.append(listBtns.add); }   // no photo to put the + on
  titleRow.append(favSlot);
  body.append(titleRow);

  const kind = el('div', 'pp-kind');
  if (place.primaryTypeDisplayName) kind.append(place.primaryTypeDisplayName);
  if (PRICE_LABEL[place.priceLevel]) {
    if (kind.childNodes.length) kind.append(' • ');
    kind.append(el('span', 'pp-price', PRICE_LABEL[place.priceLevel]));
  }
  if (kind.childNodes.length) body.append(kind);
  if (place.formattedAddress) body.append(el('div', 'pp-address', place.formattedAddress));
  body.append(el('hr', 'pp-rule'));
  if (listBtns) body.append(listBtns.notes);           // Note and Source(s): only while the place is saved

  // ----- ratings -----
  const ratings = el('div', 'pp-ratings');
  const list = el('div', 'pp-rlist');
  const gat = gatlasBlock();
  if (typeof place.rating === 'number') {
    gat.settle('google', { rating: place.rating, count: place.userRatingCount });
    const g = ratingRow('google', 'Google rating');
    g.fill(place.rating, place.userRatingCount, place.googleMapsURI && safeUrl(place.googleMapsURI) ? place.googleMapsURI : '');
    list.append(g);
  }
  // Yelp and TripAdvisor rows: logo + empty bubble + "Searching..." (then "Checking sources... (n/total)" while the Worker tries fallbacks), then the score, or "n/a" (miss, error or timeout).
  const addScoreRow = (kind, label, workerUrl, host, extra) => {
    const row = ratingRow(kind, label);
    list.append(row);
    gat.expect(kind);
    fetchScore(workerUrl, place, extra, p => row.progress(p.step, p.total, p.phase), kind === 'tripadvisor' ? TA_TIMEOUT_MS : YELP_TIMEOUT_MS).then(d => {
      gat.settle(kind, d ? { rating: d.rating, count: d.reviewCount } : null);
      if (!d) { row.unavailable(); return; }
      let target = '';
      try { target = d.url && safeUrl(d.url) && host.test(new URL(d.url).hostname) ? d.url : ''; } catch { /* keep no link */ }
      if (!(d.rating > 0)) row.noReviews(target);
      else row.fill(d.rating, d.reviewCount, target);
    });
  };
  if (yelpUrl) addScoreRow('yelp', 'Yelp rating', yelpUrl, /(^|\.)yelp\.com$/i);
  const taKind = tripadvisorUrl ? tripadvisorKind(place) : '';
  if (taKind) addScoreRow('tripadvisor', 'TripAdvisor rating', tripadvisorUrl, /(^|\.)tripadvisor\.[a-z.]+$/i, { type: taKind, ...areaParts(place) });
  else list.append(el('div', 'pp-slot pp-slot--tripadvisor'));     // slot kept empty while TripAdvisor is off / not applicable
  ratings.append(list, gat.root);                                  // GATLAS score column
  body.append(ratings);

  // ----- links -----
  const links = el('div', 'pp-links');
  if (place.googleMapsURI && safeUrl(place.googleMapsURI)) links.append(externalLink(place.googleMapsURI, 'View on Google Maps'));
  if (place.websiteURI && safeUrl(place.websiteURI)) links.append(externalLink(place.websiteURI, 'Website'));
  if (links.childElementCount) body.append(links);

  card.append(body);
  // The card sits in a shell so the ribbons can reach above its top edge (the card itself clips what sticks out).
  const shell = el('div', 'pp-shell');
  shell.append(card);
  if (listBtns) shell.append(listBtns.marks);
  if (card.classList.contains('pp--nophoto')) shell.classList.add('pp-shell--nophoto');
  // Nothing done on the card may reach the map underneath: Google would take a click or press on it for a click on the map and close the card.
  for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick', 'contextmenu']) shell.addEventListener(t, ev => ev.stopPropagation(), { passive: true });
  shell.addEventListener('click', ev => ev.stopPropagation());
  if (listBtns) requestAnimationFrame(listBtns.refresh);       // once the card is on the page, so the note box can be sized
  return shell;
}

export async function create(container, opts) {
  reportError = opts.onError;
  searchWantsCard = placePopupSettings(opts.config).enabled;
  const maps = await loadGoogle(opts.config.google.apiKey);
  return opts.view === 'globe' ? createGlobe(container, maps, opts) : createFlat(container, maps, opts);
}

/* ---------- Flat map ---------- */
async function createFlat(container, maps, { points = [], config, dark: systemDark, style: styleOpt, onSelect, onMapClick, canInspectPlaces = () => true, onPlaceOpen, lists = null }) {
  const style = resolveStyle(config, styleOpt, systemDark);
  const dark = style.dark;
  const { Map } = await maps.importLibrary('maps');
  const { AdvancedMarkerElement, PinElement } = await maps.importLibrary('marker');

  const map = new Map(container, {
    center: { lat: 20, lng: 0 },
    zoom: 2,
    mapId: style.mapId,
    colorScheme: dark ? 'DARK' : 'LIGHT',
    gestureHandling: 'greedy',
    streetViewControl: false,
    fullscreenControl: false,
    mapTypeControlOptions: { position: maps.ControlPosition.TOP_RIGHT },
    // Dark-only / light-only styles: hide Google's map-type menu, where the mode switch lives.
    ...(style.locked ? { mapTypeControl: false } : {}),
    ...(style.mapOptions || {})
  });

  const cleanupLines = style.overlays ? addFlatLineLayers(map, maps, overlayConfig(config, style), dark) : () => {};
  let searchPin = null;
  let pinTimers = [];
  function clearSearchPin() {
    pinTimers.forEach(clearTimeout);
    pinTimers = [];
    if (searchPin) { searchPin.map = null; searchPin = null; }
  }

  // Saved places: one pin each (see setPins). A pin opens the same card as clicking that place on the map.
  const pinMarkers = new globalThis.Map();     // placeId -> { marker, sig }
  const clusterCfg = clusterSettings(config);
  let currentPins = [];                         // the pins last given to setPins
  const clusterMarkers = new globalThis.Map();  // group key -> the larger count pin currently on the map
  let clusteredAtZoom = null, clusterDebounce = null;

  // Hides the pins that sit too close together at this zoom and shows one count pin for each such group (see clusterSettings).
  // Count pins are kept between passes when their group has not changed (matched by the ids inside), so zooming does not make them blink.
  function applyClusters() {
    const projection = map.getProjection?.();
    const zoom = map.getZoom();
    const show = (p, on) => { const e = pinMarkers.get(p.id), want = on ? map : null; if (e && e.marker.map !== want) e.marker.map = want; };
    clusteredAtZoom = zoom;
    let groups = [], pts = null, W = 0, scale = 1;
    if (clusterCfg.enabled && projection && typeof zoom === 'number' && currentPins.length >= 2) {
      scale = 2 ** zoom; W = 256 * scale;
      pts = currentPins.map(p => { const w = projection.fromLatLngToPoint(new maps.LatLng(p.lat, p.lng)); return { x: w.x * scale, y: w.y * scale }; });
      const near = (i, j) => {
        let dx = Math.abs(pts[i].x - pts[j].x);
        if (dx > W / 2) dx = W - dx;                                  // the shorter way round the world
        return Math.hypot(dx, pts[i].y - pts[j].y) < clusterCfg.distancePx;
      };
      groups = groupByDistance(currentPins.length, near);
    } else groups = currentPins.map((_, i) => [i]);
    const wanted = new globalThis.Map();                              // key (sorted ids) -> { members, centre }
    for (const g of groups) {
      const members = g.map(i => currentPins[i]);
      if (members.length === 1) { show(members[0], true); continue; }
      members.forEach(p => show(p, false));
      const seed = pts[g[0]];
      let sx = 0, sy = 0;
      for (const i of g) {
        let dx = pts[i].x - seed.x;
        if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
        sx += dx; sy += pts[i].y - seed.y;
      }
      const c = projection.fromPointToLatLng(new maps.Point((seed.x + sx / g.length) / scale, (seed.y + sy / g.length) / scale));
      wanted.set(members.map(p => p.id).sort().join('|') + '|' + clusterColor(members), { members, centre: { lat: c.lat(), lng: c.lng() } });
    }
    for (const [key, m] of clusterMarkers) if (!wanted.has(key)) { m.map = null; clusterMarkers.delete(key); }
    for (const [key, w] of wanted) {
      const cur = clusterMarkers.get(key);
      if (cur) {                                                      // same group as before: leave the pin alone (only nudge it if it moved)
        const pos = cur.position;
        const la = typeof pos.lat === 'function' ? pos.lat() : pos.lat, ln = typeof pos.lng === 'function' ? pos.lng() : pos.lng;
        if (Math.abs(la - w.centre.lat) > 1e-7 || Math.abs(ln - w.centre.lng) > 1e-7) cur.position = w.centre;
        continue;
      }
      const marker = new AdvancedMarkerElement({
        map, position: w.centre, title: `${w.members.length} saved places`,
        gmpClickable: true, content: new PinElement(clusterPinOptions(w.members.length, clusterColor(w.members)))
      });
      marker.addEventListener('gmp-click', () => zoomToCluster(w.members));
      clusterMarkers.set(key, marker);
    }
  }

  // Clicking a count pin zooms in so that its places spread out.
  function zoomToCluster(members) {
    const lats = members.map(p => p.lat), lngs = members.map(p => p.lng);
    const spread = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lngs) - Math.min(...lngs));
    if (spread < 1e-5) {                                           // all on one spot: fitting would not help, just move in
      map.panTo({ lat: lats[0], lng: lngs[0] });
      map.setZoom(Math.min((map.getZoom() ?? 2) + 3, 20));
      return;
    }
    const b = new maps.LatLngBounds();
    members.forEach(p => b.extend({ lat: p.lat, lng: p.lng }));
    map.fitBounds(b, 90);
  }
  // After every zoom (the map goes idle once it has settled) the groups are worked out again; panning alone does not change them.
  // (Each scroll step of a zoom can make the map idle for a moment, so the work waits until it has been quiet for 150 ms.)
  map.addListener('idle', () => {
    if (map.getZoom() === clusteredAtZoom) return;
    clearTimeout(clusterDebounce);
    clusterDebounce = setTimeout(() => { if (map.getZoom() !== clusteredAtZoom) applyClusters(); }, 150);
  });

  // Clicking a Google place (a POI icon) opens our own popup above it, in place of Google's info window.
  const popupCfg = placePopupSettings(config);
  let popup = null;
  let popupSeq = 0;

  function closePlacePopup() {
    popupSeq++;
    if (popup) { popup.map = null; popup = null; }
  }

  // Moves the map so the card (which hangs above the place) is centred in the view: the place ends up below the middle.
  function panToPlace(location, blockPx) {
    const projection = map.getProjection?.();
    const height = container.clientHeight || 700;
    if (!projection) { map.panTo(location); return; }
    const zoom = map.getZoom() ?? 12;
    const world = projection.fromLatLngToPoint(location);
    const shift = cardOffsetPx(blockPx, height) / 2 ** zoom;
    map.panTo(projection.fromPointToLatLng(new maps.Point(world.x, world.y - shift)));
  }

  async function openPlacePopup(placeId) {
    const seq = ++popupSeq;
    try {
      const { Place } = await maps.importLibrary('places');
      const place = await getPlace(placeId, async () => {
        const p = new Place({ id: placeId });
        await p.fetchFields({ fields: PLACE_FIELDS });
        return p;
      });
      if (seq !== popupSeq || !place.location) return;      // a newer click, or a close, came first
      if (popup) popup.map = null;
      onPlaceOpen?.();
      const wrap = el('div', 'pp-wrap');
      const scale = popupScale(container, lists?.isSaved?.(place.id) ? POPUP_SAVED_EXTRA_H : 0);
      wrap.style.setProperty('--pp-scale', String(scale));
      wrap.append(buildPlaceCard(place, { maxPhotos: popupCfg.maxPhotos, onClose: closePlacePopup, yelpUrl: popupCfg.yelpUrl, tripadvisorUrl: popupCfg.tripadvisorUrl, lists }));
      popup = new AdvancedMarkerElement({
        map, position: place.location, content: wrap, zIndex: 1000, title: place.displayName || ''
      });
      // Once the card is on the page and has stopped changing size (the Note box and fonts settle over a few frames), its real height is
      // measured for the centring; a saved place's card is taller, and is checked again after the pan in case it grew meanwhile.
      (async () => {
        const frame = () => new Promise(res => requestAnimationFrame(() => res()));
        let last = -1, same = 0;
        for (let i = 0; i < 30 && seq === popupSeq; i++) {
          await frame();
          const h = wrap.offsetHeight;
          if (h > 100 && Math.abs(h - last) < 1) { if (++same >= 3) break; } else same = 0;
          last = h;
        }
        if (seq !== popupSeq) return;
        panToPlace(place.location, cardBlockPx(wrap, scale));
        const panned = wrap.offsetHeight;
        setTimeout(() => { if (seq === popupSeq && Math.abs(wrap.offsetHeight - panned) > 6) panToPlace(place.location, cardBlockPx(wrap, scale)); }, 900);
      })();
    } catch (err) {
      console.warn('Could not load place details (is Places API (New) enabled?):', err);
    }
  }

  const onKeyDown = ev => { if (ev.key === 'Escape') closePlacePopup(); };
  document.addEventListener('keydown', onKeyDown);

  map.addListener('click', e => {
    if (e.placeId) {
      e.stop?.();                                          // no Google info window
      if (popupCfg.enabled && canInspectPlaces()) { openPlacePopup(e.placeId); return; }
    }
    closePlacePopup();
    if (e.latLng) onMapClick?.({ lat: e.latLng.lat(), lng: e.latLng.lng() });
  });

  return {
    /** Shows exactly these saved places: [{ id (Google Place ID), name, lat, lng, color }]. Unchanged pins are left alone. */
    setPins(pins) {
      currentPins = pins;
      const next = new Set(pins.map(p => p.id));
      for (const [id, e] of pinMarkers) if (!next.has(id)) { e.marker.map = null; pinMarkers.delete(id); }
      for (const p of pins) {
        const sig = `${p.color}|${p.lat}|${p.lng}|${p.name}|${p.favorite ? 1 : 0}`;
        const cur = pinMarkers.get(p.id);
        if (cur && cur.sig === sig) continue;
        if (cur) cur.marker.map = null;
        const marker = new AdvancedMarkerElement({
          map: null, position: { lat: p.lat, lng: p.lng }, title: p.name,       // put on the map by applyClusters below
          gmpClickable: true,          // without this the marker never sends gmp-click, so clicking a saved pin did nothing
          content: new PinElement(savedPinOptions(p))
        });
        marker.addEventListener('gmp-click', () => { if (canInspectPlaces() && popupCfg.enabled) openPlacePopup(p.id); });
        pinMarkers.set(p.id, { marker, sig });
      }
      applyClusters();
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
    flyTo(place) {
      closePlacePopup();
      clearSearchPin();
      const pin = new PinElement({ background: '#ffffff', borderColor: '#1a73e8', glyphColor: '#1a73e8' });
      searchPin = new AdvancedMarkerElement({
        map,
        position: { lat: place.lat, lng: place.lng },
        title: place.name || place.address,
        content: pin
      });
      if (place.viewport) map.fitBounds(tightenViewport(place.viewport), 0);
      else { map.panTo({ lat: place.lat, lng: place.lng }); map.setZoom(Math.max(map.getZoom() ?? 2, SEARCH_POINT_ZOOM)); }

      // Once the map has settled on the place: open its card (the card's tail then marks the place, so the pin goes),
      // or, without a card, hold the pin, fade it, remove it.
      let started = false;
      const arrived = () => {
        if (started) return;
        started = true;
        if (place.id && popupCfg.enabled && canInspectPlaces()) {
          clearSearchPin();
          openPlacePopup(place.id);       // pans so the card is centred, the same as clicking the place
          return;
        }
        pinTimers.push(setTimeout(() => {
          const el = pin.element ?? pin;
          el.style.transition = `opacity ${PIN_FADE_MS}ms ease`;
          el.style.opacity = '0';
        }, PIN_HOLD_MS));
        pinTimers.push(setTimeout(clearSearchPin, PIN_HOLD_MS + PIN_FADE_MS + 50));
      };
      maps.event.addListenerOnce(map, 'idle', arrived);
      pinTimers.push(setTimeout(arrived, 1500));     // in case the map was already there and never goes idle
    },
    closePlacePopup,
    destroy() {
      cleanupLines();
      clearSearchPin();
      closePlacePopup();
      document.removeEventListener('keydown', onKeyDown);
      for (const e of pinMarkers.values()) e.marker.map = null;
      clearTimeout(clusterDebounce);
      for (const m of clusterMarkers.values()) m.map = null;
      clusterMarkers.clear();
      maps.event.clearInstanceListeners(map);
    }
  };
}

/* ---------- 3D globe ---------- */
async function createGlobe(container, maps, { points = [], config, dark: systemDark, style: styleOpt, onSelect, onMapClick, canInspectPlaces = () => true, onPlaceOpen, lists = null }) {
  const style = resolveStyle(config, styleOpt, systemDark);
  const dark = style.dark;
  const { Map3DElement, Marker3DInteractiveElement, Polyline3DElement, Polygon3DElement, PopoverElement } = await maps.importLibrary('maps3d');
  const { PinElement } = await maps.importLibrary('marker');

  const start = centerOf(points);
  const globe = new Map3DElement({
    center: { lat: start.lat, lng: start.lng, altitude: 0 },
    range: 20000000,
    tilt: 0,
    heading: 0,
    // Google's own demo ID isn't needed on the globe; leaving it out gives the default look.
    ...(style.mapId && style.mapId !== 'DEMO_MAP_ID' ? { mapId: style.mapId } : {}),
    colorScheme: dark ? 'DARK' : 'LIGHT',
    mode: config.google.globeMode || 'ROADMAP',
    ...(style.globeOptions || {})
  });
  container.appendChild(globe);

  const cleanupLines = style.overlays ? addGlobeLineLayers(globe, Polyline3DElement, overlayConfig(config, style), dark, Polygon3DElement) : () => {};
  let searchPin = null;
  let pinTimers = [];
  const searchPinGraphic = alpha => new PinElement({
    background: `rgba(255, 255, 255, ${alpha})`,
    borderColor: `rgba(26, 115, 232, ${alpha})`,
    glyphColor: `rgba(26, 115, 232, ${alpha})`
  });
  function clearSearchPin() {
    pinTimers.forEach(clearTimeout);
    pinTimers = [];
    searchPin?.remove();
    searchPin = null;
  }

  // Saved places: one pin each (see setPins). A pin opens the same card as clicking that place on the globe.
  const pinMarkers = new globalThis.Map();     // placeId -> { marker, sig }
  const clusterCfg = clusterSettings(config);
  let currentPins = [];
  const clusterMarkers = new globalThis.Map();  // group key -> count pin currently on the globe
  let clusteredKey = null;                      // the camera (range|tilt) the groups were last worked out for

  // A single saved pin is put on the globe as a FRESH marker each time it is shown (and removed when it is grouped),
  // so a re-attached marker can never lose its custom glyph (the Favorites star).
  function makeSingle(p) {
    const marker = new Marker3DInteractiveElement({ position: { lat: p.lat, lng: p.lng }, title: p.name });
    marker.append(globeSvgPin({ color: p.color, star: p.favorite }) || globePin(PinElement, savedPinOptions(p, true)));
    marker.addEventListener('gmp-click', ev => {
      ev.stopPropagation?.();
      if (canInspectPlaces() && popupCfg.enabled && PopoverElement) openPlacePopup({ placeId: p.id });
    });
    return marker;
  }

  // The globe has no screen projection to ask, so "too close" is turned into metres on the ground from the camera range
  // (the same assumed field of view as the card centring), and the groups are worked out once the camera has stopped zooming.
  const clusterKey = () => `${Math.round(Number(globe.range) || 0)}|${Math.round(Number(globe.tilt) || 0)}`;
  function applyClusters(ov = null) {          // ov = { range, tilt }: group for where the camera is GOING (a flight that has just started)
    clusteredKey = ov ? `${Math.round(ov.range)}|${Math.round(ov.tilt)}` : clusterKey();
    const show = (p, on) => {
      const e = pinMarkers.get(p.id);
      if (!e) return;
      if (on && !e.marker) { e.marker = makeSingle(p); globe.append(e.marker); }
      else if (!on && e.marker) { e.marker.remove(); e.marker = null; }
    };
    const range = ov ? ov.range : Number(globe.range);
    let groups;
    if (clusterCfg.enabled && range > 0 && currentPins.length >= 2) {
      const h = container.clientHeight || 700;
      const cosTilt = Math.max(0.5, Math.cos(((ov ? ov.tilt : Number(globe.tilt)) || 0) * Math.PI / 180));
      const limitM = clusterCfg.distancePx * (2 * range * Math.tan(GLOBE_FOV_DEG * Math.PI / 360) / h * globeFovFactor / cosTilt);
      const near = (i, j) => haversineKm(currentPins[i].lat, currentPins[i].lng, currentPins[j].lat, currentPins[j].lng) * 1000 < limitM;
      groups = groupByDistance(currentPins.length, near);
    } else groups = currentPins.map((_, i) => [i]);
    const wanted = new globalThis.Map();
    for (const g of groups) {
      const members = g.map(i => currentPins[i]);
      if (members.length === 1) { show(members[0], true); continue; }
      members.forEach(p => show(p, false));
      wanted.set(members.map(p => p.id).sort().join('|') + '|' + clusterColor(members), { members, centre: meanLatLng(members) });
    }
    for (const [key, m] of clusterMarkers) if (!wanted.has(key)) { m.remove(); clusterMarkers.delete(key); }
    for (const [key, w] of wanted) {
      if (clusterMarkers.has(key)) continue;
      const marker = new Marker3DInteractiveElement({ position: { lat: w.centre.lat, lng: w.centre.lng }, title: `${w.members.length} saved places` });
      marker.append(globeSvgPin({ color: clusterColor(w.members), count: w.members.length, scale: CLUSTER_PIN_SCALE }) || globePin(PinElement, clusterPinOptions(w.members.length, clusterColor(w.members), true)));
      marker.addEventListener('gmp-click', ev => { ev.stopPropagation?.(); zoomToCluster(w.members, w.centre); });
      globe.append(marker);
      clusterMarkers.set(key, marker);
    }
  }

  // Clicking a count pin flies in until its places spread out (range about 6x their spread, never more than 85% of the current range).
  function zoomToCluster(members, c) {
    let spreadM = 0;
    for (const p of members) spreadM = Math.max(spreadM, haversineKm(c.lat, c.lng, p.lat, p.lng) * 1000);
    const range = Math.min(Number(globe.range) * 0.85 || 20000000, Math.max(1500, spreadM * 6));
    applyClusters({ range, tilt: 0 });       // separate the pins for the DESTINATION now, so they are there as the camera arrives (not after it lands)
    globe.flyCameraTo({ endCamera: { center: { lat: c.lat, lng: c.lng, altitude: 0 }, range, tilt: 0, heading: 0 }, durationMillis: 900 });
  }

  // A scroll (mouse wheel, or a two-finger pinch) counts as a zoom: for the next 2 seconds the camera distance is checked 10 times
  // a second, and the pins are regrouped as soon as it has held still for 2 checks (0.2 s). When the 2 s are up there is one last check.
  // Nothing runs while the person is not zooming. A flight that ends (search, clicking a count pin) starts the same window.
  const CLUSTER_POLL_MS = 60, CLUSTER_WINDOW_MS = 2000;
  let pollTimer = null, pollUntil = 0, lastSeenKey = null, calmChecks = 0;
  function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
  function clusterTick() {
    const k = clusterKey();
    if (k === lastSeenKey) calmChecks++; else { lastSeenKey = k; calmChecks = 0; }
    // regroup once the camera has held still for one check (~0.06 s), or already during the zoom once the distance has changed by a quarter
    const r0 = parseFloat(clusteredKey) || 0, r1 = parseFloat(k) || 0;
    if ((calmChecks >= 1 && k !== clusteredKey) || (r0 > 0 && Math.abs(r1 - r0) / r0 > 0.25)) applyClusters();
    if (Date.now() >= pollUntil) { if (k !== clusteredKey) applyClusters(); stopPolling(); }
  }
  function zoomInput() {
    pollUntil = Date.now() + CLUSTER_WINDOW_MS;
    if (pollTimer) return;
    lastSeenKey = clusterKey(); calmChecks = 0;
    pollTimer = setInterval(clusterTick, CLUSTER_POLL_MS);
  }
  const onTouch = e => { if ((e.touches?.length || 0) > 1) zoomInput(); };
  container.addEventListener('wheel', zoomInput, { passive: true, capture: true });
  container.addEventListener('touchmove', onTouch, { passive: true, capture: true });
  globe.addEventListener('gmp-animationend', zoomInput);

  // Clicking a Google place opens a popover over it with our card, in place of Google's default one.
  const popupCfg = placePopupSettings(config);
  let popover = null;
  let popupSeq = 0;

  let wantOpen = false;      // true while a card is meant to be showing (set false by OUR closing, so Google's own can be told apart)
  function closePlacePopup() {
    popupSeq++;
    wantOpen = false;
    if (popover) popover.open = false;
  }

  // Scrolling over the card zooms the globe. The card sits inside Google's popover, and its wheel events never reached the globe's own
  // zoom handling (zooming out with the mouse over or near the card did nothing), so the wheel is handled here: it changes the camera
  // range, eased over a few frames, TOWARDS THE CURSOR: when the wheel starts, the ground point under the cursor is worked out from the
  // camera (centre, heading, tilt, assumed field of view x the learned `globeFovFactor`), and every frame the camera centre is moved so that
  // the same point stays under the cursor as the range changes. A part of the card that can scroll by itself keeps its own scrolling.
  let zoomTarget = null, zoomRaf = 0, zoomAnchor = null;
  function stopCardZoom() { zoomTarget = null; zoomAnchor = null; if (zoomRaf) cancelAnimationFrame(zoomRaf); zoomRaf = 0; }
  const metresPerPx = (range, h) => 2 * range * Math.tan(GLOBE_FOV_DEG * Math.PI / 360) / h * globeFovFactor;
  // Remembers which ground point is under the cursor (null when that cannot be worked out: then the zoom is about the view centre).
  function setZoomAnchor(ev, range) {
    zoomAnchor = null;
    if (!(range <= CARD_ZOOM_CURSOR_MAX_RANGE) || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const rect = globe.getBoundingClientRect();
    const c = globe.center;
    if (!(rect.height > 50) || !c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return;
    const heading = globe.heading || 0, tilt = globe.tilt || 0;
    const cosTilt = Math.max(0.5, Math.cos(tilt * Math.PI / 180));
    const dx = ev.clientX - (rect.left + rect.width / 2), dy = rect.top + rect.height / 2 - ev.clientY;   // pixels right of / above the centre
    const m = metresPerPx(range, rect.height);
    const forward = dy * m / cosTilt, right = dx * m;                                                       // metres on the ground
    const bearing = heading + Math.atan2(right, forward) * 180 / Math.PI;                                  // screen-up = the camera's heading
    zoomAnchor = { x: ev.clientX, y: ev.clientY, dx, dy, h: rect.height, cosTilt, bearing, altitude: c.altitude || 0,
      point: destinationPoint(c.lat, c.lng, bearing, Math.hypot(forward, right)) };
  }
  // Camera centre that keeps the anchored point under the cursor at this range (about the view centre beyond the cursor limit).
  function anchoredCenter(range) {
    const a = zoomAnchor, m = metresPerPx(Math.min(range, CARD_ZOOM_CURSOR_MAX_RANGE), a.h);
    const wantForward = a.dy * m / a.cosTilt, wantRight = a.dx * m;      // where the point must be, in metres from the centre (screen frame)
    const heading = globe.heading || 0;
    let c = destinationPoint(a.point.lat, a.point.lng, a.bearing + 180, Math.hypot(wantForward, wantRight));
    // Reversing a bearing is only exact on a flat map (meridians converge), so measure where the point really lands from this
    // centre and nudge the centre by what is missing; two passes bring it well inside a pixel.
    for (let i = 0; i < 2; i++) {
      const bd = bearingDistance(c.lat, c.lng, a.point.lat, a.point.lng), rel = (bd.bearing - heading) * Math.PI / 180;
      const missForward = bd.meters * Math.cos(rel) - wantForward, missRight = bd.meters * Math.sin(rel) - wantRight;
      c = destinationPoint(c.lat, c.lng, heading + Math.atan2(missRight, missForward) * 180 / Math.PI, Math.hypot(missForward, missRight));
    }
    return { lat: c.lat, lng: c.lng, altitude: a.altitude };
  }
  function cardZoomFrame() {
    zoomRaf = 0;
    const cur = globe.range;
    if (zoomTarget === null || !Number.isFinite(cur) || cur <= 0) { zoomTarget = null; zoomAnchor = null; return; }
    const ratio = zoomTarget / cur;
    if (Math.abs(Math.log(ratio)) < 0.003) { globe.range = zoomTarget; if (zoomAnchor) globe.center = anchoredCenter(zoomTarget); zoomTarget = null; zoomAnchor = null; return; }
    globe.range = cur * Math.pow(ratio, CARD_ZOOM_EASE);
    if (zoomAnchor) globe.center = anchoredCenter(globe.range);
    // Google may hold the range at a limit of its own: stop once a step no longer moves it.
    if (!(Math.abs(Math.log(globe.range / cur)) > 1e-4)) { zoomTarget = null; zoomAnchor = null; return; }
    zoomRaf = requestAnimationFrame(cardZoomFrame);
  }
  function onCardWheel(ev) {
    for (const n of ev.composedPath()) {                       // only our own card is checked, up to its outer box
      if (n.classList?.contains('pp-wrap')) break;
      if (typeof Element === 'undefined' || !(n instanceof Element)) continue;
      if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) {
        const canScroll = ev.deltaY < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1;
        if (canScroll) return;                                 // let it scroll; zoom only when it cannot scroll any further
      }
    }
    ev.preventDefault();
    ev.stopPropagation();                                      // Google's own handler must not also react (double zoom)
    const px = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
    const cur = zoomTarget ?? globe.range;
    if (!px || !Number.isFinite(cur) || cur <= 0) return;
    // The anchor is kept while the cursor stays put (no drift while notches pile up) and taken anew from the CURRENT camera when it moved.
    if (!zoomAnchor || Math.hypot(ev.clientX - zoomAnchor.x, ev.clientY - zoomAnchor.y) > 3) setZoomAnchor(ev, globe.range);
    zoomTarget = Math.min(CARD_ZOOM_MAX_RANGE, Math.max(CARD_ZOOM_MIN_RANGE, cur * Math.exp(px * (ev.ctrlKey ? 0.01 : 0.0015))));
    if (!zoomRaf) zoomRaf = requestAnimationFrame(cardZoomFrame);
  }
  globe.addEventListener('pointerdown', stopCardZoom);        // a drag on the globe itself takes over from our zoom

  // Slides the camera so the CARD (card + tail) is centred in the view: the place ends up half a card height below the middle.
  // The card's real size and the place's real screen position are measured from the page (our card is plain DOM), so only the
  // camera's pixels-per-metre is assumed (GLOBE_FOV_DEG). That assumption is checked after the move, and if the place did not land
  // where intended the camera makes one short corrective move and `globeFovFactor` is adjusted for the next card.
  // Google lays the popover out and positions it a little AFTER we ask, and again after every camera move, so every measurement
  // waits until the card has a size / has stopped moving. Progress is logged ("[atlas] globe card pan ...", console Info level).
  async function panGlobeToCard(lat, lng, wrap, scale, seq) {
    const log = () => {};
    const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
    const stale = () => seq !== popupSeq;
    const range = globe.range, tilt = globe.tilt || 0, heading = globe.heading || 0;
    if (!Number.isFinite(range)) { log('skipped, globe.range is not a number', range); return; }
    const h = container.clientHeight || 700;
    const cosTilt = Math.max(0.5, Math.cos(tilt * Math.PI / 180));
    const metersPerPx = () => 2 * range * Math.tan(GLOBE_FOV_DEG * Math.PI / 360) / h * globeFovFactor / cosTilt;
    // Screen position of the place (the card's tail tip) and the card's top edge, in page pixels; null while the card has no size.
    const measure = () => {
      const r = wrap.getBoundingClientRect();
      return r.height > 50 ? { tipY: r.bottom + CARD_TAIL_H * scale, topY: r.top } : null;
    };
    // The card as it stands once it is displayed and has stopped moving (3 frames in a row within 1 px), or null after maxMs.
    const settledMeasure = async (maxMs) => {
      const t0 = performance.now();
      let last = null, same = 0;
      while (performance.now() - t0 < maxMs) {
        await nextFrame();
        if (stale()) return null;
        const m = measure();
        if (m && last && Math.abs(m.tipY - last.tipY) < 1 && Math.abs(m.topY - last.topY) < 1) same++; else same = 0;
        last = m;
        if (m && same >= 2) return m;
      }
      return last;
    };

    // Opening a popover makes Google glide the camera onto the place (about half a second, seen in the trace). A flight started
    // meanwhile is cancelled by it, so wait until the camera centre has stopped moving.
    const centreKey = () => { const ce = globe.center; return ce ? `${Number(ce.lat).toFixed(6)},${Number(ce.lng).toFixed(6)}` : ''; };
    {
      const tw = performance.now();
      let prev = centreKey(), since = performance.now();
      const onPlace = () => {      // Google's recentre ends exactly on the place (about 1 m = 0.00001 degrees)
        const ce = globe.center;
        return ce && Math.abs(ce.lat - lat) < 0.00001 && Math.abs(ce.lng - lng) < 0.00001;
      };
      while (performance.now() - tw < 2000 && performance.now() - since < 350) {
        await nextFrame();
        if (stale()) return;
        if (onPlace() && performance.now() - tw > 500) break;   // arrived (Google's recentre can start up to ~0.5 s after the card opens, even when the camera is already there)
        const k = centreKey();
        if (k !== prev) { prev = k; since = performance.now(); }
        else if (performance.now() - since > 100 && performance.now() - tw > 250) break;   // nothing is moving it
      }
    }
    const m0 = await settledMeasure(1500);
    if (stale()) return;
    const blockPx = m0 ? m0.tipY - m0.topY : (POPUP_H + CARD_TAIL_H) * scale;        // visible height of card + tail
    if (m0) lastBlockPx = blockPx;
    const px = cardOffsetPx(blockPx, h);                                            // the place sits this far below the middle
    const c = destinationPoint(lat, lng, heading, px * metersPerPx());
    log('flying', { measured: Boolean(m0), blockPx: Math.round(blockPx), wantedPx: Math.round(px), range: Math.round(range), tilt, heading, fovFactor: +globeFovFactor.toFixed(3), to: c });
    // Diagnostic: where the camera centre and the place are on screen every 150 ms around the move (printed once, as a table).
    const trace = [], t00 = performance.now();
    const midNow = () => container.getBoundingClientRect().top + h / 2;
    const sample = tag => {
      const m = measure(), ce = globe.center;
      trace.push({ ms: Math.round(performance.now() - t00), tag, centerLat: ce && +Number(ce.lat).toFixed(5), centerLng: ce && +Number(ce.lng).toFixed(5), range: Math.round(globe.range), pinBelowMiddlePx: m ? Math.round(m.tipY - midNow()) : null });
    };
    sample('before');
    const sampler = setInterval(() => sample(''), 150);
    // Already within a few pixels of the wanted centre (the early flight got there): do not start a second flight, it only jerks.
    const ceNow = globe.center;
    const offM = ceNow ? Math.hypot((ceNow.lat - c.lat) * 111320, (ceNow.lng - c.lng) * 111320 * Math.cos(lat * Math.PI / 180)) : Infinity;
    const skipFly = offM < 24 * metersPerPx();
    const arrived = skipFly ? Promise.resolve() : new Promise(res => {
      const done = () => { sample('animationend'); clearTimeout(t); globe.removeEventListener?.('gmp-animationend', done); res(); };
      const t = setTimeout(done, 1500);
      globe.addEventListener('gmp-animationend', done);
    });
    if (!skipFly) globe.flyCameraTo({ endCamera: { center: { lat: c.lat, lng: c.lng, altitude: 0 }, range, tilt, heading }, durationMillis: 450 });
    if (skipFly) log('already in place, no second flight', { offM: Math.round(offM * 10) / 10 });
    await arrived;
    await new Promise(res => setTimeout(res, 300));
    clearInterval(sampler);    // the popover is moved a moment AFTER the camera stops: do not trust a card that is still where it was
    if (stale()) return;
    const m1 = await settledMeasure(1500);
    if (stale()) return;
    if (!m1) { log('could not measure the card after the move'); return; }
    // The camera centre was put `px * assumed metres-per-pixel` metres from the place, so the place should now sit `px` below the
    // middle. How far below it really sits tells the true metres-per-pixel.
    const midY = container.getBoundingClientRect().top + h / 2;
    const offset = m1.tipY - midY;
    const err = midY + cardOffsetPx(m1.tipY - m1.topY, h) - m1.tipY;       // aimed with the card's size NOW (a saved card can still have grown since it was first measured)
    clearInterval(sampler); sample('landed');
    log('landed', { wantedPx: Math.round(px), gotPx: Math.round(offset), leftPx: Math.round(err), placeLat: +lat.toFixed(5), placeLng: +lng.toFixed(5), flewToLat: +c.lat.toFixed(5), flewToLng: +c.lng.toFixed(5) });
    
    if (Math.abs(offset) > 3 * h) { log('the card is far outside the view, so it was not measured correctly; leaving the camera'); return; }
    if (Math.abs(err) <= 12) return;
    if (offset > 20 && px > 20) {
            // Only believe a plausible measurement (a flight cut short by Google's recentre, or a card caught mid-move, gives a wild ratio
      // that would otherwise stick for the whole session and send every later pan far off), and keep the factor near 1.
      const ratio = px / offset;
      if (ratio > 0.5 && ratio < 2) globeFovFactor = Math.max(0.6, Math.min(1.6, globeFovFactor * ratio));
    } else if (Math.abs(offset) <= 20 && px > 20) {
      // Google's recentre can land AFTER our flight and undo it: fly once more, now that it has had its say.
      log('the place did not move off the middle: Google probably recentred after our flight; flying once more');
      globe.flyCameraTo({ endCamera: { center: { lat: c.lat, lng: c.lng, altitude: 0 }, range, tilt, heading }, durationMillis: 600 });
      return;
    }
    const now = globe.center;
    if (!now || !Number.isFinite(now.lat)) { log('globe.center is not readable', now); return; }
    const d = destinationPoint(now.lat, now.lng, err > 0 ? heading : heading + 180, Math.abs(err) * metersPerPx());
    log('correcting', { movePx: Math.round(err), fovFactor: +globeFovFactor.toFixed(3) });
    globe.flyCameraTo({ endCamera: { center: { lat: d.lat, lng: d.lng, altitude: 0 }, range, tilt, heading }, durationMillis: 500 });
  }

  // `e` is a click event from Google, or { placeId } for a search result (its details are already cached then).
  async function openPlacePopup(e, { pan = true } = {}) {
    const seq = ++popupSeq;
    const id = e.placeId;
    try {
      const place = await getPlace(id, async () => {
        let p;
        if (e.fetchPlace) p = await e.fetchPlace();
        else { const { Place } = await maps.importLibrary('places'); p = new Place({ id }); }
        await p.fetchFields({ fields: PLACE_FIELDS });
        return p;
      });
      if (seq !== popupSeq || !place.location) return;
      if (!popover) {
        // lightDismissDisabled: Google must NOT close the card on its own (outside click, focus change, Esc). The Save-to picker opens over the
        // page and takes focus, which Google counted as "outside" and closed the card; the guard below then reopened it, and every reopen makes
        // Google glide the camera back onto the pin. We close it ourselves instead (x button, Esc, a click on empty globe, another place).
        popover = new PopoverElement({ open: false, altitudeMode: 'CLAMP_TO_GROUND', lightDismissDisabled: true });
        try { popover.lightDismissDisabled = true; } catch { /* older Maps version: the guard below still covers it */ }
        // Google draws its bubble (white box, shadow, tail) from the element's own background / radius / shadow / padding, and its
        // tail copies the background colour. Clearing those leaves only our card, which brings its own rounded shape, tail and shadow.
        Object.assign(popover.style, { background: 'transparent', boxShadow: 'none', borderRadius: '0', padding: '0' });
        // Google lifts its box 12 px above the anchor to make room for its own tail; our card places its own tail tip instead.
        popover.style.setProperty('--gmp-popover-pixel-offset-y', '12px');
        popover.addEventListener('wheel', onCardWheel, { capture: true, passive: false });   // scrolling over the card zooms the globe
        // Google closes its popover when it thinks the click was "outside". A click or focus on OUR card (the text boxes) counts as outside
        // for it, so a close that arrives right after the card was touched is undone.
        let guardTimer = 0;
        const guard = () => {
          clearInterval(guardTimer);
          const until = performance.now() + CARD_TOUCH_GRACE_MS + 400;
          guardTimer = setInterval(() => {
            if (performance.now() > until || !wantOpen) { clearInterval(guardTimer); return; }
            if (!popover.open) { console.info('[atlas] card: Google closed it right after the card was used; reopening'); popover.open = true; }
          }, 40);
        };
        for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'touchstart', 'touchend', 'focusin']) popover.addEventListener(t, guard, true);
        globe.append(popover);
      }
      onPlaceOpen?.();
      // The SAME card as on the flat map (rounded card + tail + shadow, scaled about the tail tip). It is taken out of the flow
      // (absolute), so Google's box around it is zero-sized: its max-width / max-height limits and the overflow clipping of its
      // inner box no longer apply to the card, and the box's top-left corner is exactly the anchor point. The transform then moves
      // the card up and left so that the tail TIP (28 px below the card's bottom edge) sits on that point.
      const scale = popupScale(container, lists?.isSaved?.(place.id) ? POPUP_SAVED_EXTRA_H : 0);
      const wrap = el('div', 'pp-wrap');
      Object.assign(wrap.style, { position: 'absolute', left: '0', top: '0', marginBottom: '0',
        transform: `translate(-50%, calc(-100% - ${CARD_TAIL_H}px)) scale(${scale})` });
      wrap.append(buildPlaceCard(place, { maxPhotos: popupCfg.maxPhotos, onClose: closePlacePopup, yelpUrl: popupCfg.yelpUrl, tripadvisorUrl: popupCfg.tripadvisorUrl, lists }));
      popover.replaceChildren(wrap);
      popover.positionAnchor = { lat: place.location.lat(), lng: place.location.lng(), altitude: 0 };
      wantOpen = true;
      popover.open = true;
      stopCardZoom();                                       // a wheel zoom in progress must not fight the camera flight below
      if (pan) panGlobeToCard(place.location.lat(), place.location.lng(), wrap, scale, seq);
    } catch (err) {
      console.warn('Could not load place details (is Places API (New) enabled?):', err);
    }
  }

  // Esc closes the card (Google no longer does; see lightDismissDisabled). The Save-to picker stops its own Esc before it gets here.
  const onGlobeKey = ev => { if (ev.key === 'Escape' && wantOpen) closePlacePopup(); };
  document.addEventListener('keydown', onGlobeKey);

  globe.addEventListener('gmp-click', e => {
    if (!e.placeId && wantOpen) closePlacePopup();         // a click on empty globe closes the card (pins and places handle their own clicks)
    if (e.placeId) {
      e.preventDefault?.();                                // no Google default popover
      if (popupCfg.enabled && PopoverElement && canInspectPlaces()) { openPlacePopup(e); return; }
    }
    if (e.position) onMapClick?.({ lat: e.position.lat, lng: e.position.lng });
  });

  return {
    /** Shows exactly these saved places: [{ id (Google Place ID), name, lat, lng, color }]. Unchanged pins are left alone. */
    setPins(pins) {
      currentPins = pins;
      const next = new Set(pins.map(p => p.id));
      for (const [id, e] of pinMarkers) if (!next.has(id)) { e.marker?.remove(); pinMarkers.delete(id); }
      for (const p of pins) {
        const sig = `${p.color}|${p.lat}|${p.lng}|${p.name}|${p.favorite ? 1 : 0}`;
        const cur = pinMarkers.get(p.id);
        if (cur && cur.sig === sig) continue;
        cur?.marker?.remove();
        pinMarkers.set(p.id, { marker: null, sig });       // created and put on the globe by applyClusters below
      }
      applyClusters();
    },
    /** Frames the given places ({lat, lng}); with none, the whole globe. `animate` flies there instead of jumping. */
    fitAll(pts, { animate = false } = {}) {
      const c = centerOf(pts);
      const range = pts.length ? Math.min(20000000, Math.max(150000, rangeForViewport(boundsOf(pts)) * 1.3)) : 20000000;
      globe.flyCameraTo({
        endCamera: { center: { lat: c.lat, lng: c.lng, altitude: 0 }, range, tilt: 0, heading: 0 },
        durationMillis: animate ? 1800 : 1
      });
    },
    flyTo(place) {
      closePlacePopup();
      clearSearchPin();
      searchPin = new Marker3DInteractiveElement({ position: { lat: place.lat, lng: place.lng }, title: place.name || place.address });
      searchPin.append(searchPinGraphic(1));
      globe.append(searchPin);
      const range = rangeForViewport(place.viewport);
      const showCard = Boolean(place.id) && popupCfg.enabled && Boolean(PopoverElement) && canInspectPlaces();
      const look = place;     // fly onto the place itself; with a card, the camera then moves once more to centre the card (panGlobeToCard)
      globe.flyCameraTo({
        // Always ends looking straight down (tilt 0) and north-up.
        endCamera: { center: { lat: look.lat, lng: look.lng, altitude: 0 }, range, tilt: 0, heading: 0 },
        durationMillis: 2500
      });

      // Once the camera has arrived: open the place's card (its tail then marks the place, so the pin goes), or, without a card,
      // hold the pin, fade it in a few steps, remove it.
      // (A 3D marker can't be faded with CSS, so the pin is redrawn a little more transparent each step.)
      const pin = searchPin;
      let started = false;
      const arrived = () => {
        globe.removeEventListener('gmp-animationend', arrived);
        if (started || pin !== searchPin) return;
        started = true;
        if (showCard) {
          clearSearchPin();
          openPlacePopup({ placeId: place.id });     // pans to the card once Google has finished centring on the place
          return;
        }
        const steps = PIN_FADE_STEPS;
        for (let i = 1; i <= steps; i++) {
          pinTimers.push(setTimeout(() => {
            if (i === steps) clearSearchPin();
            else pin.replaceChildren(searchPinGraphic(1 - i / steps));
          }, PIN_HOLD_MS + (PIN_FADE_MS * i) / steps));
        }
      };
      globe.addEventListener('gmp-animationend', arrived);
      pinTimers.push(setTimeout(arrived, 3500));     // in case the end-of-flight event doesn't arrive
    },
    closePlacePopup,
    destroy() {
      stopPolling();
      container.removeEventListener('wheel', zoomInput, { capture: true });
      container.removeEventListener('touchmove', onTouch, { capture: true });
      for (const m of clusterMarkers.values()) m.remove();
      clusterMarkers.clear();
      cleanupLines();
      clearSearchPin();
      stopCardZoom();
      popupSeq++;
      document.removeEventListener('keydown', onGlobeKey);
      popover?.remove();
      globe.remove();
    }
  };
}
