// OpenStreetMap raster tiles rendered by MapLibre GL JS — flat map and 3D globe.
import { loadScript, loadCss, centerOf, boundsOf } from '../util.js';

const MAPLIBRE = 'https://unpkg.com/maplibre-gl@5.23.0/dist/maplibre-gl';

export async function create(container, { view, points, onSelect, onMapClick }) {
  await Promise.all([loadCss(MAPLIBRE + '.css'), loadScript(MAPLIBRE + '.js')]);
  const ml = window.maplibregl;
  const globe = view === 'globe';
  const start = centerOf(points);

  const map = new ml.Map({
    container,
    center: [start.lng, start.lat],
    zoom: globe ? 1.4 : 1.5,
    attributionControl: { compact: true },
    style: {
      version: 8,
      sources: {
        osm: {
          type: 'raster',
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }
      },
      layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
      // Soft atmosphere glow around the globe that fades as you zoom in.
      sky: { 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] }
    }
  });

  map.addControl(new ml.NavigationControl({ visualizePitch: true }), 'top-right');
  map.on('style.load', () => map.setProjection({ type: globe ? 'globe' : 'mercator' }));

  await new Promise((resolve, reject) => {
    map.once('load', resolve);
    map.once('error', e => reject(e.error || new Error('map failed to load')));
  });

  const byId = new Map();
  for (const p of points) {
    const marker = new ml.Marker({ color: p.color }).setLngLat([p.lng, p.lat]);
    const el = marker.getElement();
    el.title = p.name;
    el.style.cursor = 'pointer';
    el.addEventListener('click', ev => { ev.stopPropagation(); onSelect(p.id); });
    byId.set(p.id, { marker, p, shown: false });
  }

  map.on('click', e => onMapClick({ lat: e.lngLat.lat, lng: e.lngLat.lng }));

  return {
    setVisible(ids) {
      for (const [id, entry] of byId) {
        const want = ids.has(id);
        if (want && !entry.shown) entry.marker.addTo(map);
        if (!want && entry.shown) entry.marker.remove();
        entry.shown = want;
      }
    },
    focus(id) {
      const entry = byId.get(id);
      if (!entry) return;
      map.flyTo({ center: [entry.p.lng, entry.p.lat], zoom: Math.max(map.getZoom(), 5), essential: true });
    },
    fitAll(pts) {
      if (globe || pts.length < 2) {
        const c = centerOf(pts);
        map.jumpTo({ center: [c.lng, c.lat], zoom: globe ? 1.4 : (pts.length ? 6 : 1.5) });
        return;
      }
      const b = boundsOf(pts);
      map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: 60, maxZoom: 5, duration: 0 });
    },
    destroy() { map.remove(); }
  };
}
