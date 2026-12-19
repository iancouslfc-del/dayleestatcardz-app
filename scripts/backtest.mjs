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
//  BACKTEST — for recently finished matches, rebuild exactly the player
//  bets the app would have shown BEFORE kick-off (only games before that
//  match are used), then check what really happened.
//  Env: BT_DAYS (default 28), BT_MAX (default 60 fixtures), BT_COMPS
// =====================================================================
const DAYS = Number(process.env.BT_DAYS || 28), MAX = Number(process.env.BT_MAX || 60);
const WANT = (process.env.BT_COMPS || "PL,ELC,PD,SA,CL,EL").split(",");
const OUT = path.join(ROOT, "out-diag"); fs.mkdirSync(OUT, { recursive: true });
const lines = []; const say = (s = "") => { lines.push(s); console.log(s); };
const pct = (h, n) => (n ? ((100 * h) / n).toFixed(1) + "%" : "—");
const plFilterList = G("plFilterList");

async function pitchRaw(p) {
  const r = await fetchFn("https://api.pitchapi.dev" + p, { headers: { "X-API-KEY": process.env.PITCHAPI_KEY, Accept: "application/json" } });
  const body = JSON.parse((await r.text()) || "null");
  if (r.status !== 200 || body?.error) throw new Error(`HTTP ${r.status} ${body?.error?.message || ""}`.trim());
  return body?.data;
}
const compInfo = {};
for (const c of (await api("competitions")).competitions) compInfo[c.code] = c;

let fx = [];
for (const code of WANT) {
  const ci = compInfo[code]; if (!ci || !ci.leagueId) continue;
  const q = "status=played" + (ci.season ? "&season=" + encodeURIComponent(ci.season).replace(/%2F/gi, "/") : "");
  const list = ((await pitchRaw(`/v1/leagues/${ci.leagueId}/matches?${q}`))?.matches || [])
    .filter((m) => String(m.status).toLowerCase() === "finished" && Date.now() - Date.parse(m.time_utc || m.date) < DAYS * 86400e3);
  for (const m of list) fx.push({ comp: code, id: m.id, time: m.time_utc || m.date, name: `${m.home_team?.name} v ${m.away_team?.name}` });
  log(`${code}: ${list.length} finished in the last ${DAYS} days`);
}
fx.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
// spread across competitions
const per = {}; fx = fx.filter((f) => (per[f.comp] = (per[f.comp] || 0) + 1) <= Math.ceil(MAX / WANT.length)).slice(0, MAX);

// rec: one checked bet
const recs = [];
let tackleRaw = [];
for (const [i, f] of fx.entries()) {
  if (Date.now() - t0 > 40 * 60e3) { log("time budget reached"); break; }
  try {
    const A = await api(`analysis?comp=${f.comp}&match=${f.id}`);
    S.analysis = A;
    await plLineups(f.id);
    await plLoad([...new Set([...plIds(A, "venue"), ...plIds(A, "all")])], () => {});
    const real = await api(`players?id=${f.id}`);
    const byId = new Map(real.players.map((p) => [p.id, p]));
    if (tackleRaw.length < 6) {
      try {
        const raw = await api(`raw?id=${f.id}&part=players`);
        const list = Array.isArray(raw.data) ? raw.data : raw.data?.players || [];
        for (const p of list.slice(0, 3)) {
          const flat = []; for (const g of p.stats || []) { const st = g.stats; const ents = Array.isArray(st) ? st.map((e) => [e.title || e.key, e]) : Object.entries(st || {}); for (const [lab, e] of ents) if (/tackl|duel|interc|block|clear/i.test(lab + (e.key || ""))) flat.push(`${lab} [key ${e.key}] = ${JSON.stringify(e.stat || e)}`); }
          tackleRaw.push(`${p.player?.name}: ${flat.join(" | ")}`);
        }
      } catch {}
    }
    const props = buildPlayerProps(A, "venue", { chip: "best" }); // every market: boldest line at 70%+
    const shown = new Set(plFilterList(props, "best", 24).map((p) => p.key));
    for (const p of props) {
      const r = byId.get(p.player.id);
      const st = p.status || "unknown";
      const played = !!r, min = r ? r.s.min : null;
      const v = r ? (p.stat === "ga" ? (r.s.goals ?? 0) + (r.s.assists ?? 0) : p.stat === "cards" ? (r.s.cards ?? null) : r.s[p.stat]) : null;
      const vals = p.rows.map((x) => x.v).filter((x) => x !== null);
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const L = p.ladder || [], li = L.indexOf(p.line);
      const allHit = p.ladA && li >= 0 && p.ladA.n ? p.ladA.hits[li] / p.ladA.n : null;
      const last5 = p.rows.filter((x) => x.hit !== null).slice(0, 5);
      const pois = (lam, k) => { let t = Math.exp(-lam), c = t; for (let j = 1; j < k; j++) { t *= lam / j; c += t; } return Math.max(0, 1 - c); };
      const k = p.line + 0.5, A2 = p.ladA || { n: 0, hits: [], avg: 0 }, hA = li >= 0 ? A2.hits[li] || 0 : 0;
      const pm = pois(A2.avg || avg, k), pv = pois(avg, k);
      const est = { E1: p.pct / 100, E2: A2.n ? hA / A2.n : p.pct / 100, E3: pm, E4: (hA + 5 * pm) / (A2.n + 5), E5: (hA + 10 * pm) / (A2.n + 10), E6: (p.hits + hA + 8 * pm) / (p.n + A2.n + 8), E7: Math.min(pm, A2.n ? hA / A2.n : 1) };
      recs.push({ est, comp: f.comp, fx: f.name, stat: p.stat, line: p.line, pred: p.real ?? p.pct, n: p.n, starter: /starter/i.test(st), confirmed: /Confirmed starter/.test(st), shown: shown.has(p.key),
        played, min, v, hit: v === null || v === undefined ? null : v > p.line, avg, allHit, last5ok: last5.length === 5 && last5.every((x) => x.hit),
        lower: v === null || v === undefined ? null : v > p.line - 1, small: p.small, pos: p.player.pos, name: p.player.name });
    }
    log(`${i + 1}/${fx.length} ${f.comp} ${f.name}: ${props.length} bets`);
  } catch (e) { log(`${f.name}: ERROR ${e.message}`); }
}

// ---------- report ----------
const settled = (r) => r.played && r.v !== null && r.v !== undefined && r.min !== null && r.min >= 45; // 45+ minutes, like the app's sample
const group = (arr, keyFn) => { const m = new Map(); for (const r of arr) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
const row = (label, rs) => { const s = rs.filter(settled), h = s.filter((r) => r.hit).length, pred = s.length ? s.reduce((a, r) => a + r.pred, 0) / s.length : 0; return `${label.padEnd(30)} bets ${String(s.length).padStart(4)}  won ${String(h).padStart(4)}  real ${pct(h, s.length).padStart(6)}  app said ${pred.toFixed(1)}%  gap ${(pred - (100 * h) / Math.max(1, s.length)).toFixed(1)}`; };

say(`PLAYER-BET BACKTEST · ${new Date().toISOString()}`);
say(`${fx.length} finished fixtures (last ${DAYS} days: ${WANT.join(", ")}). Each bet rebuilt from games BEFORE kick-off, then checked against the real result.`);
say(`Only players who then played 45+ minutes count (same as the app's own sample). Confirmed line-ups from the provider.`);
say("");
say("=== By market (every bet at 70%+) ===");
for (const [k, rs] of [...group(recs, (r) => r.stat)].sort()) say(row(k, rs));
say("");
say("=== By market, confirmed starters only ===");
for (const [k, rs] of [...group(recs.filter((r) => r.confirmed), (r) => r.stat)].sort()) say(row(k, rs));
say("");
say("=== By market + line ===");
for (const [k, rs] of [...group(recs, (r) => `${r.stat} ${r.line + 0.5}+`)].sort()) say(row(k, rs));
say("");
say("=== Shown in the app's Best list only ===");
for (const [k, rs] of [...group(recs.filter((r) => r.shown), (r) => r.stat)].sort()) say(row(k, rs));
say("");
say("=== Tackles: which extra rule fixes it? ===");
const tk = recs.filter((r) => r.stat === "tackles");
const variants = [
  ["App rule (as now)", tk],
  ["Combined also 70%+", tk.filter((r) => r.allHit !== null && r.allHit >= 0.7)],
  ["Average >= line + 1", tk.filter((r) => r.avg >= r.line + 1)],
  ["Average >= line + 1.5", tk.filter((r) => r.avg >= r.line + 1.5)],
  ["Last 5 all hit", tk.filter((r) => r.last5ok)],
  ["10+ games sample", tk.filter((r) => r.n >= 10)],
  ["80%+ only", tk.filter((r) => r.pred >= 80)],
  ["Defenders only", tk.filter((r) => r.pos === "D")],
  ["Midfielders only", tk.filter((r) => r.pos === "M")],
  ["Combined 70%+ & avg>=line+1", tk.filter((r) => r.allHit !== null && r.allHit >= 0.7 && r.avg >= r.line + 1)],
];
for (const [lab, rs] of variants) say(row(lab, rs));
{ const s = tk.filter(settled); const h = s.filter((r) => r.lower).length; say(`${"One line lower than app pick".padEnd(30)} bets ${String(s.length).padStart(4)}  won ${String(h).padStart(4)}  real ${pct(h, s.length).padStart(6)}`); }
say("");
say("=== Same extra rules, every market (for comparison) ===");
for (const [k, rs] of [...group(recs, (r) => r.stat)].sort()) {
  const a = rs.filter((r) => r.allHit !== null && r.allHit >= 0.7 && r.avg >= r.line + 1);
  say(row(k + " +rules", a));
}
say("");
say("=== Which estimate is honest? (Brier: lower = better; 'picks' = bets the estimate rates 70%+) ===");
const ESTS = { E1: "App now: home/away hit rate", E2: "Combined hit rate", E3: "Poisson from combined average", E4: "Combined + model (5 games)", E5: "Combined + model (10 games)", E6: "Both samples + model (8)", E7: "Lower of combined & model" };
for (const stat of ["ALL", "tackles", "shots", "sot", "fouls", "fouled", "saves"]) {
  const s = recs.filter(settled).filter((r) => stat === "ALL" || r.stat === stat); if (!s.length) continue;
  say(`-- ${stat} (${s.length} settled)`);
  for (const [k, lab] of Object.entries(ESTS)) {
    const br = s.reduce((t, r) => t + (r.est[k] - (r.hit ? 1 : 0)) ** 2, 0) / s.length;
    const avgE = s.reduce((t, r) => t + r.est[k], 0) / s.length, real = s.filter((r) => r.hit).length / s.length;
    const pk = s.filter((r) => r.est[k] >= 0.7), pkh = pk.filter((r) => r.hit).length;
    const pk8 = s.filter((r) => r.est[k] >= 0.8), pk8h = pk8.filter((r) => r.hit).length;
    say(`${lab.padEnd(34)} Brier ${br.toFixed(3)}  says ${(100 * avgE).toFixed(1)}% vs real ${(100 * real).toFixed(1)}%  | 70%+: ${pk.length} bets won ${pct(pkh, pk.length)} | 80%+: ${pk8.length} won ${pct(pk8h, pk8.length)}`);
  }
}
say("");
say("=== Calibration of 'Combined + model (5)' ===");
for (const [lo, hi] of [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]]) { const s = recs.filter(settled).filter((r) => r.est.E4 >= lo && r.est.E4 < hi); say(`${Math.round(lo * 100)}-${Math.round(Math.min(hi, 1) * 100)}%: ${s.length} bets, real ${pct(s.filter((r) => r.hit).length, s.length)}`); }
say("");
say("=== Tackles misses (first 25) ===");
for (const r of tk.filter((r) => settled(r) && !r.hit).slice(0, 25)) say(`${r.name} (${r.pos || "?"}) ${r.line + 0.5}+ — app ${r.pred.toFixed(0)}% (n ${r.n}, avg ${r.avg.toFixed(1)}), got ${r.v} in ${r.min}' · ${r.fx}`);
say("");
say("=== How PitchAPI reports tackles (raw, first players) ===");
for (const t of tackleRaw) say(t);
say("");
say(`Not settled (didn't play / under 45 min / no stat): ${recs.filter((r) => !settled(r)).length} of ${recs.length}`);
fs.writeFileSync(path.join(OUT, "report.txt"), lines.join("\n") + "\n");
fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.writeFileSync(CACHE_FILE, JSON.stringify(store));
log("done");
