// Place names for stops, by reverse geocoding with OpenStreetMap's Nominatim. No DOM: fetch, storage and sleep are
// injected (tests mock them).
//
// Nominatim usage policy (https://operations.osmfoundation.org/policies/nominatim/), as this module applies it:
// - at most 1 request per second, one at a time (the limit is per application, summed over all its users);
// - only for stops of photos the user picked (user-triggered), never periodic or systematic;
// - results cached in the browser, so the same place is never asked twice;
// - the browser's Referer identifies the site; attribution: the map shows "© OpenStreetMap contributors";
// - BASE_URL is one line, so the service can be switched (e.g. to a relay) if asked.
// The decision to use the public service was made deliberately by the app's owner (2026-12-15).

export const PLACES = Object.freeze({
  BASE_URL: "https://nominatim.openstreetmap.org",
  MIN_INTERVAL_MS: 1100,
  TIMEOUT_MS: 15_000,
  MAX_CONSECUTIVE_FAILURES: 3,   // then stop asking for this trip
  CACHE_PREFIX: "pg.place.v2:",
});

// Types too generic to show ("house", "road", "yes"): the name alone says enough.
const GENERIC_CATEGORIES = new Set(["highway", "place", "building", "landuse", "boundary", "railway", "office", "man_made"]);
const GENERIC_TYPES = new Set(["yes", "house", "residential", "unclassified", "road", "service", "detached", "apartments", "commercial", "retail", "industrial"]);

/**
 * Turns a Nominatim jsonv2 reverse result into what the app shows.
 * The nearest object is often a small unnamed feature (toilets, a drinking fountain, "23"): then the place is named
 * after its town or area, without a type, rather than after the feature.
 * @returns {{name:string, type:string|null, area:string|null}|null}  null: nothing named here (e.g. at sea)
 */
export function describePlace(json) {
  if (!json || json.error) return null;
  const a = json.address || {};
  const area = a.village || a.town || a.hamlet || a.city || a.municipality || a.suburb || a.county || a.state || null;
  const real = v => typeof v === "string" && v.trim() && !/^[\d\s.,/-]+$/.test(v) ? v.trim() : null;
  const own = real(json.name);
  if (own) {
    const type = json.category && json.type && !GENERIC_CATEGORIES.has(json.category) && !GENERIC_TYPES.has(json.type)
      ? json.type.replace(/_/g, " ") : null;
    return { name: own, type, area: area && area !== own ? area : null };
  }
  const fallback = real(a.road) && !area ? a.road : real(area) || real(a.road) || real(a.neighbourhood) ||
    (json.display_name ? real(json.display_name.split(",")[0]) : null);
  return fallback ? { name: fallback, type: null, area: null } : null;
}

/**
 * Looks up names for stops in order, one request at a time. Calls onPlace(index, place|null) for each stop as soon as
 * it is known (cache hits first, at once). Stops when isCancelled() returns true.
 */
export async function lookupPlaces(stops, deps = {}) {
  const fetchFn = deps.fetchFn || ((...a) => fetch(...a));
  const storage = deps.storage === undefined ? safeLocalStorage() : deps.storage;
  const sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const onPlace = deps.onPlace || (() => {});
  const isCancelled = deps.isCancelled || (() => false);
  const baseUrl = deps.baseUrl || PLACES.BASE_URL;
  // names in the reader's languages (e.g. "en-GB,he"); without it, names come in the local language
  const lang = deps.language ? `&accept-language=${encodeURIComponent(deps.language)}` : "";

  const pending = [];
  stops.forEach((s, i) => {
    const hit = readCache(storage, s, deps.language);
    if (hit !== undefined) onPlace(i, hit); else pending.push(i);
  });

  const asked = new Map();   // cache key -> place, for stops at the same rounded position within this trip
  let last = 0, failures = 0;
  for (const i of pending) {
    if (isCancelled() || failures >= PLACES.MAX_CONSECUTIVE_FAILURES) return;
    const s = stops[i], key = cacheKey(s, deps.language);
    if (asked.has(key)) { onPlace(i, asked.get(key)); continue; }
    const wait = last + PLACES.MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
    if (isCancelled()) return;
    last = Date.now();
    try {
      const url = `${baseUrl}/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${s.lat.toFixed(5)}&lon=${s.lon.toFixed(5)}${lang}`;
      const res = await fetchFn(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(PLACES.TIMEOUT_MS) : undefined });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const place = describePlace(await res.json());
      failures = 0;
      asked.set(key, place);
      writeCache(storage, s, place, deps.language);
      onPlace(i, place);
    } catch (_) {
      failures++;   // not cached: may work next time
    }
  }
}

// ~11 m: photos at one spot share a cache entry
const cacheKey = (s, lang) => `${PLACES.CACHE_PREFIX}${lang || ""}:${s.lat.toFixed(4)},${s.lon.toFixed(4)}`;

function readCache(storage, s, lang) {
  if (!storage) return undefined;
  try { const v = storage.getItem(cacheKey(s, lang)); return v === null ? undefined : JSON.parse(v); } catch (_) { return undefined; }
}

function writeCache(storage, s, place, lang) {
  if (!storage) return;
  try { storage.setItem(cacheKey(s, lang), JSON.stringify(place)); } catch (_) { /* quota: names are cheap to fetch again */ }
}

function safeLocalStorage() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (_) { return null; }
}
