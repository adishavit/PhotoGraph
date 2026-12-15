import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTripHash, decodeTripHash, buildGpx, googleMapsUrl, SHARE } from "../js/share.js";

const stops = [{ lat: 31.78, lon: 35.01 }, { lat: 31.79, lon: 35.05 }, { lat: 40.7128, lon: -74.006 }];
const road = Array.from({ length: 500 }, (_, i) => [31.78 + i * 2e-5, 35.01 + i * 8e-5 + Math.sin(i / 7) * 1e-5]);
const segments = [{ kind: "road", points: road }, { kind: "straight", points: [[31.79, 35.05], [40.7128, -74.006]] }];

test("v4 link: round trip keeps stops exactly and road shape closely", () => {
  const hash = encodeTripHash({ stops, segments });
  assert.match(hash, /^#t=[A-Za-z0-9_-]+$/);
  const t = decodeTripHash(hash);
  assert.equal(t.legacy, false);
  assert.deepEqual(t.stops.map(({ lat, lon }) => ({ lat, lon })), stops);
  assert.deepEqual(t.segments.map(s => s.kind), ["road", "straight"]);
  const close = (p, q) => Math.abs(p[0] - q[0]) <= 5e-6 && Math.abs(p[1] - q[1]) <= 5e-6;   // links store 5 decimals (~1 m)
  assert.ok(close(t.segments[0].points[0], road[0]));
  assert.ok(close(t.segments[0].points.at(-1), road.at(-1)));
  assert.ok(t.segments[0].points.length < road.length);   // simplified
});

test("v4 link: very long trips still fit the length limit", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ lat: 30 + i * 0.01, lon: 35 + (i % 2) * 0.01 }));
  const segs = many.slice(1).map((s, i) => ({ kind: "road", points: Array.from({ length: 400 }, (_, k) => [many[i].lat + k * 2.5e-5, many[i].lon + Math.sin(k) * 1e-4]) }));
  const hash = encodeTripHash({ stops: many, segments: segs });
  assert.ok(hash.length <= SHARE.MAX_HASH_CHARS, String(hash.length));
  assert.equal(decodeTripHash(hash).stops.length, 300);
});

test("v3 links from the original app still open (generated with its own encoder)", () => {
  const v3snapped = "#r=eyJ2IjozLCJzIjoxLCJwIjoie19-YEVheXR0RWNfQG9uQWNeb2tEfntCd25UYmJzb0tpe2hjVV92ZWZNcmpyfWlAIn0";
  const v3fallback = "#r=eyJ2IjozLCJzIjowLCJwIjoie19-YEVheXR0RWNfQG9uQWNeb2tEfntCd25UYmJzb0tpe2hjVV92ZWZNcmpyfWlAIn0";
  const t = decodeTripHash(v3snapped);
  assert.equal(t.legacy, true);
  assert.equal(t.segments[0].kind, "road");
  assert.deepEqual(t.segments[0].points, [[31.77998, 35.00961], [31.78512, 35.02233], [31.7901, 35.04993], [31.7701, 35.15997], [-33.8688, 151.2093], [40.7128, -74.006]]);
  assert.deepEqual(t.stops.map(({ lat, lon }) => ({ lat, lon })), [{ lat: 31.77998, lon: 35.00961 }, { lat: 40.7128, lon: -74.006 }]);
  assert.equal(decodeTripHash(v3fallback).segments[0].kind, "straight");
});

test("malformed links are rejected, not thrown", () => {
  for (const h of ["", "#", "#t=", "#t=!!!", "#t=" + btoa("{\"v\":4}"), "#r=abc", "#x=1", "#t=eyJ2Ijo0LCJzIjoiIiwiZyI6W119"]) {
    assert.equal(decodeTripHash(h), null, h);
  }
});

test("GPX: well-formed shape, escaped names, waypoint times, one segment per gap", () => {
  const st = [{ lat: 1, lon: 2, photos: [{ name: "a&b<c>.jpg", time: Date.UTC(2026, 11, 12, 11, 35, 25) }] }, { lat: 3, lon: 4 }];
  const gpx = buildGpx({ stops: st, segments: [{ to: 1, kind: "road", points: [[1, 2], [2, 3], [3, 4]] }] }, [], { now: new Date(0) });
  assert.match(gpx, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<gpx version="1.1"/);
  assert.ok(gpx.includes("<name>a&amp;b&lt;c&gt;.jpg</name>"));
  assert.ok(gpx.includes("<time>2026-12-12T11:35:25.000Z</time>"));
  assert.equal((gpx.match(/<wpt /g) || []).length, 2);
  assert.equal((gpx.match(/<trkseg>/g) || []).length, 1);
  assert.equal((gpx.match(/<trkpt /g) || []).length, 3);
  // balanced tags
  for (const tag of ["gpx", "trk", "trkseg", "metadata"]) assert.equal((gpx.match(new RegExp(`<${tag}[ >]`, "g")) || []).length, (gpx.match(new RegExp(`</${tag}>`, "g")) || []).length, tag);
});

test("Google Maps: at most 9 waypoints, evenly sampled, ends kept", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ lat: 31 + i / 100, lon: 35 }));
  const u = new URL(googleMapsUrl(many));
  assert.equal(u.searchParams.get("origin"), "31.000000,35.000000");
  assert.equal(u.searchParams.get("destination"), "31.290000,35.000000");
  const way = u.searchParams.get("waypoints").split("|");
  assert.equal(way.length, 9);
  assert.equal(new Set(way).size, 9);
  assert.equal(googleMapsUrl(many.slice(0, 2)).includes("waypoints"), false);
  assert.equal(googleMapsUrl(many.slice(0, 1)), null);
});

test("v4 link: days, place names and same-place gaps survive the round trip", () => {
  const st = [{ lat: 31.78, lon: 35.01 }, { lat: 31.79, lon: 35.05 }, { lat: 31.79001, lon: 35.05001 }, { lat: 31.2, lon: 35.36 }];
  const days = [{ key: "2026-12-10", firstStop: 0, endStop: 2 }, { key: "2026-12-11", firstStop: 2, endStop: 4 }];
  const segs = [{ kind: "road", points: [[31.78, 35.01], [31.785, 35.03], [31.79, 35.05]] }, { kind: "none", points: [] }, { kind: "straight", points: [] }];
  const places = [{ name: "Latrun" }, null, { name: "Hotel \"Zion\" & spa" }, { name: "Ein Bokek" }];
  const t = decodeTripHash(encodeTripHash({ days, stops: st, segments: segs }, places));
  assert.deepEqual(t.days, days);
  assert.deepEqual(t.stops.map(s => s.day), [0, 0, 1, 1]);
  assert.deepEqual(t.segments.map(s => s.kind), ["road", "none", "straight"]);
  assert.deepEqual(t.places.map(p => p && p.name), ["Latrun", null, "Hotel \"Zion\" & spa", "Ein Bokek"]);
  assert.ok(t.segments[0].distance > 3000);
});

test("v4 link: inconsistent day data falls back to one undated day", () => {
  const st = [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }, { lat: 3, lon: 3 }];
  const segs = [{ kind: "straight", points: [] }, { kind: "straight", points: [] }];
  for (const bad of [[{ key: "x", firstStop: 1, endStop: 3 }], [{ key: "2026-01-01", firstStop: 0, endStop: 0 }, { key: "2026-01-02", firstStop: 0, endStop: 3 }]]) {
    const t = decodeTripHash(encodeTripHash({ days: bad, stops: st, segments: segs }));
    assert.deepEqual(t.days, [{ key: null, firstStop: 0, endStop: 3 }]);
  }
});

test("v4 link: names are dropped before road detail when the link is too long", () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ lat: 30 + i * 0.01, lon: 35 }));
  const segs = many.slice(1).map((s, i) => ({ kind: "road", points: [[many[i].lat, 35], [many[i].lat + 0.005, 35.002], [s.lat, 35]] }));
  const places = many.map((_, i) => ({ name: "A rather long place name number " + i }));
  const t = decodeTripHash(encodeTripHash({ stops: many, segments: segs }, places));
  assert.equal(t.places.every(p => p === null), true);
  assert.equal(t.segments[0].kind, "road");
});

test("GPX: one track per day, same-place gaps skipped, place names as descriptions", () => {
  const st = [{ lat: 1, lon: 1, photos: [{ name: "a.jpg", time: 0 }] }, { lat: 2, lon: 2, photos: [{ name: "b.jpg", time: 1 }] },
              { lat: 2, lon: 2, photos: [{ name: "c.jpg", time: 2 }] }, { lat: 3, lon: 3, photos: [{ name: "d.jpg", time: 3 }] }];
  const days = [{ key: "2026-12-10", firstStop: 0, endStop: 2 }, { key: "2026-12-11", firstStop: 2, endStop: 4 }];
  const segs = [{ from: 0, to: 1, kind: "road", points: [[1, 1], [2, 2]] }, { from: 1, to: 2, kind: "none", points: [[2, 2], [2, 2]] }, { from: 2, to: 3, kind: "straight", points: [[2, 2], [3, 3]] }];
  const gpx = buildGpx({ days, stops: st, segments: segs }, [{ name: "Home" }]);
  assert.deepEqual([...gpx.matchAll(/<trk>\s*<name>([^<]*)<\/name>/g)].map(m => m[1]), ["Day 1 · 2026-12-10", "Day 2 · 2026-12-11"]);
  assert.equal((gpx.match(/<trkseg>/g) || []).length, 2);
  assert.ok(gpx.includes("<name>a.jpg</name><desc>Home</desc>"));
});
