# PhotoGraph

Rebuilds a trip from the location and time stored in your photos: day by day, the places you stopped at, what you
photographed there, and the roads between them. A keepsake of where you went: no account, no upload.

**Live:** https://videocortex.io/PhotoGraph/

## Using it

1. **Choose photos** (on a phone: from the photo library). Photos need a location, so location must have been on in the camera.
2. The trip appears, split into **days** (a day runs 04:00–04:00 local time, so a late night stays with its day),
   each in its own colour. Photos taken at about the same place become one **place**, named from OpenStreetMap
   (e.g. "Western Wall · Jerusalem"). Places are joined along roads; a dashed line is a straight jump where driving
   is implausible (a flight), there is no road route, or the routing service was unavailable.
3. The **days panel**: one card per day (date, from → to, places, km, hours, where you spent the night, thumbnails).
   Pick a day to see only it: its places in order with the photos taken at each and the distance between them;
   the map shows the photos themselves as markers. Tap a thumbnail to view the photos full size.
4. **Editing**: tap a place to delete its photos, or a line (or **Remove route** in a day's list) to remove that route
   while keeping the photos. **Select** deletes the photos of several places at once: tap them or drag a box. **Undo**
   reverts edits one at a time. **Replace photos** starts over. Roads and names are cached, so after an edit
   only gaps between newly consecutive places are routed.
5. Optional **time filter**: keep only photos taken between two times, local to where each photo was taken.
6. **Share link** (the trip, its days and place names are in the link; nothing stored on a server; photos are not
   included), **GPX** (a waypoint per photo, one track per day), **Google Maps** (driving directions through up to 9
   places of the selected day, or of the trip; Google re-routes between them).

Links from the previous version (`#r=…`) still open.

### Large selections on iPhone and iPad

After the checkmark, iOS can leave the picker open while it prepares the whole selection. The page cannot
dismiss it or show progress inside it. If the picker offers **Options → Format → Current**, use it to avoid
format conversion and keep **Location** on. Downloads from iCloud can still take time.

There is no batch limit in PhotoGraph. Use **Add photos** for smaller batches, or drop image files onto the page
to bypass the picker. Adding skips identical files with the same name already in the trip. **Undo** removes
the last addition. Once the browser delivers the files, **Cancel** stops reading and leaves the trip intact.
Diagnostics show time in the picker (including selection) separately from time spent reading metadata.

## Privacy

Photos are read in the browser and never leave the device. Only coordinates are sent: place positions to the routing
service and to the place-name service, and map tile requests to the tile server. A shared link or GPX file contains
exact locations.

## How it works

| Step | Module |
| --- | --- |
| Read and compare photo batches | `js/import.js` |
| Read GPS and capture time from EXIF (JPEG, HEIC) | `js/exif.js` |
| Filter by time, order, group into places and days, spot jumps | `js/trip.js` |
| Road geometry per gap, cached in the browser | `js/route.js` |
| Place names, cached in the browser | `js/places.js` |
| Day summaries, colours, formatting | `js/days.js` |
| Share link, GPX, Google Maps | `js/share.js` |
| Map and drawing | `js/map.js` |
| Days panel, thumbnails, photo viewer | `js/panel.js`, `js/thumbs.js`, `js/lightbox.js` |
| Version (deploy time) and the "New version" button | `js/version.js` |
| UI | `js/main.js`, `index.html`, `css/app.css` |

- **Times.** Photos are ordered by absolute time, using the EXIF time-zone offset when present (iPhone writes it).
  Without one, the time is read in the device's time zone; without an EXIF time, the file's modified time is used.
- **Routing.** Each gap between consecutive stops is routed on its own by OSRM (driving profile, public demo server,
  at most one request per second; consecutive gaps share a request). A gap with no road route, or a road route longer
  than both 3× the straight line and the straight line plus 3 km, is drawn straight; it does not affect the other gaps. A gap longer
  than 30 km covered faster than 300 km/h, or to or from a photo whose GPS altitude is 6,000 m or more (taken from a
  plane), is treated as a flight and never routed. Each stop may snap at most 5 km onto a road: otherwise OSRM, given two
  places no road joins (an ocean between them), snaps one of them to whatever road it can reach, and a "road" would be
  drawn via another continent. A gap over 30 km whose drive takes more than 1.7× the time between the photos (a photo
  at the departure airport, the next one after landing) is also a flight. Results are cached per gap in `localStorage`.
- **Days.** A photo's day is its local date, shifted so that 00:00–04:00 belongs to the day before. Days never go
  backwards (flying west across midnight). The night is the place where the day ended, if the next day starts within
  2 km of it. Day colours are a fixed 8-colour categorical palette checked for colour-vision deficiency, light and
  dark; from day 9 colours repeat (the day number tells them apart).
- **Place names.** Reverse geocoding with OpenStreetMap's [Nominatim](https://nominatim.org), following its
  [usage policy](https://operations.osmfoundation.org/policies/nominatim/): at most one request per second, only
  after photos are chosen, each position asked once per trip, results cached in `localStorage`, in the browser's
  language. A place is named after its feature (a museum, a beach) or, when that is unnamed, its road or village.
- **Map.** OpenStreetMap data as vector tiles from [OpenFreeMap](https://openfreemap.org), drawn by MapLibre GL in
  Leaflet with a muted palette (CARTO Voyager colours), so the route stands out. Falls back to standard OSM tiles if
  the vector map can't load. The approach follows Pluribus ([adishavit/pages](https://github.com/adishavit/pages)).

## Development

No build step: plain ES modules, served as static files (GitHub Pages serves `main`). Third-party libraries are
copied into `vendor/` with their licences: Leaflet 1.9.4, MapLibre GL 5.24.2, maplibre-gl-leaflet 0.1.4,
mapbox-gl-rtl-text 0.3.0 (right-to-left labels).

```sh
python3 -m http.server          # then open http://localhost:8000/
node --test "tests/*.test.mjs"  # unit tests (Node 22+), also run in CI
node tests/e2e/smoke.mjs        # browser test against the real services (needs Playwright + Chromium)
```

Test photos are generated by `tests/fixtures/make_fixtures.py`.

The version shown under About · diagnostics is the deploy time (GitHub Pages gives every file of a deploy the same
`Last-Modified`), so there is nothing to bump. The app checks for a newer deploy on load and when it comes back to the
foreground (at most every 10 minutes) and then shows **New version**, which reloads it.

`gps-test/` is a standalone diagnostic page that reports what location and time data a browser's photo picker passes
to a web page (used to confirm that iPhone keeps both).

## Known limits

- Travel is assumed to be by car; walks and ferries get road routes where one exists.
- A place whose nearest road is on the far side (a hilltop, e.g. Masada) can get an implausibly long road route; it
  is then drawn straight.
- Place names are roughly right: the nearest named object, a road, or a regional council rather than a village.
- Map labels are in the local language.
- Depends on free public services (OSRM demo server, Nominatim, OpenFreeMap) with fair-use limits and no uptime
  guarantee. Nominatim allows moderate use only: a heavy user would need their own geocoder.
- Android is untested.
