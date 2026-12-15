// Share link, GPX and Google Maps exports. No DOM.
import { encodePolyline, decodePolyline, simplify } from "./geo.js";

export const SHARE = Object.freeze({
  MAX_HASH_CHARS: 8000,                 // keeps links usable in messaging apps
  TOLERANCES_M: [2, 5, 10, 20, 40, 80, 160, 320],   // road simplification, tried in order until the link fits
  GMAPS_MAX_WAYPOINTS: 9,               // Google Maps URLs: at most 9 intermediate waypoints (fewer on some mobile browsers)
});

// ---- share link ----
// v4: "#t=" + base64url(JSON {v:4, s:<stops polyline>, g:[<road polyline or "" for straight>, ...]}), one g per gap.
// v3 (the original app): "#r=" + base64url(JSON {v:3, s:0|1, p:<route polyline>}). Still opened, never written.

/** @returns {string} the hash, starting with "#t=" */
export function encodeTripHash(stops, segments) {
  const s = encodePolyline(stops.map(p => [p.lat, p.lon]));
  for (const tol of SHARE.TOLERANCES_M) {
    const g = segments.map(seg => seg.kind === "road" ? encodePolyline(simplify(seg.points, tol)) : "");
    const hash = "#t=" + base64UrlEncode(JSON.stringify({ v: 4, s, g }));
    if (hash.length <= SHARE.MAX_HASH_CHARS) return hash;
  }
  // still too long (very long trips): roads as straight lines between stops
  return "#t=" + base64UrlEncode(JSON.stringify({ v: 4, s, g: segments.map(() => "") }));
}

/**
 * @returns {null | {stops:{lat:number,lon:number}[], segments:{kind:string,points:number[][]}[], legacy:boolean}}
 */
export function decodeTripHash(hash) {
  try {
    const m4 = /^#t=([A-Za-z0-9_-]+)$/.exec(hash || "");
    if (m4) {
      const o = JSON.parse(base64UrlDecode(m4[1]));
      if (!o || o.v !== 4 || typeof o.s !== "string" || !Array.isArray(o.g)) return null;
      const stops = decodePolyline(o.s).map(([lat, lon]) => ({ lat, lon }));
      if (stops.length < 2 || o.g.length !== stops.length - 1) return null;
      const segments = o.g.map((enc, i) => {
        const a = [stops[i].lat, stops[i].lon], b = [stops[i + 1].lat, stops[i + 1].lon];
        const pts = typeof enc === "string" && enc ? decodePolyline(enc) : null;
        return pts && pts.length >= 2 ? { kind: "road", points: pts } : { kind: "straight", points: [a, b] };
      });
      return { stops, segments, legacy: false };
    }
    const m3 = /^#r=([A-Za-z0-9_-]+)/.exec(hash || "");
    if (m3) {
      const o = JSON.parse(base64UrlDecode(m3[1]));
      if (!o || o.v !== 3 || typeof o.p !== "string") return null;
      const pts = decodePolyline(o.p);
      if (pts.length < 2) return null;
      const ends = [pts[0], pts[pts.length - 1]].map(([lat, lon]) => ({ lat, lon }));
      // v3 kept only the line; it was road-snapped when s=1, otherwise straight lines between photo points
      return { stops: ends, segments: [{ kind: o.s ? "road" : "straight", points: pts }], legacy: true };
    }
  } catch (_) { /* malformed link */ }
  return null;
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
 * GPX 1.1: one waypoint per photo (with its time when known) and one track, one segment per gap.
 * @param {{lat:number,lon:number,photos?:{name:string,time:number|null}[]}[]} stops
 */
export function buildGpx(stops, segments, { name = "PhotoGraph trip", now = new Date() } = {}) {
  const wpts = [];
  for (const s of stops) {
    for (const p of s.photos || [{ name: "", time: null }]) {
      wpts.push(`  <wpt lat="${fix(s.lat)}" lon="${fix(s.lon)}">` +
        (Number.isFinite(p.time) ? `<time>${new Date(p.time).toISOString()}</time>` : "") +
        (p.name ? `<name>${esc(p.name)}</name>` : "") + `</wpt>`);
    }
  }
  const segs = segments.map(seg =>
    "    <trkseg>\n" + seg.points.map(([lat, lon]) => `      <trkpt lat="${fix(lat)}" lon="${fix(lon)}"/>`).join("\n") + "\n    </trkseg>");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="PhotoGraph" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name><time>${now.toISOString()}</time></metadata>
${wpts.join("\n")}
  <trk>
    <name>${esc(name)}</name>
${segs.join("\n")}
  </trk>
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
