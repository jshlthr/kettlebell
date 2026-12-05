// IndexedDB wrapper. The workout log lives ONLY here (never localStorage).
const DB_NAME = "kb-workout", DB_VERSION = 1;
let dbp;
export function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      const s = d.createObjectStore("sets", { keyPath: "id" });
      s.createIndex("ts", "ts"); s.createIndex("date", "date"); s.createIndex("moveId", "moveId");
      d.createObjectStore("meta", { keyPath: "key" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(stores, mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(stores, mode);
    let out;
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error("transaction aborted"));
    out = fn(t);
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function allSets() {
  const d = await db();
  const out = await req(d.transaction("sets").objectStore("sets").getAll());
  return out.sort((a, b) => a.ts - b.ts);
}
export async function setsOnDate(date) {
  const d = await db();
  const out = await req(d.transaction("sets").objectStore("sets").index("date").getAll(date));
  return out.sort((a, b) => a.ts - b.ts);
}
export async function addSet(s) { await tx(["sets"], "readwrite", (t) => { t.objectStore("sets").put(s); }); return s; }
export async function deleteSet(id) { await tx(["sets"], "readwrite", (t) => { t.objectStore("sets").delete(id); }); }
export async function addMany(list) { await tx(["sets"], "readwrite", (t) => { const st = t.objectStore("sets"); list.forEach((s) => st.put(s)); }); }
export async function replaceAll(list) {
  await tx(["sets"], "readwrite", (t) => { const st = t.objectStore("sets"); st.clear(); list.forEach((s) => st.put(s)); });
}
export async function clearSets() { await tx(["sets"], "readwrite", (t) => { t.objectStore("sets").clear(); }); }
export async function getMeta(key, dflt) {
  const d = await db();
  const r = await req(d.transaction("meta").objectStore("meta").get(key));
  return r ? r.value : dflt;
}
export async function setMeta(key, value) { await tx(["meta"], "readwrite", (t) => { t.objectStore("meta").put({ key, value }); }); }

// ---- storage durability ----
export async function persistStatus() {
  const out = { supported: !!navigator.storage?.persist, persisted: null, usage: null, quota: null };
  try { if (navigator.storage?.persisted) out.persisted = await navigator.storage.persisted(); } catch {}
  try { if (navigator.storage?.estimate) { const e = await navigator.storage.estimate(); out.usage = e.usage ?? null; out.quota = e.quota ?? null; } } catch {}
  return out;
}
export async function requestPersist(reason) {
  let granted = null;
  try { if (navigator.storage?.persist) granted = await navigator.storage.persist(); } catch {}
  await setMeta("persistRequest", { at: Date.now(), reason, granted });
  return granted;
}

// ---- per-day check-in (sleep hours, light/skip mode) lives in the meta store as "day:YYYY-MM-DD" ----
export async function getDay(date) { return (await getMeta("day:" + date, {})) || {}; }
export async function setDay(date, patch) { const cur = await getDay(date); await setMeta("day:" + date, { ...cur, ...patch }); }
export async function allDays() {
  const d = await db();
  const rows = await req(d.transaction("meta").objectStore("meta").getAll());
  const out = {};
  for (const r of rows) if (r.key.startsWith("day:") && r.value && typeof r.value === "object") out["" + r.key.slice(4)] = r.value;
  return out;
}
export async function putDays(days, replace) {
  await tx(["meta"], "readwrite", (t) => {
    const st = t.objectStore("meta");
    const puts = () => Object.entries(days).forEach(([k, v]) => st.put({ key: "day:" + k, value: v }));
    if (!replace) return puts();
    st.openCursor().onsuccess = (e) => {            // delete old day entries first, then write the new ones
      const c = e.target.result;
      if (c) { if (String(c.key).startsWith("day:")) c.delete(); c.continue(); } else puts();
    };
  });
}
