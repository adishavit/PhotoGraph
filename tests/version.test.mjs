import { test } from "node:test";
import assert from "node:assert/strict";
import { versionLabel, parseDocumentLastModified, deployedTime, isNewer } from "../js/version.js";

test("versionLabel: UTC date and time of the deploy", () => {
  assert.equal(versionLabel(Date.parse("Tue, 15 Dec 2026 12:20:59 GMT")), "2026.12.15-1220");
  assert.equal(versionLabel(NaN), null);
});

test("parseDocumentLastModified: device-local MM/DD/YYYY hh:mm:ss", () => {
  assert.equal(parseDocumentLastModified("12/15/2026 14:20:59"), new Date(2026, 11, 15, 14, 20, 59).getTime());
  assert.ok(Number.isNaN(parseDocumentLastModified("")));
});

test("deployedTime: HEAD past the cache; NaN when offline or without the header", async () => {
  const calls = [];
  const ok = async (url, opts) => { calls.push([url, opts]); return { ok: true, headers: new Map([["last-modified", "Sun, 20 Dec 2026 07:45:00 GMT"]]) }; };
  assert.equal(await deployedTime("/PhotoGraph/", ok), Date.parse("2026-12-20T07:45:00Z"));
  assert.deepEqual(calls[0], ["/PhotoGraph/", { method: "HEAD", cache: "no-store" }]);
  assert.ok(Number.isNaN(await deployedTime("/", async () => { throw new TypeError("offline"); })));
  assert.ok(Number.isNaN(await deployedTime("/", async () => ({ ok: true, headers: new Map() }))));
  assert.ok(Number.isNaN(await deployedTime("/", async () => ({ ok: false, headers: new Map() }))));
});

test("isNewer: a later deploy by at least a second; unknown times never count", () => {
  const t = Date.parse("2026-12-15T12:20:59Z");
  assert.equal(isNewer(t + 1000, t), true);
  assert.equal(isNewer(t, t), false);
  assert.equal(isNewer(t - 60_000, t), false);   // the CDN can briefly serve an older copy
  assert.equal(isNewer(NaN, t), false);
  assert.equal(isNewer(t, NaN), false);
});
