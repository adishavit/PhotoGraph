// PhotoGraph: rebuilds a trip from the location and time stored in photos, day by day, on a map.
import { readExif, photoTime } from "./exif.js";
import { filterByTime, buildTrip } from "./trip.js";
import { routeGaps } from "./route.js";
import { lookupPlaces } from "./places.js";
import { encodeTripHash, decodeTripHash, buildGpx, googleMapsUrl } from "./share.js";
import { createMap, drawTrip, fitPoints, prefersDark } from "./map.js";
import { dayColor, formatKm, formatDate, clock, stopName } from "./days.js";
import { renderDays, stopPopup, gapPopup } from "./panel.js";
import { makeThumb } from "./thumbs.js";
import { openLightbox } from "./lightbox.js";
import { versionLabel, parseDocumentLastModified, deployedTime, isNewer } from "./version.js";

const $ = id => document.getElementById(id);
const ui = {
  fileInput: $("fileInput"), shareBtn: $("shareBtn"), gpxBtn: $("gpxBtn"), gmapsBtn: $("gmapsBtn"), clearBtn: $("clearBtn"),
  startTime: $("startTime"), endTime: $("endTime"), filterReset: $("filterReset"), filterState: $("filterState"),
  progress: $("progress"), status: $("status"), stats: $("stats"), errorBox: $("errorBox"), log: $("log"), days: $("days"),
  updateBtn: $("updateBtn"), version: $("version"), updateInfo: $("updateInfo"),
  selectBtn: $("selectBtn"), undoBtn: $("undoBtn"), selectBar: $("selectBar"), selectInfo: $("selectInfo"),
  selectDelete: $("selectDelete"), selectDone: $("selectDone"),
};

// ---- diagnostics ----
const logLines = [];
function log(msg) {
  logLines.push(new Date().toISOString().slice(11, 19) + " " + msg);
  if (logLines.length > 300) logLines.shift();
  ui.log.textContent = logLines.join("\n");
}
function showError(msg) { ui.errorBox.textContent = String(msg || "Unknown error"); ui.errorBox.hidden = false; log("error: " + msg); }
window.addEventListener("error", e => showError(e.message || e));
window.addEventListener("unhandledrejection", e => showError(e.reason?.message || e.reason || e));

// ---- state ----
const state = {
  photos: [],          // photos with a location: {id, name, file, lat, lon, alt, time, wallClock, timeSource, thumb?}
  counts: null,        // {picked, noLocation, unreadable}
  trip: null,          // {days, stops, gaps, segments, shared, legacy}
  places: [],          // place per stop index (null: unknown)
  selectedDay: null,   // null: all days
  routing: false,
  generation: 0,       // bumps on every new trip, so slower work for an older trip can't overwrite a newer one
  cuts: new Set(),     // removed routes, as "photoId>photoId": the last photo of a stop > the first photo of the next
  history: [],         // undo: {photos, cuts} before each edit
  selecting: false,    // select mode: tap places or drag a box over them, then delete their photos
  selection: new Set(),// stop indices picked in select mode
};
let nextPhotoId = 0;
const m = createMap($("map"), log);
const dark = prefersDark();
const color = d => dayColor(d, dark);
let markers = [];

// ---- reading photos ----
// After OK in the picker, the phone prepares the photos (iOS converts HEIC to JPEG, or fetches them from iCloud) before
// the page gets any: that can take a minute with no sign in the picker, so the page says it is waiting.
let beforePick = null;   // status to restore if the picker is cancelled
ui.fileInput.addEventListener("click", () => {
  beforePick = { text: ui.status.textContent, busy: !ui.progress.hidden };
  setStatus("Waiting for the photos… after OK, the phone can take a minute to prepare them.");
  ui.progress.removeAttribute("value");   // indeterminate
  ui.progress.hidden = false;
});
function restoreAfterPick() {
  if (!beforePick) return;
  setStatus(beforePick.text, 0);
  ui.progress.hidden = !beforePick.busy;
  beforePick = null;
}
ui.fileInput.addEventListener("cancel", restoreAfterPick);
ui.fileInput.addEventListener("change", async () => {
  const files = [...(ui.fileInput.files || [])];
  ui.fileInput.value = "";   // the same photos can be picked again
  if (!files.length) { restoreAfterPick(); return; }
  beforePick = null;
  const gen = ++state.generation;
  hideError();
  setBusy(true);
  const photos = [], counts = { picked: files.length, noLocation: 0, unreadable: 0 };
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    setStatus(`Reading photo ${i + 1} of ${files.length}…`, (i / files.length) * 100);
    try {
      const ex = await readExif(f);
      if (ex.lat === null) { counts.noLocation++; continue; }
      const t = photoTime(ex, f.lastModified);
      photos.push({ id: nextPhotoId++, name: f.name, file: f, lat: ex.lat, lon: ex.lon, alt: ex.alt, time: t.time, wallClock: t.wallClock, timeSource: t.source });
    } catch (e) { counts.unreadable++; log(`${f.name}: ${e.message}`); }
  }
  if (gen !== state.generation) return;
  log(`read ${files.length} files: ${photos.length} with location, ${counts.noLocation} without, ${counts.unreadable} unreadable`);
  const noTz = photos.filter(p => p.timeSource !== "exif").length;
  if (noTz) log(`${noTz} photo(s) without a time zone in EXIF: ordered by this device's time zone or file time`);
  resetEdits();
  state.photos = photos;
  state.counts = counts;
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  build();
  makeThumbs(photos, gen);
});

// ---- trip ----
// keepView: after an edit, keep the selected day and the map where they are.
function build({ keepView = false } = {}) {
  const gen = ++state.generation;
  hideError();
  state.selection = new Set();
  const kept = filterByTime(state.photos, ui.startTime.value, ui.endTime.value);
  const filtered = state.photos.length - kept.length;
  ui.filterState.textContent = ui.startTime.value || ui.endTime.value ? `· ${filtered} photo${filtered === 1 ? "" : "s"} hidden` : "";
  ui.stats.textContent = photoStats(state.counts, filtered, deletedCount());
  state.places = [];
  if (kept.length < 1 && state.counts && !state.photos.length && state.history.length) {
    m.tripLayer.clearLayers();
    state.trip = null;
    setBusy(false);
    render();
    setStatus("All photos deleted. Undo brings them back.");
    return;
  }
  if (kept.length < 1) {
    m.tripLayer.clearLayers();
    state.trip = null;
    setBusy(false);
    render();
    setStatus(state.photos.length ? "No photos in this time range."
      : state.counts ? "None of these photos has a location." : "Choose photos that have a location.");
    if (state.counts && !state.photos.length) ui.stats.textContent += " · Location must have been on in the camera when the photos were taken.";
    return;
  }
  const t = buildTrip(kept);
  for (const g of t.gaps) if (g.kind !== "same" && state.cuts.has(gapKey(t, g))) g.kind = "removed";
  // straight placeholders until the roads arrive
  const segments = t.gaps.map(g => ({ from: g.from, to: g.to, kind: g.kind === "same" || g.kind === "removed" ? "none" : "straight", reason: "pending",
    points: [[t.stops[g.from].lat, t.stops[g.from].lon], [t.stops[g.to].lat, t.stops[g.to].lon]], distance: g.dist }));
  state.trip = { ...t, segments, shared: false, legacy: false };
  const keepDay = keepView && state.selectedDay !== null && state.selectedDay < t.days.length;
  state.selectedDay = keepDay ? state.selectedDay : t.days.length === 1 ? 0 : null;
  render({ fit: !keepView });
  log(`${t.days.length} day(s), ${t.stops.length} place(s): ` + t.days.map(d => `${d.key} ${d.endStop - d.firstStop}`).join(", "));

  // roads and place names in parallel (different services, each rate-limited)
  state.routing = t.gaps.length > 0;
  setBusy(state.routing);
  if (state.routing) {
    routeGaps(t.stops, t.gaps, {
      onProgress: (done, total) => { if (gen === state.generation) setStatus(`Finding roads… ${done} of ${total}`, (done / total) * 100); },
    }).then(segs => {
      if (gen !== state.generation) return;
      state.trip.segments = segs;
      state.routing = false;
      setBusy(false);
      log(segs.map((s, i) => `gap ${i + 1}: ${s.kind} (${s.reason}) ${(s.distance / 1000).toFixed(1)} km`).join("\n"));
      render();
    });
  } else render();
  lookupPlaces(t.stops, {
    onPlace: (i, place) => { if (gen === state.generation) { state.places[i] = place; scheduleRender(); } },
    isCancelled: () => gen !== state.generation,
    language: (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]).filter(Boolean).join(","),
  }).then(() => { if (gen === state.generation) log(`place names: ${state.places.filter(Boolean).length} of ${t.stops.length}`); });
}

// Thumbnails, one at a time, in trip order (so the first days fill in first).
async function makeThumbs(photos, gen) {
  const ordered = [...photos].sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  let made = 0;
  for (const p of ordered) {
    if (gen !== state.generation && !state.photos.includes(p)) return;   // a new set of photos was picked
    if (p.thumb) continue;
    p.thumb = await makeThumb(p.file);
    if (p.thumb) { made++; scheduleRender(); }
  }
  log(`thumbnails: ${made} of ${photos.length}`);
}
function releaseThumbs(photos) { for (const p of photos) if (p.thumb) URL.revokeObjectURL(p.thumb); }

function photoStats(c, filtered, deleted = 0) {
  if (!c) return "";
  const parts = [`${c.picked - c.noLocation - c.unreadable} with location`];
  if (c.noLocation) parts.push(`${c.noLocation} without`);
  if (c.unreadable) parts.push(`${c.unreadable} unreadable`);
  if (deleted) parts.push(`${deleted} deleted`);
  if (filtered) parts.push(`${filtered} outside the time filter`);
  return `${c.picked} photo${c.picked === 1 ? "" : "s"}: ` + parts.join(" · ");
}

const REASON_TEXT = {   // [one, many], read after a count: "2 implausible road detours"
  "jump": ["too fast to drive", "too fast to drive"], "no-route": ["without a road route", "without a road route"],
  "detour": ["implausible road detour", "implausible road detours"], "unavailable": ["not routed (service down)", "not routed (service down)"],
};

function tripSummary(t) {
  const drawn = t.segments.filter(s => s.kind !== "none");
  const roadM = drawn.filter(s => s.kind === "road").reduce((a, s) => a + s.distance, 0);
  const parts = [];
  if (t.days.length > 1) parts.push(`${t.days.length} days`);
  parts.push(`${t.stops.length} place${t.stops.length === 1 ? "" : "s"}`);
  if (roadM) parts.push(`${formatKm(roadM)} by road`);
  const straight = drawn.filter(s => s.kind === "straight" && s.reason !== "shared" && s.reason !== "pending");
  let text = parts.join(" · ");
  if (straight.length) {
    const why = {};
    for (const s of straight) why[s.reason] = (why[s.reason] || 0) + 1;
    text += ` · ${straight.length} straight line${straight.length === 1 ? "" : "s"}: ` +
      Object.entries(why).map(([r, n]) => `${n} ${REASON_TEXT[r] ? REASON_TEXT[r][n === 1 ? 0 : 1] : r}`).join(", ");
  }
  const removed = t.segments.filter(s => s.reason === "removed").length;
  if (removed) text += ` · ${removed} route${removed === 1 ? "" : "s"} removed`;
  return text;
}

// ---- rendering ----
let renderTimer = 0, mapDirty = false;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 250);
}

function render({ fit = false } = {}) {
  const t = state.trip;
  setButtons();
  ui.days.hidden = !t;
  if (!t) { ui.days.replaceChildren(); markers = []; return; }
  // Redrawing the map closes an open popup: while one is open, update only the panel and redraw when it closes.
  if (!openPopup) {
    const editing = handlers.editable() && !state.selecting;
    markers = drawTrip(m, { trip: t, selectedDay: state.selectedDay, color, popup: i => stopPopup(t, i, state.places, handlers),
      gapPopup: editing ? k => gapPopup(t, k, handlers) : undefined,
      selecting: state.selecting, selected: state.selection, onStop: state.selecting ? toggleStop : undefined });
    mapDirty = false;
  } else mapDirty = true;
  renderDays(ui.days, { trip: t, places: state.places, selectedDay: state.selectedDay, color }, handlers);
  if (!state.routing) setStatus(t.shared ? (t.legacy ? "Shared route" : `Shared trip · ${tripSummary(t)}`) : tripSummary(t));
  if (fit) fitPoints(m, visiblePoints(), false);
}

let openPopup = null;   // a stop's or a line's popup
m.map.on("popupopen", e => { openPopup = e.popup; });
m.map.on("popupclose", e => {
  if (openPopup === e.popup) openPopup = null;
  if (mapDirty) setTimeout(() => { if (!openPopup) render(); }, 0);
});

function visiblePoints() {
  const t = state.trip, d = state.selectedDay;
  if (!t) return [];
  const stops = t.stops.filter(s => d === null || s.day === d).map(s => [s.lat, s.lon]);
  const segs = t.segments.filter(s => s.kind !== "none" && (d === null || (t.stops[s.to].day === d && t.stops[s.from].day === d)));
  return [...stops, ...segs.flatMap(s => s.points)];
}

const handlers = {
  selectDay(d) {
    state.selectedDay = d;
    m.map.closePopup();
    render();
    ui.days.scrollTop = 0;
    fitPoints(m, visiblePoints());
  },
  focusStop(i) {
    const t = state.trip;
    if (!t) return;
    if (state.selectedDay !== null && t.stops[i].day !== state.selectedDay) handlers.selectDay(t.stops[i].day);
    const mk = markers[i];
    m.map.flyTo([t.stops[i].lat, t.stops[i].lon], Math.max(m.map.getZoom(), 14), { duration: 0.6 });
    m.map.once("moveend", () => mk && mk.openPopup());
  },
  openPhotos(stopIndex, photoIndex) {
    const t = state.trip;
    if (!t || !t.stops[stopIndex]) return;
    const d = t.stops[stopIndex].day, day = t.days[d];
    const items = [];
    let start = 0;
    for (let i = day.firstStop; i < day.endStop; i++) {
      (t.stops[i].photos || []).forEach((p, k) => {
        if (i === stopIndex && k === photoIndex) start = items.length;
        items.push({ file: p.file, caption: [stopName(t, i, state.places), clock(p.wallClock), t.days.length > 1 ? `Day ${d + 1} · ${formatDate(day.key)}` : formatDate(day.key)].filter(Boolean).join(" · ") });
      });
    }
    openLightbox(items, start);
  },
  // editing (photo trips only: a shared trip has no photos to rebuild from)
  editable: () => !!state.trip && !state.trip.shared,
  removeGap(k) {
    const t = state.trip;
    if (t && t.gaps[k]) edit(() => state.cuts.add(gapKey(t, t.gaps[k])));
  },
  deleteStop(i) {
    const t = state.trip;
    if (t && t.stops[i]) deletePhotos(t.stops[i].photos);
  },
};

// ---- editing: delete photos, remove routes, undo, select mode ----
// The trip is rebuilt from the remaining photos: roads and place names come from their caches, so only new gaps
// (between places that are now consecutive) are asked for.
const gapKey = (t, g) => `${t.stops[g.from].photos.at(-1).id}>${t.stops[g.to].photos[0].id}`;
const deletedCount = () => state.counts ? state.counts.picked - state.counts.noLocation - state.counts.unreadable - state.photos.length : 0;

function edit(change) {
  state.history.push({ photos: state.photos, cuts: new Set(state.cuts) });
  change();
  m.map.closePopup();
  build({ keepView: true });
}

function deletePhotos(photos) {
  const drop = new Set(photos);
  edit(() => { state.photos = state.photos.filter(p => !drop.has(p)); });
}

ui.undoBtn.addEventListener("click", () => {
  const before = state.history.pop();
  if (!before) return;
  state.photos = before.photos;
  state.cuts = before.cuts;
  m.map.closePopup();
  build({ keepView: true });
});

// Forget edits (new photos, Clear, a shared link); thumbnails of deleted photos are released too.
function resetEdits() {
  releaseThumbs(new Set([...state.photos, ...state.history.flatMap(h => h.photos)]));
  state.history = [];
  state.cuts = new Set();
  if (state.selecting) setSelecting(false);
}

ui.selectBtn.addEventListener("click", () => setSelecting(!state.selecting));
ui.selectDone.addEventListener("click", () => setSelecting(false));
ui.selectDelete.addEventListener("click", () => {
  const t = state.trip, photos = [...state.selection].flatMap(i => t.stops[i].photos);
  setSelecting(false);
  deletePhotos(photos);
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && state.selecting) setSelecting(false); });

function setSelecting(on) {
  state.selecting = on;
  state.selection = new Set();
  m.map.closePopup();
  m.map.dragging[on ? "disable" : "enable"]();
  m.map.getContainer().classList.toggle("selecting", on);
  ui.selectBtn.classList.toggle("primary", on);
  ui.selectBar.hidden = !on;
  updateSelectBar();
  render();
}

function toggleStop(i) {
  if (!state.selection.delete(i)) state.selection.add(i);
  updateSelectBar();
  render();
}

function updateSelectBar() {
  const t = state.trip, n = state.selection.size;
  const photos = t ? [...state.selection].reduce((a, i) => a + t.stops[i].photos.length, 0) : 0;
  ui.selectInfo.textContent = n ? `${n} place${n === 1 ? "" : "s"} · ${photos} photo${photos === 1 ? "" : "s"}` : "Tap places, or drag a box over them.";
  ui.selectDelete.disabled = !n;
}

// In select mode, dragging on the map selects the places inside the box (of the selected day, if one is selected).
(function boxSelect() {
  const el = m.map.getContainer();
  let start = null, box = null;
  el.addEventListener("pointerdown", e => {
    if (state.selecting && e.isPrimary && !e.target.closest(".leaflet-control")) start = e;
  });
  el.addEventListener("pointermove", e => {
    if (!start || e.pointerId !== start.pointerId) return;
    const bounds = L.latLngBounds(m.map.mouseEventToLatLng(start), m.map.mouseEventToLatLng(e));
    if (box) { box.setBounds(bounds); return; }
    if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6) return;   // still a tap
    el.setPointerCapture(e.pointerId);
    box = L.rectangle(bounds, { color: "#0a66d8", weight: 1, dashArray: "4 4", fillOpacity: 0.1, interactive: false }).addTo(m.map);
  });
  const finish = () => {
    if (box && state.trip) {
      const b = box.getBounds(), d = state.selectedDay;
      state.trip.stops.forEach((s, i) => { if ((d === null || s.day === d) && b.contains([s.lat, s.lon])) state.selection.add(i); });
      updateSelectBar();
      render();
    }
    if (box) box.remove();
    start = box = null;
  };
  el.addEventListener("pointerup", finish);
  el.addEventListener("pointercancel", finish);
})();

ui.startTime.addEventListener("change", () => { if (state.photos.length) build(); });
ui.endTime.addEventListener("change", () => { if (state.photos.length) build(); });
ui.filterReset.addEventListener("click", () => {
  ui.startTime.value = ""; ui.endTime.value = "";
  if (state.photos.length) build(); else ui.filterState.textContent = "";
});

// ---- exports ----
const hasRoute = () => !!state.trip && state.trip.stops.length > 1;

ui.shareBtn.addEventListener("click", async () => {
  if (!hasRoute()) return;
  const url = location.origin + location.pathname + encodeTripHash(state.trip, state.places);
  if (navigator.share) {
    try { await navigator.share({ title: "PhotoGraph trip", url }); return; }
    catch (e) { if (e.name === "AbortError") return; }   // otherwise fall back to the clipboard
  }
  try { await navigator.clipboard.writeText(url); setStatus("Link copied."); }
  catch (_) { window.prompt("Copy this link:", url); }
});

ui.gpxBtn.addEventListener("click", () => {
  if (!hasRoute()) return;
  const blob = new Blob([buildGpx(state.trip, state.places)], { type: "application/gpx+xml" });
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = "photograph-trip.gpx";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);   // Safari fails the download if revoked at once
});

ui.gmapsBtn.addEventListener("click", () => {
  if (!hasRoute()) return;
  const t = state.trip, d = state.selectedDay;
  const stops = d === null ? t.stops : t.stops.slice(t.days[d].firstStop, t.days[d].endStop);   // the selected day, if any
  const url = googleMapsUrl(stops.length > 1 ? stops : t.stops);
  if (url) window.open(url, "_blank", "noopener");
});

ui.clearBtn.addEventListener("click", () => {
  state.generation++;
  resetEdits();
  state.photos = []; state.counts = null; state.trip = null; state.places = []; state.selectedDay = null; state.routing = false;
  m.tripLayer.clearLayers();
  ui.stats.textContent = ""; ui.filterState.textContent = "";
  hideError(); setBusy(false); render();
  setStatus("Choose photos that have a location.");
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
});

// ---- shared links ----
function openHash() {
  if (!location.hash) return;
  const t = decodeTripHash(location.hash);
  if (!t) { log("link not recognised: " + location.hash.slice(0, 40)); return; }
  state.generation++;
  resetEdits();
  state.photos = []; state.counts = null; state.routing = false;
  state.trip = { days: t.days, stops: t.stops, gaps: [], segments: t.segments, shared: true, legacy: t.legacy };
  state.places = t.places;
  state.selectedDay = t.days.length === 1 ? 0 : null;
  ui.stats.textContent = t.legacy ? "Link from the previous version of PhotoGraph: route only." : "Shared trip: places and route, no photos.";
  render({ fit: true });
}
window.addEventListener("hashchange", openHash);
openHash();
render();

// ---- version and updates ----
// The version is this page's deploy time (see version.js). A newer deploy shows the "New version" button.
const UPDATE_CHECK_EVERY_MS = 10 * 60_000;
const runningTime = parseDocumentLastModified(document.lastModified);
let lastUpdateCheck = 0;
ui.version.textContent = versionLabel(runningTime) || "unknown";

async function checkForUpdate() {
  if (!/^https?:$/.test(location.protocol)) return;
  lastUpdateCheck = Date.now();
  const deployed = await deployedTime(location.pathname);
  const newer = isNewer(deployed, runningTime);
  ui.updateBtn.hidden = !newer;
  ui.updateBtn.title = newer ? `Version ${versionLabel(deployed)} is available` : "";
  ui.updateInfo.textContent = newer ? `· ${versionLabel(deployed)} is available` : Number.isFinite(deployed) ? "· up to date" : "";
  if (newer) log(`new version deployed: ${versionLabel(deployed)} (running ${versionLabel(runningTime)})`);
}

// Reloading revalidates only the page itself: the scripts and styles could still come from the browser cache (Pages
// lets it keep them 10 minutes). Re-fetch this app's own files first, so the reload gets the new ones.
ui.updateBtn.addEventListener("click", async () => {
  if (state.photos.length && !confirm("Reload with the new version? You will need to choose the photos again.")) return;
  ui.updateBtn.disabled = true;
  const own = performance.getEntriesByType("resource").map(e => e.name)
    .filter(u => u.startsWith(location.origin) && /\.(js|css)(\?|$)/.test(u));
  await Promise.all(own.map(u => fetch(u, { cache: "reload" }).catch(() => {})));
  location.reload();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastUpdateCheck > UPDATE_CHECK_EVERY_MS) checkForUpdate();
});
checkForUpdate();

// ---- UI helpers ----
function setStatus(text, pct) {
  ui.status.textContent = text;
  if (pct !== undefined) ui.progress.value = Math.round(pct);
}
function setBusy(busy) { ui.progress.hidden = !busy; if (!busy) ui.progress.value = 0; }
function hideError() { ui.errorBox.hidden = true; }
function setButtons() {
  const ok = hasRoute();
  ui.shareBtn.disabled = !ok;
  ui.gpxBtn.disabled = !ok;
  ui.gmapsBtn.disabled = !ok;
  ui.clearBtn.disabled = !state.trip && !state.photos.length && !state.counts;
  ui.selectBtn.hidden = !handlers.editable() && !state.selecting;
  ui.undoBtn.hidden = !state.history.length;
}
