// PhotoGraph: rebuilds a trip from the location and time stored in photos, and draws it along roads.
import { readExif, photoTime } from "./exif.js";
import { filterByTime, sortByTime, groupStops, classifyGaps } from "./trip.js";
import { routeGaps } from "./route.js";
import { encodeTripHash, decodeTripHash, buildGpx, googleMapsUrl } from "./share.js";
import { createMap, drawTrip } from "./map.js";

const $ = id => document.getElementById(id);
const ui = {
  fileInput: $("fileInput"), shareBtn: $("shareBtn"), gpxBtn: $("gpxBtn"), gmapsBtn: $("gmapsBtn"), clearBtn: $("clearBtn"),
  startTime: $("startTime"), endTime: $("endTime"), filterReset: $("filterReset"), filterState: $("filterState"),
  progress: $("progress"), status: $("status"), stats: $("stats"), errorBox: $("errorBox"), log: $("log"),
};

// ---- diagnostics ----
const logLines = [];
function log(msg) {
  logLines.push(new Date().toISOString().slice(11, 19) + " " + msg);
  if (logLines.length > 200) logLines.shift();
  ui.log.textContent = logLines.join("\n");
}
function showError(msg) { ui.errorBox.textContent = String(msg || "Unknown error"); ui.errorBox.hidden = false; log("error: " + msg); }
window.addEventListener("error", e => showError(e.message || e));
window.addEventListener("unhandledrejection", e => showError(e.reason?.message || e.reason || e));

// ---- state ----
const state = {
  photos: [],          // photos with a location: {name, lat, lon, time, wallClock, timeSource}
  counts: null,        // {picked, noLocation, unreadable}
  trip: null,          // {stops, segments, shared}
  generation: 0,       // bumps on every new build, so a slower older build can't overwrite a newer one
};
const m = createMap($("map"), log);

// ---- reading photos ----
ui.fileInput.addEventListener("change", async () => {
  const files = [...(ui.fileInput.files || [])];
  ui.fileInput.value = "";   // the same photos can be picked again
  if (!files.length) return;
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
      photos.push({ name: f.name, lat: ex.lat, lon: ex.lon, time: t.time, wallClock: t.wallClock, timeSource: t.source });
    } catch (e) { counts.unreadable++; log(`${f.name}: ${e.message}`); }
  }
  if (gen !== state.generation) return;
  log(`read ${files.length} files: ${photos.length} with location, ${counts.noLocation} without, ${counts.unreadable} unreadable`);
  const noTz = photos.filter(p => p.timeSource !== "exif").length;
  if (noTz) log(`${noTz} photo(s) without a time zone in EXIF: ordered by this device's time zone or file time`);
  state.photos = photos;
  state.counts = counts;
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  await build();
});

// ---- trip ----
async function build() {
  const gen = ++state.generation;
  hideError();
  const kept = filterByTime(state.photos, ui.startTime.value, ui.endTime.value);
  const filtered = state.photos.length - kept.length;
  ui.filterState.textContent = ui.startTime.value || ui.endTime.value ? `· ${filtered} photo${filtered === 1 ? "" : "s"} hidden` : "";
  ui.stats.textContent = photoStats(state.counts, filtered);
  if (kept.length < 2) {
    m.tripLayer.clearLayers();
    state.trip = null;
    setBusy(false);
    setButtons();
    setStatus(state.photos.length
      ? (kept.length ? "Only one photo in this time range: need at least two places." : "No photos in this time range.")
      : state.counts ? "None of these photos has a location." : "Choose photos that have a location.");
    if (state.counts && !state.photos.length) ui.stats.textContent += " · Location must have been on in the camera when the photos were taken.";
    return;
  }
  const stops = groupStops(sortByTime(kept));
  if (stops.length < 2) {
    drawTrip(m, stops, []);
    state.trip = { stops, segments: [], shared: false };
    setBusy(false);
    setButtons();
    setStatus("All photos were taken at one place.");
    return;
  }
  const gaps = classifyGaps(stops);
  setBusy(true);
  // draw stops and straight placeholders at once, then roads as they arrive
  drawTrip(m, stops, gaps.map(g => ({ kind: "straight", points: [[stops[g.from].lat, stops[g.from].lon], [stops[g.to].lat, stops[g.to].lon]] })));
  const segments = await routeGaps(stops, gaps, {
    onProgress: (done, total) => { if (gen === state.generation) setStatus(`Finding roads… ${done} of ${total}`, (done / total) * 100); },
  });
  if (gen !== state.generation) return;
  drawTrip(m, stops, segments, { fit: false });
  state.trip = { stops, segments, shared: false };
  setBusy(false);
  setButtons();
  setStatus(routeSummary(stops, segments));
  log(segments.map((s, i) => `gap ${i + 1}: ${s.kind} (${s.reason}) ${(s.distance / 1000).toFixed(1)} km`).join("\n"));
}

function photoStats(c, filtered) {
  if (!c) return "";
  const parts = [`${c.picked - c.noLocation - c.unreadable} with location`];
  if (c.noLocation) parts.push(`${c.noLocation} without`);
  if (c.unreadable) parts.push(`${c.unreadable} unreadable`);
  if (filtered) parts.push(`${filtered} outside the time filter`);
  return `${c.picked} photo${c.picked === 1 ? "" : "s"}: ` + parts.join(" · ");
}

const REASON_TEXT = {
  "jump": "too fast to drive", "no-route": "no road route", "detour": "road route implausibly long", "unavailable": "routing service unavailable",
};

function routeSummary(stops, segments) {
  const roadKm = segments.filter(s => s.kind === "road").reduce((a, s) => a + s.distance, 0) / 1000;
  const straight = segments.filter(s => s.kind === "straight");
  let text = `${stops.length} places · ${roadKm.toFixed(roadKm < 10 ? 1 : 0)} km by road`;
  if (straight.length) {
    const why = {};
    for (const s of straight) why[s.reason] = (why[s.reason] || 0) + 1;
    text += ` · ${straight.length} straight line${straight.length === 1 ? "" : "s"}: ` +
      Object.entries(why).map(([r, n]) => `${n} ${REASON_TEXT[r] || r}`).join(", ");
  }
  return text;
}

ui.startTime.addEventListener("change", () => { if (state.photos.length) build(); });
ui.endTime.addEventListener("change", () => { if (state.photos.length) build(); });
ui.filterReset.addEventListener("click", () => {
  ui.startTime.value = ""; ui.endTime.value = "";
  if (state.photos.length) build(); else ui.filterState.textContent = "";
});

// ---- exports ----
ui.shareBtn.addEventListener("click", async () => {
  const t = state.trip;
  if (!t || t.segments.length === 0) return;
  const url = location.origin + location.pathname + encodeTripHash(t.stops, t.segments);
  if (navigator.share) {
    try { await navigator.share({ title: "PhotoGraph trip", url }); return; }
    catch (e) { if (e.name === "AbortError") return; }   // otherwise fall back to the clipboard
  }
  try { await navigator.clipboard.writeText(url); setStatus("Link copied."); }
  catch (_) { window.prompt("Copy this link:", url); }
});

ui.gpxBtn.addEventListener("click", () => {
  const t = state.trip;
  if (!t || t.segments.length === 0) return;
  const blob = new Blob([buildGpx(t.stops, t.segments)], { type: "application/gpx+xml" });
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = "photograph-trip.gpx";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);   // Safari fails the download if revoked at once
});

ui.gmapsBtn.addEventListener("click", () => {
  const t = state.trip;
  const url = t && googleMapsUrl(t.stops);
  if (url) window.open(url, "_blank", "noopener");
});

ui.clearBtn.addEventListener("click", () => {
  state.generation++;
  state.photos = []; state.counts = null; state.trip = null;
  m.tripLayer.clearLayers();
  ui.stats.textContent = ""; ui.filterState.textContent = "";
  hideError(); setBusy(false); setButtons();
  setStatus("Choose photos that have a location.");
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
});

// ---- shared links ----
function openHash() {
  if (!location.hash) return;
  const t = decodeTripHash(location.hash);
  if (!t) { log("link not recognised: " + location.hash.slice(0, 40)); return; }
  state.generation++;
  state.photos = []; state.counts = null;
  state.trip = { stops: t.stops, segments: t.segments, shared: true };
  drawTrip(m, t.stops, t.segments);
  setButtons();
  ui.stats.textContent = t.legacy ? "Link from the previous version of PhotoGraph: route only." : "Shared trip.";
  setStatus(t.legacy ? "Shared route" : `Shared trip · ${t.stops.length} places`);
}
window.addEventListener("hashchange", openHash);
openHash();

// ---- UI helpers ----
function setStatus(text, pct) {
  ui.status.textContent = text;
  if (pct !== undefined) ui.progress.value = Math.round(pct);
}
function setBusy(busy) { ui.progress.hidden = !busy; if (!busy) ui.progress.value = 0; }
function hideError() { ui.errorBox.hidden = true; }
function setButtons() {
  const t = state.trip, hasRoute = !!t && t.segments.length > 0;
  ui.shareBtn.disabled = !hasRoute;
  ui.gpxBtn.disabled = !hasRoute;
  ui.gmapsBtn.disabled = !hasRoute;
  ui.clearBtn.disabled = !t && !state.photos.length && !state.counts;
}
