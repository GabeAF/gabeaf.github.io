# World Atlas

An interactive world map of points of interest, built with [Leaflet](https://leafletjs.com/) and OpenStreetMap. No build step and no dependencies to install — it's plain HTML, CSS and JavaScript, so it runs directly on GitHub Pages.

## Files

| File | What it does |
|------|--------------|
| `index.html` | Page layout; loads Leaflet from a CDN |
| `style.css`  | Styling, including dark mode and a mobile slide-out list |
| `app.js`     | Map, markers, search, category filters, coordinate picker |
| `points.json`| **Your data** — the only file you need to edit to add places |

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
- **Optional:** `id` (used for shareable links like `yoursite/#eiffel-tower`; generated from the name if omitted), `category` (defaults to "Other"; each new category gets its own color and filter chip automatically), `description`, `link`, `image` (a path in your repo such as `images/eiffel.jpg`, or a full URL), `tags` (extra search words).
- Remember the comma between objects — a missing or extra comma breaks the JSON. [jsonlint.com](https://jsonlint.com) can find it.

**Finding coordinates:** click **📍 Pick coordinates** at the bottom of the sidebar, click anywhere on the map, then **Copy JSON** and paste the snippet into `points.json`.

## Previewing locally

Browsers block loading `points.json` when you open `index.html` straight from your disk, so run a tiny local server from the project folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Publishing on GitHub Pages

1. Create a new repository on GitHub (e.g. `world-atlas`) and upload these files to the root of the `main` branch.
2. In the repo, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose **main** and **/ (root)**, and save.
4. After a minute or two your site is live at `https://<your-username>.github.io/world-atlas/`.

If you name the repo `<your-username>.github.io`, the site lives at `https://<your-username>.github.io/` instead.

Every time you commit a change to `points.json`, the site updates automatically.

## Customizing

- **Title:** change the `<title>` and `<h1>` in `index.html`.
- **Category colors:** edit the `PALETTE` array at the top of `app.js`.
- **Map style:** the `L.tileLayer(...)` URL in `app.js` controls the base map. OpenStreetMap's standard tiles are fine for a personal site with modest traffic; for heavier use, switch to a provider such as CARTO, Stadia Maps or MapTiler (some need a free API key) and follow their attribution rules.
