import { test } from "node:test";
import assert from "node:assert/strict";
import { daySummary, formatStay, formatKm, formatDate, stopName, dayColor, DAY_COLORS } from "../js/days.js";
import { buildTrip } from "../js/trip.js";

const W = (name, lat, lon, wall) => ({ name, lat, lon, wallClock: wall, time: Date.parse(wall + "+02:00") });
const trip = buildTrip([
  W("a1", 31.7767, 35.2345, "2026-12-10T09:00:00"), W("a2", 31.77671, 35.23451, "2026-12-10T10:30:00"),
  W("b", 31.7800, 35.2200, "2026-12-10T21:00:00"),
  W("c", 31.7810, 35.2210, "2026-12-11T08:00:00"),       // 150 m from b: night at b
  W("d", 31.2003, 35.3628, "2026-12-11T12:00:00"),
]);
trip.segments = trip.gaps.map(g => ({ from: g.from, to: g.to, kind: g.kind === "same" ? "none" : "road", reason: "routed", distance: 1000 * (g.to + 1), points: [] }));

test("daySummary: names, counts, distances, times and the night", () => {
  const places = [{ name: "Western Wall" }, { name: "Hotel" }];
  const d1 = daySummary(trip, 0, places), d2 = daySummary(trip, 1, places);
  assert.deepEqual({ ...d1 }, { number: 1, key: "2026-12-10", from: "Western Wall", to: "Hotel", places: 2, photos: 3, roadM: 2000, jumpM: 0,
    start: "2026-12-10T09:00:00", end: "2026-12-10T21:00:00", night: "Hotel" });
  assert.equal(d2.from, "Place 1");   // unnamed: numbered within its day
  assert.equal(d2.roadM, 3000 + 4000);  // the overnight gap counts on the next day
  assert.equal(d2.night, null);        // last day
  assert.equal(stopName(trip, 3, places), "Place 2");
});

test("formatters", () => {
  assert.equal(formatStay(4 * 60_000), "");
  assert.equal(formatStay(45 * 60_000), "45 min");
  assert.equal(formatStay(120 * 60_000), "2 h");
  assert.equal(formatStay(130 * 60_000), "2 h 10 min");
  assert.equal(formatStay(null), "");
  assert.equal(formatKm(9_449), "9.4 km");
  assert.equal(formatKm(9_222_800), "9,223 km");
  assert.equal(formatDate("2026-12-11", "en-GB"), "Fri 11 Dec");
  assert.equal(formatDate(null), "Undated");
});

test("day colours: fixed order, 8 slots, light and dark", () => {
  assert.equal(dayColor(0), DAY_COLORS.light[0]);
  assert.equal(dayColor(9, true), DAY_COLORS.dark[1]);
  assert.equal(new Set(DAY_COLORS.light).size, 8);
});
