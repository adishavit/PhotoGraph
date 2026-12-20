// Leaflet map with a vector basemap (OpenFreeMap tiles drawn by MapLibre GL) and plain OSM tiles as fallback.
// The vector approach and palette follow Pluribus (github.com/adishavit/pages, pluribus/js/map.js).
/* global L, maplibregl */

const VENDOR = new URL("../vendor/", import.meta.url).href;
const OSM_ATTR = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const VECTOR_ATTR = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenMapTiles · colours © CARTO · data ' + OSM_ATTR;
const VECTOR_TIMEOUT_MS = 12_000;

// Muted on purpose: the route and the stops are the only strong colours on the map.
// Light = the CARTO Voyager palette (CC BY 4.0), as in Pluribus.
const PALETTE = {
  light: { land: "#fbf8f3", resid: "#f7f1e6", park: "#e3ecd5", wood: "#dbe8cc", water: "#b0d0d6", waterway: "#cce7ea", bldg: "#efe3d1",
           minor: "#ffffff", minorC: "#fdebce", major: "#fefdd7", majorC: "#ffe7b0", trunk: "#ffe9a5", trunkC: "#fbdb98",
           path: "#d7d7d7", rail: "#dddddd", lab: "#6b655c", halo: "#fbf8f3", place: "#3d3a35", wlab: "#5b8ea0" },
  dark:  { land: "#181a1f", resid: "#1c1e24", park: "#1d261f", wood: "#1b241e", water: "#11202e", waterway: "#16293a", bldg: "#23262c",
           minor: "#2b2e36", minorC: "#1e2026", major: "#363a44", majorC: "#20232a", trunk: "#444956", trunkC: "#262932",
           path: "#3a3e47", rail: "#4a4e57", lab: "#9aa0aa", halo: "#181a1f", place: "#c5cad2", wlab: "#5d86ad" },
};

function vectorStyle(mode) {
  const P = PALETTE[mode], cls = l => ["in", ["get", "class"], ["literal", l]];
  const F = ["Noto Sans Regular"], FB = ["Noto Sans Bold"];
  const w = (a, b, c) => ["interpolate", ["exponential", 1.4], ["zoom"], 10, a, 14, b, 18, c];
  const road = (id, cl, col, wd, extra = {}) => ({ id, type: "line", source: "om", "source-layer": "transportation",
    filter: ["all", cls(cl), ["!=", ["get", "brunnel"], "tunnel"]], layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": col, "line-width": wd, ...extra } });
  const label = (id, layer, filter, size, col, font, extra = {}) => {
    const { minzoom, ...lay } = extra;
    return { id, type: "symbol", source: "om", "source-layer": layer, filter, ...(minzoom != null ? { minzoom } : {}),
      layout: { "text-field": ["get", "name"], "text-font": font, "text-size": size, "text-max-width": 8, "text-padding": 2, ...lay },
      paint: { "text-color": col, "text-halo-color": P.halo, "text-halo-width": 1.4, "text-halo-blur": 0.3 } };
  };
  return {
    version: 8, name: "PhotoGraph " + mode,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { om: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": P.land } },
      { id: "resid", type: "fill", source: "om", "source-layer": "landuse", filter: cls(["residential", "suburb", "neighbourhood"]), paint: { "fill-color": P.resid } },
      { id: "park", type: "fill", source: "om", "source-layer": "park", paint: { "fill-color": P.park } },
      { id: "wood", type: "fill", source: "om", "source-layer": "landcover", filter: cls(["wood", "grass"]), paint: { "fill-color": P.wood, "fill-opacity": 0.8 } },
      { id: "water", type: "fill", source: "om", "source-layer": "water", paint: { "fill-color": P.water } },
      { id: "waterway", type: "line", source: "om", "source-layer": "waterway", paint: { "line-color": P.waterway, "line-width": w(0.5, 1.2, 3) } },
      { id: "bldg", type: "fill", source: "om", "source-layer": "building", minzoom: 14,
        paint: { "fill-color": P.bldg, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 14.5, 0, 15.5, 1] } },
      road("path", ["path", "track", "pedestrian"], P.path, w(0.3, 0.6, 1.2), { "line-dasharray": [2, 2] }),
      road("minor-c", ["minor", "service", "busway"], P.minorC, w(1, 3.2, 9)),
      road("minor", ["minor", "service", "busway"], P.minor, w(0.6, 2.2, 7.5)),
      road("major-c", ["secondary", "tertiary"], P.majorC, w(1.4, 4.2, 12)),
      road("major", ["secondary", "tertiary"], P.major, w(1, 3.2, 10.5)),
      road("trunk-c", ["trunk", "primary", "motorway"], P.trunkC, w(1.8, 5, 14)),
      road("trunk", ["trunk", "primary", "motorway"], P.trunk, w(1.3, 3.9, 12.5)),
      { id: "rail", type: "line", source: "om", "source-layer": "transportation", filter: cls(["rail", "transit"]),
        paint: { "line-color": P.rail, "line-width": w(0.5, 1, 2), "line-dasharray": [3, 2] } },
      label("road-name", "transportation_name", ["all", ["has", "name"], cls(["motorway", "trunk", "primary", "secondary", "tertiary", "minor"])],
        11, P.lab, F, { "symbol-placement": "line", "text-letter-spacing": 0.02 }),
      label("water-name", "water_name", ["has", "name"], 11, P.wlab, F, { "text-max-width": 6 }),
      label("place-small", "place", cls(["suburb", "neighbourhood", "village", "hamlet"]), 11, P.lab, F, { minzoom: 12 }),
      label("place-town", "place", cls(["town"]), 13, P.place, FB, { minzoom: 9 }),
      label("place-city", "place", cls(["city"]), 15, P.place, FB, { minzoom: 5 }),
    ],
  };
}

const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement("script");
  s.src = src; s.onload = ok; s.onerror = () => fail(new Error("failed to load " + src));
  document.head.appendChild(s);
});

let glPromise = null;
function ensureGL() {   // MapLibre (~1 MB) and its Leaflet bridge, only when the vector map is used
  if (window.L && L.maplibreGL) return Promise.resolve();
  if (glPromise) return glPromise;
  const css = document.createElement("link");
  css.rel = "stylesheet"; css.href = VENDOR + "maplibre-gl-5.24.2/maplibre-gl.css";
  document.head.appendChild(css);
  glPromise = loadScript(VENDOR + "maplibre-gl-5.24.2/maplibre-gl.js")
    .then(() => {
      // Hebrew / Arabic labels are drawn reversed without this plugin (seen in Safari). Loaded only when such text appears.
      try { maplibregl.setRTLTextPlugin(VENDOR + "mapbox-gl-rtl-text-0.3.0/mapbox-gl-rtl-text.js", true); } catch (_) { /* already set */ }
    })
    .then(() => loadScript(VENDOR + "maplibre-gl-leaflet-0.1.4/leaflet-maplibre-gl.js"))
    .catch(e => { glPromise = null; throw e; });
  return glPromise;
}

/**
 * Creates the map. Starts with the vector basemap; falls back to OSM tiles if it can't load.
 * @param {HTMLElement} el
 * @param {(msg:string)=>void} [log]
 */
export function createMap(el, log = () => {}) {
  const map = L.map(el, { zoomControl: true, worldCopyJump: true, maxZoom: 19 }).setView([20, 0], 2);
  const tripLayer = L.layerGroup().addTo(map);
  let base = null;

  const useRaster = reason => {
    if (base) map.removeLayer(base);
    base = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: OSM_ATTR }).addTo(map);
    base.bringToBack();
    map.getContainer().dataset.basemap = "raster";
    log("basemap: OpenStreetMap tiles" + (reason ? ` (${reason})` : ""));
  };

  const dark = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  ensureGL().then(() => {
    const layer = L.maplibreGL({ style: vectorStyle(dark ? "dark" : "light"), attributionControl: { customAttribution: VECTOR_ATTR } });
    let loaded = false;
    const timer = setTimeout(() => { if (!loaded) { map.removeLayer(layer); useRaster("vector map timed out"); } }, VECTOR_TIMEOUT_MS);
    layer.addTo(map);
    base = layer;
    const gl = layer.getMaplibreMap();
    gl.on("load", () => { loaded = true; clearTimeout(timer); map.getContainer().dataset.basemap = "vector"; log("basemap: vector"); });
    gl.on("error", e => log("vector map: " + (e?.error?.message || "error")));
  }).catch(e => useRaster(e.message));

  return { map, tripLayer };
}

export const prefersDark = () => !!(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
const reducedMotion = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

/**
 * Draws the trip: segments and stops coloured by day. With a selected day, other days fade and the selected day's
 * stops show their first photo's thumbnail (or their number) as markers.
 * @param {{map:L.Map, tripLayer:L.LayerGroup}} m
 * @param {object} v
 * @param {{days:object[], stops:object[], segments:object[]}} v.trip
 * @param {number|null} v.selectedDay
 * @param {(day:number)=>string} v.color
 * @param {(i:number)=>HTMLElement} v.popup   popup content for stop i
 * @param {(k:number)=>HTMLElement} [v.gapPopup]   popup content for segment k (lines are tappable only with it)
 * @param {Set<number>} [v.selected]   stops picked in select mode (highlighted)
 * @param {boolean} [v.selecting]   select mode: stops have no popup; a tap calls onStop
 * @param {(i:number)=>void} [v.onStop]
 * @returns {L.Layer[]} the marker per stop index
 */
export function drawTrip(m, v) {
  const { map, tripLayer } = m;
  const { trip, selectedDay: sel, color, popup } = v;
  tripLayer.clearLayers();
  const faded = d => sel !== null && sel !== undefined && d !== sel;
  // faded days first, so the selected day is drawn on top
  const order = trip.segments.map((s, i) => i).sort((a, b) => faded(trip.stops[trip.segments[b].to].day) - faded(trip.stops[trip.segments[a].to].day));
  for (const k of order) {
    const seg = trip.segments[k], d = trip.stops[seg.to].day;
    if (seg.kind === "none") continue;
    const f = faded(d), c = color(d);
    if (seg.kind === "road") {
      if (!f) L.polyline(seg.points, { color: "#ffffff", weight: 8, opacity: 0.9, lineCap: "round", lineJoin: "round", interactive: false }).addTo(tripLayer);
      L.polyline(seg.points, { color: c, weight: f ? 3 : 4.5, opacity: f ? 0.3 : 1, lineCap: "round", lineJoin: "round", interactive: false }).addTo(tripLayer);
    } else {
      L.polyline(seg.points, { color: c, weight: f ? 2 : 3, opacity: f ? 0.3 : 0.95, dashArray: "6 8", interactive: false }).addTo(tripLayer);
    }
    // a wide invisible twin, so a thin line is easy to tap
    if (v.gapPopup) L.polyline(seg.points, { color: c, weight: 18, opacity: 0, bubblingMouseEvents: false })
      .bindPopup(() => v.gapPopup(k), { maxWidth: 260, autoPanPadding: [20, 20] }).addTo(tripLayer);
  }
  const markers = [];
  trip.stops.forEach((s, i) => {
    const d = s.day, day = trip.days[d], c = color(d), ll = [s.lat, s.lon];
    let mk;
    if (v.selected && v.selected.has(i)) {
      mk = L.circleMarker(ll, { radius: 10, color: "#0a66d8", weight: 3, fillColor: c, fillOpacity: 0.9 });
    } else if (faded(d)) {
      mk = L.circleMarker(ll, { radius: 3.5, color: c, weight: 1, opacity: 0.5, fillColor: c, fillOpacity: 0.35 });
    } else if (sel !== null && sel !== undefined) {
      const n = i - day.firstStop + 1, thumb = s.photos?.find(p => p.thumb)?.thumb;
      const html = thumb
        ? `<div class="mk-thumb" style="--c:${c}"><img src="${thumb}" alt=""><b>${n}</b></div>`
        : `<div class="mk-num" style="--c:${c}">${n}</div>`;
      mk = L.marker(ll, { icon: L.divIcon({ className: "mk", html, iconSize: thumb ? [46, 46] : [26, 26] }), riseOnHover: true, zIndexOffset: 1000 });
    } else if (i === day.firstStop) {
      mk = L.marker(ll, { icon: L.divIcon({ className: "mk", html: `<div class="mk-num" style="--c:${c}">${d + 1}</div>`, iconSize: [26, 26] }), zIndexOffset: 500,
        title: `Day ${d + 1}` });
    } else {
      mk = L.circleMarker(ll, { radius: 5, color: "#ffffff", weight: 2, fillColor: c, fillOpacity: 1 });
    }
    if (!v.selecting) mk.bindPopup(() => popup(i), { maxWidth: 300, minWidth: 220, autoPanPadding: [20, 20] });
    if (v.onStop) mk.on("click", () => v.onStop(i));
    mk.addTo(tripLayer);
    markers[i] = mk;
  });
  return markers;
}

/** Moves the map to show these points: animated unless the user prefers reduced motion. */
export function fitPoints({ map }, points, animate = true) {
  if (!points.length) return;
  const b = L.latLngBounds(points), opts = { padding: [40, 40], maxZoom: 16 };
  if (animate && !reducedMotion()) map.flyToBounds(b, { ...opts, duration: 0.8 });
  else map.fitBounds(b, opts);
}
