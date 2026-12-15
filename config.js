/*
 * World Atlas configuration — edit this file, then commit it.
 *
 * Keys placed here are visible to anyone who views your site. That is normal
 * for browser map APIs: protect the key by restricting it to your GitHub Pages
 * domain (see README.md), not by hiding it.
 */
window.ATLAS_CONFIG = {
  title: 'World Atlas',

  // Which view to open in: 'globe' (3D sphere) | 'map' (flat)
  defaultView: 'map',

  // Saved places and lists (the + and star buttons on a place card). They are always kept in this browser.
  // With a Worker URL they are ALSO backed up online (see worker/lists-worker.js and worker/lists-schema.sql), under a random
  // code that stays on the device; no account needed. Leave workerUrl '' to keep lists on the device only.
  lists: {
    workerUrl: 'https://gatlas-lists.gabeaf.workers.dev',        // e.g. 'https://gatlas-lists.gabeaf.workers.dev'
    maxLists: 100,         // most lists one person can have (Favorites included)
    maxPlaces: 5000       // most saved places one person can have
  },

  // Google Maps (Maps JavaScript API). Flat map and 3D globe.
  google: {
    apiKey: 'AIzaSyCv6Q_IqkANMP76jkok0JhNqsoVrikz70A',          // API key, restricted to your domain

    // Map styles, switchable from the buttons on the map. Each has its own Map ID.
    //   id        short name used in the address bar (?style=defcon) and saved preference
    //   name      label on the button
    //   mapId     Map ID from Google Cloud Console ('DEMO_MAP_ID' = Google's default look)
    //   scheme    'dark' or 'light' locks the style (and hides Google's own mode/type controls),
    //             'auto' follows the visitor's system and keeps Google's dark/light control
    //   grid      true = show the faint HUD grid over the map (DEFCON only)
    //   paper     true = wrinkled-paper texture over the map; or 'images/paper.jpg' to use your own image
    //   overlays  true = coastlines, borders, state lines and city lights; false = plain Google map;
    //             or an object to adjust them for this style: { lineColor: '#5a4636', glow: false, urbanAreas: false }
    //   mapOptions    (optional) extra settings for this style's flat map, e.g. { mapTypeControl: true }
    //   globeOptions  (optional) extra settings for its globe, e.g. { defaultUIHidden: false } to bring back Google's buttons
    styles: [
      { id: 'light',  name: 'Light',  mapId: 'DEMO_MAP_ID',              scheme: 'light', overlays: false },
      { id: 'dark',   name: 'Dark',   mapId: 'DEMO_MAP_ID',              scheme: 'dark',  overlays: false },
      { id: 'paper',  name: 'Paper',  mapId: '4bb5782c897c37ecf8af0b19', scheme: 'light', paper: true,
        overlays: { lineColor: '#5a4636', glow: false, urbanAreas: false } },   // antique-map brown lines, no glow, no city lights
      { id: 'defcon', name: 'DEFCON', mapId: '4bb5782c897c37ecf8af0b19', scheme: 'dark',  overlays: true, grid: true }
    ],
    defaultStyle: 'defcon',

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
      // flatSimplify: true   // flat map: lighter copies of the lines while zoomed out (off by default; it did not help)
    },

    // State lines: no glow (fewer layers to draw), still half the stroke of the borders.
    subdivisions: {
      glowOpacity: 0
    },

    // Filled city areas (js/providers/data/ne_50m_urban_areas.json): yellow "city lights",
    // fill only, no glow. Fades out sooner than the lines.
    urbanAreas: {
      enabled: true,
      fillOpacity: 0.6,    // baseline fill strength (0-1)
      fillColor: '#fff471',   // default: warm yellow on dark maps, amber on light ones
      // To change when they fade, override any of these (defaults shown):
      // fadeStartZoom: 6.3, fadeEndZoom: 8.8, fadeStartRange: 1000000, fadeEndRange: 300000
    },

    // Popup shown when a Google place (restaurant, museum...) is clicked on the map or globe.
    // Uses Places API (New); each opened place is billed by the fields it fetches (cached per session).
    placePopup: {
      enabled: true,
      maxPhotos: 3,  // most photos browsable per place (0-8). Only the first loads at first; the rest load when an arrow is clicked.
      yelpWorkerUrl: 'https://gatlas-yelp.gabeaf.workers.dev',
      // TripAdvisor row (restaurants and hotels only): URL of the Worker from worker/tripadvisor-worker.js. '' = off.
      tripadvisorWorkerUrl: 'https://gatlas-tripadvisor.gabeaf.workers.dev'
    }
  }
};
