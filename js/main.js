// PhotoGraph: rebuilds a trip from the location and time stored in photos, day by day, on a map.
import { readExif, photoTime } from "./exif.js";
import { filterByTime, buildTrip } from "./trip.js";
import { routeGaps } from "./route.js";
import { lookupPlaces } from "./places.js";
import { encodeTripHash, decodeTripHash, buildGpx, googleMapsUrl } from "./share.js";
import { createMap, drawTrip, fitPoints, prefersDark } from "./map.js";
import { dayColor, formatKm, formatDate, clock, stopName } from "./days.js";
import { renderDays, stopPopup } from "./panel.js";
import { makeThumb } from "./thumbs.js";
import { openLightbox } from "./lightbox.js";
import { versionLabel, parseDocumentLastModified, deployedTime, isNewer } from "./version.js";

const $ = id => document.getElementById(id);
const ui = {
  fileInput: $("fileInput"), shareBtn: $("shareBtn"), gpxBtn: $("gpxBtn"), gmapsBtn: $("gmapsBtn"), clearBtn: $("clearBtn"),
  startTime: $("startTime"), endTime: $("endTime"), filterReset: $("filterReset"), filterState: $("filterState"),
  progress: $("progress"), status: $("status"), stats: $("stats"), errorBox: $("errorBox"), log: $("log"), days: $("days"),
  updateBtn: $("updateBtn"), version: $("version"), updateInfo: $("updateInfo"),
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
  photos: [],          // photos with a location: {name, file, lat, lon, alt, time, wallClock, timeSource, thumb?}
  counts: null,        // {picked, noLocation, unreadable}
  trip: null,          // {days, stops, gaps, segments, shared, legacy}
  places: [],          // place per stop index (null: unknown)
  selectedDay: null,   // null: all days
  routing: false,
  generation: 0,       // bumps on every new trip, so slower work for an older trip can't overwrite a newer one
};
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
      photos.push({ name: f.name, file: f, lat: ex.lat, lon: ex.lon, alt: ex.alt, time: t.time, wallClock: t.wallClock, timeSource: t.source });
    } catch (e) { counts.unreadable++; log(`${f.name}: ${e.message}`); }
  }
  if (gen !== state.generation) return;
  log(`read ${files.length} files: ${photos.length} with location, ${counts.noLocation} without, ${counts.unreadable} unreadable`);
  const noTz = photos.filter(p => p.timeSource !== "exif").length;
  if (noTz) log(`${noTz} photo(s) without a time zone in EXIF: ordered by this device's time zone or file time`);
  releaseThumbs(state.photos);
  state.photos = photos;
  state.counts = counts;
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  build();
  makeThumbs(photos, gen);
});

// ---- trip ----
function build() {
  const gen = ++state.generation;
  hideError();
  const kept = filterByTime(state.photos, ui.startTime.value, ui.endTime.value);
  const filtered = state.photos.length - kept.length;
  ui.filterState.textContent = ui.startTime.value || ui.endTime.value ? `· ${filtered} photo${filtered === 1 ? "" : "s"} hidden` : "";
  ui.stats.textContent = photoStats(state.counts, filtered);
  state.places = [];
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
  // straight placeholders until the roads arrive
  const segments = t.gaps.map(g => ({ from: g.from, to: g.to, kind: g.kind === "same" ? "none" : "straight", reason: "pending",
    points: [[t.stops[g.from].lat, t.stops[g.from].lon], [t.stops[g.to].lat, t.stops[g.to].lon]], distance: g.dist }));
  state.trip = { ...t, segments, shared: false, legacy: false };
  state.selectedDay = t.days.length === 1 ? 0 : null;
  render({ fit: true });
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

function photoStats(c, filtered) {
  if (!c) return "";
  const parts = [`${c.picked - c.noLocation - c.unreadable} with location`];
  if (c.noLocation) parts.push(`${c.noLocation} without`);
  if (c.unreadable) parts.push(`${c.unreadable} unreadable`);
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
  if (openPopupStop() === null) {
    markers = drawTrip(m, { trip: t, selectedDay: state.selectedDay, color, popup: i => stopPopup(t, i, state.places, handlers) });
    mapDirty = false;
  } else mapDirty = true;
  renderDays(ui.days, { trip: t, places: state.places, selectedDay: state.selectedDay, color }, handlers);
  if (!state.routing) setStatus(t.shared ? (t.legacy ? "Shared route" : `Shared trip · ${tripSummary(t)}`) : tripSummary(t));
  if (fit) fitPoints(m, visiblePoints(), false);
}

function openPopupStop() {
  const i = markers.findIndex(mk => mk && mk.isPopupOpen && mk.isPopupOpen());
  return i === -1 ? null : i;
}
m.map.on("popupclose", () => { if (mapDirty) setTimeout(() => { if (openPopupStop() === null) render(); }, 0); });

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
};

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
  releaseThumbs(state.photos);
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
  releaseThumbs(state.photos);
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
}
