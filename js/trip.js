// From photos to a trip: filter, order, group into stops, classify the gaps between stops. No DOM.
import { distance } from "./geo.js";

export const TRIP = Object.freeze({
  STOP_RADIUS_M: 30,         // consecutive photos closer than this to the stop's first photo belong to the same stop
  JUMP_MIN_M: 30_000,        // a gap counts as a jump (flight, fast train) only if at least this long ...
  JUMP_MIN_KMH: 300,         // ... and covered faster than this
});

/**
 * Keeps photos whose local wall-clock time lies within [start, end] (either may be empty).
 * start/end come from <input type="datetime-local">: "YYYY-MM-DDTHH:MM" (seconds optional).
 * Compared as wall-clock text: "13:00" means 13:00 where the photo was taken, whatever this device's time zone.
 * Photos without any time are kept only when no filter is set.
 */
export function filterByTime(photos, start, end) {
  if (!start && !end) return photos.slice();
  const lo = start ? normalise(start) : null, hi = end ? normalise(end, true) : null;
  return photos.filter(p => p.wallClock && (!lo || p.wallClock >= lo) && (!hi || p.wallClock <= hi));
}

function normalise(v, isEnd = false) {
  // "YYYY-MM-DDTHH:MM" -> "YYYY-MM-DDTHH:MM:SS"; an end bound includes its whole minute
  return v.length === 16 ? v + (isEnd ? ":59" : ":00") : v.slice(0, 19);
}

/** Orders photos by absolute time; photos without a time keep their relative order at the end. Stable. */
export function sortByTime(photos) {
  return photos
    .map((p, i) => [p, i])
    .sort(([a, i], [b, j]) => (a.time ?? Infinity) - (b.time ?? Infinity) || i - j)
    .map(([p]) => p);
}

/**
 * Groups consecutive photos taken at about the same place into stops.
 * @returns {{lat:number, lon:number, time:number|null, photos:object[]}[]} positioned at the stop's first photo
 */
export function groupStops(photos, radiusM = TRIP.STOP_RADIUS_M) {
  const stops = [];
  for (const p of photos) {
    const last = stops[stops.length - 1];
    if (last && distance([last.lat, last.lon], [p.lat, p.lon]) < radiusM) last.photos.push(p);
    else stops.push({ lat: p.lat, lon: p.lon, time: p.time ?? null, photos: [p] });
  }
  return stops;
}

/**
 * One gap per pair of consecutive stops.
 * kind "jump": too long and too fast to have been driven: drawn as a straight line, never routed.
 * kind "route": ask the router.
 */
export function classifyGaps(stops) {
  const gaps = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i], b = stops[i + 1];
    const dist = distance([a.lat, a.lon], [b.lat, b.lon]);
    // time from the last photo at a to the first photo at b
    const tA = a.photos[a.photos.length - 1].time, tB = b.time;
    const seconds = Number.isFinite(tA) && Number.isFinite(tB) ? Math.max(0, (tB - tA) / 1000) : null;
    const kmh = seconds ? dist / seconds * 3.6 : null;
    const jump = dist >= TRIP.JUMP_MIN_M && kmh !== null && kmh > TRIP.JUMP_MIN_KMH;
    gaps.push({ from: i, to: i + 1, dist, seconds, kind: jump ? "jump" : "route" });
  }
  return gaps;
}
