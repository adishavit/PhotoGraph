// Road geometry for each gap between stops, from an OSRM server (driving profile).
// Each gap is decided on its own: a failure or an implausible detour affects only that gap, which is then drawn
// as a straight line. Results are cached per gap. No DOM: fetch, storage and sleep are injected (tests mock them).
import { decodePolyline, encodePolyline } from "./geo.js";
import { TRIP } from "./trip.js";

export const ROUTE = Object.freeze({
  BASE_URL: "https://router.project-osrm.org",   // public demo server: fair use, at most 1 request per second
  MAX_WAYPOINTS: 50,          // per request
  MIN_INTERVAL_MS: 1100,      // between requests
  RETRIES: 2,                 // for HTTP 429 / 5xx
  RETRY_BASE_MS: 1500,
  TIMEOUT_MS: 20_000,
  DETOUR_FACTOR: 3,           // a road leg longer than max(FACTOR x straight distance, straight + SLACK) is not believed
  DETOUR_SLACK_M: 3000,
  // OSRM snaps each stop to a road. When two stops can't be joined by road (an ocean between them), it otherwise snaps
  // one of them to a road it can reach, however far: a photo at JFK snapped to Portugal, and a "road" was drawn via
  // Lisbon. Limiting the snap distance makes the router answer NoSegment instead (drawn straight).
  SNAP_RADIUS_M: 5000,
  // A long gap whose fastest drive takes more than this many times the time between the photos was not driven
  // (e.g. a photo at the departure airport and the next one hours after landing): drawn straight, as a jump.
  DRIVE_TIME_SLACK: 1.7,
  CACHE_PREFIX: "pg.route.v2:",
  OLD_CACHE_PREFIXES: ["pg.route.v1:"],   // v1 entries may hold such teleported roads
});

/**
 * @param {{lat:number, lon:number}[]} stops
 * @param {{from:number, to:number, dist:number, kind:string}[]} gaps   from classifyGaps
 * @param {object} [deps]
 * @param {typeof fetch} [deps.fetchFn]
 * @param {Storage|null} [deps.storage]          localStorage-like; null disables caching
 * @param {(ms:number)=>Promise<void>} [deps.sleep]
 * @param {(done:number,total:number)=>void} [deps.onProgress]
 * @param {string} [deps.baseUrl]
 * @returns {Promise<{from:number,to:number,kind:"road"|"straight"|"none",reason:string,points:number[][],distance:number}[]>}
 *   reason: "routed" | "cached" | "jump" | "no-route" | "detour" | "unavailable" | "same" | "removed"
 *   (kind "none": nothing to draw; "removed": the user removed this gap's route)
 *   ("jump" also when the router's driving time shows the gap was too short to drive it)
 */
export async function routeGaps(stops, gaps, deps = {}) {
  const ctx = {
    fetchFn: deps.fetchFn || ((...a) => fetch(...a)),
    storage: deps.storage === undefined ? safeLocalStorage() : deps.storage,
    sleep: deps.sleep || (ms => new Promise(r => setTimeout(r, ms))),
    onProgress: deps.onProgress || (() => {}),
    baseUrl: deps.baseUrl || ROUTE.BASE_URL,
    lastRequest: 0,
    stops,
  };
  if (ctx.storage) for (const prefix of ROUTE.OLD_CACHE_PREFIXES) clearRouteCache(ctx.storage, prefix);
  const out = new Array(gaps.length);
  let done = 0;
  const settle = (i, seg) => { out[i] = seg; ctx.onProgress(++done, gaps.length); };

  // 1. jumps and cache hits
  const pending = [];
  gaps.forEach((g, i) => {
    if (g.kind === "same" || g.kind === "removed") return settle(i, { ...straight(stops, g, g.kind), kind: "none" });
    if (g.kind === "jump") return settle(i, straight(stops, g, "jump"));
    const hit = readCache(ctx, stops[g.from], stops[g.to]);
    if (hit) return settle(i, fromCache(stops, g, hit));
    pending.push(i);
  });

  // 2. the rest, in runs of consecutive gaps (one request per run of up to MAX_WAYPOINTS stops)
  for (const run of consecutiveRuns(pending, ROUTE.MAX_WAYPOINTS - 1)) {
    await routeRun(ctx, gaps, run, settle);
  }
  return out;
}

function consecutiveRuns(indices, maxLen) {
  const runs = [];
  for (const i of indices) {
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === i - 1 && last.length < maxLen) last.push(i);
    else runs.push([i]);
  }
  return runs;
}

// Routes gaps run[0]..run[n-1] (consecutive) in one request. When the router finds no route through all of them,
// splits the run in halves and tries again, so only the gap that really has no road route ends up straight.
async function routeRun(ctx, gaps, run, settle) {
  const { stops } = ctx;
  const pts = [stops[gaps[run[0]].from], ...run.map(i => stops[gaps[i].to])];
  let res;
  try { res = await request(ctx, pts); }
  catch (e) {   // network / server trouble: don't split (it would only multiply failing requests)
    for (const i of run) settle(i, straight(stops, gaps[i], "unavailable"));
    return;
  }
  if (res.code !== "Ok" || !res.routes?.[0]?.legs || res.routes[0].legs.length !== run.length) {
    if (run.length > 1) {
      const mid = Math.ceil(run.length / 2);
      await routeRun(ctx, gaps, run.slice(0, mid), settle);
      await routeRun(ctx, gaps, run.slice(mid), settle);
      return;
    }
    const g = gaps[run[0]];
    if (res.code === "NoRoute" || res.code === "NoSegment") writeCache(ctx, stops[g.from], stops[g.to], { k: "s", r: "no-route" });
    settle(run[0], straight(stops, g, res.code === "NoRoute" || res.code === "NoSegment" ? "no-route" : "unavailable"));
    return;
  }
  res.routes[0].legs.forEach((leg, j) => {
    const g = gaps[run[j]], a = stops[g.from], b = stops[g.to];
    if (leg.distance > Math.max(ROUTE.DETOUR_FACTOR * g.dist, g.dist + ROUTE.DETOUR_SLACK_M)) {
      writeCache(ctx, a, b, { k: "s", r: "detour" });
      return settle(run[j], straight(stops, g, "detour"));
    }
    const points = joinSteps(leg.steps || []);
    if (points.length < 2) return settle(run[j], straight(stops, g, "unavailable"));
    writeCache(ctx, a, b, { k: "r", p: encodePolyline(points, 6), d: Math.round(leg.distance), t: Math.round(leg.duration) });
    settle(run[j], tooShortToDrive(g, leg.duration) ? straight(stops, g, "jump") : road(a, b, g, points, leg.distance, "routed"));
  });
}

// One request, rate-limited, with retries for HTTP 429 and 5xx. Resolves with the OSRM JSON (code "Ok" or an
// OSRM error code such as "NoRoute"); rejects when the server can't be reached or keeps failing.
async function request(ctx, pts) {
  const coords = pts.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const radiuses = pts.map(() => ROUTE.SNAP_RADIUS_M).join(";");
  const url = `${ctx.baseUrl}/route/v1/driving/${coords}?overview=false&steps=true&geometries=polyline6&radiuses=${radiuses}`;
  let lastErr;
  for (let attempt = 0; attempt <= ROUTE.RETRIES; attempt++) {
    const wait = ctx.lastRequest + ROUTE.MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await ctx.sleep(wait);
    ctx.lastRequest = Date.now();
    let res;
    try {
      res = await ctx.fetchFn(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(ROUTE.TIMEOUT_MS) : undefined });
    } catch (e) { lastErr = e; await ctx.sleep(ROUTE.RETRY_BASE_MS * 2 ** attempt); continue; }
    if (res.status === 429 || res.status >= 500) { lastErr = new Error("HTTP " + res.status); await ctx.sleep(ROUTE.RETRY_BASE_MS * 2 ** attempt); continue; }
    const json = await res.json().catch(() => null);   // OSRM answers 400 with a JSON code for NoRoute etc.
    if (json && typeof json.code === "string") return json;
    throw new Error("HTTP " + res.status + " without an OSRM answer");
  }
  throw lastErr || new Error("routing failed");
}

// The gap is long and the time between the photos is far shorter than the drive: it was a flight (or similar).
function tooShortToDrive(g, driveSeconds) {
  return g.dist >= TRIP.JUMP_MIN_M && g.seconds > 0 && Number.isFinite(driveSeconds) && driveSeconds > ROUTE.DRIVE_TIME_SLACK * g.seconds;
}

function joinSteps(steps) {
  const out = [];
  for (const s of steps) {
    if (typeof s.geometry !== "string") continue;
    for (const p of decodePolyline(s.geometry, 6)) {
      const last = out[out.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
    }
  }
  return out;
}

// Road geometry starts where the router snapped the stop onto a road; join it to the photo positions themselves.
function road(a, b, g, points, dist, reason) {
  return { from: g.from, to: g.to, kind: "road", reason, points: [[a.lat, a.lon], ...points, [b.lat, b.lon]], distance: dist };
}

function straight(stops, g, reason) {
  const a = stops[g.from], b = stops[g.to];
  return { from: g.from, to: g.to, kind: "straight", reason, points: [[a.lat, a.lon], [b.lat, b.lon]], distance: g.dist };
}

function fromCache(stops, g, hit) {
  if (hit.k === "r") {
    if (tooShortToDrive(g, hit.t)) return straight(stops, g, "jump");   // the road is cached; the photo times differ per trip
    try { return road(stops[g.from], stops[g.to], g, decodePolyline(hit.p, 6), hit.d, "cached"); } catch (_) { /* fall through */ }
  }
  return straight(stops, g, hit.r || "no-route");
}

// ---- cache: one entry per gap, keyed by both ends at ~1 m ----
const cacheKey = (a, b) => `${ROUTE.CACHE_PREFIX}${a.lat.toFixed(5)},${a.lon.toFixed(5)};${b.lat.toFixed(5)},${b.lon.toFixed(5)}`;

function readCache(ctx, a, b) {
  if (!ctx.storage) return null;
  try { const v = ctx.storage.getItem(cacheKey(a, b)); return v ? JSON.parse(v) : null; } catch (_) { return null; }
}

function writeCache(ctx, a, b, value) {
  if (!ctx.storage) return;
  const key = cacheKey(a, b), text = JSON.stringify(value);
  try { ctx.storage.setItem(key, text); }
  catch (_) {   // quota: drop all cached routes and try once more
    try { clearRouteCache(ctx.storage); ctx.storage.setItem(key, text); } catch (_) { /* give up quietly */ }
  }
}

export function clearRouteCache(storage, prefix = ROUTE.CACHE_PREFIX) {
  const keys = [];
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(prefix)) keys.push(k); }
  keys.forEach(k => storage.removeItem(k));
}

function safeLocalStorage() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (_) { return null; }
}
