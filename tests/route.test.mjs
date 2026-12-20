import { test } from "node:test";
import assert from "node:assert/strict";
import { routeGaps, clearRouteCache, ROUTE } from "../js/route.js";
import { classifyGaps, groupStops } from "../js/trip.js";
import { encodePolyline, distance } from "../js/geo.js";

class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

// Fake OSRM: each leg is a dog-leg via a point offset from the midpoint, split into two steps.
// opts.noRoute(a, b) -> true makes any request containing that leg answer NoRoute (HTTP 400), like OSRM.
// opts.legFactor scales reported leg distances (to simulate detours).
// opts.unroutable(a, b) -> true: like OSRM for stops that no road joins: NoSegment when snapping is limited by
//   radiuses, otherwise "Ok" with the stop teleported onto a far road. opts.legDuration(a, b) -> seconds.
function fakeOsrm(opts = {}) {
  const calls = [];
  const fetchFn = async url => {
    calls.push(url);
    if (opts.fail?.(calls.length)) {
      const f = opts.fail(calls.length);
      if (f === "network") throw new TypeError("Failed to fetch");
      return { status: f, json: async () => ({ message: "busy" }) };
    }
    const coords = new URL(url).pathname.split("/").pop().split(";").map(s => s.split(",").map(Number)).map(([lon, lat]) => [lat, lon]);
    const legs = [];
    for (let i = 0; i + 1 < coords.length; i++) {
      const a = coords[i], b = coords[i + 1];
      if (opts.noRoute?.(a, b)) return { status: 400, json: async () => ({ code: "NoRoute", message: "Impossible route" }) };
      if (opts.unroutable?.(a, b) && url.includes("radiuses=")) return { status: 400, json: async () => ({ code: "NoSegment", message: "Could not find a matching segment" }) };
      const mid = [(a[0] + b[0]) / 2 + 0.001, (a[1] + b[1]) / 2];
      const d = (distance(a, mid) + distance(mid, b)) * (opts.legFactor?.(a, b) ?? 1);
      legs.push({ distance: d, duration: opts.legDuration?.(a, b) ?? d / 20, steps: [{ geometry: encodePolyline([a, mid], 6) }, { geometry: encodePolyline([mid, b], 6) }, { geometry: encodePolyline([b, b], 6) }] });
    }
    return { status: 200, json: async () => ({ code: "Ok", routes: [{ legs }], waypoints: [] }) };
  };
  return { fetchFn, calls };
}

const S = (lat, lon, t) => ({ name: `${lat},${lon}`, lat, lon, time: t == null ? null : Date.parse(t) });
const trip = list => { const stops = groupStops(list); return { stops, gaps: classifyGaps(stops) }; };
const noSleep = async () => {};

test("routes all gaps in one request, joins steps without duplicates, starts and ends at the photos", async () => {
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05), S(31.77, 35.16)]);
  const osrm = fakeOsrm(), storage = new MemStorage();
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage, sleep: noSleep });
  assert.equal(osrm.calls.length, 1);
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "routed"], ["road", "routed"]]);
  assert.equal(segs[0].points.length, 5);   // photo, a(snapped), mid, b(snapped), photo: step duplicates removed
  assert.deepEqual(segs[0].points[0], [31.78, 35.01]);
  assert.deepEqual(segs[1].points.at(-1), [31.77, 35.16]);
  assert.equal(storage.length, 2);

  const again = fakeOsrm();
  const cached = await routeGaps(stops, gaps, { fetchFn: again.fetchFn, storage, sleep: noSleep });
  assert.equal(again.calls.length, 0);
  assert.deepEqual(cached.map(s => s.reason), ["cached", "cached"]);
  assert.deepEqual(cached[0].points.map(p => p.map(v => +v.toFixed(5))), segs[0].points.map(p => p.map(v => +v.toFixed(5))));
});

test("a gap with no road route is isolated by splitting; the others still get roads", async () => {
  const pts = [S(31.78, 35.01), S(31.79, 35.05), S(31.77, 35.16), S(31.80, 35.20), S(31.81, 35.25)];
  const { stops, gaps } = trip(pts);
  const osrm = fakeOsrm({ noRoute: (a, b) => a[1] === 35.16 && b[1] === 35.2 });   // gap 3 (index 2) is an island crossing
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: new MemStorage(), sleep: noSleep });
  assert.deepEqual(segs.map(s => s.kind), ["road", "road", "straight", "road"]);
  assert.equal(segs[2].reason, "no-route");
  assert.ok(osrm.calls.length <= 5, String(osrm.calls.length));   // 1 + halves (2) + quarter splits (2)
});

test("an implausibly long road leg becomes a straight line", async () => {
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05), S(31.77, 35.16)]);
  const osrm = fakeOsrm({ legFactor: a => a[1] === 35.05 ? 40 : 1 });   // second leg: 40x longer than drawn
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: new MemStorage(), sleep: noSleep });
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "routed"], ["straight", "detour"]]);
});

test("network failure: every gap in the run is straight, no split, no cache entry", async () => {
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05), S(31.77, 35.16)]);
  const osrm = fakeOsrm({ fail: () => "network" }), storage = new MemStorage();
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage, sleep: noSleep });
  assert.deepEqual(segs.map(s => s.reason), ["unavailable", "unavailable"]);
  assert.equal(osrm.calls.length, ROUTE.RETRIES + 1);
  assert.equal(storage.length, 0);
});

test("HTTP 429 is retried", async () => {
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05)]);
  const osrm = fakeOsrm({ fail: n => n === 1 ? 429 : null });
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: null, sleep: noSleep });
  assert.equal(osrm.calls.length, 2);
  assert.equal(segs[0].kind, "road");
});

test("jumps are never requested and split the runs", async () => {
  const { stops, gaps } = trip([
    S(32.0853, 34.7818, "2026-12-12T08:00:00Z"), S(31.7683, 35.2137, "2026-12-12T09:30:00Z"),
    S(40.7128, -74.006, "2026-12-12T22:00:00Z"), S(40.75, -73.98, "2026-12-12T23:00:00Z")]);
  const osrm = fakeOsrm();
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: null, sleep: noSleep });
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "routed"], ["straight", "jump"], ["road", "routed"]]);
  assert.equal(osrm.calls.length, 2);
  assert.ok(!osrm.calls.some(u => u.includes("-74.006000,40.712800") && u.includes("35.213700,31.768300")));
});

test("long trips are split into requests of at most MAX_WAYPOINTS stops, rate-limited", async () => {
  const pts = Array.from({ length: 120 }, (_, i) => S(31 + i * 0.01, 35));
  const { stops, gaps } = trip(pts);
  const osrm = fakeOsrm(), waits = [];
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: null, sleep: async ms => { waits.push(ms); } });
  assert.equal(segs.length, 119);
  assert.ok(segs.every(s => s.kind === "road"));
  assert.equal(osrm.calls.length, 3);   // 49 + 49 + 21 gaps
  for (const u of osrm.calls) assert.ok(new URL(u).pathname.split("/").pop().split(";").length <= ROUTE.MAX_WAYPOINTS);
  assert.ok(waits.length >= 2 && waits.every(ms => ms > 0 && ms <= ROUTE.MIN_INTERVAL_MS));
});

test("snapping is limited: every stop gets a radius, and stops no road joins (JFK, then London) are drawn straight", async () => {
  const { stops, gaps } = trip([S(40.64, -73.78), S(40.75, -73.98), S(51.47, -0.45), S(51.50, -0.12)]);   // untimed: routed
  const osrm = fakeOsrm({ unroutable: (a, b) => (a[1] < -30) !== (b[1] < -30) });
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: new MemStorage(), sleep: noSleep });
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "routed"], ["straight", "no-route"], ["road", "routed"]]);
  for (const u of osrm.calls) {
    const n = new URL(u).pathname.split("/").pop().split(";").length;
    assert.equal(new URL(u).searchParams.get("radiuses"), Array(n).fill(ROUTE.SNAP_RADIUS_M).join(";"));
  }
});

test("a long gap the photos' times are too short to drive is a jump, also from the cache", async () => {
  const H = 3_600_000, t0 = Date.parse("2026-12-12T08:00:00Z");
  const at = hours => [S(40.64, -73.78, new Date(t0).toISOString()), S(41.98, -87.90, new Date(t0 + hours * H).toISOString())];
  const legDuration = () => 15.6 * 3600;   // JFK -> O'Hare by road
  const storage = new MemStorage();

  // 7 h between the photos: 170 km/h on average, under JUMP_MIN_KMH, so it is routed; but the drive takes 15.6 h
  let t = trip(at(7));
  assert.equal(t.gaps[0].kind, "route");
  let segs = await routeGaps(t.stops, t.gaps, { fetchFn: fakeOsrm({ legDuration }).fetchFn, storage, sleep: noSleep });
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["straight", "jump"]]);

  // 20 h: drivable. Served from the cache this time (the road is cached; only the verdict depends on the times)
  t = trip(at(20));
  const again = fakeOsrm({ legDuration });
  segs = await routeGaps(t.stops, t.gaps, { fetchFn: again.fetchFn, storage, sleep: noSleep });
  assert.equal(again.calls.length, 0);
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "cached"]]);

  // a short gap is never judged by driving time (city traffic, clock differences)
  t = trip([S(31.78, 35.01, "2026-12-12T08:00:00Z"), S(31.79, 35.05, "2026-12-12T08:02:00Z")]);
  segs = await routeGaps(t.stops, t.gaps, { fetchFn: fakeOsrm({ legDuration: () => 3600 }).fetchFn, storage: null, sleep: noSleep });
  assert.equal(segs[0].kind, "road");
});

test("route cache entries from v1 (which may hold teleported roads) are removed", async () => {
  const s = new MemStorage();
  s.setItem("pg.route.v1:1,2;3,4", '{"k":"r"}'); s.setItem("pg.places.v1:x", "keep");
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05)]);
  await routeGaps(stops, gaps, { fetchFn: fakeOsrm().fetchFn, storage: s, sleep: noSleep });
  assert.ok(![...s.m.keys()].some(k => k.startsWith("pg.route.v1:")));
  assert.ok(s.m.has("pg.places.v1:x"));
  assert.ok([...s.m.keys()].some(k => k.startsWith(ROUTE.CACHE_PREFIX)));
});

test("a removed gap is never requested, draws nothing, and splits the runs", async () => {
  const { stops, gaps } = trip([S(31.78, 35.01), S(31.79, 35.05), S(31.77, 35.16), S(31.80, 35.20)]);
  gaps[1].kind = "removed";
  const osrm = fakeOsrm();
  const segs = await routeGaps(stops, gaps, { fetchFn: osrm.fetchFn, storage: null, sleep: noSleep });
  assert.deepEqual(segs.map(s => [s.kind, s.reason]), [["road", "routed"], ["none", "removed"], ["road", "routed"]]);
  assert.equal(osrm.calls.length, 2);
});

test("clearRouteCache removes only route entries", () => {
  const s = new MemStorage();
  s.setItem(ROUTE.CACHE_PREFIX + "x", "1"); s.setItem("other", "2");
  clearRouteCache(s);
  assert.deepEqual([...s.m.keys()], ["other"]);
});
