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
  await page.waitForFunction(() => /places ·/.test(document.getElementById("status").textContent), null, { timeout: 60_000 });
  const status = await page.textContent("#status"), stats = await page.textContent("#stats");
  console.log("status:", status);
  console.log("stats:", stats);
  console.log(await page.textContent("#log"));
  assert.match(stats, /^8 photos: 7 with location · 1 without$/);
  assert.match(status, /^6 places · \d+ km by road · 1 straight line: 1 too fast to drive$/);
  const km = +status.match(/· (\d+) km by road/)[1];
  assert.ok(km > 150 && km < 260, "road km " + km);   // TLV-Latrun-Jerusalem-Dead Sea ~190 km + NYC ~10 km

  const attribution = await page.textContent(".leaflet-control-attribution");
  if (basemap === "vector") assert.match(attribution, /OpenFreeMap.*CARTO.*OpenStreetMap/);
  if (SHOT) {
    await page.waitForTimeout(2500);   // let tiles settle
    await page.screenshot({ path: SHOT });
  }

  // share link -> clipboard -> open in a new page
  await page.click("#shareBtn");
  await page.waitForFunction(() => document.getElementById("status").textContent === "Link copied.");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+$/);
  console.log("share link length:", link.length);
  const p2 = await context.newPage();
  await p2.goto(link);
  await p2.waitForFunction(() => /Shared trip · 6 places/.test(document.getElementById("status").textContent));

  // GPX download
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#gpxBtn")]);
  const gpx = await readFile(await dl.path(), "utf8");
  assert.equal(dl.suggestedFilename(), "photograph-trip.gpx");
  assert.equal((gpx.match(/<wpt /g) || []).length, 7);
  assert.equal((gpx.match(/<trkseg>/g) || []).length, 5);

  // a link from the original app (v3)
  const p3 = await context.newPage();
  await p3.goto(base + "#r=eyJ2IjozLCJzIjoxLCJwIjoie19-YEVheXR0RWNfQG9uQWNeb2tEfntCd25UYmJzb0tpe2hjVV92ZWZNcmpyfWlAIn0");
  await p3.waitForFunction(() => document.getElementById("status").textContent === "Shared route");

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
