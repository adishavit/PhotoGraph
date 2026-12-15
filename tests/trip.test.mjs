import { test } from "node:test";
import assert from "node:assert/strict";
import { filterByTime, sortByTime, groupStops, classifyGaps } from "../js/trip.js";

const P = (name, lat, lon, iso, wall) => ({ name, lat, lon, time: iso ? Date.parse(iso) : null, wallClock: wall ?? (iso ? iso.slice(0, 19) : null) });

test("filterByTime: wall-clock bounds, end minute inclusive, untimed photos dropped only when filtering", () => {
  const ps = [P("a", 0, 0, "2026-12-12T10:00:00Z"), P("b", 0, 0, "2026-12-12T12:30:59Z"), P("c", 0, 0, "2026-12-12T12:31:00Z"), P("d", 0, 0, null)];
  assert.deepEqual(filterByTime(ps, "", "").map(p => p.name), ["a", "b", "c", "d"]);
  assert.deepEqual(filterByTime(ps, "2026-12-12T11:00", "2026-12-12T12:30").map(p => p.name), ["b"]);
  assert.deepEqual(filterByTime(ps, "2026-12-12T12:31", "").map(p => p.name), ["c"]);
});

test("sortByTime: absolute order across time zones, untimed last, stable", () => {
  // b is later by wall clock but earlier in absolute time
  const a = P("a", 0, 0, "2026-12-12T10:00:00Z", "2026-12-12T12:00:00");
  const b = P("b", 0, 0, "2026-12-12T09:00:00Z", "2026-12-12T13:00:00");
  const c = P("c", 0, 0, null), d = P("d", 0, 0, null);
  assert.deepEqual(sortByTime([c, a, d, b]).map(p => p.name), ["b", "a", "c", "d"]);
});

test("groupStops: consecutive nearby photos merge; revisits stay separate", () => {
  const ps = [P("1", 31.78, 35.01, "2026-12-12T10:00:00Z"), P("2", 31.78005, 35.01005, "2026-12-12T10:01:00Z"),
              P("3", 31.79, 35.05, "2026-12-12T11:00:00Z"), P("4", 31.78, 35.01, "2026-12-12T12:00:00Z")];
  const s = groupStops(ps);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0].photos.map(p => p.name), ["1", "2"]);
  assert.equal(s[2].photos[0].name, "4");
});

test("classifyGaps: a flight is a jump; a drive and an untimed gap are routed", () => {
  const stops = groupStops([
    P("tlv", 32.0853, 34.7818, "2026-12-12T08:00:00Z"),
    P("jlm", 31.7683, 35.2137, "2026-12-12T09:30:00Z"),     // 54 km in 1.5 h: drive
    P("nyc", 40.7128, -74.006, "2026-12-12T22:00:00Z"),     // 9,000+ km in 12.5 h: flight
    P("bos", 42.3601, -71.0589, null),                      // no time: can't tell, route it
  ]);
  const g = classifyGaps(stops);
  assert.deepEqual(g.map(x => x.kind), ["route", "jump", "route"]);
  assert.equal(g[2].seconds, null);
  assert.ok(Math.abs(g[0].dist - 53_800) < 300);
});
