import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readExif, photoTime } from "../js/exif.js";

const fx = name => new Blob([readFileSync(new URL("fixtures/" + name, import.meta.url))]);
const near = (a, b) => Math.abs(a - b) < 1e-6;

test("JPEG with GPS (big-endian), north/east", async () => {
  const r = await readExif(fx("jpeg_gps_telaviv.jpg"));
  assert.ok(near(r.lat, 32.0853) && near(r.lon, 34.7818), JSON.stringify(r));
  assert.equal(r.taken, "2025:12:16 10:00:00");
  assert.equal(r.offset, "+03:00");
});

test("GPS altitude: from a plane, below sea level, and absent", async () => {
  assert.ok(near((await readExif(fx("jpeg_gps_inflight.jpg"))).alt, 10668.4));
  assert.ok(near((await readExif(fx("jpeg_gps_deadsea.jpg"))).alt, -430));
  assert.equal((await readExif(fx("jpeg_gps_telaviv.jpg"))).alt, null);
});

test("JPEG with GPS, west longitude is negative", async () => {
  const r = await readExif(fx("jpeg_gps_newyork.jpg"));
  assert.ok(near(r.lat, 40.7128) && near(r.lon, -74.006), JSON.stringify(r));
});

test("JPEG with little-endian EXIF", async () => {
  const r = await readExif(fx("le_tokyo.jpg"));
  assert.ok(near(r.lat, 35 + 41 / 60 + 22.8 / 3600) && near(r.lon, 139 + 41 / 60 + 30.36 / 3600), JSON.stringify(r));
  assert.equal(r.taken, "2025:12:16 08:15:00");
  assert.equal(r.offset, "+09:00");
});

test("HEIC with GPS and iloc base_offset (exifr 7.1.3 fails on this one), south latitude", async () => {
  const r = await readExif(fx("heic_gps_sydney.heic"));
  assert.ok(near(r.lat, -33.8688) && near(r.lon, 151.2093), JSON.stringify(r));
  assert.equal(r.offset, "+11:00");
});

test("EXIF without GPS, and files without EXIF", async () => {
  for (const f of ["jpeg_exif_nogps.jpg", "heic_nogps.heic"]) {
    const r = await readExif(fx(f));
    assert.equal(r.lat, null); assert.equal(r.hasExif, true); assert.equal(r.taken, "2025:12:16 10:00:00");
  }
  for (const f of ["jpeg_noexif.jpg", "png_plain.png"]) {
    const r = await readExif(fx(f));
    assert.deepEqual(r, { lat: null, lon: null, alt: null, taken: null, offset: null, hasExif: false });
  }
  const text = await readExif(new Blob(["Exif\0\0 not a TIFF header at all"]));
  assert.equal(text.hasExif, false);
});

test("EXIF block beyond the first 256 KB is still found", async () => {
  const pad = new Uint8Array(300 * 1024);   // zeros: no EXIF prefix
  const r = await readExif(new Blob([pad, readFileSync(new URL("fixtures/le_tokyo.jpg", import.meta.url))]));
  assert.ok(near(r.lat, 35 + 41 / 60 + 22.8 / 3600));
});

test("photoTime: with time zone, without, and file-time fallback", () => {
  const a = photoTime({ taken: "2026:12:12 13:35:25", offset: "+02:00" }, 0);
  assert.deepEqual(a, { time: Date.parse("2026-12-12T11:35:25Z"), wallClock: "2026-12-12T13:35:25", source: "exif" });
  const b = photoTime({ taken: "2026:12:12 13:35:25", offset: null }, 0);
  assert.equal(b.source, "exif-local");
  assert.equal(b.time, new Date(2026, 11, 12, 13, 35, 25).getTime());   // read in this device's time zone
  const c = photoTime({ taken: null, offset: null }, Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(c.source, "file");
  assert.equal(c.time, Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.match(c.wallClock, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
  assert.deepEqual(photoTime({ taken: null }, NaN), { time: null, wallClock: null, source: "none" });
});
