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

test("classifyGaps: a gap to or from a photo taken in the air is a jump, however slow; a mountain road is not", () => {
  const A = (name, lat, lon, iso, alt) => ({ ...P(name, lat, lon, iso), alt });
  const stops = groupStops([
    A("airport", 32.0055, 34.8854, "2026-12-12T08:00:00Z", 40),
    A("window", 34.5000, 31.0000, "2026-12-12T12:00:00Z", 10_668),   // 4 h later, ~430 km: slow, but from the air
    A("landed", 37.9364, 23.9445, "2026-12-12T20:00:00Z", 30),
    A("pass", 37.9800, 23.7000, "2026-12-12T23:00:00Z", 3_200),      // a high road: still driven
  ]);
  assert.deepEqual(classifyGaps(stops).map(g => g.kind), ["jump", "jump", "route"]);
});

import { tripDay, buildTrip } from "../js/trip.js";

test("tripDay: a day runs 04:00 to 04:00 local time", () => {
  assert.equal(tripDay("2026-12-10T04:00:00"), "2026-12-10");
  assert.equal(tripDay("2026-12-11T03:59:59"), "2026-12-10");
  assert.equal(tripDay("2026-12-11T00:30:00"), "2026-12-10");
  assert.equal(tripDay("2026-01-01T02:00:00"), "2025-12-31");   // across a year
  assert.equal(tripDay("2026-03-01T01:00:00"), "2026-02-28");   // across a month
  assert.equal(tripDay(null), null);
});

test("buildTrip: days, per-day stops, overnight gap belongs to the next day, hotel night is 'same'", () => {
  const W = (name, lat, lon, wall, off = "+02:00") => ({ name, lat, lon, wallClock: wall, time: Date.parse(wall + off) });
  const t = buildTrip([
    W("a", 31.7767, 35.2345, "2026-12-10T09:00:00"),
    W("hotel-night", 31.7800, 35.2200, "2026-12-11T01:30:00"),   // after midnight: still day 1
    W("hotel-morning", 31.78001, 35.22001, "2026-12-11T08:00:00"),
    W("deadsea", 31.2003, 35.3628, "2026-12-11T12:00:00"),
  ]);
  assert.deepEqual(t.days.map(d => [d.key, d.firstStop, d.endStop]), [["2026-12-10", 0, 2], ["2026-12-11", 2, 4]]);
  assert.deepEqual(t.stops.map(s => s.day), [0, 0, 1, 1]);
  assert.deepEqual(t.gaps.map(g => [g.kind, g.day]), [["route", 0], ["same", 1], ["route", 1]]);
});

test("buildTrip: after a westward flight the local date repeats: stays on the same day, never goes back", () => {
  const W = (name, lat, lon, wall, off) => ({ name, lat, lon, wallClock: wall, time: Date.parse(wall + off) });
  const t = buildTrip([
    W("tlv", 32.0853, 34.7818, "2026-12-11T09:00:00", "+02:00"),
    W("nyc", 40.7128, -74.006, "2026-12-11T05:00:00", "-05:00"),   // later in absolute time, earlier local clock
    W("nyc2", 40.75, -73.98, "2026-12-12T10:00:00", "-05:00"),
  ]);
  assert.deepEqual(t.days.map(d => d.key), ["2026-12-11", "2026-12-12"]);
  assert.deepEqual(t.days.map(d => d.photos.map(p => p.name)), [["tlv", "nyc"], ["nyc2"]]);
});
