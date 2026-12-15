// Small square thumbnails made on the device (nothing is uploaded). Browser only.
// <img> decoding applies the EXIF orientation (image-orientation: from-image is the default in current browsers).

/**
 * @param {Blob} file
 * @param {number} [size] CSS pixels; drawn at 2x for sharp display
 * @returns {Promise<string|null>} an object URL of a JPEG thumbnail, or null if the browser can't decode the file
 */
export async function makeThumb(file, size = 96) {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    await img.decode();
    const px = size * 2, s = Math.min(img.naturalWidth, img.naturalHeight);
    if (!s) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = px;
    // centre crop to a square
    canvas.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, px, px);
    const blob = await new Promise(r => canvas.toBlob(r, "image/jpeg", 0.8));
    return blob ? URL.createObjectURL(blob) : null;
  } catch (_) {
    return null;   // e.g. HEIC in a browser that can't decode it
  } finally {
    URL.revokeObjectURL(src);
  }
}
