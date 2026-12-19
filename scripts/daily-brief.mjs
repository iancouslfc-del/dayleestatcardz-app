// =====================================================================
//  DayleeStatCardz — Daily Brief generator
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
import { addOdds, ensureMarkets } from "./odds.mjs";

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
const slimTip = (t) => ({ label: t.label, cat: t.cat, period: t.period, dir: t.dir, line: t.line, fam: t.fam, subj: t.subj, pooled: r2(t.pooled), hits: t.hits, n: t.n, score: t.score, small: !!t.small, strong: !!t.strong,
  legs: t.legs.map((l) => ({ label: l.label, hits: l.res.hits, n: l.res.n, pct: r2(l.res.pct) })) });
const slimLad = (l) => (l ? { n: l.n, hits: l.hits, avg: Math.round(l.avg * 100) / 100 } : null);
const slimProp = (p) => ({ ...p, ladV: slimLad(p.ladV), ladA: slimLad(p.ladA), pct: r2(p.pct), rows: p.rows.map((r) => ({ v: r.v, hit: r.hit, min: r.min, zf: r.zf, home: r.home, date: r.date, opp: { name: r.opp.name, img: r.opp.img }, cs: r.cs || null })) });

// Streaks: for every player & stat, how many games in a row (newest first) each line was hit — all games this season.
function streaksFor(A, fx) {
  const out = [];
  for (const p of buildPlayerProps(A, "all", { chip: "best", all: true })) {
    const def = PROP_DEFS.find((d) => d.stat === p.stat); if (!def) continue;
    const valid = p.rows.filter((r) => r.v !== null);
    const streaks = {};
    for (const line of def.lines) { let k = 0; for (const r of valid) { if (r.v > line) k++; else break; } if (k) streaks[line] = k; }
    const best = Math.max(0, ...Object.values(streaks));
    if (best < 3) continue;
    out.push({ fx, player: p.player, team: p.team, side: p.side, stat: p.stat, streaks, n: valid.length, vals: valid.map((r) => r.v).slice(0, 10) });
  }
  return out;
}

// ---------- 1. fixtures in the window ----------
const brief = { v: 1, generatedAt: new Date().toISOString(), hours: HOURS, leagues: [], fixtures: [], errors: [] };
const until = Date.now() + HOURS * 3600e3;
let fixtures = [];
const compInfo = {};
try { for (const c of (await api("competitions")).competitions) compInfo[c.code] = c; } catch (e) { brief.errors.push("Leagues: " + e.message); }
for (const c of COMPS) {
  try {
    const d = await api(`fixtures?comp=${c.code}`);
    const list = d.fixtures.filter((f) => Date.parse(f.time) <= until && Date.parse(f.time) >= Date.now() - 2 * 3600e3);
    fixtures.push(...list);
    brief.leagues.push({ code: c.code, name: c.name, logo: compInfo[c.code]?.logo || null, fixtures: list.length });
    log(`${c.code}: ${list.length} fixtures`);
  } catch (e) { brief.errors.push(`${c.name}: ${e.message}`); log(`${c.code}: ERROR ${e.message}`); }
}
fixtures.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
if (fixtures.length > MAX_FIX) { brief.errors.push(`Only the first ${MAX_FIX} of ${fixtures.length} fixtures were analysed.`); fixtures = fixtures.slice(0, MAX_FIX); }

// ---------- 2b. card tables for the Card Method: referee & team yellow-card rates per competition ----------
// Match lists don't name the referee, so every finished league match this season is read once (then kept in
// the cache forever — finished matches never change). A budget per run spreads the first fill over a few days.
const CARD_BUDGET = Number(process.env.BRIEF_MAX_NEW_CARD_MATCHES || 900);
async function pitchRaw(p) {
  const r = await fetchFn("https://api.pitchapi.dev" + p, { headers: { "X-API-KEY": process.env.PITCHAPI_KEY, Accept: "application/json" } });
  const body = JSON.parse((await r.text()) || "null");
  if (r.status !== 200 || body?.error) throw new Error(`HTTP ${r.status} ${body?.error?.message || ""}`.trim());
  return body?.data;
}
const cards = { v: 1, generatedAt: brief.generatedAt, comps: {} };
{
  let budget = CARD_BUDGET;
  const first = [...new Set(fixtures.map((f) => f.comp))];
  const order = [...first, ...COMPS.map((c) => c.code).filter((c) => !first.includes(c))];
  for (const code of order) {
    const ci = compInfo[code];
    if (!ci || !ci.leagueId) continue;
    try {
      const q = "status=played" + (ci.season ? "&season=" + encodeURIComponent(ci.season).replace(/%2F/gi, "/") : "");
      const list = ((await pitchRaw(`/v1/leagues/${ci.leagueId}/matches?${q}`))?.matches || [])
        .filter((m) => String(m.status).toLowerCase() === "finished")
        .sort((a, b) => Date.parse(b.time_utc || b.date) - Date.parse(a.time_utc || a.date));
      const need = list.filter((m) => !store["cm2:" + m.id]).slice(0, Math.max(0, budget));
      budget -= need.length;
      // details saved before fouls were read lack them: fetch those again once
      for (const m of need) { const d = S.details.get(m.id) || (store["dsc:m:" + m.id] ? JSON.parse(store["dsc:m:" + m.id]) : null); if (d && d.fouls === undefined) { S.details.delete(m.id); delete store["dsc:m:" + m.id]; } }
      if (need.length) await loadDetails(need.map((m) => m.id), () => {});
      for (const m of need) {
        const d = S.details.get(m.id);
        if (!d || !d.cards || !d.cards.FT) continue;
        store["cm2:" + m.id] = JSON.stringify({ r: d.referee || null, t: m.time_utc || m.date, h: [m.home_team?.id, m.home_team?.name], a: [m.away_team?.id, m.away_team?.name], y: d.cards.FT.y, rc: d.cards.FT.r, f: d.fouls || null, y1: d.cards.H1 ? d.cards.H1.y : null });
      }
      const rows = list.map((m) => { try { return JSON.parse(store["cm2:" + m.id] || "null"); } catch { return null; } }).filter(Boolean);
      const C = { name: ci.name, season: ci.season || null, listed: list.length, games: rows.length, yc: 0, rc: 0, fo: 0, fn: 0, refs: {}, teams: {} };
      for (const x of rows) {
        const y = x.y[0] + x.y[1], fo = x.f ? x.f[0] + x.f[1] : null;
        C.yc += y; C.rc += x.rc[0] + x.rc[1];
        if (fo !== null) { C.fo += fo; C.fn++; }
        if (x.r) {
          const R = (C.refs[x.r] ||= { n: 0, yc: 0, rc: 0, fo: 0, fn: 0, g5: 0, yh: 0, ya: 0, y1: 0, t1: 0, last: [] });
          R.n++; R.yc += y; R.rc += x.rc[0] + x.rc[1]; R.yh += x.y[0]; R.ya += x.y[1];
          if (y >= 5) R.g5++;
          if (fo !== null) { R.fo += fo; R.fn++; }
          if (x.y1) { R.y1 += x.y1[0] + x.y1[1]; R.t1 += y; }
          if (R.last.length < 10) R.last.push([String(x.t).slice(0, 10), x.h[1], x.a[1], y, fo]);
        }
        for (const [k, me, op] of [["h", 0, 1], ["a", 1, 0]]) {
          const tm = k === "h" ? x.h : x.a;
          const T = (C.teams[tm[0]] ||= { name: tm[1], n: 0, own: 0, opp: 0, hn: 0, hown: 0, hopp: 0, an: 0, aown: 0, aopp: 0, fn: 0, fown: 0, fopp: 0 });
          T.n++; T.own += x.y[me]; T.opp += x.y[op];
          T[k + "n"]++; T[k + "own"] += x.y[me]; T[k + "opp"] += x.y[op];
          if (x.f) { T.fn++; T.fown += x.f[me]; T.fopp += x.f[op]; }
        }
      }
      cards.comps[code] = C;
      log(`cards ${code}: ${rows.length}/${list.length} matches with card data, ${Object.keys(C.refs).length} referees`);
    } catch (e) { brief.errors.push(`Card tables ${code}: ${e.message}`); log(`cards ${code}: ERROR ${e.message}`); }
  }
}

CMX.tables = cards;

// ---------- 2. analyse each fixture ----------
let i = 0;
for (const f of fixtures) {
  i++;
  try {
    const A = await api(`analysis?comp=${f.comp}&match=${f.id}`);
    await loadDetails([...new Set([...A.home.sample, ...A.away.sample].map((m) => m.id))], () => {});
    S.analysis = A;
    const tips = buildTips();
    const small = buildTips(3).filter((t) => t.small && !tips.some((x) => x.key === t.key)).slice(0, 4);
    const totals = {};
    for (const tab of ["goals", "corners", "cards"]) {
      totals[tab] = {};
      for (const per of ["FT", "H1", "H2"]) {
        const h = sideTotals(A.home, tab, per), a = sideTotals(A.away, tab, per);
        totals[tab][per] = { home: { n: h.n, total: h.total, team: h.team, opp: h.opp }, away: { n: a.n, total: a.total, team: a.team, opp: a.opp } };
      }
    }
    await plLineups(f.id);
    await plLoad([...new Set([...plIds(A, "venue"), ...plIds(A, "all")])], () => {});
    // likely starters first; bench / not-in-squad players only after them
    const benched = (p) => /bench|not in squad/i.test(p.status || "");
    const all = buildPlayerProps(A, "venue", { chip: "best" });
    const props = [...all.filter((p) => !benched(p)), ...all.filter(benched)];
    const per = new Map(), topProps = [];
    for (const p of props) { const c = per.get(p.player.id) || 0; if (c >= 2) continue; per.set(p.player.id, c + 1); topProps.push(p); if (topProps.length >= 10) break; }
    const fx = { id: f.id, comp: f.comp };
    let cm = null;
    try {
      const stadium = await cmStadium(A);
      const weather = await cmWeather(A.fixture, stadium);
      const X = cmBuild(f.comp, f.id, A, fixtures.filter((x) => fmtDay(x.time) === fmtDay(f.time)).length, weather);
      const an = cmAnalyse(X);
      cm = { stadium, rating: X.tri.rating, conf: X.tri.conf, reason: X.tri.reason, wx: weather.status || null, wxText: weather.text || weather.reason || null,
        picks: an.short.map((x) => ({ pid: x.p.id, name: x.p.name, team: x.p.team.name, side: x.p.side, role: x.p.role || null, booked: x.p.all.booked, n: x.p.all.cardN,
          range: x.e.range.map((v) => Math.round(v * 1000) / 1000), backAt: Math.round(x.e.auto[2] * 100) / 100, points: Math.round(x.e.points), coverage: x.e.coverage, conf: x.e.conf, grades: x.e.grades })) };
    } catch (e) { brief.errors.push(`Card Method ${f.home.name} v ${f.away.name}: ${e.message}`); }
    brief.fixtures.push({
      id: f.id, comp: f.comp, compName: compInfo[f.comp]?.name || f.comp, time: f.time, round: f.round || null,
      home: { id: f.home.id, name: f.home.name, img: f.home.img }, away: { id: f.away.id, name: f.away.name, img: f.away.img },
      referee: A.fixture.referee || null, nHome: A.home.sample.length, nAway: A.away.sample.length,
      tips: tips.slice(0, 8).map(slimTip), small: small.map(slimTip), totals,
      players: topProps.map(slimProp), streaks: streaksFor(A, fx), cm, stadium: A.fixture.stadium || cm?.stadium || null,
    });
    log(`${i}/${fixtures.length} ${f.home.name} v ${f.away.name}: ${tips.length} tips, ${props.length} player lines`);
  } catch (e) {
    brief.errors.push(`${f.home.name} v ${f.away.name}: ${e.message}`);
    log(`${i}/${fixtures.length} ${f.home.name} v ${f.away.name}: ERROR ${e.message}`);
  }
}

// ---------- 2b. real bookmaker prices (optional: ODDSPAPI secret) ----------
await ensureMarkets(store, log);
await addOdds(brief, store, log);

// ---------- 2c. AI notes (optional): a free Gemini key in the GEMINI_API_KEY secret writes "why it's hot"
// for the top picks and a short summary. Everyone using the app sees them; nobody else needs a key.
if (process.env.GEMINI_API_KEY && brief.fixtures.length) {
  try {
    const hot = G("hotPicks")(brief), mix = G("hpMix")(hot).slice(0, 16), why = G("hpWhy");
    const lines = mix.map((p, i) => `${i + 1}. [${p.key}] ${p.fx} (${new Date(p.f.time).toUTCString().slice(0, 22)} UTC) — ${p.type === "team" ? p.title + " · " + p.sub : p.who + " (" + p.sub + "): " + p.title} — ${p.hits}/${p.n}, heat ${p.heat}. Facts: ${why(p)}`);
    const prompt = `You are DayleeStatCardz, a football stats assistant. Below are today's strongest historical trends from our own data. Using ONLY these facts (never invent injuries, odds, news or numbers), return JSON {"summary": string, "why": {key: string}}.
summary: 3-4 punchy sentences on what looks hottest today and why, naming players/teams and their hit records.
why: for EVERY key in square brackets, one plain-English sentence (max 30 words) explaining why that trend is strong, quoting its record. Remind nobody of anything else. No guarantees, no advice to stake.
${lines.join("\n")}`;
    let ai = null;
    for (const model of ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.8-flash"]) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.4 } }) });
      const j = await r.json().catch(() => null);
      const txt = j?.candidates?.[0]?.content?.parts?.map((x) => x.text).join("") || "";
      if (r.status === 200 && txt) { try { ai = JSON.parse(txt.replace(/^```json|```$/g, "")); ai.model = model; break; } catch {} }
      log(`AI ${model}: ${r.status} ${j?.error?.message?.slice(0, 120) || ""}`);
    }
    if (ai && ai.summary) {
      const keys = new Set(mix.map((p) => p.key));
      brief.ai = { summary: String(ai.summary).slice(0, 900), why: Object.fromEntries(Object.entries(ai.why || {}).filter(([k]) => keys.has(k)).map(([k, v]) => [k, String(v).slice(0, 300)])), model: ai.model, at: new Date().toISOString() };
      log(`AI notes: ${Object.keys(brief.ai.why).length} picks explained`);
    }
  } catch (e) { brief.errors.push("AI notes: " + e.message); }
}

// ---------- 3. write (packed: each picture listed once, game rows as short arrays) ----------
function pack(b) {
  const imgs = new Map();
  const ref = (u) => { if (typeof u !== "string") return u; if (!imgs.has(u)) imgs.set(u, imgs.size); return imgs.get(u); };
  const walk = (o) => { if (Array.isArray(o)) return o.map(walk); if (o && typeof o === "object") { const r = {}; for (const [k, v] of Object.entries(o)) r[k] = k === "img" ? ref(v) : walk(v); return r; } return o; };
  const out = walk(b);
  for (const f of out.fixtures) {
    for (const p of f.players) { delete p.fixture; delete p.comp; p.rows = p.rows.map((r) => (r.cs ? [r.v, r.hit, r.min, r.zf ? 1 : 0, r.home ? 1 : 0, r.date, r.opp.name, r.opp.img, r.cs] : [r.v, r.hit, r.min, r.zf ? 1 : 0, r.home ? 1 : 0, r.date, r.opp.name, r.opp.img])); }
    for (const s of f.streaks) { delete s.fx; delete s.team; }
  }
  out.v = 2; out.imgs = [...imgs.keys()];
  return out;
}
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "brief.json"), JSON.stringify(pack(brief)));
fs.writeFileSync(path.join(OUT_DIR, "cards.json"), JSON.stringify(cards));
fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.writeFileSync(CACHE_FILE, JSON.stringify(store));
const kb = Math.round(fs.statSync(path.join(OUT_DIR, "brief.json")).size / 1024);
log(`done: ${brief.fixtures.length} fixtures, ${brief.errors.length} errors, ${kb} KB`);

// ---------- 4. short summary for the phone notification ----------
const allTips = brief.fixtures.flatMap((f) => f.tips.filter((t) => !t.small).map((t) => ({ f, t }))).sort((a, b) => b.t.score - a.t.score).slice(0, 3);
const PER = { FT: "FT", H1: "1H", H2: "2H" };
const lines = allTips.map(({ f, t }, k) => `${k + 1}. ${f.home.name} v ${f.away.name} — ${t.label} (${PER[t.period]}) ${Math.round(t.pooled)}%`);
const summary = `${brief.fixtures.length} fixtures analysed.` + (lines.length ? `\nTop picks:\n${lines.join("\n")}` : "");
fs.writeFileSync(path.join(OUT_DIR, "summary.txt"), summary);
if (!brief.fixtures.length && brief.errors.length) process.exitCode = 1;
