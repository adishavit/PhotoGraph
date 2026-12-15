// Geometry helpers. Points are [lat, lon] arrays in degrees. No DOM: also runs under Node for tests.

const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function distance([lat1, lon1], [lat2, lon2]) {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Total length of a polyline in metres. */
export function pathLength(points) {
  let sum = 0;
  for (let i = 1; i < points.length; i++) sum += distance(points[i - 1], points[i]);
  return sum;
}

/**
 * Ramer–Douglas–Peucker simplification with a tolerance in metres.
 * Uses a local equirectangular projection (accurate enough for the short spans it is applied to)
 * and an explicit stack, so long tracks cannot overflow the call stack.
 */
export function simplify(points, toleranceM) {
  if (!points || points.length < 3 || !(toleranceM > 0)) return points ? points.slice() : [];
  const refLat = points.reduce((s, p) => s + p[0], 0) / points.length;
  const kx = Math.cos(refLat * RAD) * EARTH_RADIUS_M * RAD, ky = EARTH_RADIUS_M * RAD;
  const xy = points.map(([lat, lon]) => [lon * kx, lat * ky]);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(xy[i], xy[a], xy[b]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx !== -1 && maxD > toleranceM) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function segmentDistance([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Encoded polyline (Google's algorithm). precision 5 = 1e5 (~1 m), 6 = 1e6 (OSRM polyline6). */
export function encodePolyline(points, precision = 5) {
  const f = 10 ** precision;
  let out = "", pLat = 0, pLon = 0;
  for (const [lat, lon] of points) {
    const iLat = Math.round(lat * f), iLon = Math.round(lon * f);
    out += encodeSigned(iLat - pLat) + encodeSigned(iLon - pLon);
    pLat = iLat; pLon = iLon;
  }
  return out;
}

function encodeSigned(n) {
  // Arithmetic instead of bit shifts, so values beyond 32 bits cannot overflow.
  let v = n < 0 ? -2 * n - 1 : 2 * n, s = "";
  while (v >= 32) { s += String.fromCharCode((32 | (v % 32)) + 63); v = Math.floor(v / 32); }
  return s + String.fromCharCode(v + 63);
}

/** Decodes an encoded polyline. Throws on malformed input. */
export function decodePolyline(str, precision = 5) {
  const f = 10 ** precision, out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let result = 0, mult = 1, b;
    do {
      if (i >= str.length) throw new Error("Truncated polyline");
      b = str.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) throw new Error("Invalid polyline character");
      result += (b & 31) * mult;
      mult *= 32;
    } while (b >= 32);
    return result % 2 ? -(result + 1) / 2 : result / 2;
  };
  while (i < str.length) {
    lat += next();
    lon += next();
    out.push([lat / f, lon / f]);
  }
  return out;
}
