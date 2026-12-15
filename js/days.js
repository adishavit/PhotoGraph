// Day summaries and colours for the trip view. No DOM.
import { distance } from "./geo.js";

// Categorical palette in fixed order (dataviz reference palette; adjacent pairs validated for colour-vision
// deficiency on the basemap's land colours, light #fbf8f3 and dark #181a1f). Trips longer than 8 days repeat
// colours; day numbers on the map and in the list keep days identifiable.
export const DAY_COLORS = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark:  ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};
export const dayColor = (i, dark = false) => DAY_COLORS[dark ? "dark" : "light"][i % 8];

export const NIGHT_MAX_M = 2000;   // next day starts this close to where a day ended: that's where the night was

/** "2026-12-11" -> "Fri 11 Dec" (in the viewer's language) */
export function formatDate(key, locale) {
  if (!key) return "Undated";
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** "2026-12-11T08:05:00" -> "08:05" */
export const clock = wallClock => wallClock ? wallClock.slice(11, 16) : "";

/** milliseconds -> "45 min", "2 h", "2 h 10 min"; under 5 minutes -> "" */
export function formatStay(ms) {
  if (!(ms >= 5 * 60_000)) return "";
  const min = Math.round(ms / 60_000), h = Math.floor(min / 60), r = min % 60;
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${min} min`;
}

export const formatKm = m => { const km = m / 1000; return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString("en-US")} km`; };

/** Name to show for a stop: its place name, else "Place n" (n counted within its day). */
export function stopName(trip, i, places) {
  const p = places && places[i];
  if (p && p.name) return p.name;
  return `Place ${i - trip.days[trip.stops[i].day].firstStop + 1}`;
}

/** Time span of a stop's photos: {first, last, stay} with wall-clock strings and the span in ms. */
export function stopTimes(stop) {
  const ph = stop.photos || [], a = ph[0], b = ph[ph.length - 1];
  const stay = a && b && Number.isFinite(a.time) && Number.isFinite(b.time) ? b.time - a.time : null;
  return { first: a?.wallClock || null, last: b?.wallClock || null, stay };
}

/**
 * Summary of day d.
 * @param {{days:object[], stops:object[], segments:object[]}} trip  segments may be missing while routing
 * @param {object[]} places  place per stop index (may be sparse)
 */
export function daySummary(trip, d, places) {
  const day = trip.days[d];
  const stops = trip.stops.slice(day.firstStop, day.endStop);
  const segs = (trip.segments || []).filter(s => trip.stops[s.to].day === d);
  const roadM = segs.filter(s => s.kind === "road").reduce((a, s) => a + s.distance, 0);
  const jumpM = segs.filter(s => s.kind === "straight" && s.reason === "jump").reduce((a, s) => a + s.distance, 0);
  const photos = stops.reduce((n, s) => n + (s.photos ? s.photos.length : 0), 0);
  const first = stops[0], last = stops[stops.length - 1];
  const next = trip.days[d + 1] ? trip.stops[trip.days[d + 1].firstStop] : null;
  const night = next && last && distance([last.lat, last.lon], [next.lat, next.lon]) <= NIGHT_MAX_M
    ? stopName(trip, day.endStop - 1, places) : null;
  return {
    number: d + 1,
    key: day.key,
    from: first ? stopName(trip, day.firstStop, places) : "",
    to: last ? stopName(trip, day.endStop - 1, places) : "",
    places: stops.length,
    photos,
    roadM,
    jumpM,
    start: first ? stopTimes(first).first : null,
    end: last ? stopTimes(last).last : null,
    night,
  };
}
