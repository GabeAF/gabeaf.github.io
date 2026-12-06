# World Atlas

An interactive atlas of points of interest that you can view as a **3D globe** or a **flat map**, using **Google Maps**. No build step and nothing to install: plain HTML, CSS and JavaScript that runs directly on GitHub Pages. It needs a Google Maps API key (see below).

Visitors switch between Globe/Map and between map styles (Light, Dark, Paper, DEFCON) with the buttons at the top of the map.

## Files

| File | What it does |
|------|--------------|
| `index.html` | Page layout |
| `style.css` | Styling, including dark mode and a phone layout |
| `config.js` | **Your settings**: title, default view, Google key, map styles |
| `points.json` | **Your places**: the file you edit to add points |
| `js/app.js` | Sidebar, search, filters, detail card, map styles and views |
| `js/providers/google.js` | Google flat map and 3D globe |
| `js/providers/data/` | Coastline, border, state-line and urban-area data (Natural Earth) used by the DEFCON overlays |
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

## Setting up Google Maps

The map needs a Google Maps API key:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and attach a billing account. Google requires billing even though light personal use usually stays within the free monthly allowance; check the current [pricing](https://mapsplatform.google.com/pricing/) and consider setting a budget alert.
2. Enable the **Maps JavaScript API**. If the globe stays blank while the flat map works, also enable the **Map Tiles API**.
3. Create an **API key** under *APIs & Services → Credentials*, then restrict it:
   - *Application restrictions → Websites*: add `https://<your-username>.github.io/*` and, for local testing, `http://localhost:8000/*`.
   - *API restrictions*: limit it to the APIs you enabled.
4. Paste the key into `config.js` as `google.apiKey`.

Your key will be visible in the page source. That is expected for browser map APIs; the website restriction is what stops others from using it.

Optional settings in `config.js`:
- `google.globeMode`: `'ROADMAP'` (map style, the default), `'HYBRID'` (satellite with labels) or `'SATELLITE'`.
- `google.styles`: the map styles shown on the buttons. Each has its own Map ID, a light/dark/auto setting, whether the line and city overlays are on, and whether the HUD grid is shown. See the comments in `config.js`.
- `google.defaultStyle`: the style the site opens in.

## Choosing defaults

In `config.js`:

```js
defaultView: 'globe',       // or 'map'
```

A visitor's last choice is remembered in their browser. You can also link to a specific setup: `yoursite/?view=map&style=paper#kyoto`.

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

- **Category colors** are set in the `PALETTE` array at the top of `js/app.js`.
- **Apple Maps** isn't included: Apple's web maps (MapKit JS) draw flat maps only, and Apple's terms don't allow its map data to be drawn by another globe library.
