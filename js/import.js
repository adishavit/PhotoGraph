// Files reach the page as a batch. Read one at a time to bound memory even for large HEIC files.
import { readExif, photoTime } from "./exif.js";

// Only compare file contents when a name and size recur across batches. Names alone can collide.
async function sameFile(a, b, signal) {
  const chunk = 256 * 1024;
  for (let pos = 0; pos < a.size; pos += chunk) {
    signal.throwIfAborted();
    const [x, y] = await Promise.all([a, b].map(async file =>
      new Uint8Array(await file.slice(pos, pos + chunk).arrayBuffer())));
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  }
  return true;
}

export async function readBatch(files, { existing = [], signal, progress, onError }) {
  const photos = [], counts = { picked: files.length, noLocation: 0, unreadable: 0, duplicates: 0 };
  const matching = new Map();
  const key = f => f.size + ":" + f.name;
  for (const { file } of existing) {
    if (!matching.has(key(file))) matching.set(key(file), []);
    matching.get(key(file)).push(file);
  }
  for (const [i, file] of files.entries()) {
    signal.throwIfAborted();
    progress(i, files.length);
    try {
      const ex = await readExif(file);
      if (ex.lat === null) { counts.noLocation++; continue; }
      let duplicate = false;
      for (const previous of matching.get(key(file)) || []) {
        if (await sameFile(file, previous, signal)) { duplicate = true; break; }
      }
      if (duplicate) { counts.duplicates++; continue; }
      const t = photoTime(ex, file.lastModified);
      photos.push({ name: file.name, file, lat: ex.lat, lon: ex.lon, alt: ex.alt,
        time: t.time, wallClock: t.wallClock, timeSource: t.source });
    } catch (e) {
      signal.throwIfAborted();
      counts.unreadable++;
      onError(file, e);
    }
  }
  signal.throwIfAborted();
  return { photos, counts };
}
