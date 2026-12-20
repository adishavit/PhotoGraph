// The day list under the map, and the stop popups. Builds DOM with textContent only: file and place names are not HTML.
import { daySummary, formatDate, formatKm, formatStay, clock, stopName, stopTimes } from "./days.js";

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}

const timeSpan = (a, b) => a && b ? (clock(a) === clock(b) ? clock(a) : `${clock(a)}–${clock(b)}`) : "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function dayMeta(s) {
  const parts = [plural(s.places, "place")];
  if (s.roadM) parts.push(formatKm(s.roadM));
  if (s.jumpM) parts.push(`flight ${formatKm(s.jumpM)}`);
  const span = timeSpan(s.start, s.end);
  if (span) parts.push(span);
  if (s.photos) parts.push(plural(s.photos, "photo"));
  return parts.join(" · ");
}

function thumbButton(photo, onClick, cls = "th") {
  return h("button", { class: cls, type: "button", "aria-label": `Open photo ${photo.name}`, onclick: e => { e.stopPropagation(); onClick(); } },
    photo.thumb ? h("img", { src: photo.thumb, alt: "", loading: "lazy" }) : h("span", { class: "th-empty" }));
}

/**
 * @param {HTMLElement} el
 * @param {object} v  {trip, places, selectedDay, color, locale}
 * @param {object} on {selectDay(d|null), focusStop(i), openPhotos(stopIndex, photoIndex), editable()?, removeGap(k)?, deleteStop(i)?}
 */
export function renderDays(el, v, on) {
  const { trip, places, selectedDay: sel, color } = v;
  const scroll = el.scrollTop, same = el.dataset.view === String(sel);
  el.replaceChildren();
  el.dataset.view = String(sel);
  const many = trip.days.length > 1;

  if (many) {
    el.append(h("div", { class: "chips", role: "tablist", "aria-label": "Days" },
      h("button", { class: "chip" + (sel === null ? " on" : ""), role: "tab", "aria-selected": String(sel === null), onclick: () => on.selectDay(null) }, "All days"),
      trip.days.map((d, i) => h("button", { class: "chip" + (sel === i ? " on" : ""), role: "tab", "aria-selected": String(sel === i), onclick: () => on.selectDay(i) },
        h("i", { class: "dot", style: `--c:${color(i)}` }), `Day ${i + 1}`, h("small", {}, formatDate(d.key, v.locale))))));
  }

  if (sel === null) {
    trip.days.forEach((d, i) => {
      const s = daySummary(trip, i, places);
      const photos = trip.stops.slice(d.firstStop, d.endStop).flatMap(st => st.photos || []);
      el.append(h("div", { class: "day-card", style: `--c:${color(i)}`, role: "button", tabindex: "0",
        onclick: () => on.selectDay(i), onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); on.selectDay(i); } } },
        h("div", { class: "day-title" }, h("b", {}, `Day ${i + 1}`), " · ", formatDate(d.key, v.locale)),
        h("div", { class: "day-route" }, s.from === s.to ? s.from : `${s.from} → ${s.to}`),
        h("div", { class: "mut tiny" }, dayMeta(s)),
        s.night ? h("div", { class: "mut tiny" }, `Night: ${s.night}`) : null,
        photos.length ? h("div", { class: "th-row" }, photos.slice(0, 6).map(p => {
          const st = trip.stops.findIndex(x => x.photos && x.photos.includes(p));
          return thumbButton(p, () => on.openPhotos(st, trip.stops[st].photos.indexOf(p)));
        })) : null));
    });
  } else {
    const d = trip.days[sel], s = daySummary(trip, sel, places);
    el.append(h("div", { class: "day-head", style: `--c:${color(sel)}` },
      many ? h("button", { class: "nav", type: "button", "aria-label": "Previous day", disabled: sel === 0 || null, onclick: () => on.selectDay(sel - 1) }, "‹") : null,
      h("div", {},
        h("div", { class: "day-title" }, h("b", {}, many ? `Day ${sel + 1}` : "Trip"), d.key ? " · " + formatDate(d.key, v.locale) : ""),
        h("div", { class: "mut tiny" }, dayMeta(s)),
        s.night ? h("div", { class: "mut tiny" }, `Night: ${s.night}`) : null),
      many ? h("button", { class: "nav", type: "button", "aria-label": "Next day", disabled: sel === trip.days.length - 1 || null, onclick: () => on.selectDay(sel + 1) }, "›") : null));
    const list = h("ol", { class: "places" });
    for (let i = d.firstStop; i < d.endStop; i++) {
      const seg = trip.segments[i - 1];
      if (seg && trip.stops[seg.to].day === sel && seg.kind !== "none") {
        list.append(h("li", { class: "travel" }, travelText(seg),
          on.editable?.() ? h("button", { class: "btn link", type: "button", "aria-label": "Remove this route", onclick: e => { e.stopPropagation(); on.removeGap(i - 1); } }, "Remove route") : null));
      }
      list.append(placeRow(trip, i, places, color(sel), on));
    }
    el.append(list);
  }
  if (same) el.scrollTop = scroll;
}

function travelText(seg) {
  if (seg.kind === "road") return `↓ ${formatKm(seg.distance)} by road`;
  const why = { jump: "flight or other fast travel", "no-route": "no road route", detour: "road route implausibly long", unavailable: "routing unavailable", shared: "straight line" };
  return `↓ ${formatKm(seg.distance)} · ${why[seg.reason] || "straight line"}`;
}

function placeRow(trip, i, places, c, on) {
  const st = trip.stops[i], n = i - trip.days[st.day].firstStop + 1, p = places[i];
  const t = stopTimes(st), photos = st.photos || [];
  const sub = [p && p.type, p && p.area].filter(Boolean).join(" · ");
  const when = [timeSpan(t.first, t.last), formatStay(t.stay), photos.length ? plural(photos.length, "photo") : ""].filter(Boolean).join(" · ");
  return h("li", { class: "place", style: `--c:${c}`, role: "button", tabindex: "0",
    onclick: () => on.focusStop(i), onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); on.focusStop(i); } } },
    h("span", { class: "num" }, String(n)),
    h("div", { class: "place-text" },
      h("div", { class: "place-name" }, stopName(trip, i, places)),
      sub ? h("div", { class: "mut tiny" }, sub) : null,
      when ? h("div", { class: "mut tiny" }, when) : null,
      photos.length ? h("div", { class: "th-row" }, photos.slice(0, 8).map((ph, k) => thumbButton(ph, () => on.openPhotos(i, k))),
        photos.length > 8 ? h("button", { class: "th more", type: "button", onclick: e => { e.stopPropagation(); on.openPhotos(i, 8); } }, `+${photos.length - 8}`) : null) : null));
}

/** Popup content for stop i. */
export function stopPopup(trip, i, places, on) {
  const st = trip.stops[i], p = places[i], t = stopTimes(st), photos = st.photos || [];
  const sub = [p && p.type, p && p.area].filter(Boolean).join(" · ");
  const when = [trip.days.length > 1 ? `Day ${st.day + 1}` : "", timeSpan(t.first, t.last), formatStay(t.stay) && `stayed ${formatStay(t.stay)}`].filter(Boolean).join(" · ");
  return h("div", { class: "pop" },
    h("b", {}, stopName(trip, i, places)),
    sub ? h("div", { class: "mut tiny" }, sub) : null,
    when ? h("div", { class: "mut tiny" }, when) : null,
    photos.length ? h("div", { class: "th-row" }, photos.slice(0, 12).map((ph, k) => thumbButton(ph, () => on.openPhotos(i, k))),
      photos.length > 12 ? h("button", { class: "th more", type: "button", onclick: () => on.openPhotos(i, 12) }, `+${photos.length - 12}`) : null) : null,
    on.editable?.() && photos.length ? h("div", { class: "pop-actions" },
      h("button", { class: "btn small danger", type: "button", onclick: () => on.deleteStop(i) }, `Delete ${plural(photos.length, "photo")}`)) : null);
}

/** Popup content for segment k (the line between stop k and stop k + 1). */
export function gapPopup(trip, k, on) {
  const seg = trip.segments[k];
  return h("div", { class: "pop" },
    h("b", {}, travelText(seg).replace(/^↓ /, "")),
    on.editable?.() ? h("div", { class: "pop-actions" },
      h("button", { class: "btn small", type: "button", onclick: () => on.removeGap(k) }, "Remove route")) : null);
}
