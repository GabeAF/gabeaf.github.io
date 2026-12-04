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
    mapId: '',           // optional Map ID for cloud styling; blank uses Google's demo ID
    globeMode: 'ROADMAP', // globe look: 'ROADMAP' | 'HYBRID' | 'SATELLITE'
    coastlines: {
      enabled: true,
      fadeStartZoom: 7.8,
      fadeEndZoom: 10.8,
      fadeStartRange: 600000,
      fadeEndRange: 140000,
      opacitySteps: 8
    }
  }
};
