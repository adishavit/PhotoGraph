import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readBatch } from "../js/import.js";

const jpeg = readFileSync(new URL("fixtures/jpeg_gps_telaviv.jpg", import.meta.url));
const file = (name, bytes = jpeg) => new File([bytes], name);
const options = () => ({
  signal: new AbortController().signal, progress() {}, onError(_, e) { throw e; },
});

test("a single batch of 300, with progress and no selection limit", async () => {
  const files = Array.from({ length: 300 }, (_, i) => file(i + ".jpg"));
  let updates = 0;
  const result = await readBatch(files, {
    ...options(), progress(i, n) { assert.equal(n, files.length); assert.equal(i, updates++); },
  });
  assert.equal(updates, files.length);
  assert.deepEqual(result.photos.map(p => p.file), files);
  assert.deepEqual(result.counts, { picked: 300, noLocation: 0, unreadable: 0, duplicates: 0 });
});

test("only identical files with matching names from a previous batch are skipped", async () => {
  const padded = Buffer.concat([jpeg, Buffer.alloc(300000)]);
  const different = Buffer.from(padded);
  different[different.length - 1]++;
  const existing = [{ file: file("a.jpg", padded) }];
  const other = file("a.jpg", different);
  const { photos, counts } = await readBatch([file("a.jpg", padded), other, file("b.jpg", Buffer.alloc(20))],
    { ...options(), existing });
  assert.deepEqual(counts, { picked: 3, noLocation: 1, unreadable: 0, duplicates: 1 });
  assert.equal(photos.length, 1);
  assert.equal(photos[0].file, other);
});

test("cancellation during a read discards the batch and stops further reads", async () => {
  const controller = new AbortController();
  const f = file("a.jpg"), slice = f.slice.bind(f);
  f.slice = (...args) => { controller.abort(); return slice(...args); };
  const seen = [];
  await assert.rejects(readBatch([f, file("b.jpg")], {
    ...options(), signal: controller.signal, progress: i => seen.push(i),
  }), { name: "AbortError" });
  assert.deepEqual(seen, [0]);
});
