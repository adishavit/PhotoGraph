import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTripHash, decodeTripHash, buildGpx, googleMapsUrl, SHARE } from "../js/share.js";

const stops = [{ lat: 31.78, lon: 35.01 }, { lat: 31.79, lon: 35.05 }, { lat: 40.7128, lon: -74.006 }];
const road = Array.from({ length: 500 }, (_, i) => [31.78 + i * 2e-5, 35.01 + i * 8e-5 + Math.sin(i / 7) * 1e-5]);
const segments = [{ kind: "road", points: road }, { kind: "straight", points: [[31.79, 35.05], [40.7128, -74.006]] }];

test("v4 link: round trip keeps stops exactly and road shape closely", () => {
  const hash = encodeTripHash(stops, segments);
  assert.match(hash, /^#t=[A-Za-z0-9_-]+$/);
  const t = decodeTripHash(hash);
  assert.equal(t.legacy, false);
  assert.deepEqual(t.stops, stops);
  assert.deepEqual(t.segments.map(s => s.kind), ["road", "straight"]);
  const close = (p, q) => Math.abs(p[0] - q[0]) <= 5e-6 && Math.abs(p[1] - q[1]) <= 5e-6;   // links store 5 decimals (~1 m)
  assert.ok(close(t.segments[0].points[0], road[0]));
  assert.ok(close(t.segments[0].points.at(-1), road.at(-1)));
  assert.ok(t.segments[0].points.length < road.length);   // simplified
});

test("v4 link: very long trips still fit the length limit", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ lat: 30 + i * 0.01, lon: 35 + (i % 2) * 0.01 }));
  const segs = many.slice(1).map((s, i) => ({ kind: "road", points: Array.from({ length: 400 }, (_, k) => [many[i].lat + k * 2.5e-5, many[i].lon + Math.sin(k) * 1e-4]) }));
  const hash = encodeTripHash(many, segs);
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
  assert.deepEqual(t.stops, [{ lat: 31.77998, lon: 35.00961 }, { lat: 40.7128, lon: -74.006 }]);
  assert.equal(decodeTripHash(v3fallback).segments[0].kind, "straight");
});

test("malformed links are rejected, not thrown", () => {
  for (const h of ["", "#", "#t=", "#t=!!!", "#t=" + btoa("{\"v\":4}"), "#r=abc", "#x=1", "#t=eyJ2Ijo0LCJzIjoiIiwiZyI6W119"]) {
    assert.equal(decodeTripHash(h), null, h);
  }
});

test("GPX: well-formed shape, escaped names, waypoint times, one segment per gap", () => {
  const st = [{ lat: 1, lon: 2, photos: [{ name: "a&b<c>.jpg", time: Date.UTC(2026, 11, 12, 11, 35, 25) }] }, { lat: 3, lon: 4 }];
  const gpx = buildGpx(st, [{ kind: "road", points: [[1, 2], [2, 3], [3, 4]] }], { now: new Date(0) });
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
