/*
 * World Atlas configuration — edit this file, then commit it.
 *
 * Keys placed here are visible to anyone who views your site. That is normal
 * for browser map APIs: protect the key by restricting it to your GitHub Pages
 * domain (see README.md), not by hiding it.
 */
window.ATLAS_CONFIG = {
  title: 'World Atlas',

  // Which map data to show first: 'google' | 'osm'
  // If Google has no API key yet, the site uses OpenStreetMap automatically.
  defaultProvider: 'google',

  // Which view to open in: 'globe' (3D sphere) | 'map' (flat)
  defaultView: 'map',

  // Google Maps (Maps JavaScript API). Flat map and 3D globe.
  google: {
    apiKey: 'AIzaSyCv6Q_IqkANMP76jkok0JhNqsoVrikz70A',          // API key, restricted to your domain
    mapId: '4bb5782c897c37ecf8af0b19',   // custom map style, used by both the flat map and the globe
    globeMode: 'ROADMAP', // globe look: 'ROADMAP' | 'HYBRID' | 'SATELLITE'

    // Line settings below are shared by coastlines, borders and subdivisions.
    // Borders and subdivisions can override any of them in their own block,
    // e.g.  subdivisions: { strokeScale: 0.75 }  (see README / chat notes).
    coastlines: {
      enabled: true,
      fadeStartZoom: 7.8,
      fadeEndZoom: 10.8,
      fadeStartRange: 600000,
      fadeEndRange: 140000,
      opacitySteps: 8,
      globeMinPieceSize: 3   // globe: skip pieces smaller than this many screen pixels (was 2; higher = lighter)
    },

    // Filled city areas (js/providers/data/ne_50m_urban_areas.json): yellow "city lights".
    // The glow is a soft halo of enlarged, fainter copies of each area (no outline strokes).
    // Fades out sooner than the lines.
    urbanAreas: {
      enabled: true,
      fillOpacity: 0.6,    // baseline fill strength (0-1)
      glowOpacity: 0.3,    // halo strength right at the city's edge (0 = no glow)
      glowSpread: 1,       // halo width as a share of each city's own size (1 = up to twice as wide)
      glowRings: 3,        // halo steps; more = smoother but heavier
      // fillColor: '#ffcc33',   // default: warm yellow on dark maps, amber on light ones
      // To change when they fade, override any of these (defaults shown):
      // fadeStartZoom: 6.3, fadeEndZoom: 8.8, fadeStartRange: 1000000, fadeEndRange: 300000
    }
  }
};
