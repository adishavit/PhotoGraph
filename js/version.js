// The app's version is the time it was deployed. GitHub Pages stamps every file of a deploy with the same
// Last-Modified time, so the version needs no manual bump, and a later Last-Modified on the server means a newer
// deploy than the one running. No DOM: fetch is injected (tests mock it).

/** "2026.12.20-0745" (UTC) from a time in ms; null when unknown. */
export function versionLabel(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms), p = n => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}.${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

/** document.lastModified: "MM/DD/YYYY hh:mm:ss" in this device's time zone. NaN when unparseable. */
export function parseDocumentLastModified(s) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d):(\d\d)$/.exec(s || "");
  return m ? new Date(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +m[6]).getTime() : NaN;
}

/** The deployed page's Last-Modified time in ms, asked past every cache. NaN when unknown (offline, no header). */
export async function deployedTime(url, fetchFn = (...a) => fetch(...a)) {
  try {
    const res = await fetchFn(url, { method: "HEAD", cache: "no-store" });
    return res.ok ? Date.parse(res.headers.get("last-modified") || "") : NaN;
  } catch (_) { return NaN; }
}

/** Later by at least a second (HTTP dates have 1 s resolution). False when either time is unknown. */
export const isNewer = (deployed, running) => Number.isFinite(deployed) && Number.isFinite(running) && deployed - running >= 1000;
