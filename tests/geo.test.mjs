import { test } from "node:test";
import assert from "node:assert/strict";
import { distance, pathLength, simplify, encodePolyline, decodePolyline } from "../js/geo.js";

test("distance: known city pair within 0.5%", () => {
  // Tel Aviv -> Jerusalem centres, ~54 km great-circle
  const d = distance([32.0853, 34.7818], [31.7683, 35.2137]);
  assert.ok(Math.abs(d - 53_800) < 300, String(d));
  assert.equal(distance([10, 10], [10, 10]), 0);
});

test("polyline: Google's reference example (precision 5)", () => {
  // From Google's Encoded Polyline Algorithm documentation
  const pts = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]];
  assert.equal(encodePolyline(pts), "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.deepEqual(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), pts);
});

test("polyline: round trip at precision 6, all hemispheres and the antimeridian", () => {
  const pts = [[-33.868812, 151.209295], [40.712776, -74.005974], [0, 0], [89.999999, 179.999999], [-89.999999, -179.999999]];
  const back = decodePolyline(encodePolyline(pts, 6), 6);
  back.forEach((p, i) => { assert.ok(Math.abs(p[0] - pts[i][0]) < 1e-9); assert.ok(Math.abs(p[1] - pts[i][1]) < 1e-9); });
});

test("polyline: malformed input throws", () => {
  assert.throws(() => decodePolyline("_p~iF~ps|U_"));       // truncated
  assert.throws(() => decodePolyline("ab\u0001"));          // invalid character
});

test("simplify: drops collinear points, keeps corners and ends", () => {
  const line = [[0, 0], [0, 0.001], [0, 0.002], [0.001, 0.002], [0.002, 0.002]];
  assert.deepEqual(simplify(line, 1), [[0, 0], [0, 0.002], [0.002, 0.002]]);
  assert.deepEqual(simplify(line.slice(0, 2), 1), line.slice(0, 2));
});

test("simplify: long track without stack overflow, error bounded by tolerance", () => {
  const pts = Array.from({ length: 200_000 }, (_, i) => [31 + i * 1e-6, 35 + Math.sin(i / 500) * 1e-3]);
  const s = simplify(pts, 5);
  assert.ok(s.length < pts.length / 50, String(s.length));
  assert.deepEqual(s[0], pts[0]);
  assert.deepEqual(s[s.length - 1], pts[pts.length - 1]);
  assert.ok(Math.abs(pathLength(s) - pathLength(pts)) / pathLength(pts) < 0.01);
});
