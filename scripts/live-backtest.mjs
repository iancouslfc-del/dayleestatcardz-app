// =====================================================================
//  DayleeStatCardz — Player-bet backtest
//  Runs on GitHub's free machines every morning (see
//  .github/workflows/daily-brief.yml). It loads the app's own engine
//  (www/engine.js, app.js, players.js) so every number is calculated
//  exactly as the app does it, scans every fixture in the next
//  BRIEF_HOURS hours across all leagues, and writes out/brief.json.
//
//  Env:  PITCHAPI_KEY (required)  FOOTBALL_DATA_KEY (optional)
//        BRIEF_HOURS (default 48) BRIEF_MAX_FIXTURES (default 120)
// =====================================================================
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WWW = path.join(ROOT, "www");
const CACHE_DIR = path.join(ROOT, ".brief-cache");
const CACHE_FILE = path.join(CACHE_DIR, "store.json");
const OUT_DIR = path.join(ROOT, "out");
const HOURS = Number(process.env.BRIEF_HOURS || 48);
const MAX_FIX = Number(process.env.BRIEF_MAX_FIXTURES || 120);
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

if (!process.env.PITCHAPI_KEY) { console.error("PITCHAPI_KEY is not set. Add it in GitHub → Settings → Secrets and variables → Actions."); process.exit(1); }

// ---------- phone-storage stand-in, kept between runs (finished matches never change) ----------
let store = {};
try { store = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); log(`cache: ${Object.keys(store).length} entries`); } catch { log("cache: empty"); }
for (const k of Object.keys(store)) if (k.startsWith("dsc:c:")) delete store[k]; // league lists & fixtures always fresh
for (const k of Object.keys(store)) if (k.startsWith("cm:")) delete store[k]; // old card-table format (replaced by cm2:)
const localStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
  key: (i) => Object.keys(store)[i] ?? null,
  get length() { return Object.keys(store).length; },
};
localStorage.setItem("dsc:keys", JSON.stringify({ pitch: process.env.PITCHAPI_KEY, fd: process.env.FOOTBALL_DATA_KEY || "" }));

// Optional test hook: route provider calls through a local mock.
let fetchFn = fetch;
if (process.env.TEST_PROXY) {
  fetchFn = async (url, opts = {}) => {
    const h = opts.headers || {};
    const r = await fetch(process.env.TEST_PROXY + encodeURIComponent(url), { headers: { "x-key": h["X-API-KEY"] || h["X-Auth-Token"] || "" } });
    const j = await r.json();
    return { status: j.status, text: async () => j.body || "", headers: { get: () => null } };
  };
}

// ---------- load the app's own code in a sandbox ----------
const noopEl = { addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} }, set innerHTML(_) {}, get innerHTML() { return ""; } };
const ctx = {
  console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, fetch: fetchFn, URL, URLSearchParams, localStorage,
  CSS: { escape: (s) => s }, location: { hash: "" },
  document: { addEventListener() {}, querySelector: () => noopEl, querySelectorAll: () => [], fonts: [] },
  addEventListener() {}, scrollTo() {},
};
ctx.window = ctx;
vm.createContext(ctx);
for (const f of ["engine.js", "app.js", "players.js", "cardmethod.js", "hotpicks.js"]) {
  let src = fs.readFileSync(path.join(WWW, f), "utf8");
  // the phone keeps ~400 finished matches; the brief keeps far more between runs
  src = src.replace("idx.length > 400", "idx.length > 6000").replace("idx.length > 350", "idx.length > 6000");
  vm.runInContext(src, ctx, { filename: f });
}
const G = (expr) => vm.runInContext(expr, ctx);
const api = G("api"), loadDetails = G("loadDetails"), buildTips = G("buildTips"), sideTotals = G("sideTotals");
const plInit = G("plInit"), plLoad = G("plLoad"), plLineups = G("plLineups"), plIds = G("plIds"), buildPlayerProps = G("buildPlayerProps");
const S = G("S"), PL = G("PL"), PROP_DEFS = G("PROP_DEFS"), COMPS = G("window.Engine.COMPETITIONS");
const CMX = G("CM"), cmBuild = G("cmBuild"), cmAnalyse = G("cmAnalyse"), cmWeather = G("cmWeather"), cmStadium = G("cmStadium"), fmtDay = G("fmtDay");
plInit();

const r2 = (x) => Math.round(x * 10) / 10;
const slimTip = (t) => ({ label: t.label, cat: t.cat, period: t.period, dir: t.dir, line: t.line, pooled: r2(t.pooled), hits: t.hits, n: t.n, score: t.score, small: !!t.small, strong: !!t.strong,
  legs: t.legs.map((l) => ({ label: l.label, hits: l.res.hits, n: l.res.n, pct: r2(l.res.pct) })) });

// =====================================================================
//  LIVE MODEL BACKTEST — at half-time of finished matches: given the
//  first-half count, how likely is each over line for the full match?
//  Model: remaining = prior 2nd-half average × pace factor,
//  pace factor = (1st-half count + a) / (prior 1st-half average + a).
//  a = how strongly we trust the pre-match averages over what we've seen.
// =====================================================================
const DAYS = Number(process.env.BT_DAYS || 35), MAX = Number(process.env.BT_MAX || 120);
const WANT = (process.env.BT_COMPS || "PL,ELC,PD,SA,BL1,FL1,CL,EL").split(",");
const OUT = path.join(ROOT, "out-diag"); fs.mkdirSync(OUT, { recursive: true });
const lines = []; const say = (s = "") => { lines.push(s); console.log(s); };
async function pitchRaw(p) {
  const r = await fetchFn("https://api.pitchapi.dev" + p, { headers: { "X-API-KEY": process.env.PITCHAPI_KEY, Accept: "application/json" } });
  const body = JSON.parse((await r.text()) || "null");
  if (r.status !== 200 || body?.error) throw new Error(`HTTP ${r.status}`);
  return body?.data;
}
const compInfo = {}; for (const c of (await api("competitions")).competitions) compInfo[c.code] = c;
let fx = [];
for (const code of WANT) {
  const ci = compInfo[code]; if (!ci || !ci.leagueId) continue;
  const q = "status=played" + (ci.season ? "&season=" + encodeURIComponent(ci.season).replace(/%2F/gi, "/") : "");
  const list = ((await pitchRaw(`/v1/leagues/${ci.leagueId}/matches?${q}`))?.matches || []).filter((m) => String(m.status).toLowerCase() === "finished" && Date.now() - Date.parse(m.time_utc || m.date) < DAYS * 86400e3);
  for (const m of list) fx.push({ comp: code, id: m.id, time: m.time_utc || m.date });
}
fx.sort((a, b) => Date.parse(b.time) - Date.parse(a.time)); fx = fx.slice(0, MAX);
const pois = (lam, k) => { if (k <= 0) return 1; let t = Math.exp(-lam), c = t; for (let j = 1; j < k; j++) { t *= lam / j; c += t; } return Math.max(0, 1 - c); };
const samples = [];
const avgOf = (side, tab, per) => { const T = sideTotals(side, tab, per); return T.n ? T.total / T.n : null; };
for (const [i, f] of fx.entries()) {
  if (Date.now() - t0 > 40 * 60e3) break;
  try {
    const A = await api(`analysis?comp=${f.comp}&match=${f.id}`);
    await loadDetails([...new Set([...A.home.sample, ...A.away.sample].map((m) => m.id)), f.id], () => {});
    const d = S.details.get(f.id); if (!d) continue;
    const valuesFor = G("valuesFor");
    for (const tab of ["goals", "corners", "cards"]) {
      const h1 = valuesFor(tab, "H1", { id: f.id, time: f.time }, d), ft = valuesFor(tab, "FT", { id: f.id, time: f.time }, d);
      if (!h1.v || !ft.v) continue;
      const p1 = [A.home, A.away].map((s) => avgOf(s, tab, "H1")), p2 = [A.home, A.away].map((s) => avgOf(s, tab, "H2"));
      if (p1.includes(null) || p2.includes(null)) continue;
      samples.push({ tab, c1: h1.v[0] + h1.v[1], cFT: ft.v[0] + ft.v[1], pr1: (p1[0] + p1[1]) / 2, pr2: (p2[0] + p2[1]) / 2, ref: d.referee });
    }
    if (i % 10 === 0) log(`${i + 1}/${fx.length}`);
  } catch (e) { log("ERR " + e.message); }
}
say(`LIVE MODEL BACKTEST (at half-time) · ${new Date().toISOString()}`);
say(`${samples.length / 3 | 0}+ finished matches, last ${DAYS} days (${WANT.join(", ")}). Pre-match averages from games before kick-off only.`);
for (const tab of ["goals", "corners", "cards"]) {
  const S2 = samples.filter((s) => s.tab === tab);
  say(`\n=== ${tab} (${S2.length} matches) — over lines not yet won at half-time ===`);
  for (const a of [0.5, 1, 2, 4, 8, 1e9]) {
    let n = 0, br = 0, sumP = 0, hits = 0; const bucket = {};
    for (const s of S2) {
      const f = (s.c1 + a) / (s.pr1 + a);
      const lam = s.pr2 * f;
      for (let L = 0.5; L < 20; L += 1) {
        if (s.c1 > L) continue; // already won
        const need = L + 0.5 - s.c1, p = pois(lam, need);
        if (p < 0.05 || p > 0.97) continue;
        const hit = s.cFT > L ? 1 : 0;
        n++; br += (p - hit) ** 2; sumP += p; hits += hit;
        const b = Math.min(9, Math.floor(p * 10)); (bucket[b] ||= [0, 0]); bucket[b][0]++; bucket[b][1] += hit;
      }
    }
    const cal = Object.keys(bucket).sort().filter((b) => b >= 6).map((b) => `${b * 10}s: ${bucket[b][1]}/${bucket[b][0]}=${Math.round(100 * bucket[b][1] / bucket[b][0])}%`).join("  ");
    say(`a=${a >= 1e9 ? "∞ (pre-match only)" : a}`.padEnd(22) + `lines ${n}  Brier ${(br / n).toFixed(4)}  says ${(100 * sumP / n).toFixed(1)}% real ${(100 * hits / n).toFixed(1)}%  | ${cal}`);
  }
}
fs.writeFileSync(path.join(OUT, "report.txt"), lines.join("\n") + "\n");
log("done");
