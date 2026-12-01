/*
 * Registry of map data sources.
 *
 * Every provider module exports `create(container, options)` which resolves to
 * an adapter with the same small interface, so the rest of the app never needs
 * to know which map library is on screen:
 *
 *   adapter.setVisible(idSet)     show only these place ids
 *   adapter.focus(id)             move the camera to a place
 *   adapter.fitAll(points)        frame the given places
 *   adapter.destroy()             tear the map down
 *
 * options: { view, points, config, dark, onSelect(id), onMapClick({lat,lng}), onError(msg) }
 *
 * To add another source later, write a module with the same interface and
 * register it here (and add a button in index.html).
 */
export const PROVIDERS = {
  google: {
    label: 'Google Maps',
    views: ['map', 'globe'],
    missing: c => c.google?.apiKey ? null : 'No Google Maps API key in config.js yet',
    load: () => import('./google.js')
  },
  osm: {
    label: 'OpenStreetMap',
    views: ['map', 'globe'],
    missing: () => null,
    load: () => import('./osm.js')
  }
};

// Tried in this order when the chosen source can't be used.
export const FALLBACK_ORDER = ['google', 'osm'];
