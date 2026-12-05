import * as DB from "./db.js";
import {
  esc, localDate, localTime, lastExportText, exportNudge, toCSV, makeBackup, validateBackup, planMerge, MAX_IMPORT_BYTES,
  prescription, levelSpec, slotsFor, firstNumber, formatWeight, sleepSuggestion, restSeconds, metricSuffix,
  sessionStatus, formatLongDate, DEFAULT_SESSION_DAYS, normalizeSessionDays, weekNumberOf, isRibMove, ribDeferred, ribSummary, ribWeekLabel, GENERIC_RIB,
} from "./lib.js";

const $ = (s, r = document) => r.querySelector(s);
const view = $("#view"), titleEl = $("#title");
const S = { content: null, level: null, backPain: false, ribPain: false, planStart: null, sessionDays: null, curSess: null, mode: "normal", day: {}, theme: "standard", unit: "lb", openCards: new Set(), logger: new Map(), filter: "all", installEvt: null, restTimer: null, wake: null, wakeOn: false };
const WEIGHTS = { lb: [18, 26, 35, 44, 53], kg: [8, 12, 16, 20, 24] };
const STEP = { lb: 2, kg: 2 };
const byId = (id) => S.content.moves.find((m) => m.id === id);
const today = () => localDate(Date.now());

// ---------------------------------------------------------------- boot
async function boot() {
  S.content = await (await fetch("content.json")).json();
  S.theme = await DB.getMeta("theme", "standard");
  S.unit = await DB.getMeta("unit", "lb");
  S.level = await DB.getMeta("level", S.content.plan.levels[0].id);
  S.backPain = !!(await DB.getMeta("backPain", false));
  S.ribPain = !!(await DB.getMeta("ribPain", false));
  S.planStart = (await DB.getMeta("planStart", null)) || null;
  const savedDays = await DB.getMeta("sessionDays", null);
  S.sessionDays = normalizeSessionDays(savedDays || S.content.plan.schedule?.days || DEFAULT_SESSION_DAYS);
  if (!S.content.plan.levels.some((l) => l.id === S.level)) S.level = S.content.plan.levels[0].id;
  applyTheme();
  window.addEventListener("hashchange", route);
  window.addEventListener("message", onYTMessage);
  window.addEventListener("online", () => { syncOnline(); if (/moves|today/.test(location.hash)) route(); });
  window.addEventListener("offline", syncOnline);
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installEvt = e; if (curRoute().name === "data") route(); });
  window.addEventListener("appinstalled", async () => { await DB.requestPersist("appinstalled"); toast("Installed. Your log stays on this phone."); if (curRoute().name === "data") route(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.wakeOn) acquireWake(); });
  document.addEventListener("click", onClick);
  document.addEventListener("input", onInput);
  document.addEventListener("change", onChange);
  document.addEventListener("toggle", onToggle, true);
  syncOnline();
  if (matchMedia("(display-mode: standalone)").matches) DB.requestPersist("standalone-launch");
  await registerSW();
  if (!location.hash) history.replaceState(null, "", "#/today");
  await route();
  document.documentElement.dataset.ready = "1";
}

async function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  const bar = $("#update-bar");
  const btn = $("#update-reload");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => location.reload());
  }
  const showUpdate = () => { if (bar) { bar.hidden = false; document.body.classList.add("update-available"); } };
  // First controlling worker is the install, not an update. A later controller change means a new cache is ready.
  let seenController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (seenController) showUpdate();
    seenController = true;
  });
  try { await navigator.serviceWorker.register("sw.js", { scope: "./" }); } catch (e) { console.warn("sw", e); }
}

function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  const c = { standard: "#111111", contrast: "#000000", dark: "#000000" }[S.theme];
  $('meta[name="theme-color"]').setAttribute("content", c);
}
function syncOnline() { $("#offline-flag").hidden = navigator.onLine; }

// ---------------------------------------------------------------- routing
function curRoute() {
  const h = location.hash.replace(/^#\/?/, "");
  const [name, arg] = h.split("/");
  return { name: ["today", "moves", "history", "data", "sources"].includes(name) ? name : "today", arg };
}
async function route() {
  const r = curRoute();
  document.querySelectorAll("nav.tabs a").forEach((a) => (a.dataset.tab === (r.name === "sources" ? "data" : r.name) ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  const scroll = window.scrollY;
  const fn = { today: viewToday, moves: viewMoves, history: viewHistory, data: viewData, sources: viewSources }[r.name];
  titleEl.textContent = { today: "Today's workout", moves: "Moves", history: "History", data: "Data & settings", sources: "Sources & credits" }[r.name];
  document.title = `${titleEl.textContent} · Kettlebell`;
  view.innerHTML = await fn(r);
  await afterRender(r);
  if (r.name === "today" && S.wakeOn) acquireWake();
  if (!r.arg) window.scrollTo(0, r.name === S.lastRoute ? scroll : 0);
  S.lastRoute = r.name;
}

async function afterRender(r) {
  // lazy video slots for cards that are open
  view.querySelectorAll("details[data-move][open]").forEach(fillVideo);
  if (r.name === "moves" && r.arg) {
    const el = $(`details.move[data-move="${CSS.escape(r.arg)}"]`);
    if (el) { el.open = true; fillVideo(el); el.scrollIntoView({ block: "start" }); }
  }
  if (r.name === "data") await refreshStorageUI();
}

// ---------------------------------------------------------------- shared pieces
const YT_ORIGIN = "https://www.youtube-nocookie.com";
function ytLink(v) { return `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}${v.start ? `&t=${v.start}s` : ""}`; }
function videoHTML(m, v) {
  const tags = [v.label ? `<span class="tag draft">${esc(v.label)}</span>` : "", v.short ? `<span class="tag">Short</span>` : "", v.status === "placeholder" ? `<span class="tag draft">Draft demo: needs confirmation</span>` : ""].join("");
  const cap = `<p class="vsrc">${tags}<span>${esc(v.note || "")}</span> <span class="muted">${esc(v.source || "")}</span></p>`;
  const btn = `<a class="btn small ytlink" href="${ytLink(v)}" target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a>`;
  if (!navigator.onLine) return `<figure class="vid" data-vid="${esc(v.id)}">${cap}<div class="video offline"><span>Offline. The video needs internet.<br>Cues and logging still work.</span></div>${btn}</figure>`;
  return `<figure class="vid" data-vid="${esc(v.id)}">${cap}<div class="video"><iframe loading="lazy" title="${esc(m.name)} demo video: ${esc(v.title || v.note || "")}" src="${YT_ORIGIN}/embed/${encodeURIComponent(v.id)}?rel=0&amp;playsinline=1&amp;modestbranding=1&amp;enablejsapi=1&amp;origin=${encodeURIComponent(location.origin)}${v.start ? `&amp;start=${v.start}` : ""}" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>${btn}</figure>`;
}
function videosHTML(m) {
  const vs = m.videos || [];
  if (!vs.length) return `<p class="muted vsrc">No demo video yet.</p>`;
  return vs.map((v) => videoHTML(m, v)).join("");
}
function fillVideo(details) {
  const slot = details.querySelector(".video-slot");
  if (!slot) return;
  const on = navigator.onLine ? "1" : "0";
  if (slot.dataset.filled === "1" && slot.dataset.online === on) return;
  slot.innerHTML = videosHTML(byId(details.dataset.move));
  slot.dataset.filled = "1"; slot.dataset.online = on;
  slot.querySelectorAll("iframe").forEach((f) => f.addEventListener("load", () => {
    try { f.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), YT_ORIGIN); } catch {}
  }));
}
// YouTube's iframe API reports playback errors (removed, embedding blocked...) by postMessage once we say "listening".
function onYTMessage(e) {
  if (!/youtube(-nocookie)?\.com$/.test(new URL(e.origin).hostname)) return;
  let d = e.data;
  try { if (typeof d === "string") d = JSON.parse(d); } catch { return; }
  if (!d || d.event !== "onError") return;
  const f = [...document.querySelectorAll(".video iframe")].find((x) => x.contentWindow === e.source);
  if (!f) return;
  const box = f.closest(".video");
  box.classList.add("offline", "failed");
  box.innerHTML = `<span>This video won't play here (YouTube error ${esc(String(d.info ?? ""))}).<br>Use the Open on YouTube button below.</span>`;
}
function listHTML(v) { return Array.isArray(v) ? `<ul class="cues">${v.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p>${esc(v)}</p>`; }
function cuesHTML(m) {
  return `
  <div class="video-slot"></div>
  ${m.rib_caution || isRibMove(m.id, S.content.plan, S.content.moves) ? `<p class="banner rib-note" style="margin-top:12px"><strong>Rib caution:</strong> ${esc(ribSummary(S.content.plan, m))}</p>` : ""}
  ${m.note ? `<p class="banner" style="margin-top:12px"><strong>Coach note:</strong> ${esc(m.note)}</p>` : ""}
  <div class="field"><p class="h4">Works</p><p>${esc(m.works)}</p></div>
  <div class="field"><p class="h4">Form cues</p><ul class="cues">${m.cues.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>
  <div class="field"><p class="h4">Avoid</p>${listHTML(m.avoid)}</div>
  <div class="field"><p class="h4">Easier</p><p>${esc(m.easier)}</p></div>
  <div class="field"><p class="h4">Harder</p><p>${esc(m.harder)}</p></div>`;
}
function isHinge(id) { return (S.content.plan.back_safety?.hinge_moves_to_pause || []).includes(id); }
function tagsHTML(m) {
  const lv = S.content.content_meta?.level_values;
  const t = [];
  if (m.level) t.push(`<span class="tag">${m.level === "basic" ? "Basic" : m.level === "next" ? "Next level" : esc(m.level)}</span>`);
  if (m.back_caution) t.push(`<span class="tag ${S.backPain ? "draft" : ""}">${S.backPain ? "Paused: back pain" : "Back caution"}</span>`);
  if (m.rib_caution || isRibMove(m.id, S.content.plan, S.content.moves)) {
    const paused = S.ribPain;
    const deferred = ribDeferred(m.id, S.level, S.content.plan, S.content.moves);
    t.push(`<span class="tag ${paused || deferred ? "draft" : ""}">${paused ? "Paused: rib or side pain" : deferred ? esc(ribWeekLabel(m.id, S.content.plan, S.content.moves)) : "Rib caution"}</span>`);
  }
  return t.length ? `<span class="tags">${t.join("")}</span>` : "";
}

// ---- logger ----
async function lastSetFor(moveId) {
  const all = await DB.allSets();
  for (let i = all.length - 1; i >= 0; i--) if (all[i].moveId === moveId) return all[i];
  return null;
}
function guessMetric(m, ps, last) {
  if (ps && ps.unit) return ps.unit;
  if (last) return last.metric || "reps";
  return m.group === "carry" ? "steps" : "reps";
}
async function loggerState(moveId, ps) {
  const m = byId(moveId);
  let st = S.logger.get(moveId);
  const todays = (await DB.setsOnDate(today())).filter((s) => s.moveId === moveId);
  if (!st) {
    const last = await lastSetFor(moveId);
    const metric = guessMetric(m, ps, last);
    const dflt = metric === "reps" ? 8 : 20;
    st = { metric, reps: ps && ps.reps ? firstNumber(ps.reps, dflt) : last ? last.reps : dflt, weight: last ? last.weight : null, side: null, touchedSide: false };
    S.logger.set(moveId, st);
  }
  if (ps && ps.unit) st.metric = ps.unit;
  const total = slotsFor(ps);
  const idx = todays.length;
  const auto = ps && ps.per_side && total ? (idx % 2 === 0 ? "L" : "R") : "";
  if (!st.touchedSide) st.side = auto;
  return { st, todays, total, idx, ps };
}
async function loggerHTML(moveId, ps, ctx) {
  const { st, todays, total, idx } = await loggerState(moveId, ps);
  const repLabel = { reps: "Reps", sec: "Seconds", steps: "Steps" }[st.metric];
  const wChips = WEIGHTS[S.unit].map((w) => `<button type="button" class="chip" data-act="w-chip" data-move="${moveId}" data-w="${w}" aria-pressed="${st.weight === w}" aria-label="${w} ${S.unit}">${w}</button>`).join("");
  const sideBtns = (ps && ps.per_side) || !ps ? `<div class="row tight" role="group" aria-label="Side">
      ${["", "L", "R"].map((x) => `<button type="button" class="chip" data-act="side" data-move="${moveId}" data-side="${x}" aria-pressed="${st.side === x}">${x === "" ? "Both / n/a" : x === "L" ? "Left" : "Right"}</button>`).join("")}</div>` : "";
  const needW = st.weight === null;
  const overflow = ps && total && idx >= total;
  const sideWord = st.side === "L" ? " · Left" : st.side === "R" ? " · Right" : "";
  const label = needW ? "Pick bell weight first"
    : ps && total ? (overflow ? "Log extra set" : `Log set ${ps.per_side ? Math.floor(idx / 2) + 1 : idx + 1} of ${ps.sets}${ps.per_side ? sideWord : ""}`)
      : `Log set ${todays.length + 1}${sideWord}`;
  const done = todays.map((s) => `<span class="pill">${s.side ? s.side + " · " : ""}${s.reps}${metricSuffix(s.metric)} × ${esc(formatWeight(s.weight, s.unit))}</span>`).join("");
  return `
  <div class="logger" data-move="${moveId}" data-ctx="${ctx}">
    <div class="step"><label for="r-${ctx}-${moveId}">${repLabel}</label>
      <button type="button" class="btn" data-act="reps-" data-move="${moveId}" aria-label="Fewer ${repLabel.toLowerCase()}">−</button>
      <input id="r-${ctx}-${moveId}" data-field="reps" data-move="${moveId}" inputmode="numeric" pattern="[0-9]*" value="${st.reps}">
      <button type="button" class="btn" data-act="reps+" data-move="${moveId}" aria-label="More ${repLabel.toLowerCase()}">+</button></div>
    <div class="step"><label for="w-${ctx}-${moveId}">Bell (${S.unit})</label>
      <button type="button" class="btn" data-act="w-" data-move="${moveId}" aria-label="Lighter bell">−</button>
      <input id="w-${ctx}-${moveId}" data-field="weight" data-move="${moveId}" inputmode="decimal" placeholder="—" value="${st.weight === null ? "" : st.weight}">
      <button type="button" class="btn" data-act="w+" data-move="${moveId}" aria-label="Heavier bell">+</button></div>
    <div class="chips" role="group" aria-label="Common bell weights">${wChips}<button type="button" class="chip" data-act="w-chip" data-move="${moveId}" data-w="0" aria-pressed="${st.weight === 0}">No bell</button></div>
    ${sideBtns}
    <button type="button" class="btn primary wide logbtn" data-act="log" data-move="${moveId}" ${needW ? "disabled" : ""}>${label}</button>
    <div class="done" data-done="${moveId}">${done ? done + `<button type="button" class="btn small" data-act="undo" data-move="${moveId}">Undo last</button>` : ""}</div>
  </div>`;
}
async function refreshMove(moveId) {
  for (const el of document.querySelectorAll(`.logger[data-move="${CSS.escape(moveId)}"]`)) {
    const ctx = el.dataset.ctx;
    const ps = ctx === "today" ? planSpec(moveId) : null;
    const tmp = document.createElement("div");
    tmp.innerHTML = await loggerHTML(moveId, ps, ctx);
    el.replaceWith(tmp.firstElementChild);
  }
  const p = $(`.prog[data-move="${CSS.escape(moveId)}"]`);
  if (p) p.textContent = await progText(moveId, planSpec(moveId));
}
function planSpec(moveId) {
  const it = S.curSess && S.curSess.items.find((i) => i.move === moveId);
  return it ? levelSpec(it, S.level) : null;
}
async function progText(moveId, ps) {
  const n = (await DB.setsOnDate(today())).filter((s) => s.moveId === moveId).length;
  const tot = slotsFor(ps);
  if (!tot) return n ? `${n} logged` : "";
  return n >= tot ? `✓ ${n} of ${tot} done` : n ? `${n} of ${tot} done` : "";
}

// ---------------------------------------------------------------- views
const MODE_LABEL = { normal: "Normal day", light: "Light day", skip: "Skip day" };
const MODE_FULL = { normal: "Normal day", light: "Slept badly: Light day", skip: "Slept very badly or unwell: Skip day" };
async function todayCard(m, ps, o = {}) {
  const cuesOpen = S.openCards.has("t:" + m.id);
  const head = `<div class="head"><div><h3>${esc(m.name)}</h3>${tagsHTML(m)}`;
  if (o.paused) {
    const why = o.reason === "rib" ? "rib or side pain" : "back pain";
    return `<article class="card paused" data-move="${m.id}" data-reason="${esc(o.reason || "back")}"><div class="head"><div><h3>${esc(m.name)}</h3>${tagsHTML(m)}<div class="rx">Paused: ${why}</div>
      <p class="muted">${o.reason === "rib" ? "Skipped while “Rib or side pain” is on. Stop that move for today. Nothing to log." : "Skipped while “Back pain today” is on. Nothing to log. See the pain-free substitutes below."}</p></div></div></article>`;
  }
  if (ps === null && o.notYet) {
    const rib = isRibMove(m.id, S.content.plan, S.content.moves);
    const when = rib ? ribWeekLabel(m.id, S.content.plan, S.content.moves) : "Not in this week";
    return `<article class="card later" data-move="${m.id}"><div class="head"><div><h3>${esc(m.name)}</h3>${tagsHTML(m)}<div class="rx">${esc(when)}</div>
      ${rib ? `<p class="muted">${esc(ribSummary(S.content.plan, m))}</p>` : (m.note ? `<p class="muted">${esc(m.note)}</p>` : "")}</div></div></article>`;
  }
  const rx = ps ? `<div class="rx">${esc(prescription(ps))}</div>${ps.note ? `<div class="muted">${esc(ps.note)}</div>` : ""}${ps.rest_sec ? `<div class="muted">Rest ${esc(ps.rest_sec)} s</div>` : ""}` : `<div class="rx">${esc(o.sub || "Your call: a few easy sets")}</div>`;
  return `<article class="card" data-move="${m.id}">
    ${head}${rx}<div class="prog" data-move="${m.id}">${esc(await progText(m.id, ps))}</div></div></div>
    <details class="fold" data-move="${m.id}" ${cuesOpen ? "open" : ""} data-key="t:${m.id}"><summary>Form cues and videos</summary><div class="fold-body">${cuesHTML(m)}</div></details>
    ${await loggerHTML(m.id, ps, "today")}
  </article>`;
}

async function viewToday() {
  const plan = S.content.plan;
  const sets = await DB.allSets();
  const lastExp = await DB.getMeta("lastExport", null);
  S.day = await DB.getDay(today());
  const hasLight = !!plan.light_day;
  let mode = S.day.mode || (hasLight ? sleepSuggestion(S.day.sleep) : null) || "normal";
  if (!hasLight) mode = "normal";
  S.mode = mode;
  const nudge = exportNudge(lastExp, sets.length);
  const bs = plan.back_safety, bad = plan.bad_sleep;
  const lv = plan.levels.length > 1 ? `<div class="seg" role="group" aria-label="Plan week">${plan.levels.map((l) => `<button type="button" class="btn" data-act="level" data-level="${esc(l.id)}" aria-pressed="${l.id === S.level}">${esc(l.label)}</button>`).join("")}</div>` : "";
  const curLv = plan.levels.find((l) => l.id === S.level);
  let html = nudge ? `<div class="banner" id="export-nudge">${esc(nudge)} <a href="#/data">Open Data</a></div>` : "";

  if (bs) html += `<section class="card safety" id="back-card" aria-labelledby="back-h"><div class="head"><div>
      <h2 id="back-h" style="margin:0 0 6px">Back first</h2>
      <p><strong>Any new or worse low-back pain, leg numbness or tingling, or a weak leg: stop, put the bell down.</strong> Then switch this on:</p></div></div>
      <div style="padding:0 16px 12px"><button type="button" class="btn wide" id="backpain" data-act="backpain" aria-pressed="${S.backPain}">${S.backPain ? "ON: back pain today. Hinges are paused" : "Back pain today? Skip hinges"}</button>
      ${S.backPain ? `<p class="banner" id="backpain-note"><strong>Hinges paused:</strong> deadlift, swing, RDL and bent-over rows are hidden below. Pain-free substitutes are listed instead. If the pain is gone in 1-2 days, restart one level easier (raised-bell deadlift, no swings). If it lasts more than 2-3 days, or returns at light weights, see a doctor first.</p>` : ""}</div>
      <details class="fold"><summary>Back rules in full</summary><div class="fold-body">
        <p>${esc(bs.context)}</p>
        <p class="h4">Stop signs</p>${listHTML(bs.stop_signs_now)}
        <p class="h4">If back pain</p>${listHTML(bs.if_back_pain)}
        <p><strong>See a doctor now:</strong> ${esc(bs.see_doctor_now)}</p>
        <p class="muted">${esc(bs.coach_note)}</p></div></details></section>`;

  if (hasLight) {
    const sug = sleepSuggestion(S.day.sleep);
    html += `<section class="card" id="sleep-card" aria-labelledby="sleep-h"><div class="head"><div><h2 id="sleep-h" style="margin:0">Slept badly? Light day</h2></div></div>
      <div style="padding:0 16px 14px">
      <div class="seg" role="group" aria-label="Day type">
        ${["normal", "light", "skip"].map((k) => `<button type="button" class="btn" data-act="mode" data-mode="${k}" aria-pressed="${mode === k}" aria-label="${esc(MODE_FULL[k])}">${esc(MODE_LABEL[k])}</button>`).join("")}</div>
      <div class="step" style="margin-top:12px"><label for="sleep">Hours slept</label><input id="sleep" data-field="sleep" inputmode="decimal" placeholder="e.g. 5.5" value="${typeof S.day.sleep === "number" ? S.day.sleep : ""}"></div>
      ${sug && sug !== "normal" && !S.day.mode ? `<p class="banner" id="sleep-suggest">Under ${sug === "skip" ? "4" : "6"} hours: switched to ${sug === "skip" ? "Skip day" : "Light Day"}. Tap Normal day to override.</p>` : ""}
      <p class="hint muted"><strong>Light Day if:</strong> ${esc(bad.light_day_trigger)}<br><strong>Skip if:</strong> ${esc(bad.skip_trigger)}<br>${esc(bad.timing)}</p></div></section>`;
  }

  const schedDays = S.sessionDays || normalizeSessionDays(plan.schedule?.days || DEFAULT_SESSION_DAYS);
  const st = sessionStatus(today(), schedDays, S.planStart);
  html += `<section class="card" id="schedule-card" aria-labelledby="sched-h"><div class="head"><div>
      <h2 id="sched-h" style="margin:0 0 6px">This week's sessions</h2>
      <p id="sched-today">Today is <strong>${esc(st.dayName)}</strong>. ${st.isSessionDay ? "<strong>Session day.</strong>" : "<strong>Rest day.</strong>"}</p>
      <p id="sched-next">${st.isSessionDay ? "You're on a session day." : "Next session:"} <strong id="sched-next-date">${esc(formatLongDate(st.nextSessionDate))}</strong>${st.isSessionDay ? " is today." : "."}</p>
      <p class="muted" id="sched-days">Default session days: ${esc(schedDays.join(", "))}. Keep a rest day between sessions.</p></div></div>
      <div style="padding:0 16px 14px">
        <div class="step"><label for="plan-start">First session date</label>
          <input id="plan-start" data-field="plan-start" type="date" value="${S.planStart ? esc(S.planStart) : ""}" aria-describedby="plan-start-hint"></div>
        <p class="hint muted" id="plan-start-hint">Optional. Saved on this phone only. Used to find the next session. Leave blank to count from today.</p>
      </div></section>`;

  const rc = plan.rib_caution;
  if (rc && (rc.moves || []).length) {
    html += `<section class="card safety" id="rib-card" aria-labelledby="rib-h"><div class="head"><div>
      <h2 id="rib-h" style="margin:0 0 6px">Ribs and side</h2>
      <p>${esc(rc.summary || GENERIC_RIB)}</p></div></div>
      <div style="padding:0 16px 12px"><button type="button" class="btn wide" id="ribpain" data-act="ribpain" aria-pressed="${S.ribPain}">${S.ribPain ? "ON: rib or side pain today. Those moves are paused" : "Rib or side pain? Stop that move today"}</button>
      ${S.ribPain ? `<p class="banner" id="ribpain-note"><strong>Paused for today:</strong> ${(rc.moves || []).map((id) => esc((byId(id) || {}).name || id)).join(", ")}. ${esc(rc.stop || "Stop that move for the day on any rib or side pain.")}</p>` : ""}
      <p class="hint muted">${esc(rc.weeks_1_2 || "")} ${esc(rc.from_week_3 || "")}</p></div></section>`;
  }

  const sess = mode === "light" ? plan.light_day : plan.sessions[0];
  S.curSess = mode === "skip" ? { items: [] } : sess;
  if (mode === "skip") {
    html += `<section aria-labelledby="sess-h"><h2 id="sess-h">Skip day</h2><div class="banner" id="skip-note"><p><strong>${esc(plan.skip_day.text)}</strong></p><p>${esc(plan.skip_day.trigger)}</p></div></section>`;
    for (const id of plan.skip_day.keep) { const m = byId(id); if (m) html += await todayCard(m, null, { sub: "Optional: a few easy, slow reps" }); }
  } else {
    html += `<section aria-labelledby="sess-h"><h2 id="sess-h">${esc(sess.name)}</h2><p class="muted">${esc(plan.name)}</p>
      ${mode === "normal" ? `${lv}${curLv && curLv.focus ? `<p id="week-focus"><strong>${esc(curLv.label)}: ${esc(curLv.focus)}.</strong> ${esc(curLv.change)}</p>` : ""}` : `<ul class="cues" id="light-notes">${(sess.notes || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`}
      <details class="card fold" style="margin-top:12px"><summary>Warm-up${sess.warmup_minutes ? ` (${sess.warmup_minutes} min)` : ""} and notes</summary><div class="fold-body">
        ${sess.warmup.length ? `<ul class="cues">${sess.warmup.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
        ${sess.rest ? `<p><strong>${esc(sess.rest)}</strong></p>` : ""}
        ${plan.notes.length ? `<ul class="cues">${plan.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
        ${sess.cooldown ? `<p><strong>Cool-down:</strong> ${esc(sess.cooldown)}</p>` : ""}
      </div></details>
      <div class="row"><label class="btn small" style="gap:10px"><input type="checkbox" id="wake" ${S.wakeOn ? "checked" : ""} style="width:28px;height:28px"> Keep screen on</label></div></section>`;
    let lastBlock = null;
    for (const it of sess.items) {
      const m = byId(it.move);
      if (!m) continue;
      if (it.block && it.block.n !== lastBlock) { lastBlock = it.block.n; html += `<h2 class="block">${esc(it.block.n + ". " + it.block.name)}</h2>`; }
      const ps = levelSpec(it, S.level);
      const ribStop = S.ribPain && isRibMove(m.id, plan, S.content.moves);
      const deferred = ps === null || ribDeferred(m.id, S.level, plan, S.content.moves);
      if (deferred && !ribStop) html += await todayCard(m, null, { notYet: true });
      else if (ribStop) html += await todayCard(m, ps, { paused: true, reason: "rib" });
      else if (S.backPain && isHinge(m.id)) html += await todayCard(m, ps, { paused: true, reason: "back" });
      else html += await todayCard(m, ps);
    }
    if (S.backPain && bs) {
      const inSess = new Set(sess.items.filter((i) => levelSpec(i, S.level) && !isHinge(i.move) && !(S.ribPain && isRibMove(i.move, plan, S.content.moves))).map((i) => i.move));
      const subs = bs.substitutes.filter((id) => !inSess.has(id) && byId(id));
      const usable = [], later = [];
      for (const id of subs) {
        if (ribDeferred(id, S.level, plan, S.content.moves)) later.push(id);
        else if (S.ribPain && isRibMove(id, plan, S.content.moves)) later.push(id);
        else usable.push(id);
      }
      if (usable.length) {
        html += `<h2 class="block" id="subs-h">Pain-free substitutes (optional)</h2>`;
        for (const id of usable) html += await todayCard(byId(id), null, { sub: "Substitute: easy sets, only if it feels fine" });
      }
      for (const id of later) html += await todayCard(byId(id), null, { notYet: true });
    }
  }
  html += `<details class="card fold" id="plan-rules"><summary>Plan rules: effort, progression, bells</summary><div class="fold-body">${planRulesHTML(plan)}</div></details>
  <p class="muted">Want a move that isn't in today's plan? Log it from <a href="#/moves">Moves</a>. <a href="#/sources">Sources &amp; credits</a></p>`;
  return html;
}

function planRulesHTML(plan) {
  const e = plan.effort || {}, p = plan.progression || {}, b = plan.bells || {}, d = plan.deload || {};
  const lines = (arr) => (arr && arr.length ? `<ul class="cues">${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  return `${e.rpe_scale ? `<p class="h4">Effort</p><p>${esc(e.rpe_scale)}</p><p>${esc(e.talk_test)}</p><p><strong>${esc(e.form_rule)}</strong></p>` : ""}
  ${b.one_bell ? `<p class="h4">Bells</p><p><strong>One bell:</strong> ${esc(b.one_bell)}</p><p><strong>Two bells:</strong> ${esc(b.two_bells)}</p><p>${esc(b.pick_a_weight)}</p>` : ""}
  ${p.steps ? `<p class="h4">Progression</p><p>${esc(p.order)}</p>${lines(p.steps)}${lines(p.never)}` : ""}
  ${d.scheduled ? `<p class="h4">Deload</p><p>${esc(d.scheduled)} Also: ${esc(d.also_when)}</p>` : ""}
  ${plan.swaps && plan.swaps.swaps ? `<p class="h4">From week 5: Wednesday variation</p><p>${esc(plan.swaps.label)}</p><ul class="cues">${plan.swaps.swaps.map((s) => `<li><strong>${esc((byId(s.replace) || {}).name || s.replace)}</strong> → ${esc((byId(s.with) || {}).name || s.with)}: ${esc(s.when)}</li>`).join("")}</ul>` : ""}
  ${(plan.logging || []).length ? `<p class="h4">Worth noting each session</p>${lines(plan.logging)}<p class="hint muted">This app logs sets, reps, bell size and hours slept. Note RPE and pain yourself for now.</p>` : ""}`;
}

async function viewMoves(r) {
  const c = S.content;
  const f = S.filter;
  let html = `<div class="chips" role="group" aria-label="Filter by group"><button type="button" class="chip" data-act="filter" data-g="all" aria-pressed="${f === "all"}">All ${c.moves.length}</button>
    ${c.groups.map((g) => `<button type="button" class="chip" data-act="filter" data-g="${esc(g.id)}" aria-pressed="${f === g.id}">${esc(g.name)}</button>`).join("")}</div>`;
  if (c.intro.howto.length) html += `<details class="card fold"><summary>How to use</summary><div class="fold-body"><ul class="cues">${c.intro.howto.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>${c.intro.note ? `<p><strong>Note:</strong> ${esc(c.intro.note)}</p>` : ""}${c.plan.learn_order ? `<p><strong>Learn in this order:</strong> ${c.plan.learn_order.map((id) => esc((byId(id) || {}).name || id)).join(" → ")}</p>` : ""}</div></details>`;
  for (const g of c.groups) {
    if (f !== "all" && f !== g.id) continue;
    html += `<h2>${esc(g.name)}</h2>`;
    for (const m of c.moves.filter((x) => x.group === g.id)) {
      const open = S.openCards.has("m:" + m.id) || r.arg === m.id;
      html += `<details class="move" data-move="${m.id}" data-key="m:${m.id}" ${open ? "open" : ""}>
        <summary><h3>${esc(m.name)}</h3>${tagsHTML(m)}<span class="muted">${esc(m.works)}</span></summary>
        <div class="body">${cuesHTML(m)}</div>
        ${open ? await loggerHTML(m.id, null, "moves") : `<div class="logger-slot" data-move="${m.id}"></div>`}
      </details>`;
    }
  }
  html += `<p class="muted" style="margin-top:20px">Form references and video credits: <a href="#/sources">Sources &amp; credits</a></p>`;
  return html;
}

async function viewHistory() {
  const sets = (await DB.allSets()).reverse();
  if (!sets.length) return `<div class="empty"><p><strong>No sets logged yet.</strong></p><p>Log a set on the Today tab and it shows up here.</p></div>`;
  const byDay = new Map();
  for (const s of sets) { if (!byDay.has(s.date)) byDay.set(s.date, []); byDay.get(s.date).push(s); }
  let html = `<p class="muted">${sets.length} sets on ${byDay.size} days.</p>`;
  for (const [date, list] of byDay) {
    const d = new Date(list[0].ts);
    const moves = new Set(list.map((s) => s.moveId)).size;
    html += `<div class="day"><h2 style="margin:0">${esc(d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }))}</h2><span class="muted">${list.length} sets · ${moves} moves</span></div>`;
    for (const s of list) {
      html += `<div class="setrow"><span><span class="t">${esc(s.moveName)}</span><br><span class="muted">${esc(localTime(s.ts))} · ${s.side ? s.side + " · " : ""}${s.reps}${s.metric === "reps" || !s.metric ? " reps" : metricSuffix(s.metric)} × ${esc(formatWeight(s.weight, s.unit))}${s.session === "light" ? " · Light Day" : ""}</span></span>
        <button type="button" class="btn small" data-act="del-set" data-id="${esc(s.id)}" aria-label="Delete this ${esc(s.moveName)} set">Delete</button></div>`;
    }
  }
  return html;
}

async function viewData() {
  const sets = await DB.allSets();
  const lastExp = await DB.getMeta("lastExport", null);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [new File(["x"], "x.json", { type: "application/json" })] }));
  const b = S.content.build;
  return `
  <section aria-labelledby="st-h"><h2 id="st-h">Your log lives on this phone</h2>
    <p>${sets.length} sets saved in this browser's database (IndexedDB). Nothing is sent anywhere.</p>
    <dl class="kv">
      <dt>Protected storage</dt><dd><span id="persist-status" class="status">checking…</span></dd>
      <dt>Space used</dt><dd id="storage-estimate">checking…</dd>
      <dt>Backup</dt><dd><span id="last-export" class="status">${esc(lastExportText(lastExp))}</span></dd>
    </dl>
    <div class="row"><button type="button" class="btn small" data-act="persist">Ask Chrome to protect my data</button>
      ${S.installEvt ? `<button type="button" class="btn small" data-act="install">Install app</button>` : ""}</div>
  </section>
  <section aria-labelledby="bk-h"><h2 id="bk-h">Backup and restore</h2>
    <div class="row"><button type="button" class="btn primary" id="export-json" data-act="export-json">Export JSON</button>
      <button type="button" class="btn" id="export-csv" data-act="export-csv">Export CSV</button>
      ${canShare ? `<button type="button" class="btn" id="share-backup" data-act="share">Share backup…</button>` : ""}</div>
    <p class="hint muted">JSON restores into this app. CSV opens in a spreadsheet. "Share" sends the file to any app you pick (Drive, email, Messages…).</p>
    <label class="btn" id="import-label">Import backup (JSON)<input class="sr" type="file" id="import-file" accept="application/json,.json"></label>
    <p class="hint muted">Import asks before changing anything: merge keeps what's here, replace swaps it.</p>
  </section>
  <section aria-labelledby="th-h"><h2 id="th-h">Display</h2>
    <div class="seg" role="group" aria-label="Theme">
      ${[["standard", "Standard"], ["contrast", "High contrast"], ["dark", "Dark"]].map(([k, l]) => `<button type="button" class="btn" data-act="theme" data-theme-name="${k}" aria-pressed="${S.theme === k}">${l}</button>`).join("")}</div>
    <h3 style="margin-top:16px">Bell weight unit</h3>
    <div class="seg" role="group" aria-label="Unit">${["lb", "kg"].map((u) => `<button type="button" class="btn" data-act="unit" data-unit="${u}" aria-pressed="${S.unit === u}">${u}</button>`).join("")}</div>
  </section>
  <section aria-labelledby="ab-h"><h2 id="ab-h">About</h2>
    <dl class="kv"><dt>Content</dt><dd>${esc(b.source.split("/").pop())} (${esc(b.plan_kind)} plan${S.content.content_meta?.owner && S.content.content_meta.owner !== "Coach" ? ", by " + esc(S.content.content_meta.owner) : ""})</dd>
    <dt>Built</dt><dd>${esc(b.generated)}</dd>
    <dt>Offline</dt><dd id="sw-status">checking…</dd></dl>
    <div class="row"><a class="btn" id="sources-link" href="#/sources">Sources &amp; credits</a></div>
    <p class="hint muted">Videos stream from YouTube (privacy-enhanced mode) and need internet. Everything else works offline.</p>
    <div class="row"><button type="button" class="btn danger" data-act="wipe">Delete all my data…</button></div>
  </section>`;
}

async function viewSources() {
  const c = S.content, vv = c.content_meta?.video_verification;
  const refs = c.references || [];
  const nVid = c.moves.reduce((n, m) => n + (m.videos || []).length, 0);
  return `<section aria-labelledby="src-h"><h2 id="src-h">Where this comes from</h2>
    <p>Coaching content and the beginner plan included with this app${c.content_meta?.owner && c.content_meta.owner !== "Coach" ? ` by <strong>${esc(c.content_meta.owner)}</strong>` : ""}.${c.plan.version ? `, plan version ${esc(c.plan.version)}` : ""}. ${esc(c.plan.back_safety?.coach_note || "")}</p>
    ${refs.length ? `<h3>Form references</h3><ul class="cues" id="refs">${refs.map((r) => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.label)} ↗</a></li>`).join("")}</ul>` : ""}
    <h3>Videos (${nVid})</h3>
    <p>${vv ? `${esc(vv.method)}<br><strong>Checked ${esc(vv.date_checked)}.</strong> ${esc(vv.limits)}` : "Every video is checked against YouTube when the app is built."}</p>
    <p>Videos play from YouTube in privacy-enhanced mode and need internet. If one won't play, tap <em>Open on YouTube</em> under it.</p>
    <details class="card fold"><summary>All video credits</summary><div class="fold-body"><ul class="cues" id="credits">
      ${c.moves.flatMap((m) => (m.videos || []).map((v) => `<li><strong>${esc(m.name)}:</strong> <a href="${ytLink(v)}" target="_blank" rel="noopener noreferrer">${esc(v.title || v.note || v.id)} ↗</a> <span class="muted">(${esc(v.source)}${v.label ? "; " + esc(v.label) : ""})</span></li>`)).join("")}
    </ul></div></details>
    <div class="row"><a class="btn" href="#/data">Back to Data</a></div></section>`;
}

async function refreshStorageUI() {
  const st = await DB.persistStatus();
  const ps = $("#persist-status");
  if (ps) {
    ps.className = "status" + (st.persisted ? " good" : "");
    ps.textContent = !st.supported ? "Not supported by this browser" : st.persisted ? "Granted ✔ (Chrome won't auto-clear it)" : "Not granted yet. Chrome may clear it if the phone runs low on space. Installing the app usually fixes this.";
    ps.dataset.persisted = String(!!st.persisted);
  }
  const se = $("#storage-estimate");
  if (se) se.textContent = st.usage === null ? "Estimate not available" : `${fmtBytes(st.usage)} of ${fmtBytes(st.quota)} available to this app`;
  const sw = $("#sw-status");
  if (sw) {
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : null;
    sw.textContent = reg && reg.active ? "Ready: works without internet" : "Not ready yet (reload once online)";
    sw.dataset.ready = reg && reg.active ? "1" : "0";
  }
}
function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(1) + " GB";
}

// ---------------------------------------------------------------- events
function onToggle(e) {
  const d = e.target;
  if (!(d instanceof HTMLDetailsElement) || !d.dataset.key) return;
  if (d.open) S.openCards.add(d.dataset.key); else S.openCards.delete(d.dataset.key);
  if (d.open) {
    fillVideo(d);
    const slot = d.querySelector(".logger-slot");
    if (slot) loggerHTML(slot.dataset.move, null, "moves").then((h) => { slot.outerHTML = h; });
  }
}
function onInput(e) {
  const t = e.target;
  if (!t.dataset || !t.dataset.field) return;
  if (t.dataset.field === "sleep") return;
  const st = S.logger.get(t.dataset.move);
  if (!st) return;
  if (t.dataset.field === "reps") st.reps = Math.max(0, parseInt(t.value, 10) || 0);
  if (t.dataset.field === "weight") { const v = parseFloat(t.value); st.weight = Number.isFinite(v) && v >= 0 ? v : null; const lb = t.closest(".logger")?.querySelector('[data-act="log"]'); if (lb) lb.disabled = st.weight === null; }
}
async function onChange(e) {
  const t = e.target;
  if (t.id === "sleep") {
    const v = parseFloat(t.value);
    const sleep = Number.isFinite(v) && v >= 0 && v <= 24 ? v : null;
    await DB.setDay(today(), { sleep });
    await route(); return;
  }
  if (t.id === "plan-start") {
    const v = (t.value || "").trim();
    S.planStart = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
    await DB.setMeta("planStart", S.planStart);
    await route(); return;
  }
  if (t.id === "wake") { S.wakeOn = t.checked; if (S.wakeOn) acquireWake(); else releaseWake(); }
  if (t.id === "import-file" && t.files[0]) { const f = t.files[0]; t.value = ""; await startImport(f); }
}

async function onClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act, id = b.dataset.move;
  const st = id ? S.logger.get(id) : null;
  switch (act) {
    case "reps+": case "reps-": st.reps = Math.max(0, st.reps + (act === "reps+" ? 1 : -1)); syncInputs(id); break;
    case "w+": st.weight = (st.weight ?? 0) + STEP[S.unit]; await refreshMove(id); break;
    case "w-": st.weight = Math.max(0, (st.weight ?? STEP[S.unit]) - STEP[S.unit]); await refreshMove(id); break;
    case "w-chip": st.weight = Number(b.dataset.w); await refreshMove(id); break;
    case "side": st.side = b.dataset.side; st.touchedSide = true; await refreshMove(id); break;
    case "log": await logSet(id, b.closest(".logger").dataset.ctx); break;
    case "undo": await undoLast(id); break;
    case "del-set": if (await confirmDlg("Delete this set?", "It will be removed from your history.", "Delete")) { await DB.deleteSet(b.dataset.id); await route(); } break;
    case "mode": await DB.setDay(today(), { mode: b.dataset.mode }); await route(); break;
    case "backpain": S.backPain = !S.backPain; await DB.setMeta("backPain", S.backPain); await route(); toast(S.backPain ? "Hinges paused. Pain-free substitutes shown." : "Back pain off. Hinges are back."); break;
    case "ribpain": S.ribPain = !S.ribPain; await DB.setMeta("ribPain", S.ribPain); await route(); toast(S.ribPain ? "Those moves are paused for today." : "Rib or side pain off. Moves are back if they're in this week."); break;
    case "level": S.level = b.dataset.level; await DB.setMeta("level", S.level); await route(); break;
    case "filter": S.filter = b.dataset.g; await route(); break;
    case "theme": S.theme = b.dataset.themeName; await DB.setMeta("theme", S.theme); applyTheme(); await route(); break;
    case "unit": S.unit = b.dataset.unit; await DB.setMeta("unit", S.unit); S.logger.forEach((s) => { s.weight = s.weight; }); await route(); break;
    case "export-json": await doExport("json"); break;
    case "export-csv": await doExport("csv"); break;
    case "share": await doExport("share"); break;
    case "persist": { const g = await DB.requestPersist("button"); toast(g ? "Storage protected." : "Chrome didn't grant it yet. Try after installing the app."); await refreshStorageUI(); break; }
    case "install": if (S.installEvt) { S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; await route(); } break;
    case "wipe": await wipeAll(); break;
    case "rest-skip": stopRest(); break;
  }
}
function syncInputs(id) {
  const st = S.logger.get(id);
  document.querySelectorAll(`.logger[data-move="${CSS.escape(id)}"] [data-field="reps"]`).forEach((i) => (i.value = st.reps));
}

// ---------------------------------------------------------------- logging
async function logSet(moveId, ctx) {
  const st = S.logger.get(moveId);
  if (st.weight === null) return;
  const m = byId(moveId);
  const ps = ctx === "today" ? planSpec(moveId) : null;
  const firstEver = (await DB.allSets()).length === 0;
  const ts = Date.now();
  const rec = { id: crypto.randomUUID(), ts, date: localDate(ts), moveId, moveName: m.name, reps: st.reps, metric: st.metric || "reps", weight: st.weight, unit: S.unit, side: st.side || "",
    ...(ctx === "today" ? { session: S.mode === "light" ? "light" : S.mode === "skip" ? "skip" : (S.curSess.id || "plan"), level: S.level } : {}) };
  await DB.addSet(rec);
  if (firstEver) await DB.requestPersist("first-log");
  await refreshMove(moveId);
  const sess = ctx === "today";
  toast(`Logged: ${m.name}, ${rec.reps}${metricSuffix(rec.metric)} × ${formatWeight(rec.weight, rec.unit)}`);
  if (navigator.vibrate) navigator.vibrate(30);
  if (sess && S.mode !== "skip") startRest(ps && ps.rest_sec ? restSeconds(ps.rest_sec) : 90);
}
async function undoLast(moveId) {
  const todays = (await DB.setsOnDate(today())).filter((s) => s.moveId === moveId);
  const last = todays[todays.length - 1];
  if (last) { await DB.deleteSet(last.id); S.logger.get(moveId).touchedSide = false; await refreshMove(moveId); toast("Last set removed."); }
}

// ---------------------------------------------------------------- rest timer / wake lock / toast
function startRest(seconds = 90) {
  stopRest();
  let left = seconds;
  const el = $("#rest"), t = $("#rest-time");
  const paint = () => { t.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`; };
  el.hidden = false; document.body.classList.add("resting"); paint();
  S.restTimer = setInterval(() => { left--; if (left <= 0) { stopRest(); if (navigator.vibrate) navigator.vibrate([200, 100, 200]); toast("Rest over. Next set."); } else paint(); }, 1000);
}
function stopRest() { clearInterval(S.restTimer); S.restTimer = null; $("#rest").hidden = true; document.body.classList.remove("resting"); }
async function acquireWake() { try { if ("wakeLock" in navigator) S.wake = await navigator.wakeLock.request("screen"); } catch {} }
function releaseWake() { try { S.wake && S.wake.release(); } catch {} S.wake = null; }
let toastT;
function toast(msg, reload) {
  const el = $("#toast");
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (el.hidden = true), reload ? 8000 : 2600);
}

// ---------------------------------------------------------------- dialogs
function dialog(html) {
  const d = $("#dlg");
  d.innerHTML = html;
  return new Promise((res) => {
    let settled = false;
    const fin = (v) => { if (settled) return; settled = true; d.removeEventListener("close", onClose); if (d.open) d.close(); res(v); };
    // A previous dialog's queued "close" event can arrive after this one opened; ignore it while we're open. Esc = cancel (null).
    const onClose = () => { if (d.open) return; fin(null); };
    d.querySelectorAll("[data-choice]").forEach((b) => (b.onclick = () => fin(b.dataset.choice)));
    d.addEventListener("close", onClose);
    d.showModal();
  });
}
async function confirmDlg(title, text, okLabel) {
  const r = await dialog(`<h2 id="dlg-title">${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button type="button" class="btn" data-choice="no">Cancel</button><button type="button" class="btn primary" data-choice="yes">${esc(okLabel)}</button></div>`);
  return r === "yes";
}

// ---------------------------------------------------------------- export / import
function download(name, mime, text) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function doExport(kind) {
  const sets = await DB.allSets();
  const stamp = localDate(Date.now());
  const json = JSON.stringify(makeBackup(sets, { days: await DB.allDays() }), null, 1);
  if (kind === "json") download(`kettlebell-log-${stamp}.json`, "application/json", json);
  else if (kind === "csv") download(`kettlebell-log-${stamp}.csv`, "text/csv", toCSV(sets));
  else if (kind === "share") {
    const file = new File([json], `kettlebell-log-${stamp}.json`, { type: "application/json" });
    try { await navigator.share({ files: [file], title: "Kettlebell log backup" }); } catch (e) { if (e.name === "AbortError") return; toast("Sharing failed. Use Export JSON instead."); return; }
  }
  await DB.setMeta("lastExport", Date.now());
  const le = $("#last-export"); if (le) le.textContent = lastExportText(Date.now());
  toast(kind === "csv" ? "CSV saved to Downloads." : kind === "json" ? "Backup saved to Downloads." : "Backup shared.");
}
async function startImport(file) {
  if (file.size > MAX_IMPORT_BYTES) { await dialog(`<h2 id="dlg-title">File too large</h2><p>Backups are small. This file is ${fmtBytes(file.size)}, so it's probably the wrong file.</p><div class="row"><button type="button" class="btn primary" data-choice="ok">OK</button></div>`); return; }
  let obj;
  try { obj = JSON.parse(await file.text()); } catch { obj = null; }
  const v = obj === null ? { ok: false, errors: ["That file isn't valid JSON."] } : validateBackup(obj);
  if (!v.ok) {
    await dialog(`<h2 id="dlg-title">Can't import this file</h2><p>Nothing was changed.</p><ul class="cues" id="import-errors">${v.errors.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><div class="row"><button type="button" class="btn primary" data-choice="ok">OK</button></div>`);
    return;
  }
  const existing = await DB.allSets();
  const { add, dup } = planMerge(existing, v.sets);
  const range = v.sets.length ? `${v.sets[0].date} to ${v.sets[v.sets.length - 1].date}` : "no sets";
  const choice = await dialog(`<h2 id="dlg-title">Import backup?</h2>
    <p id="import-summary">File has <strong>${v.sets.length}</strong> sets (${esc(range)}). <strong>${add.length}</strong> are new, ${dup} are already here. This phone has ${existing.length} sets now.</p>
    <div class="row"><button type="button" class="btn primary" data-choice="merge">Merge (keep both)</button>
    <button type="button" class="btn danger" data-choice="replace">Replace everything…</button>
    <button type="button" class="btn" data-choice="cancel">Cancel</button></div>`);
  if (choice === "merge") { await DB.addMany(add); const have = await DB.allDays(); const fresh = Object.fromEntries(Object.entries(v.days || {}).filter(([k]) => !(k in have))); await DB.putDays(fresh, false); toast(`Imported ${add.length} new sets.`); }
  else if (choice === "replace") {
    const ok = await confirmDlg("Replace all data?", `This deletes the ${existing.length} sets on this phone and loads the ${v.sets.length} from the file. Export first if you're unsure.`, "Yes, replace");
    if (!ok) return;
    await DB.replaceAll(v.sets); await DB.putDays(v.days || {}, true); toast(`Replaced with ${v.sets.length} sets.`);
  } else return;
  S.logger.clear();
  await route();
}
async function wipeAll() {
  const n = (await DB.allSets()).length;
  if (!(await confirmDlg("Delete all your data?", `This permanently deletes ${n} logged sets from this phone. Export a backup first if you want to keep them.`, "Delete everything"))) return;
  await DB.clearSets(); await DB.putDays({}, true); await DB.setMeta("lastExport", null); await DB.setMeta("backPain", false); await DB.setMeta("ribPain", false); await DB.setMeta("planStart", null); S.backPain = false; S.ribPain = false; S.planStart = null; S.logger.clear();
  toast("All data deleted."); await route();
}

boot().catch((e) => { view.innerHTML = `<div class="banner">Something went wrong loading the app: ${esc(e.message)}. Reload the page.</div>`; console.error(e); });
