// Browser smoke test: loads the app, picks the sample trip, checks the route, the share link, GPX and an old v3 link.
// Uses the real OSRM demo server and map tiles (network needed). Needs Playwright with Chromium:
//   node tests/e2e/smoke.mjs [--screenshot out.png]
// Not run in CI: it depends on public services.
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PHOTOS = fileURLToPath(new URL("photos/", import.meta.url));
const shotArg = process.argv.indexOf("--screenshot");
const SHOT = shotArg > 0 ? process.argv[shotArg + 1] : null;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(ROOT, path.endsWith("/") ? path + "index.html" : path);
  try { const body = await readFile(file); res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end("not found"); }
}).listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

try {
  await page.goto(base);
  await page.waitForFunction(() => document.getElementById("map").dataset.basemap, null, { timeout: 20_000 });
  const basemap = await page.$eval("#map", el => el.dataset.basemap);
  console.log("basemap:", basemap);

  const files = (await readdir(PHOTOS)).sort().map(f => join(PHOTOS, f));
  await page.setInputFiles("#fileInput", files);
  await page.waitForFunction(() => /places ·/.test(document.getElementById("status").textContent) && document.getElementById("progress").hidden, null, { timeout: 60_000 });
  const status = await page.textContent("#status"), stats = await page.textContent("#stats");
  console.log("status:", status);
  console.log("stats:", stats);
  assert.match(stats, /^13 photos: 12 with location · 1 without$/);
  // Masada's summit snaps to the western access road: OSRM's legs to it are implausibly long, so they are drawn straight
  assert.match(status, /^3 days · 9 places · [\d,]+ km by road · 3 straight lines: 2 implausible road detours, 1 too fast to drive$/);
  const km = +status.match(/· ([\d,]+) km by road/)[1].replace(",", "");
  assert.ok(km > 150 && km < 260, "road km " + km);   // TLV-Latrun-Jerusalem-Ein Bokek ~170 km, Ein Gedi leg excluded, NYC ~10 km

  // All days: one card per day, the night inferred at the hotel
  assert.equal(await page.locator(".day-card").count(), 3);
  assert.match(await page.locator(".day-card").nth(0).textContent(), /Day 1 · .*(?<!\d)10(?!\d).*4 places/);

  // place names (Nominatim: 1 request per second, 9 places) and thumbnails arrive in the background
  await page.waitForFunction(() => /place names: \d+ of 9/.test(document.getElementById("log").textContent), null, { timeout: 40_000 });
  await page.waitForFunction(() => /thumbnails: 12 of 12/.test(document.getElementById("log").textContent), null, { timeout: 20_000 });
  console.log("log:\n" + await page.textContent("#log"));
  const names = (await page.textContent("#log")).match(/place names: (\d+) of 9/)[1];
  console.log("named places:", names);
  assert.match(await page.locator(".day-card").nth(0).textContent(), /Night: /);

  // Day 1: thumbnails as markers, places listed in order with travel between them
  await page.locator(".day-card").nth(0).click();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator(".chip.on").textContent().then(t => t.startsWith("Day 1")), true);
  assert.equal(await page.locator(".place").count(), 4);
  assert.equal(await page.locator(".mk-thumb img").count(), 4);
  assert.equal(await page.locator(".travel").count(), 3);
  const day1 = await page.locator(".places").textContent();
  console.log("day 1:", day1.replace(/\s+/g, " ").slice(0, 400));
  if (+names > 0) assert.ok(!/Place 1/.test(await page.locator(".place-name").first().textContent()), "first place should be named");

  if (SHOT) {
    await page.waitForTimeout(2000);   // let tiles settle
    await page.screenshot({ path: SHOT });
  }

  // photo viewer: open from a place row, next, close
  await page.locator(".place .th").first().click();
  await page.waitForSelector(".lightbox:not([hidden]) img[src^='blob:']");
  const cap1 = await page.textContent(".lb-caption");
  await page.click(".lb-next");
  const cap2 = await page.textContent(".lb-caption");
  console.log("viewer:", cap1, "->", cap2);
  assert.match(cap1, /1 \/ 7$/);   // day 1 has 7 photos
  assert.notEqual(cap1, cap2);
  await page.keyboard.press("Escape");
  assert.equal(await page.isHidden(".lightbox"), true);

  // a map marker opens its popup with the place's photos
  await page.locator(".mk-thumb").nth(2).click();
  await page.waitForSelector(".leaflet-popup .pop .th");
  assert.equal(await page.locator(".leaflet-popup .pop .th").count(), 2);   // Western Wall: 2 photos

  // next day button
  await page.click(".day-head .nav[aria-label='Next day']");
  assert.ok((await page.locator(".chip.on").textContent()).startsWith("Day 2"));
  assert.equal(await page.locator(".place").count(), 3);

  const attribution = await page.textContent(".leaflet-control-attribution");
  if (basemap === "vector") assert.match(attribution, /OpenFreeMap.*CARTO.*OpenStreetMap/);

  // share link -> clipboard -> open in a new page: days and names, no photos
  await page.click("#shareBtn");
  await page.waitForFunction(() => document.getElementById("status").textContent === "Link copied.");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/);
  console.log("share link length:", link.length);
  const p2 = await context.newPage();
  await p2.goto(link);
  await p2.waitForFunction(() => /^Shared trip · 3 days · 9 places/.test(document.getElementById("status").textContent));
  assert.equal(await p2.locator(".day-card").count(), 3);
  if (+names > 0) assert.ok(!/^Place 1/.test(await p2.locator(".day-route").first().textContent()));

  // GPX: a waypoint per photo, a track per day
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#gpxBtn")]);
  const gpx = await readFile(await dl.path(), "utf8");
  assert.equal(dl.suggestedFilename(), "photograph-trip.gpx");
  assert.equal((gpx.match(/<wpt /g) || []).length, 12);
  assert.equal((gpx.match(/<trk>/g) || []).length, 3);
  assert.equal((gpx.match(/<trkseg>/g) || []).length, 7);

  // a link from the original app (v3)
  const p3 = await context.newPage();
  await p3.goto(base + "#r=eyJ2IjozLCJzIjoxLCJwIjoie19-YEVheXR0RWNfQG9uQWNeb2tEfntCd25UYmJzb0tpe2hjVV92ZWZNcmpyfWlAIn0");
  await p3.waitForFunction(() => document.getElementById("status").textContent === "Shared route");
  assert.equal(await p3.locator(".place").count(), 2);

  // clear
  await page.click("#clearBtn");
  assert.equal(await page.textContent("#status"), "Choose photos that have a location.");
  assert.equal(await page.isDisabled("#shareBtn"), true);

  // errors from tile/glyph loading are the services', not the app's; report them but fail only on page errors
  const pageErrors = errors.filter(e => !e.startsWith("console:"));
  if (errors.length) console.log("console errors:", errors);
  assert.deepEqual(pageErrors, []);
  console.log("SMOKE TEST PASSED");
} finally {
  await browser.close();
  server.close();
}
