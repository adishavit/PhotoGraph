import { test } from "node:test";
import assert from "node:assert/strict";
import { describePlace, lookupPlaces, PLACES } from "../js/places.js";

// A real response (Western Wall, 2026-12-15), trimmed
const WALL = { category: "amenity", type: "place_of_worship", name: "הכותל המערבי", display_name: "הכותל המערבי, ...",
  address: { amenity: "הכותל המערבי", road: "x", neighbourhood: "הרובע היהודי", suburb: "העיר העתיקה", city: "ירושלים | القدس", country: "ישראל" } };

test("describePlace: name, readable type, area; generic types hidden; nothing at sea", () => {
  assert.deepEqual(describePlace(WALL), { name: "הכותל המערבי", type: "place of worship", area: WALL.address.city });
  // unnamed or numbered small features: named after the town/area instead (real cases near Latrun and Masada)
  assert.deepEqual(describePlace({ category: "amenity", type: "toilets", name: "", address: { toilets: "23", city: "Mateh Binyamin Regional Council" } }),
    { name: "Mateh Binyamin Regional Council", type: null, area: null });
  // Israeli regional councils come back as "city": the village inside them is the better area (real case, Ein Bokek)
  assert.deepEqual(describePlace({ category: "amenity", type: "theatre", name: "Amphitheater",
    address: { amenity: "Amphitheater", road: "Dead Sea Road", village: "Ein Bokek", city: "Tamar Regional Council" } }),
    { name: "Amphitheater", type: "theatre", area: "Ein Bokek" });
  assert.deepEqual(describePlace({ category: "highway", type: "trunk", name: "3", address: { road: "3", town: "Latrun" } }),
    { name: "Latrun", type: null, area: null });
  assert.deepEqual(describePlace({ category: "building", type: "yes", name: "", address: { house_number: "5", road: "Jaffa Road" } }),
    { name: "Jaffa Road", type: null, area: null });
  // a named street keeps its name, with the town as area and no type
  assert.deepEqual(describePlace({ category: "highway", type: "tertiary", name: "Arlosoroff", address: { road: "Arlosoroff", city: "Tel Aviv" } }),
    { name: "Arlosoroff", type: null, area: "Tel Aviv" });
  assert.deepEqual(describePlace({ category: "place", type: "village", name: "Ein Bokek", address: { village: "Ein Bokek" } }),
    { name: "Ein Bokek", type: null, area: null });
  assert.equal(describePlace({ error: "Unable to geocode" }), null);
  assert.equal(describePlace(null), null);
});

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
}

test("lookupPlaces: one request per distinct place, rate-limited, cached across calls, misses not cached", async () => {
  const calls = [], waits = [];
  const fetchFn = async url => {
    calls.push(url);
    const lat = +new URL(url).searchParams.get("lat");
    if (lat === 3) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => lat === 2 ? { error: "Unable to geocode" } : WALL };
  };
  const stops = [{ lat: 1, lon: 1 }, { lat: 1.00001, lon: 1.00001 }, { lat: 2, lon: 2 }, { lat: 3, lon: 3 }];
  const storage = new MemStorage(), got = [];
  await lookupPlaces(stops, { fetchFn, storage, language: "en-GB,he", sleep: async ms => { waits.push(ms); }, onPlace: (i, p) => got.push([i, p && p.name]) });
  assert.equal(calls.length, 3);   // stops 0 and 1 share a rounded position
  assert.ok(calls[0].startsWith(PLACES.BASE_URL + "/reverse?format=jsonv2"));
  assert.equal(new URL(calls[0]).searchParams.get("accept-language"), "en-GB,he");
  assert.deepEqual(got, [[0, "הכותל המערבי"], [1, "הכותל המערבי"], [2, null]]);   // 3 failed: not reported
  assert.ok(waits.length >= 1 && waits.every(ms => ms > 0 && ms <= PLACES.MIN_INTERVAL_MS));

  const calls2 = [], got2 = [];
  await lookupPlaces(stops, { fetchFn: async u => { calls2.push(u); return { ok: false, status: 503, json: async () => ({}) }; }, storage, language: "en-GB,he", sleep: async () => {}, onPlace: (i, p) => got2.push(i) });
  assert.deepEqual(got2, [0, 1, 2]);   // from the cache, including "nothing here"
  assert.equal(calls2.length, 1);      // only the failed one is asked again
  const calls3 = [];
  await lookupPlaces(stops.slice(0, 1), { fetchFn: async u => { calls3.push(u); return { ok: true, json: async () => WALL }; }, storage, language: "fr", sleep: async () => {} });
  assert.equal(calls3.length, 1);      // another language: not from the cache
});

test("lookupPlaces: stops after repeated failures, and when cancelled", async () => {
  let n = 0;
  const failing = async () => { n++; throw new TypeError("Failed to fetch"); };
  const stops = Array.from({ length: 10 }, (_, i) => ({ lat: i, lon: i }));
  await lookupPlaces(stops, { fetchFn: failing, storage: null, sleep: async () => {} });
  assert.equal(n, PLACES.MAX_CONSECUTIVE_FAILURES);
  let m = 0;
  await lookupPlaces(stops, { fetchFn: async () => { m++; return { ok: true, json: async () => WALL }; }, storage: null, sleep: async () => {}, isCancelled: () => m >= 2 });
  assert.equal(m, 2);
});
