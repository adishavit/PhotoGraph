// Share link, GPX and Google Maps exports. No DOM.
import { encodePolyline, decodePolyline, simplify, pathLength } from "./geo.js";

export const SHARE = Object.freeze({
  MAX_HASH_CHARS: 8000,                 // keeps links usable in messaging apps
  TOLERANCES_M: [2, 5, 10, 20, 40, 80, 160, 320],   // road simplification, tried in order until the link fits
  GMAPS_MAX_WAYPOINTS: 9,               // Google Maps URLs: at most 9 intermediate waypoints (fewer on some mobile browsers)
});

// ---- share link ----
// v4: "#t=" + base64url(JSON {v:4, s, g, d?, n?}):
//   s: stops as an encoded polyline;
//   g: one entry per gap: road polyline, "" = straight line, "=" = same place (nothing drawn);
//   d: days as [first stop index, "YYYY-MM-DD"|null] pairs (optional);
//   n: place name per stop, "" if unknown (optional; dropped first when the link would be too long).
// v3 (the original app): "#r=" + base64url(JSON {v:3, s:0|1, p:<route polyline>}). Still opened, never written.

/**
 * @param {{days?:object[], stops:object[], segments:object[]}} trip
 * @param {(object|null)[]} [places]  place per stop index
 * @returns {string} the hash, starting with "#t="
 */
export function encodeTripHash(trip, places = []) {
  const { stops, segments } = trip;
  const s = encodePolyline(stops.map(p => [p.lat, p.lon]));
  const d = trip.days ? trip.days.map(day => [day.firstStop, day.key ?? null]) : undefined;
  const names = stops.map((_, i) => (places[i] && places[i].name ? places[i].name.slice(0, 48) : ""));
  const n = names.some(Boolean) ? names : undefined;
  const make = (g, withNames) => "#t=" + base64UrlEncode(JSON.stringify({ v: 4, s, g, d, n: withNames ? n : undefined }));
  const plain = segments.map(seg => seg.kind === "none" ? "=" : "");
  for (const withNames of [true, false]) {
    for (const tol of SHARE.TOLERANCES_M) {
      const g = segments.map((seg, i) => seg.kind === "road" ? encodePolyline(simplify(seg.points, tol)) : plain[i]);
      const hash = make(g, withNames);
      if (hash.length <= SHARE.MAX_HASH_CHARS) return hash;
    }
  }
  return make(plain, false);   // very long trips: roads as straight lines between stops
}

/**
 * @returns {null | {days:object[]|null, stops:{lat:number,lon:number,day:number}[], segments:object[], places:(object|null)[], legacy:boolean}}
 */
export function decodeTripHash(hash) {
  try {
    const m4 = /^#t=([A-Za-z0-9_-]+)$/.exec(hash || "");
    if (m4) {
      const o = JSON.parse(base64UrlDecode(m4[1]));
      if (!o || o.v !== 4 || typeof o.s !== "string" || !Array.isArray(o.g)) return null;
      const stops = decodePolyline(o.s).map(([lat, lon]) => ({ lat, lon, day: 0, photos: [] }));
      if (stops.length < 2 || o.g.length !== stops.length - 1) return null;
      const segments = o.g.map((enc, i) => {
        const a = [stops[i].lat, stops[i].lon], b = [stops[i + 1].lat, stops[i + 1].lon];
        const base = { from: i, to: i + 1 };
        if (enc === "=") return { ...base, kind: "none", reason: "same", points: [a, b], distance: 0 };
        const pts = typeof enc === "string" && enc ? decodePolyline(enc) : null;
        return pts && pts.length >= 2
          ? { ...base, kind: "road", reason: "shared", points: pts, distance: pathLength(pts) }
          : { ...base, kind: "straight", reason: "shared", points: [a, b], distance: pathLength([a, b]) };
      });
      const days = decodeDays(o.d, stops);
      const places = stops.map((_, i) => (Array.isArray(o.n) && typeof o.n[i] === "string" && o.n[i] ? { name: o.n[i], type: null, area: null } : null));
      return { days, stops, segments, places, legacy: false };
    }
    const m3 = /^#r=([A-Za-z0-9_-]+)/.exec(hash || "");
    if (m3) {
      const o = JSON.parse(base64UrlDecode(m3[1]));
      if (!o || o.v !== 3 || typeof o.p !== "string") return null;
      const pts = decodePolyline(o.p);
      if (pts.length < 2) return null;
      const stops = [pts[0], pts[pts.length - 1]].map(([lat, lon]) => ({ lat, lon, day: 0, photos: [] }));
      // v3 kept only the line; it was road-snapped when s=1, otherwise straight lines between photo points
      const seg = { from: 0, to: 1, kind: o.s ? "road" : "straight", reason: "shared", points: pts, distance: pathLength(pts) };
      return { days: [{ key: null, firstStop: 0, endStop: 2 }], stops, segments: [seg], places: [null, null], legacy: true };
    }
  } catch (_) { /* malformed link */ }
  return null;
}

// Days from [[firstStop, key], ...]; without valid day data the whole trip is one undated day.
function decodeDays(d, stops) {
  const one = [{ key: null, firstStop: 0, endStop: stops.length }];
  if (!Array.isArray(d) || !d.length) return one;
  const days = [];
  for (let k = 0; k < d.length; k++) {
    const [first, key] = Array.isArray(d[k]) ? d[k] : [];
    const end = k + 1 < d.length && Array.isArray(d[k + 1]) ? d[k + 1][0] : stops.length;
    const prevEnd = days.length ? days[days.length - 1].endStop : 0;
    if (!Number.isInteger(first) || !Number.isInteger(end) || first !== prevEnd || end <= first || end > stops.length) return one;
    days.push({ key: typeof key === "string" && /^\d{4}-\d\d-\d\d$/.test(key) ? key : null, firstStop: first, endStop: end });
  }
  if (days[days.length - 1].endStop !== stops.length) return one;
  days.forEach((day, di) => { for (let i = day.firstStop; i < day.endStop; i++) stops[i].day = di; });
  return days;
}

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(s) {
  let b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// ---- GPX ----
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fix = n => (+n).toFixed(6);

/**
 * GPX 1.1: one waypoint per photo (with its time and place name when known), and one track per day
 * with a segment per drawn gap.
 * @param {{days?:object[], stops:object[], segments:object[]}} trip
 * @param {(object|null)[]} [places]
 */
export function buildGpx(trip, places = [], { name = "PhotoGraph trip", now = new Date() } = {}) {
  const { stops, segments } = trip;
  const days = trip.days && trip.days.length ? trip.days : [{ key: null, firstStop: 0, endStop: stops.length }];
  const wpts = [];
  stops.forEach((s, i) => {
    const place = places[i] && places[i].name ? places[i].name : "";
    for (const p of (s.photos && s.photos.length ? s.photos : [{ name: "", time: null }])) {
      wpts.push(`  <wpt lat="${fix(s.lat)}" lon="${fix(s.lon)}">` +
        (Number.isFinite(p.time) ? `<time>${new Date(p.time).toISOString()}</time>` : "") +
        (p.name || place ? `<name>${esc(p.name || place)}</name>` : "") +
        (place && p.name ? `<desc>${esc(place)}</desc>` : "") + `</wpt>`);
    }
  });
  const dayOf = i => days.findIndex(d => i >= d.firstStop && i < d.endStop);
  const trks = days.map((d, di) => {
    const segs = segments.filter(seg => seg.kind !== "none" && dayOf(seg.to) === di)
      .map(seg => "    <trkseg>\n" + seg.points.map(([lat, lon]) => `      <trkpt lat="${fix(lat)}" lon="${fix(lon)}"/>`).join("\n") + "\n    </trkseg>");
    if (!segs.length) return null;
    const label = days.length > 1 ? `Day ${di + 1}${d.key ? " · " + d.key : ""}` : name;
    return `  <trk>\n    <name>${esc(label)}</name>\n${segs.join("\n")}\n  </trk>`;
  }).filter(Boolean);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="PhotoGraph" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name><time>${now.toISOString()}</time></metadata>
${wpts.join("\n")}
${trks.join("\n")}
</gpx>
`;
}

// ---- Google Maps ----
/** Driving directions through the stops, sampled evenly to Google's waypoint limit. Google re-routes between them. */
export function googleMapsUrl(stops) {
  if (stops.length < 2) return null;
  const pts = stops.map(s => `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`);
  const inner = pts.slice(1, -1), n = Math.min(inner.length, SHARE.GMAPS_MAX_WAYPOINTS);
  const way = n ? Array.from({ length: n }, (_, i) => inner[Math.round((i + 1) * (inner.length + 1) / (n + 1)) - 1]) : [];
  const u = new URL("https://www.google.com/maps/dir/");
  u.searchParams.set("api", "1");
  u.searchParams.set("origin", pts[0]);
  u.searchParams.set("destination", pts[pts.length - 1]);
  if (way.length) u.searchParams.set("waypoints", [...new Set(way)].join("|"));
  u.searchParams.set("travelmode", "driving");
  return u.href;
}
