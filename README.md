# World Atlas

An interactive atlas of points of interest that you can view as a **3D globe** or a **flat map**, using **Google Maps** or **OpenStreetMap** data. No build step and nothing to install: plain HTML, CSS and JavaScript that runs directly on GitHub Pages.

- **Google Maps**: flat map, plus Google's 3D globe (`Map3DElement`). Needs an API key.
- **OpenStreetMap**: flat map and globe, drawn by [MapLibre GL JS](https://maplibre.org/). No key needed, so it is always available as a fallback.

Visitors switch between Globe/Map and Google/OSM with the buttons at the top of the map. If Google has no key yet, or fails to load, the site falls back to OpenStreetMap and says so.

## Files

| File | What it does |
|------|--------------|
| `index.html` | Page layout |
| `style.css` | Styling, including dark mode and a phone layout |
| `config.js` | **Your settings**: title, default view and source, Google key |
| `points.json` | **Your places**: the file you edit to add points |
| `js/app.js` | Sidebar, search, filters, detail card, switching between sources |
| `js/providers/google.js` | Google flat map and 3D globe |
| `js/providers/osm.js` | OpenStreetMap flat map and globe (MapLibre) |
| `js/providers/index.js` | List of map sources (where you'd register a new one) |
| `js/util.js` | Shared helpers |

## Adding a place

Add an object to the array in `points.json`:

```json
{
  "id": "eiffel-tower",
  "name": "Eiffel Tower",
  "lat": 48.8584,
  "lng": 2.2945,
  "category": "City",
  "description": "Wrought-iron lattice tower on the Champ de Mars.",
  "link": "https://en.wikipedia.org/wiki/Eiffel_Tower",
  "image": "images/eiffel.jpg",
  "tags": ["paris", "landmark"]
}
```

- **Required:** `name`, `lat`, `lng` (numbers, not strings).
- **Optional:** `id` (gives each place a shareable link like `yoursite/#eiffel-tower`; made from the name if left out), `category` (each category gets its own color and filter automatically), `description`, `link`, `image` (a path in your repo or a full URL), `tags` (extra search words).
- Separate objects with commas, with no comma after the last one. [jsonlint.com](https://jsonlint.com) finds mistakes.

**Finding coordinates:** click **📍 Pick coordinates** at the bottom of the sidebar, click the map, then **Copy JSON** and paste the result into `points.json`.

## Setting up Google Maps (optional)

The site works without this, using OpenStreetMap. To turn on Google:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and attach a billing account. Google requires billing even though light personal use usually stays within the free monthly allowance; check the current [pricing](https://mapsplatform.google.com/pricing/) and consider setting a budget alert.
2. Enable the **Maps JavaScript API**. If the globe stays blank while the flat map works, also enable the **Map Tiles API**.
3. Create an **API key** under *APIs & Services → Credentials*, then restrict it:
   - *Application restrictions → Websites*: add `https://<your-username>.github.io/*` and, for local testing, `http://localhost:8000/*`.
   - *API restrictions*: limit it to the APIs you enabled.
4. Paste the key into `config.js` as `google.apiKey`.

Your key will be visible in the page source. That is expected for browser map APIs; the website restriction is what stops others from using it.

Optional settings in `config.js`:
- `google.globeMode`: `'ROADMAP'` (map style, the default), `'HYBRID'` (satellite with labels) or `'SATELLITE'`.
- `google.mapId`: a Map ID from the Cloud Console if you want custom styling on the flat map.

## Choosing defaults

In `config.js`:

```js
defaultProvider: 'google',  // or 'osm'
defaultView: 'globe',       // or 'map'
```

A visitor's last choice is remembered in their browser. You can also link to a specific setup: `yoursite/?provider=osm&view=map#kyoto`.

## Previewing locally

Browsers block loading `points.json` from a file opened straight from disk, so run a small local server in the project folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Publishing on GitHub Pages

1. Create a repository on GitHub (e.g. `world-atlas`) and upload all the files, keeping the `js/` folder structure.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose **main** and **/ (root)**, and save.
4. After a minute or two, the site is live at `https://<your-username>.github.io/world-atlas/`.

Every commit to `points.json` or `config.js` updates the site automatically.

## Notes

- **OpenStreetMap tiles** come from OpenStreetMap's public tile server, which is fine for a personal site with modest traffic. For heavier use, swap the tile URL in `js/providers/osm.js` for a provider such as MapTiler, Stadia Maps or CARTO, and follow their attribution rules.
- **Category colors** are set in the `PALETTE` array at the top of `js/app.js`.
- **Apple Maps** isn't included: Apple's web maps (MapKit JS) draw flat maps only, and Apple's terms don't allow its map data to be drawn by another globe library.
