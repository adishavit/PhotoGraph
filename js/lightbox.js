// Full-screen photo viewer: the original file from the device, with previous / next. Browser only.

let root = null, items = [], index = 0, url = null;

/**
 * @param {{file:Blob, caption:string}[]} list
 * @param {number} start
 */
export function openLightbox(list, start) {
  items = list.filter(it => it.file);
  if (!items.length) return;
  index = Math.max(0, Math.min(start, items.length - 1));
  if (!root) build();
  root.hidden = false;
  document.body.classList.add("lightbox-open");
  show();
  root.querySelector(".lb-close").focus();
}

function close() {
  root.hidden = true;
  document.body.classList.remove("lightbox-open");
  if (url) { URL.revokeObjectURL(url); url = null; }
  root.querySelector("img").removeAttribute("src");
}

function step(d) {
  if (items.length < 2) return;
  index = (index + d + items.length) % items.length;
  show();
}

function show() {
  const it = items[index], img = root.querySelector("img");
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(it.file);
  img.src = url;
  img.alt = it.caption;
  root.querySelector(".lb-caption").textContent = it.caption + (items.length > 1 ? `  ·  ${index + 1} / ${items.length}` : "");
  root.querySelectorAll(".lb-prev, .lb-next").forEach(b => { b.hidden = items.length < 2; });
}

function build() {
  root = document.createElement("div");
  root.className = "lightbox";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Photo");
  root.innerHTML = `<img alt=""><div class="lb-caption"></div>
    <button class="lb-close" type="button" aria-label="Close">✕</button>
    <button class="lb-prev" type="button" aria-label="Previous photo">‹</button>
    <button class="lb-next" type="button" aria-label="Next photo">›</button>`;
  document.body.appendChild(root);
  root.querySelector(".lb-close").addEventListener("click", close);
  root.querySelector(".lb-prev").addEventListener("click", () => step(-1));
  root.querySelector(".lb-next").addEventListener("click", () => step(1));
  root.addEventListener("click", e => { if (e.target === root) close(); });
  document.addEventListener("keydown", e => {
    if (root.hidden) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
  });
  let x0 = null;   // swipe
  root.addEventListener("touchstart", e => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
  root.addEventListener("touchend", e => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    x0 = null;
  });
}
