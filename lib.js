// Pure helpers (no DOM, no IndexedDB) so they can be unit-tested in Node and used in the page.
export const SCHEMA = 1;
export const APP_ID = "kettlebell-workout";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function pad2(n) { return String(n).padStart(2, "0"); }
export function localDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
export function localTime(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function daysAgo(ts, now = Date.now()) {
  if (!ts) return null;
  return Math.max(0, Math.floor((now - ts) / 86400000));
}
export function lastExportText(ts, now = Date.now()) {
  const n = daysAgo(ts, now);
  if (n === null) return "Never exported";
  if (n === 0) return "Last export: today";
  if (n === 1) return "Last export: 1 day ago";
  return `Last export: ${n} days ago`;
}
export function exportNudge(ts, setCount, now = Date.now()) {
  if (!setCount) return null;
  const n = daysAgo(ts, now);
  if (n === null) return "You haven't saved a backup yet. One tap exports your log.";
  if (n >= 7) return `Last export was ${n} days ago. Time for a fresh backup?`;
  return null;
}

// ---------- CSV ----------
const CSV_COLS = ["id", "timestamp_iso", "date", "time", "move_id", "move", "side", "reps", "metric", "weight", "unit", "session", "level"];
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  // neutralise spreadsheet formula injection (text cells only)
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCSV(sets) {
  const rows = [CSV_COLS.join(",")];
  for (const s of [...sets].sort((a, b) => a.ts - b.ts)) {
    rows.push([s.id, new Date(s.ts).toISOString(), s.date, localTime(s.ts), s.moveId, s.moveName, s.side || "", s.reps, s.metric || "reps", s.weight, s.unit || "lb", s.session || "", s.level || ""].map(csvCell).join(","));
  }
  return rows.join("\r\n") + "\r\n";
}
export function parseCSV(text) { // minimal RFC4180 parser, used by tests to check the export independently
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------- backup JSON ----------
export function makeBackup(sets, extra = {}) {
  return { app: APP_ID, schema: SCHEMA, exportedAt: new Date().toISOString(), count: sets.length, sets: [...sets].sort((a, b) => a.ts - b.ts), ...extra };
}

const UNITS = ["lb", "kg"], METRICS = ["reps", "sec", "steps"], SIDES = ["", "L", "R"];
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export function validateSet(s, i, newId) {
  const e = [];
  const at = `set #${i + 1}`;
  if (!s || typeof s !== "object" || Array.isArray(s)) return { errors: [`${at}: not an object`] };
  const ts = s.ts;
  if (!Number.isInteger(ts) || ts < 946684800000 || ts > 4102444800000) e.push(`${at}: bad timestamp`);
  if (typeof s.moveId !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(s.moveId)) e.push(`${at}: bad moveId`);
  if (typeof s.moveName !== "string" || !s.moveName || s.moveName.length > 120) e.push(`${at}: bad moveName`);
  if (typeof s.reps !== "number" || !Number.isFinite(s.reps) || s.reps < 0 || s.reps > 10000) e.push(`${at}: bad reps`);
  if (typeof s.weight !== "number" || !Number.isFinite(s.weight) || s.weight < 0 || s.weight > 2000) e.push(`${at}: bad weight`);
  const unit = s.unit ?? "lb", metric = s.metric ?? "reps", side = s.side ?? "";
  if (!UNITS.includes(unit)) e.push(`${at}: bad unit`);
  if (!METRICS.includes(metric)) e.push(`${at}: bad metric`);
  if (!SIDES.includes(side)) e.push(`${at}: bad side`);
  for (const k of ["session", "level"]) if (s[k] !== undefined && (typeof s[k] !== "string" || s[k].length > 80)) e.push(`${at}: bad ${k}`);
  if (s.id !== undefined && (typeof s.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(s.id))) e.push(`${at}: bad id`);
  if (e.length) return { errors: e };
  const pad = (n) => String(n).padStart(2, "0");
  const d = new Date(ts);
  return {
    errors: [],
    set: {
      id: s.id ?? newId(), ts, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      moveId: s.moveId, moveName: s.moveName, reps: s.reps, metric, weight: s.weight, unit, side,
      ...(s.session ? { session: s.session } : {}), ...(s.level ? { level: s.level } : {}),
    },
  };
}
const MODES = ["normal", "light", "skip"];
export function validateDays(days) {
  const errors = [], out = {};
  if (days === undefined) return { errors, days: out };
  if (!days || typeof days !== "object" || Array.isArray(days)) return { errors: ["'days' must be an object"], days: out };
  for (const [k, v] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== "object") { errors.push(`day ${String(k).slice(0, 12)}: bad entry`); continue; }
    const d = {};
    if (v.sleep !== undefined && v.sleep !== null) { if (typeof v.sleep !== "number" || !(v.sleep >= 0 && v.sleep <= 24)) { errors.push(`day ${k}: bad sleep hours`); continue; } d.sleep = v.sleep; }
    if (v.mode !== undefined) { if (!MODES.includes(v.mode)) { errors.push(`day ${k}: bad mode`); continue; } d.mode = v.mode; }
    out[k] = d;
  }
  return { errors, days: out };
}
export function sleepSuggestion(h) { return typeof h !== "number" ? null : h < 4 ? "skip" : h < 6 ? "light" : "normal"; }
export function restSeconds(str, dflt = 90) {
  const n = (String(str ?? "").match(/\d+/g) || []).map(Number);
  return n.length ? Math.min(300, Math.max(...n)) : dflt;
}
export function metricSuffix(metric) { return metric === "sec" ? " s" : metric === "steps" ? " steps" : ""; }
export function validateBackup(obj, newId = () => (globalThis.crypto?.randomUUID?.() ?? String(Math.random()).slice(2))) {
  const errors = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, errors: ["File is not a backup object"], sets: [] };
  if (obj.app !== APP_ID) errors.push("This is not a kettlebell-workout backup (wrong 'app')");
  if (obj.schema !== SCHEMA) errors.push(`Unsupported backup version ${obj.schema} (this app reads version ${SCHEMA})`);
  if (!Array.isArray(obj.sets)) errors.push("Backup has no 'sets' list");
  else if (obj.sets.length > 200000) errors.push("Backup has too many sets");
  if (errors.length) return { ok: false, errors, sets: [] };
  const sets = [], seen = new Set();
  obj.sets.forEach((s, i) => {
    const r = validateSet(s, i, newId);
    if (r.errors.length) { errors.push(...r.errors); return; }
    if (seen.has(r.set.id)) { errors.push(`set #${i + 1}: duplicate id inside file`); return; }
    seen.add(r.set.id); sets.push(r.set);
  });
  const vd = validateDays(obj.days);
  errors.push(...vd.errors);
  if (errors.length) return { ok: false, errors: errors.slice(0, 6).concat(errors.length > 6 ? [`…and ${errors.length - 6} more problems`] : []), sets: [] };
  return { ok: true, errors: [], sets, days: vd.days, exportedAt: obj.exportedAt };
}
export function planMerge(existing, incoming) {
  const have = new Set(existing.map((s) => s.id));
  const add = incoming.filter((s) => !have.has(s.id));
  return { add, dup: incoming.length - add.length };
}

// ---------- plan helpers ----------
export function prescription(ps) {
  if (!ps) return "";
  const u = ps.unit === "sec" ? " s" : ps.unit === "steps" ? " steps" : "";
  const side = ps.per_side ? " per side" : "";
  if (!ps.reps) return `${ps.sets} ${ps.sets === 1 ? "set" : "sets"}${side}`;
  return `${ps.sets} × ${ps.reps}${u}${side}`;
}
export function levelSpec(item, levelId) {
  if (levelId in item) return item[levelId];          // may be null: "not in this week"
  if (item.standard) return item.standard;
  const k = Object.keys(item).find((x) => x !== "move" && x !== "block" && item[x] && typeof item[x] === "object");
  return k ? item[k] : null;
}
export function slotsFor(ps) { return ps ? Number(ps.sets) * (ps.per_side ? 2 : 1) : 0; }
export function firstNumber(str, dflt) {
  const m = String(str ?? "").match(/\d+/);
  return m ? parseInt(m[0], 10) : dflt;
}
export function formatWeight(w, unit) { return w === 0 ? "no bell" : `${Number.isInteger(w) ? w : w.toFixed(1)} ${unit}`; }

// ---------- schedule + rib-caution helpers ----------
export const DEFAULT_SESSION_DAYS = ["Mon", "Wed", "Fri"];
export const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const GENERIC_RIB = "Wait until week 3; use a light bell weeks 1-2; stop if any rib or side pain.";

export function isoFromDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
export function parseISODate(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
export function addISODays(iso, n) {
  const d = parseISODate(iso);
  if (!d) return null;
  d.setDate(d.getDate() + n);
  return isoFromDate(d);
}
export function normalizeSessionDays(days) {
  const out = [];
  for (const x of days || []) {
    const s = String(x).trim().slice(0, 3);
    const i = DAY_SHORT.findIndex((d) => d.toLowerCase() === s.toLowerCase());
    if (i >= 0 && !out.includes(DAY_SHORT[i])) out.push(DAY_SHORT[i]);
  }
  return out.length ? out : [...DEFAULT_SESSION_DAYS];
}
/** next session-day on or after `iso`, and on or after optional planStart. */
export function nextSessionDate(iso, days = DEFAULT_SESSION_DAYS, planStart = null) {
  const ds = normalizeSessionDays(days);
  let cur = iso;
  if (planStart && planStart > cur) cur = planStart;
  for (let i = 0; i < 14; i++) {
    const d = parseISODate(cur);
    if (!d) return null;
    if (ds.includes(DAY_SHORT[d.getDay()])) return cur;
    cur = addISODays(cur, 1);
  }
  return null;
}
export function sessionStatus(iso, days = DEFAULT_SESSION_DAYS, planStart = null) {
  const d = parseISODate(iso);
  if (!d) return null;
  const dayShort = DAY_SHORT[d.getDay()];
  const dayName = DAY_FULL[d.getDay()];
  const ds = normalizeSessionDays(days);
  const startInFuture = !!(planStart && planStart > iso);
  const isSessionDay = ds.includes(dayShort) && !startInFuture;
  const next = nextSessionDate(iso, ds, planStart);
  return { date: iso, dayShort, dayName, isSessionDay, nextSessionDate: next, startInFuture };
}
export function formatLongDate(iso) {
  const d = parseISODate(iso);
  if (!d) return iso || "";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" });
}
export function weekNumberOf(levelId) {
  const m = String(levelId || "").match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 1;
}
export function ribMoveIds(plan, moves) {
  const listed = plan?.rib_caution?.moves;
  if (Array.isArray(listed) && listed.length) return listed;
  return (moves || []).filter((m) => m.rib_caution).map((m) => m.id);
}
export function isRibMove(id, plan, moves) {
  return ribMoveIds(plan, moves).includes(id);
}
/** A rib-caution move is deferred before its starts_week (default 3). */
export function ribStartsWeek(id, plan, moves) {
  const m = (moves || []).find((x) => x.id === id);
  if (m && Number.isFinite(Number(m.starts_week)) && Number(m.starts_week) > 0) return Number(m.starts_week);
  const text = (m && m.rib_caution) || "";
  if (/week\s*5\s*\+/i.test(text)) return 5;
  const w = String(text).match(/week\s*(\d+)/i);
  if (w) return parseInt(w[1], 10);
  return plan?.rib_caution?.starts_week || 3;
}
export function ribWeekLabel(id, plan, moves) {
  const n = ribStartsWeek(id, plan, moves);
  return n >= 5 ? "Week 5+" : `Week ${n}+`;
}
export function ribDeferred(id, levelId, plan, moves) {
  if (!isRibMove(id, plan, moves)) return false;
  return weekNumberOf(levelId) < ribStartsWeek(id, plan, moves);
}
export function ribSummary(plan, move) {
  if (move && typeof move.rib_caution === "string" && move.rib_caution.trim()) return move.rib_caution.trim();
  return plan?.rib_caution?.summary || GENERIC_RIB;
}
