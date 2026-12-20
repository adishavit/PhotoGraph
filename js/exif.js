// Minimal EXIF reader: GPS position and capture time from JPEG and HEIC files (any Blob/File).
// Finds the EXIF block by its "Exif\0\0" prefix, which both JPEG (APP1) and HEIC (Exif item) use, so it does not depend
// on the HEIC container layout. (exifr 7.1.3 misreads HEIC files that use an iloc base_offset; see gps-test/.)
// Verified against real iPhone 16 Pro photos (iOS 18.7, picker output is JPEG) with the gps-test page.

const HEAD_BYTES = 256 * 1024;          // JPEG EXIF sits at the start: try this much first
const MAX_BYTES = 64 * 1024 * 1024;     // HEIC may keep it further in: then scan up to this much

/**
 * @param {Blob} blob
 * @returns {Promise<{lat:number|null, lon:number|null, alt:number|null, taken:string|null, offset:string|null, hasExif:boolean}>}
 *   taken: "YYYY:MM:DD HH:MM:SS" as the camera wrote it (local wall-clock time); offset: e.g. "+02:00";
 *   alt: GPS altitude in metres above sea level (negative below it), when the camera wrote one.
 */
export async function readExif(blob) {
  let result = scan(new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer()));
  if (!result && blob.size > HEAD_BYTES) result = scan(new Uint8Array(await blob.slice(0, MAX_BYTES).arrayBuffer()));
  return result || { lat: null, lon: null, alt: null, taken: null, offset: null, hasExif: false };
}

/** Scans bytes for the first valid EXIF block and decodes it. Exported for tests. */
export function scan(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i + 14 <= buf.length; i++) {
    if (buf[i] !== 0x45 || buf[i + 1] !== 0x78 || buf[i + 2] !== 0x69 || buf[i + 3] !== 0x66 || buf[i + 4] !== 0 || buf[i + 5] !== 0) continue;
    try {
      const r = decodeTiff(buf, dv, i + 6);
      if (r) return r;
    } catch (_) { /* out of bounds or malformed: keep looking */ }
  }
  return null;
}

function decodeTiff(buf, dv, t) {
  const order = String.fromCharCode(buf[t], buf[t + 1]);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  if (dv.getUint16(t + 2, le) !== 42) return null;

  const ifd = off => {   // tag -> entry position
    const p = t + off, n = dv.getUint16(p, le), m = new Map();
    if (n === 0 || n > 500) throw new Error("bad IFD");
    for (let k = 0; k < n; k++) { const e = p + 2 + 12 * k; m.set(dv.getUint16(e, le), e); }
    return m;
  };
  const valuePos = (e, bytes) => bytes <= 4 ? e + 8 : t + dv.getUint32(e + 8, le);
  const ascii = e => {   // type 2
    if (!e || dv.getUint16(e + 2, le) !== 2) return null;
    const count = dv.getUint32(e + 4, le), p = valuePos(e, count);
    let s = "";
    for (let k = 0; k < count && buf[p + k]; k++) s += String.fromCharCode(buf[p + k]);
    return s.trim() || null;
  };
  const dms = e => {     // type 5 (RATIONAL) x3: degrees, minutes, seconds
    if (!e || dv.getUint16(e + 2, le) !== 5 || dv.getUint32(e + 4, le) < 3) return null;
    const p = valuePos(e, 24), v = [];
    for (let k = 0; k < 3; k++) {
      const num = dv.getUint32(p + 8 * k, le), den = dv.getUint32(p + 8 * k + 4, le);
      v.push(den ? num / den : NaN);
    }
    const deg = v[0] + v[1] / 60 + v[2] / 3600;
    return Number.isFinite(deg) ? deg : null;
  };
  const rational = e => {  // type 5 (RATIONAL) x1
    if (!e || dv.getUint16(e + 2, le) !== 5) return null;
    const p = valuePos(e, 8), num = dv.getUint32(p, le), den = dv.getUint32(p + 4, le);
    return den ? num / den : null;
  };
  const byte = e => e && dv.getUint16(e + 2, le) === 1 ? buf[e + 8] : null;   // type 1 (BYTE) x1, stored inline

  const ifd0 = ifd(dv.getUint32(t + 4, le));
  const out = { lat: null, lon: null, alt: null, taken: null, offset: null, hasExif: true };
  if (ifd0.has(0x8769)) {                       // Exif IFD
    const ex = ifd(dv.getUint32(ifd0.get(0x8769) + 8, le));
    out.taken = ascii(ex.get(0x9003)) || ascii(ex.get(0x9004));   // DateTimeOriginal, else DateTimeDigitized
    out.offset = ascii(ex.get(0x9011)) || ascii(ex.get(0x9012));  // OffsetTimeOriginal, else OffsetTimeDigitized
  }
  if (!out.taken) out.taken = ascii(ifd0.get(0x0132));             // DateTime (last modified by software)
  if (ifd0.has(0x8825)) {                       // GPS IFD
    const g = ifd(dv.getUint32(ifd0.get(0x8825) + 8, le));
    const lat = dms(g.get(0x0002)), lon = dms(g.get(0x0004));
    if (lat !== null && lon !== null) {
      const sLat = ascii(g.get(0x0001)) === "S" ? -lat : lat;
      const sLon = ascii(g.get(0x0003)) === "W" ? -lon : lon;
      // (0, 0) is what broken GPS writers emit; real photos there are vanishingly rare.
      if (Math.abs(sLat) <= 90 && Math.abs(sLon) <= 180 && !(sLat === 0 && sLon === 0)) { out.lat = sLat; out.lon = sLon; }
    }
    const alt = rational(g.get(0x0006));          // GPSAltitude; GPSAltitudeRef 1 = below sea level
    if (out.lat !== null && alt !== null) out.alt = byte(g.get(0x0005)) === 1 ? -alt : alt;
  }
  if (out.taken && !/^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d/.test(out.taken)) out.taken = null;   // e.g. "0000:00:00 00:00:00" is caught below
  if (out.taken && out.taken.startsWith("0000")) out.taken = null;
  if (out.offset && !/^[+-]\d\d:\d\d$/.test(out.offset)) out.offset = null;
  return out;
}

/**
 * Turns EXIF fields (or the file's modified time) into the two times the app needs:
 *   time: absolute ms since epoch, for ordering;
 *   wallClock: "YYYY-MM-DDTHH:MM:SS" local time where the photo was taken, for display and the time filter.
 * source: "exif" (with time zone), "exif-local" (no time zone: read as this device's time zone), "file" (modified time).
 */
export function photoTime({ taken, offset }, fileModifiedMs) {
  if (taken) {
    const wallClock = taken.slice(0, 19).replace(/^(\d{4}):(\d\d):(\d\d) /, "$1-$2-$3T");
    const time = Date.parse(wallClock + (offset || ""));   // no offset: ECMAScript reads it as local time
    if (Number.isFinite(time)) return { time, wallClock, source: offset ? "exif" : "exif-local" };
  }
  if (Number.isFinite(fileModifiedMs)) return { time: fileModifiedMs, wallClock: localWallClock(fileModifiedMs), source: "file" };
  return { time: null, wallClock: null, source: "none" };
}

function localWallClock(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
