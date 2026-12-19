/* =====================================================================
   DayleeStatCardz — front end (no build step, no libraries)
   Every number on screen is calculated here from real match records
   returned by /api. Nothing is estimated, averaged or invented.
   ===================================================================== */
"use strict";

// ---------------------------------------------------------------------
// Market definitions. `metric` decides which number is tested:
//   total = both teams combined, team = the analysed team,
//   opp = the analysed team's opponent, min = the lower of the two
//   (so "min > 0.5" means BOTH teams reached 1+).
// A market wins when metric value > line.
// ---------------------------------------------------------------------
const MARKETS = {
  goals: [
    { group: "Match goals" },
    { id: "o05", label: "Over 0.5 goals", metric: "total", line: 0.5 },
    { id: "o15", label: "Over 1.5 goals", metric: "total", line: 1.5 },
    { id: "o25", label: "Over 2.5 goals", metric: "total", line: 2.5 },
    { id: "o35", label: "Over 3.5 goals", metric: "total", line: 3.5 },
    { id: "btts", label: "Both teams to score", metric: "min", line: 0.5 },
    { group: "Team" },
    { id: "ts1", label: "Team scores 1+", metric: "team", line: 0.5 },
    { id: "ts2", label: "Team scores 2+", metric: "team", line: 1.5 },
    { id: "tc1", label: "Team concedes 1+", metric: "opp", line: 0.5 },
  ],
  corners: [
    { group: "Match corners" },
    { id: "c1", label: "1+ total corners", metric: "total", line: 0.5 },
    { id: "c3", label: "3+ total corners", metric: "total", line: 2.5 },
    { id: "c5", label: "5+ total corners", metric: "total", line: 4.5 },
    { id: "c7", label: "7+ total corners", metric: "total", line: 6.5 },
    { id: "c9", label: "9+ total corners", metric: "total", line: 8.5 },
    { id: "c10", label: "10+ total corners", metric: "total", line: 9.5 },
    { group: "Team" },
    { id: "tc1c", label: "Team 1+ corners", metric: "team", line: 0.5 },
    { id: "tc3c", label: "Team 3+ corners", metric: "team", line: 2.5 },
    { id: "tc5c", label: "Team 5+ corners", metric: "team", line: 4.5 },
    { id: "bc1", label: "Both teams 1+ corners", metric: "min", line: 0.5 },
    { id: "bc3", label: "Both teams 3+ corners", metric: "min", line: 2.5 },
  ],
  cards: [
    { group: "Match cards" },
    { id: "k05", label: "Over 0.5 cards", metric: "total", line: 0.5 },
    { id: "k15", label: "Over 1.5 cards", metric: "total", line: 1.5 },
    { id: "k25", label: "Over 2.5 cards", metric: "total", line: 2.5 },
    { id: "k35", label: "Over 3.5 cards", metric: "total", line: 3.5 },
    { id: "k45", label: "Over 4.5 cards", metric: "total", line: 4.5 },
    { id: "k55", label: "Over 5.5 cards", metric: "total", line: 5.5 },
    { id: "kb1", label: "Both teams carded", metric: "min", line: 0.5 },
    { group: "Team" },
    { id: "kt1", label: "Team 1+ cards", metric: "team", line: 0.5 },
    { id: "kt2", label: "Team 2+ cards", metric: "team", line: 1.5 },
    { id: "ko1", label: "Opponent 1+ cards", metric: "opp", line: 0.5 },
  ],
};
const PERIODS = { H1: "1st Half", H2: "2nd Half", FT: "Full Match" };
const TAB_NAMES = { goals: "Goals", corners: "Corners", cards: "Cards", players: "Players" };
const HERO_DEFAULT = { goals: "o25", corners: "c9", cards: "k35" };
const UNIT = { goals: "goals", corners: "corners", cards: "cards" };

// ---------------------------------------------------------------------
// State + storage
// ---------------------------------------------------------------------
const store = {
  get(k, d) { try { const v = localStorage.getItem("dsc:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("dsc:" + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
  del(k) { try { localStorage.removeItem("dsc:" + k); } catch {} },
};

const S = {
  comps: null,
  comp: store.get("lastComp", null),
  fixtures: {},           // code -> { list, at }
  analysis: null,          // current analysis payload
  details: new Map(),      // match id -> normalised detail
  detailErr: new Map(),    // match id -> error message
  loading: { total: 0, done: 0 },
  tab: store.get("tab", "goals"),
  split: store.get("split", false),   // show each team's share of totals
  period: store.get("period", "FT"),
  hero: {},                // tab -> market id
  favTeams: store.get("favTeams", {}),   // id -> {id,name,img}
  favComps: store.get("favComps", []),
  route: "",
};

// ---------------------------------------------------------------------
// API
// ---------------------------------------------------------------------
async function api(path) {
  try { return await window.Engine.call(path); }
  catch (e) { throw Object.assign(new Error(e.message || "Something went wrong."), { code: e.code, hint: e.hint }); }
}
const hasKey = () => !!(store.get("keys", {}).pitch || "").trim();

async function loadComps(force) {
  if (S.comps && !force) return S.comps;
  const d = await api("competitions");
  S.comps = d.competitions;
  if (!S.comp || !S.comps.find((c) => c.code === S.comp)) S.comp = (S.favComps[0] && S.comps.find((c) => c.code === S.favComps[0])) ? S.favComps[0] : S.comps[0].code;
  return S.comps;
}

async function loadFixtures(code, force) {
  const c = S.fixtures[code];
  if (c && !force && Date.now() - c.at < 5 * 60000) return c.list;
  const d = await api("fixtures?comp=" + encodeURIComponent(code));
  S.fixtures[code] = { list: d.fixtures, at: Date.now(), errors: d.errors || [] };
  return d.fixtures;
}

// Match detail cache: finished + complete matches never change, so keep them on the phone.
function cachedDetail(id) {
  if (S.details.has(id)) return S.details.get(id);
  const d = store.get("m:" + id, null);
  if (d && d.complete) { S.details.set(id, d); return d; }
  return null;
}
function saveDetail(d) {
  S.details.set(d.id, d);
  if (!d.complete) return;
  const idx = store.get("mIndex", []);
  idx.push(d.id);
  while (idx.length > 400) store.del("m:" + idx.shift());
  store.set("mIndex", idx);
  store.set("m:" + d.id, d);
}

async function loadDetails(ids, onProgress) {
  const todo = ids.filter((id) => !cachedDetail(id));
  S.loading = { total: todo.length, done: 0 };
  onProgress();
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const id = todo[i++];
      try { saveDetail(await api("match?id=" + id)); S.detailErr.delete(id); }
      catch (e) { S.detailErr.set(id, e.message); }
      S.loading.done++;
      onProgress();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker()]);
}

// ---------------------------------------------------------------------
// Calculation engine
// ---------------------------------------------------------------------
const sameScore = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];

// Goals for one match (regular time). HT prefers football-data.org's official
// half-time score when that provider verified the same fixture.
function goalsFor(m, d) {
  let rt = null, rtNote = "";
  if (d && d.rt) rt = d.rt;
  else if (d && d.et) rt = null;
  else rt = m.score; // league matches: no extra time
  let ht = null, htSrc = null, conflict = false;
  const fdHt = m.fd && m.fd.status === "verified" ? m.fd.ht : null;
  if (fdHt) { ht = fdHt; htSrc = "football-data.org"; if (d && d.ht && !sameScore(d.ht, fdHt)) conflict = true; }
  else if (d && d.ht) { ht = d.ht; htSrc = "PitchAPI events"; }
  if (rt && ht && (rt[0] < ht[0] || rt[1] < ht[1])) { ht = null; htSrc = null; rtNote = "HT score inconsistent with FT"; }
  return { rt, ht, htSrc, conflict, rtNote };
}

// Returns { v:[home,away] } or { missing: reason } for a match/tab/period.
function valuesFor(tab, period, m, d) {
  if (tab === "goals") {
    const g = goalsFor(m, d);
    if (period === "FT") return g.rt ? { v: g.rt, g } : { missing: d ? "Regular-time score unavailable (extra time)" : "Loading…", pending: !d };
    if (!g.ht) return { missing: d ? "Half-time score unavailable" : "Loading…", pending: !d && !S.detailErr.has(m.id) };
    if (period === "H1") return { v: g.ht, g };
    if (!g.rt) return { missing: "Regular-time score unavailable" };
    return { v: [g.rt[0] - g.ht[0], g.rt[1] - g.ht[1]], g };
  }
  if (!d) {
    const err = S.detailErr.get(m.id);
    return err ? { missing: "Stats request failed: " + err } : { missing: "Loading…", pending: true };
  }
  if (tab === "corners") {
    const c = d.corners && d.corners[period];
    return c ? { v: c } : { missing: `No ${PERIODS[period].toLowerCase()} corner data from provider` };
  }
  const k = d.cards && d.cards[period];
  if (!k) return { missing: `No ${PERIODS[period].toLowerCase()} card data from provider` };
  return { v: [k.y[0] + k.r[0], k.y[1] + k.r[1]], cards: k };
}

function metricOf(mk, v, t) {
  if (mk.metric === "total") return v[0] + v[1];
  if (mk.metric === "team") return v[t];
  if (mk.metric === "opp") return v[1 - t];
  return Math.min(v[0], v[1]);
}

// Which side (0 = home, 1 = away) the team was in match m. Combined samples mix venues.
function teamIdx(side, m) {
  const T = side.team || {}, is = (x) => !!x && (x.id === T.id || x.name === T.name);
  return is(m.home) ? 0 : is(m.away) ? 1 : side.side === "home" ? 0 : 1;
}
function evalSide(side, mk, tab, period) {
  const rows = side.sample.map((m) => {
    const t = teamIdx(side, m);
    const d = cachedDetail(m.id);
    const r = valuesFor(tab, period, m, d);
    if (!r.v) return { m, d, missing: r.missing, pending: r.pending };
    const x = metricOf(mk, r.v, t);
    return { m, d, v: r.v, x, hit: mk.under ? x < mk.line : x > mk.line, g: r.g, cards: r.cards };
  });
  const used = rows.filter((r) => r.v);
  const hits = used.filter((r) => r.hit).length;
  return { side: side.side, team: side.team, rows, n: used.length, hits, pct: used.length ? (100 * hits) / used.length : null, pending: rows.some((r) => r.pending), sampleSize: side.sample.length };
}

function rateClass(p, n) { if (p === null || !n) return "na"; return p >= 70 ? "g" : p >= 50 ? "a" : "r"; }
const fmtPct = (p) => (p === null ? "—" : Math.round(p) + "%");

// ---------------------------------------------------------------------
// Small render helpers
// ---------------------------------------------------------------------
const $ = (s, el = document) => el.querySelector(s);
const app = () => $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const initials = (name) => esc(String(name || "?").replace(/\b(FC|AFC|CF|SC|AC|EC)\b/g, "").trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase());
const short3 = (name) => esc(String(name || "").replace(/^(FC|AFC|AC|SC|CA|CR|SE|EC)\s+/i, "").replace(/[^A-Za-zÀ-ÿ]/g, "").slice(0, 3).toUpperCase());

function crest(team, lg) {
  if (!team) return "";
  const cls = lg ? "crest-lg" : "crest";
  if (team.img) return `<img class="${cls}" src="${esc(team.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<span class=&quot;mono${lg ? " lg" : ""}&quot;>${initials(team.name)}</span>'">`;
  return `<span class="mono${lg ? " lg" : ""}">${initials(team.name)}</span>`;
}
function compLogo(c) {
  if (c && c.logo) return `<img class="logo" src="${esc(c.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`;
  return `<span class="mono">${esc((c?.short || "?").slice(0, 3))}</span>`;
}
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
const fmtDay = (iso) => {
  const d = new Date(iso), today = new Date();
  const key = (x) => x.toLocaleDateString("en-GB", { timeZone: tz });
  const tmr = new Date(Date.now() + 86400000);
  if (key(d) === key(today)) return "Today";
  if (key(d) === key(tmr)) return "Tomorrow";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz });
};
const fmtShortDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: tz });

const ICON = {
  star: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.3l1.1-6.2L3 9.7l6.2-.9z"/></svg>`,
  starO: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.3l1.1-6.2L3 9.7l6.2-.9z"/></svg>`,
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="#1ee38b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7v9H3z"/></svg>`,
  plane: `<svg viewBox="0 0 24 24" fill="none" stroke="#5fb4ff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 16l20-6-20-6 4 6z"/></svg>`,
  back: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>`,
  chev: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>`,
  ball: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7l4 3-1.5 4.5h-5L8 10z"/></svg>`,
};

function errorBox(e, retry) {
  return `<div class="card error">${ICON.alert}<h3>Couldn't load that</h3><p>${esc(e.message)}</p>${e.hint ? `<div class="hint">${esc(e.hint)}</div>` : ""}
  <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">${retry ? `<button class="btn primary" data-action="${retry}">Try again</button>` : ""}<a class="btn" href="#/sources" style="display:inline-grid;place-items:center">Data servers</a></div></div>`;
}
const skeleton = (n, h = 76) => Array.from({ length: n }, () => `<div class="skel" style="height:${h}px;margin-bottom:8px"></div>`).join("");

function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 1800); }

// ---------------------------------------------------------------------
// SVG charts
// ---------------------------------------------------------------------
// items: [{ value|null, hit, label, sub }] oldest → newest
function barChart(items, line, opts = {}) {
  const W = 340, H = opts.h || 150, padL = 22, padR = 40, padT = 18, padB = 26;
  const n = Math.max(items.length, 1);
  const vals = items.map((i) => i.value).filter((v) => v !== null && v !== undefined);
  const max = Math.max(line + 1.5, ...vals, 1);
  const top = Math.ceil(max);
  const plotH = H - padT - padB, plotW = W - padL - padR;
  const slot = plotW / Math.max(n, 6);
  const bw = Math.min(22, slot * 0.62);
  const y = (v) => padT + plotH - (v / top) * plotH;
  let s = `<svg class="bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.aria || "chart")}">`;
  s += `<defs><linearGradient id="gW" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3cf5a2"/><stop offset="1" stop-color="#0c9c5f"/></linearGradient>
  <linearGradient id="gL" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff6b85"/><stop offset="1" stop-color="#b8263f"/></linearGradient>
  <pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#1b2320"/><line x1="0" y1="0" x2="0" y2="5" stroke="#2c3632" stroke-width="2"/></pattern></defs>`;
  // grid
  const step = top <= 5 ? 1 : top <= 10 ? 2 : top <= 20 ? 5 : 10;
  for (let g = 0; g <= top; g += step) {
    s += `<line x1="${padL}" x2="${W - padR + 4}" y1="${y(g)}" y2="${y(g)}" stroke="rgba(255,255,255,.06)"/>`;
    s += `<text x="${padL - 6}" y="${y(g) + 3.5}" text-anchor="end" font-size="9" fill="#5d6862">${g}</text>`;
  }
  items.forEach((it, i) => {
    const cx = padL + slot * i + slot / 2;
    const x = cx - bw / 2;
    if (it.value === null || it.value === undefined) {
      s += `<rect x="${x}" y="${y(top * 0.35)}" width="${bw}" height="${y(0) - y(top * 0.35)}" rx="4" fill="url(#hatch)"/>`;
      s += `<text x="${cx}" y="${y(top * 0.35) - 4}" text-anchor="middle" font-size="9" fill="#5d6862">n/a</text>`;
    } else {
      const h = Math.max(y(0) - y(it.value), 2.5);
      if (opts.split && it.split && it.value > 0) {
        const ht = y(0) - y(it.split[0]), ho = y(0) - y(it.split[1]);
        s += `<clipPath id="cp${opts.id}${i}"><rect x="${x}" y="${y(0) - h}" width="${bw}" height="${h}" rx="4"/></clipPath><g clip-path="url(#cp${opts.id}${i})">`;
        if (ht > 0) s += `<rect x="${x}" y="${y(0) - ht}" width="${bw}" height="${ht}" fill="#1ee38b"/>`;
        if (ho > 0) s += `<rect x="${x}" y="${y(0) - ht - ho}" width="${bw}" height="${ho}" fill="#5fb4ff"/>`;
        if (ht > 0 && ho > 0) s += `<rect x="${x}" y="${y(0) - ht - 0.6}" width="${bw}" height="1.2" fill="#0a0e0c"/>`;
        s += `</g>`;
        if (ht >= 11) s += `<text x="${cx}" y="${y(0) - ht / 2 + 3.5}" text-anchor="middle" font-size="9" font-weight="800" fill="#04110a">${it.split[0]}</text>`;
        if (ho >= 11) s += `<text x="${cx}" y="${y(0) - ht - ho / 2 + 3.5}" text-anchor="middle" font-size="9" font-weight="800" fill="#06192b">${it.split[1]}</text>`;
      } else
      s += `<rect x="${x}" y="${y(0) - h}" width="${bw}" height="${h}" rx="4" fill="url(#${it.hit ? "gW" : "gL"})"/>`;
      s += `<text x="${cx}" y="${y(0) - h - 4}" text-anchor="middle" font-size="10.5" font-weight="700" fill="${opts.noLine ? "#eef4f0" : it.hit ? "#1ee38b" : "#ff6b85"}">${it.value}</text>`;
    }
    s += `<text x="${cx}" y="${H - 12}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#8b9690">${it.label || ""}</text>`;
    if (it.sub) s += `<text x="${cx}" y="${H - 2}" text-anchor="middle" font-size="7.5" fill="#5d6862">${it.sub}</text>`;
  });
  // threshold line
  if (opts.noLine) return s + `</svg>`;
  const ly = y(line);
  s += `<line x1="${padL}" x2="${W - 34}" y1="${ly}" y2="${ly}" stroke="#ffb84d" stroke-width="1.4" stroke-dasharray="5 4"/>`;
  s += `<rect x="${W - 34}" y="${ly - 9}" width="34" height="16" rx="4" fill="#ffb84d"/><text x="${W - 17}" y="${ly + 3}" text-anchor="middle" font-size="9.5" font-weight="800" fill="#1a1204">${line}</text>`;
  return s + `</svg>`;
}

function ring(p, size = 52) {
  const r = 21, c = 2 * Math.PI * r, val = p === null ? 0 : p / 100;
  const col = p === null ? "#5d6862" : p >= 70 ? "#1ee38b" : p >= 50 ? "#ffb84d" : "#ff4f6d";
  return `<svg class="ring" viewBox="0 0 52 52" width="${size}" height="${size}"><circle cx="26" cy="26" r="${r}" fill="none" stroke="#1b2320" stroke-width="5"/>
  <circle cx="26" cy="26" r="${r}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${c * val} ${c}" transform="rotate(-90 26 26)"/>
  <text x="26" y="31" text-anchor="middle" font-size="15" fill="#eef4f0">${p === null ? "—" : Math.round(p)}</text></svg>`;
}

// ---------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------
function setNav(name) { document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === name)); }

function compChips(active, includeAll) {
  const comps = S.comps || [];
  const ordered = [...comps].sort((a, b) => (S.favComps.includes(b.code) - S.favComps.includes(a.code)));
  return `<div class="chips">${includeAll ? `<button class="chip text ${active === "ALL" ? "active" : ""}" data-action="comp" data-code="ALL">All leagues</button>` : ""}
  ${ordered.map((c) => `<button class="chip ${c.code === active ? "active" : ""}" data-action="comp" data-code="${c.code}">${compLogo(c)}${esc(c.name)}${S.favComps.includes(c.code) ? " ★" : ""}</button>`).join("")}</div>`;
}

function fixtureCard(f, showComp) {
  const comp = (S.comps || []).find((c) => c.code === f.comp);
  return `<a class="fixture" href="#/match/${f.comp}/${f.id}">
    <div class="teams">
      <div class="team">${crest(f.home)}<span>${esc(f.home.name)}</span></div>
      <div class="team">${crest(f.away)}<span>${esc(f.away.name)}</span></div>
    </div>
    <div class="meta"><div class="time">${fmtTime(f.time)}</div>${showComp && comp ? `<span class="comp-tag">${esc(comp.short)}</span>` : ""}<span class="go">STATS ${ICON.chev}</span></div>
  </a>`;
}

function fixtureList(list, showComp) {
  if (!list.length) return `<div class="card empty">${ICON.ball}<h3>No upcoming fixtures</h3><p>Nothing scheduled in the next 3 weeks for this selection.</p></div>`;
  let out = "", day = "";
  for (const f of list) {
    const d = fmtDay(f.time);
    if (d !== day) { out += `<div class="day-head">${d}</div>`; day = d; }
    out += fixtureCard(f, showComp);
  }
  return out;
}

async function viewHome() {
  setNav("home");
  const root = app();
  if (!hasKey()) {
    root.innerHTML = `<div class="card hero"><h1>Connect a data<br>server to start.</h1><p>Paste your free PitchAPI key once. Fixtures, results, corners and cards then load by themselves.</p>
      <div style="margin-top:16px;position:relative;z-index:1"><a class="btn primary" href="#/sources" style="display:inline-grid;place-items:center;height:46px;padding:0 20px">Connect data server</a></div></div>
      <div class="card note small" style="margin-top:12px"><b>How it works</b><ul><li>Home team: its last 10 <b>home</b> matches. Away team: its last 10 <b>away</b> matches.</li><li>Goals, corners and cards for 1st half, 2nd half and full match.</li><li>Tap any % to see every match behind it.</li></ul></div>`;
    return;
  }
  root.innerHTML = `<div id="hotStrip"></div><div class="card hero"><h1>Last 10 home.<br>Last 10 away.</h1><p>Real hit rates for goals, corners & cards — tap any % to see every match behind it.</p>
    <div class="hero-stats" id="heroStats"><div class="hero-stat"><div class="n" id="hsLeagues">—</div><div class="l">Leagues</div></div><div class="hero-stat"><div class="n" id="hsFix">—</div><div class="l">Fixtures (21 days)</div></div><div class="hero-stat"><div class="n">0</div><div class="l">Made-up stats</div></div></div></div>
    <div id="briefBanner" style="margin-top:12px"></div>
    <a class="card cm-entry" href="#/slate" style="margin-top:10px"><span class="cm-y">🟨</span><div><b>Card Method</b><span>Yellow-card research: slate triage, players graded, your log</span></div><span class="go">OPEN ${ICON.chev}</span></a>
    <div id="chipsWrap" style="margin-top:14px">${skeleton(1, 40)}</div><div id="fxWrap" style="margin-top:4px">${skeleton(5)}</div>`;
  try {
    await loadComps();
    $("#chipsWrap").innerHTML = compChips(S.comp);
    if ($("#hsLeagues")) $("#hsLeagues").textContent = S.comps.length;
    if (typeof briefBanner === "function") briefBanner();
    if (typeof hotStrip === "function") hotStrip();
  } catch (e) { $("#chipsWrap").innerHTML = ""; $("#fxWrap").innerHTML = errorBox(e, "reload"); return; }
  try {
    const list = await loadFixtures(S.comp);
    if (S.route !== "home") return;
    $("#fxWrap").innerHTML = fixtureList(list, false);
    $("#hsFix").textContent = list.length;
  } catch (e) { $("#fxWrap").innerHTML = errorBox(e, "reload"); }
}

// ---------- Match analysis ----------
async function viewMatch(code, id) {
  setNav("home");
  const root = app();
  const sameMatch = S.analysis && S.analysis.fixture.id === id;
  if (!sameMatch) {
    S.analysis = null;
    root.innerHTML = `<a class="back" href="#/">${ICON.back} Fixtures</a>${skeleton(1, 190)}${skeleton(1, 60)}${skeleton(8, 50)}`;
    try { await loadComps(); S.analysis = await api(`analysis?comp=${encodeURIComponent(code)}&match=${encodeURIComponent(id)}`); }
    catch (e) { root.innerHTML = `<a class="back" href="#/">${ICON.back} Fixtures</a>` + errorBox(e, "reload"); return; }
    if (S.route !== "match") return;
  }
  renderMatch();
  const ids = [...new Set([...S.analysis.home.sample, ...S.analysis.away.sample].map((m) => m.id))];
  loadDetails(ids, () => { if (S.route === "match" && S.analysis && S.analysis.fixture.id === id) renderMatchBody(); });
}

// Team stats sample: "venue" = home team's last 10 HOME + away team's last 10 AWAY (the rule);
// "all" = Combined, each team's last 10 in this competition at any venue.
function applyVenue(A) {
  S.venue = S.venue || store.get("venue", "venue");
  for (const side of [A.home, A.away]) {
    if (!side.venueSample) side.venueSample = side.sample;
    side.sample = S.venue === "all" && Array.isArray(side.allSample) && side.allSample.length ? side.allSample : side.venueSample;
  }
}
const sideWord = (side) => (S.venue === "all" ? "" : side.side + " ");
function renderMatch() {
  const A = S.analysis, f = A.fixture;
  applyVenue(A);
  const comb = S.venue === "all";
  const fav = (t) => !!S.favTeams[t.id];
  const nH = A.home.sample.length, nA = A.away.sample.length;
  const why = (side) => side.sample.length >= 10 ? "" : `<span class="dim small" style="display:block;margin-top:3px">${esc(seasonsNote(side))}</span>`;
  app().innerHTML = `
  <a class="back" href="#/">${ICON.back} Fixtures</a>
  <div class="card match-head">
    <div class="mh-comp">${A.competition.logo ? `<img src="${esc(A.competition.logo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}${esc(A.competition.name)}${f.round ? ` · Round ${esc(f.round)}` : ""}</div>
    <div class="mh-grid">
      <div class="mh-team">${crest(f.home, true)}<div class="name">${esc(f.home.name)}</div><div class="role">Home</div>
        <button class="star ${fav(f.home) ? "on" : ""}" data-action="favTeam" data-side="home" aria-label="Favourite">${fav(f.home) ? ICON.star : ICON.starO}</button></div>
      <div class="mh-vs"><div class="t">${fmtTime(f.time)}</div><div class="d">${fmtDay(f.time)}</div></div>
      <div class="mh-team">${crest(f.away, true)}<div class="name">${esc(f.away.name)}</div><div class="role" style="color:var(--blue)">Away</div>
        <button class="star ${fav(f.away) ? "on" : ""}" data-action="favTeam" data-side="away" aria-label="Favourite">${fav(f.away) ? ICON.star : ICON.starO}</button></div>
    </div>
    <div class="mh-foot">${f.referee ? `<span>Referee: <b style="color:var(--text)">${esc(f.referee)}</b></span>` : ""}${f.stadium ? `<span>${esc(f.stadium)}</span>` : ""}</div>
  </div>
  <div id="refWatch"></div>
  <div class="venue-tog"><button class="${comb ? "" : "active"}" data-action="venue" data-v="venue"><b>Home / away</b><span>home team at home · away team away</span></button><button class="${comb ? "active" : ""}" data-action="venue" data-v="all"><b>Combined</b><span>last 10 at any venue</span></button></div>
  <div class="card rule">
    <div class="r"><span class="ic">${ICON.home}</span><div><b>${esc(f.home.name)}</b>Last <span class="n ${nH < 10 ? "low" : ""}">${nH}</span> ${comb ? "matches · any venue" : "HOME matches"}${why(A.home)}</div></div>
    <div class="r"><span class="ic">${ICON.plane}</span><div><b>${esc(f.away.name)}</b>Last <span class="n ${nA < 10 ? "low" : ""}">${nA}</span> ${comb ? "matches · any venue" : "AWAY matches"}${why(A.away)}</div></div>
  </div>
  <div id="mLive"></div>
  <div id="mAsk"></div>
  <div class="tabs">
    <div class="tabbar">${Object.keys(TAB_NAMES).map((t) => `<button class="${S.tab === t && S.period !== "TIPS" ? "active" : ""}" data-action="tab" data-tab="${t}">${TAB_NAMES[t]}</button>`).join("")}</div>
    ${S.tab === "players" ? plChipRow("plChipM") : `<div class="seg">${["H1", "H2", "FT"].map((p) => `<button class="${S.period === p ? "active" : ""}" data-action="period" data-period="${p}">${PERIODS[p]}</button>`).join("")}<button class="tips-btn ${S.period === "TIPS" ? "active" : ""}" data-action="period" data-period="TIPS">★ Tips</button></div>`}
  </div>
  <div id="mBody"></div>`;
  renderMatchBody();
  if (typeof fillRefWatch === "function") fillRefWatch(A);
  if (typeof matchAskBox === "function") matchAskBox();
  if (typeof lvMatchPanel === "function") lvMatchPanel();
}

function renderMatchBody() {
  const el = $("#mBody"); if (!el || !S.analysis) return;
  if (S.tab === "players") { el.innerHTML = renderPlayersTab(); return; }
  if (S.period === "TIPS") { el.innerHTML = renderTips(); return; }
  const A = S.analysis, tab = S.tab, period = S.period;
  const rows = MARKETS[tab].filter((m) => !m.group).map((mk) => ({ mk, h: evalSide(A.home, mk, tab, period), a: evalSide(A.away, mk, tab, period) }));
  const L = S.loading;
  let html = "";
  if (L.total && L.done < L.total) {
    html += `<div class="card progress">Loading match stats ${L.done}/${L.total} — corners & cards fill in as each match arrives<div class="bar"><i style="width:${(100 * L.done) / L.total}%"></i></div></div>`;
  }
  // Strongest trends (both sides ≥70%, at least 6 matches each)
  const trends = rows.filter((r) => r.h.n >= 6 && r.a.n >= 6 && r.h.pct >= 70 && r.a.pct >= 70)
    .map((r) => ({ ...r, pooled: (100 * (r.h.hits + r.a.hits)) / (r.h.n + r.a.n) }))
    .sort((x, y) => y.pooled - x.pooled || y.mk.line - x.mk.line).slice(0, 6);
  if (trends.length) {
    html += `<div class="section-title"><h2>Strongest trends</h2><span class="aside">Both sides ≥70%</span></div><div class="trends">`;
    html += trends.map((r) => `<button class="card trend" data-action="market" data-id="${r.mk.id}"><div class="top">${ring(r.pooled)}<div><div class="lbl">${esc(r.mk.label)}</div><div class="sub">${PERIODS[period]}</div></div></div>
      <div class="sub">${esc(A.home.team.name)} ${r.h.hits}/${r.h.n} · ${esc(A.away.team.name)} ${r.a.hits}/${r.a.n}</div></button>`).join("");
    html += `</div>`;
  }
  html += totalsCard(A, tab, period);
  // Hero chart
  const heroId = S.hero[tab] || HERO_DEFAULT[tab];
  const totals = MARKETS[tab].filter((m) => m.metric === "total");
  const heroMk = totals.find((m) => m.id === heroId) || totals[0];
  const hh = evalSide(A.home, heroMk, tab, period), ha = evalSide(A.away, heroMk, tab, period);
  html += `<div class="card chart-card"><div class="chart-head"><h3>Total ${UNIT[tab]} per match · ${PERIODS[period]}</h3>${splitSwitch()}</div>
    <div class="line-chips">${totals.map((m) => `<button class="${m.id === heroMk.id ? "active" : ""}" data-action="hero" data-id="${m.id}">${tab === "corners" ? m.label.split(" ")[0] : "O" + m.line}</button>`).join("")}</div>
    <div class="chart-pair">
      <div><div class="chart-label">${crest(A.home.team)}<span>${esc(A.home.team.name)} · home</span><span class="k" style="color:${colorOf(hh)}">${hh.hits}/${hh.n}</span></div>${barChart(chartItemsFor(hh), heroMk.line, { aria: heroMk.label, split: S.split, id: "h" })}</div>
      <div><div class="chart-label">${crest(A.away.team)}<span>${esc(A.away.team.name)} · away</span><span class="k" style="color:${colorOf(ha)}">${ha.hits}/${ha.n}</span></div>${barChart(chartItemsFor(ha), heroMk.line, { aria: heroMk.label, split: S.split, id: "a" })}</div>
    </div>
    <div class="legend">${S.split ? `<span><i style="background:#1ee38b"></i>Team's own ${UNIT[tab]}</span><span><i style="background:#5fb4ff"></i>Opponent's</span><span>Number above = match total (green over the line, red under)</span>` : `<span><i style="background:#1ee38b"></i>Over the line</span><span><i style="background:#ff4f6d"></i>Under</span>`}<span><i style="background:#2c3632"></i>No data</span><span>Oldest → newest</span></div></div>`;
  // Market table
  html += `<div class="section-title"><h2>${TAB_NAMES[tab]} · ${PERIODS[period]}</h2><span class="aside">Tap a row for the matches</span></div>`;
  html += `<div class="mkt-head"><span>Market</span><span class="c">${crest(A.home.team)}<span>Home</span></span><span class="c">${crest(A.away.team)}<span>Away</span></span><span class="c"><span>Combined</span></span></div>`;
  html += `<div class="card mkt">`;
  for (const item of MARKETS[tab]) {
    if (item.group) { html += `<div class="group-label">${item.group}</div>`; continue; }
    const r = rows.find((x) => x.mk.id === item.id);
    const pooledN = r.h.n + r.a.n, pooled = pooledN ? (100 * (r.h.hits + r.a.hits)) / pooledN : null;
    html += `<button class="mkt-row" data-action="market" data-id="${item.id}"><div class="mkt-name">${esc(item.label)}${item.metric === "team" || item.metric === "opp" ? `<small>${item.metric === "team" ? "each team, own sample" : "opponents of each team"}</small>` : ""}</div>
      ${pill(r.h)}${pill(r.a)}<div class="pill both ${rateClass(pooled, pooledN)}"><span class="p">${fmtPct(pooled)}</span><span class="f">${pooledN ? `${r.h.hits + r.a.hits}/${pooledN}` : ""}</span></div></button>`;
  }
  html += `</div>`;
  html += `<div class="note card small">“Combined” pools both samples (up to 20 matches). It is a <b>historical hit rate, not a prediction</b> or probability.</div>`;
  if (tab === "cards") html = html.replace('<div class="section-title">', `<a class="card cm-entry" href="#/method/${S.matchComp || A.fixture.comp || ""}/${A.fixture.id}"><span class="cm-y">🟨</span><div><b>Yellow Card Method</b><span>Referee, team cards, every player graded A–F, prices → BET / WATCH / PASS</span></div><span class="go">OPEN ${ICON.chev}</span></a><div class="section-title">`);
  if (tab === "cards") html += cardRulesNote(true);
  if (tab === "goals" && period !== "FT") html += `<div class="note card small">Half-time scores: football-data.org's official HT score is used when it verified the same match; otherwise the HT score is rebuilt from PitchAPI's goal timeline (only if it reconciles exactly with the final score). 2nd-half goals = full-time minus half-time.</div>`;
  html += `<div class="footer">Data: PitchAPI${A.fdEnabled ? " · football-data.org" : ""} · Analysis generated ${fmtTime(A.generatedAt)}<br>${esc(A.rule)}</div>`;
  el.innerHTML = html;
}

function seasonsNote(side) {
  const sc = (side.seasonsScanned || []).map((x) => typeof x === "string" ? x : `${x.season}: ${x.found}${x.error ? " (error)" : ""}`);
  return sc.length ? "Seasons checked — " + sc.join(" · ") : "";
}
function splitSwitch() {
  return `<button class="switch ${S.split ? "on" : ""}" data-action="split" aria-pressed="${S.split}"><span>Split by team</span><i></i></button>`;
}

// Totals across a side's sample for the current tab + period, with each team's share.
function sideTotals(side, tab, period) {
  const out = { n: 0, team: 0, opp: 0, total: 0, pending: 0, missing: 0, y: [0, 0], r: [0, 0], cardsSplit: tab === "cards" };
  for (const m of side.sample) {
    const t = teamIdx(side, m);
    const r = valuesFor(tab, period, m, cachedDetail(m.id));
    if (!r.v) { if (r.pending) out.pending++; else out.missing++; continue; }
    out.n++; out.team += r.v[t]; out.opp += r.v[1 - t];
    if (r.cards) { out.y[0] += r.cards.y[t]; out.y[1] += r.cards.y[1 - t]; out.r[0] += r.cards.r[t]; out.r[1] += r.cards.r[1 - t]; }
  }
  out.total = out.team + out.opp;
  return out;
}
const per = (x, n) => (n ? (x / n).toFixed(2).replace(/\.?0+$/, "") : "–");

function totalsCard(A, tab, period) {
  const unit = UNIT[tab];
  const rows = [A.home, A.away].map((side) => ({ side, T: sideTotals(side, tab, period) }));
  const comb = rows.reduce((c, { T }) => ({ n: c.n + T.n, total: c.total + T.total }), { n: 0, total: 0 });
  let h = `<div class="card totals"><div class="chart-head"><h3>Total ${unit} · ${PERIODS[period]}</h3>${splitSwitch()}</div>`;
  for (const { side, T } of rows) {
    const name = esc(side.team.name);
    const where = side.side === "home" ? "home" : "away";
    h += `<button class="tot-row" data-action="totals" data-side="${side.side}">
      <div class="tot-top">${crest(side.team)}<div class="tot-who"><b>${name}</b><span>Last ${side.sample.length} ${where} · ${T.n} with data${T.pending ? ` · ${T.pending} loading` : ""}</span></div>
      <div class="tot-num"><b>${T.n ? T.total : "–"}</b><span>${per(T.total, T.n)} per game</span></div></div>`;
    if (S.split) {
      const pt = T.total ? (100 * T.team) / T.total : 50;
      h += `<div class="tot-split"><div class="tsb"><i style="width:${T.total ? pt : 0}%"></i><i class="o" style="width:${T.total ? 100 - pt : 0}%"></i></div>
        <div class="tsl"><span><i class="d"></i>${name} <b>${T.team}</b> <em>${per(T.team, T.n)}/g</em></span><span><i class="d o"></i>Opponents <b>${T.opp}</b> <em>${per(T.opp, T.n)}/g</em></span></div>
        ${tab === "cards" && T.n ? `<div class="tsc">${name}: ${T.y[0]} yellow · ${T.r[0]} red &nbsp;|&nbsp; Opponents: ${T.y[1]} yellow · ${T.r[1]} red</div>` : ""}</div>`;
    }
    h += `</button>`;
  }
  h += `<div class="tot-comb"><span>Combined · ${comb.n} games</span><b>${comb.n ? comb.total : "–"}</b><span>${per(comb.total, comb.n)} per game</span></div>`;
  h += `<div class="dim small" style="margin-top:6px">${S.split ? `“Opponents” = every team ${esc(A.home.team.name)} faced at home, or ${esc(A.away.team.name)} faced away, in these samples.` : "Turn on “Split by team” to see how many of these each team got."} Tap a team to see every match.</div></div>`;
  return h;
}

function openTotals(sideKey) {
  const A = S.analysis; if (!A) return;
  const side = A[sideKey];
  const mk = { metric: "total", line: -0.5 }; // every match "hits" — this view is about the numbers, not a market
  openSheet({ title: `Total ${UNIT[S.tab]} · ${side.team.name}`, sub: `${PERIODS[S.period]} · last ${side.sample.length} ${sideWord(side)}matches`, tab: S.tab, period: S.period, totals: true, sides: [{ side, mk }] });
}

function colorOf(res) { const c = rateClass(res.pct, res.n); return c === "g" ? "#1ee38b" : c === "a" ? "#ffb84d" : c === "r" ? "#ff4f6d" : "#5d6862"; }
function pill(res) {
  if (res.n === 0 && res.pending) return `<div class="pill load"><span class="p">···</span><span class="f">loading</span></div>`;
  if (!res.sampleSize) return `<div class="pill na"><span class="p">—</span><span class="f">0 games</span></div>`;
  const cls = rateClass(res.pct, res.n);
  return `<div class="pill ${cls}${res.pending ? " load" : ""}"><span class="p">${fmtPct(res.pct)}</span><span class="f">${res.n ? `${res.hits}/${res.n}` : "no data"}</span></div>`;
}
function chartItemsFor(res) {
  return res.rows.slice().reverse().map((r) => {
    const t = r.m.home && r.m.away ? (res.team ? teamIdx({ team: res.team, side: res.side }, r.m) : res.side === "home" ? 0 : 1) : 0;
    const opp = t === 0 ? r.m.away : r.m.home;
    return { value: r.v ? r.x : null, hit: r.hit, split: r.v ? [r.v[t], r.v[1 - t]] : null, label: short3(opp.name), sub: new Date(r.m.time).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", timeZone: tz }) };
  });
}

function cardRulesNote(collapsible) {
  const body = `<ul>
    <li><b>Source:</b> PitchAPI match events. Each <code>yellowcard</code> event = 1 yellow; each <code>redcard</code> event = 1 red. PitchAPI states a red card event covers straight reds <b>and</b> second yellows.</li>
    <li><b>Count used here:</b> cards = yellows + reds as recorded. A player sent off for two yellows therefore normally counts as 1 yellow + 1 red = 2 cards.</li>
    <li><b>Time:</b> regular time only (incl. stoppage time). Extra time and penalty shoot-outs are excluded. Halves are split by the minute of the card (45+ = 1st half).</li>
    <li><b>Not documented by the provider:</b> whether cards shown to managers/staff or after the final whistle are included.</li>
    <li><b>Bookmakers differ:</b> some count a second-yellow dismissal as 1 card, some as 2, some use booking points (e.g. 10 per yellow, 25 per red). Always check your bookmaker's rules — these figures are not settlement-equivalent.</li>
    <li>If a match's timeline is missing, it's excluded and shown as “no data” rather than counted as zero.</li></ul>`;
  return collapsible ? `<details class="note card"><summary>${ICON.alert.replace("<svg", '<svg width="16" height="16"')} How cards are counted</summary>${body}</details>` : `<div class="note card"><b>How cards are counted</b>${body}</div>`;
}

// ---------- Transparency sheet ----------
function openMarket(id) {
  const A = S.analysis; if (!A) return;
  const mk = MARKETS[S.tab].find((m) => m.id === id); if (!mk) return;
  openSheet({ title: mk.label, sub: `${PERIODS[S.period]} · ${TAB_NAMES[S.tab]} · line ${mk.line}`, tab: S.tab, period: S.period,
    sides: [{ side: A.home, mk }, { side: A.away, mk }] });
}

// def = { title, sub, tab, period, sides: [{ side, mk, label? }] }
function openSheet(def) {
  const { tab, period } = def;
  let html = `<div class="grab"><i></i><div class="sheet-title"><div style="flex:1"><h3>${esc(def.title)}</h3><p>${esc(def.sub)}</p></div><button class="icon-btn" data-action="closeSheet" aria-label="Close">✕</button></div></div>`;
  if (def.note) html += `<p class="muted small" style="margin:4px 0 0">${def.note}</p>`;
  for (const { side, mk, label } of def.sides) {
    const res = evalSide(side, mk, tab, period);
    html += `<div class="card side-block"><div class="side-head">${crest(side.team)}<div class="t"><b>${esc(label || side.team.name)}</b><span>Last ${side.sample.length} ${S.venue === "all" ? "matches · any venue" : side.side.toUpperCase() + " matches"}${side.sample.length < 10 ? " (only " + side.sample.length + " available)" : ""}</span></div>
      ${def.totals ? (() => { const T = sideTotals(side, tab, period); return `<div class="big">${T.total}<small>${per(T.total, T.n)} per game</small></div></div>`; })() : `<div class="big" style="color:${colorOf(res)}">${fmtPct(res.pct)}<small>${res.hits}/${res.n}${res.n < res.sampleSize ? ` · ${res.sampleSize - res.n} excluded` : ""}</small></div></div>`}
      <div style="margin-top:10px">${barChart(chartItemsFor(res), mk.line, { h: 140, aria: def.title, split: S.split && mk.metric === "total", id: "s" + side.side, noLine: def.totals })}</div>`;
    if (def.totals) { const T = sideTotals(side, tab, period); html += `<div class="tot-sheet"><span>Total <b>${T.total}</b> in ${T.n} games</span><span>${esc(side.team.name)} <b style="color:#1ee38b">${T.team}</b></span><span>Opponents <b style="color:#5fb4ff">${T.opp}</b></span></div>`; }
    for (const r of res.rows) html += matchRow(r, teamIdx(side, r.m), tab, period, mk, def.totals);
    if (side.sample.length < 10) html += `<p class="muted small" style="margin:10px 0 0">Fewer than 10 ${sideWord(side)}matches in this competition. ${esc(seasonsNote(side))}</p>`;
    html += `</div>`;
  }
  html += def.totals ? `<p class="dim small" style="margin-top:12px">Every row above is a real completed match. Matches with no data are excluded from the totals.</p>` : `<p class="dim small" style="margin-top:12px">Every row above is a real completed match. ✓ = won, ✗ = lost, – = excluded (no data, never counted as a loss).</p>`;
  const sh = $("#sheet"); sh.innerHTML = html; sh.scrollTop = 0;
  sh.classList.add("open"); $("#scrim").classList.add("open");
}

// ---------- Tips: best bets from the real samples ----------
// Lines scanned per category/period. "over" picks the HIGHEST line that passes, "under" the LOWEST,
// so each family gives its boldest line that the evidence still supports.
const LADDER = {
  goals: {
    total: { over: { FT: [1.5, 2.5, 3.5, 4.5], H1: [0.5, 1.5, 2.5], H2: [0.5, 1.5, 2.5] }, under: { FT: [1.5, 2.5, 3.5], H1: [0.5, 1.5], H2: [0.5, 1.5] } },
    team: { over: { FT: [0.5, 1.5, 2.5], H1: [0.5, 1.5], H2: [0.5, 1.5] }, under: { FT: [0.5, 1.5], H1: [0.5], H2: [0.5] } },
    min: { over: { FT: [0.5], H1: [0.5], H2: [0.5] }, under: { FT: [0.5], H1: [0.5], H2: [0.5] } },
  },
  corners: {
    total: { over: { FT: [6.5, 7.5, 8.5, 9.5, 10.5, 11.5, 12.5], H1: [2.5, 3.5, 4.5, 5.5, 6.5], H2: [2.5, 3.5, 4.5, 5.5, 6.5] }, under: { FT: [7.5, 8.5, 9.5, 10.5, 11.5], H1: [3.5, 4.5, 5.5], H2: [3.5, 4.5, 5.5] } },
    team: { over: { FT: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5], H1: [0.5, 1.5, 2.5, 3.5], H2: [0.5, 1.5, 2.5, 3.5] }, under: { FT: [2.5, 3.5, 4.5, 5.5, 6.5], H1: [0.5, 1.5, 2.5], H2: [0.5, 1.5, 2.5] } },
    min: { over: { FT: [0.5, 1.5, 2.5, 3.5], H1: [0.5, 1.5], H2: [0.5, 1.5] } },
  },
  cards: {
    total: { over: { FT: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5], H1: [0.5, 1.5, 2.5], H2: [0.5, 1.5, 2.5, 3.5] }, under: { FT: [2.5, 3.5, 4.5, 5.5], H1: [0.5, 1.5, 2.5], H2: [0.5, 1.5, 2.5] } },
    team: { over: { FT: [0.5, 1.5, 2.5], H1: [0.5, 1.5], H2: [0.5, 1.5] }, under: { FT: [0.5, 1.5], H1: [0.5], H2: [0.5] } },
    min: { over: { FT: [0.5], H1: [0.5], H2: [0.5] } },
  },
};
const TIP_MIN_N = 5, TIP_SMALL_N = 3, TIP_MIN_RATE = 70, TIP_MIN_POOLED = 75;
const PERIOD_SHORT = { FT: "Full match", H1: "1st half", H2: "2nd half" };

// Lower bound of a hit rate (Wilson score): a 5/5 never outranks a 9/10.
function wilsonLB(h, n, z = 1.28) {
  if (!n) return 0;
  const p = h / n, z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}

function tipLabel(cat, fam, subj, line, under) {
  const unit = UNIT[cat];
  if (fam === "total") return `${under ? "Under" : "Over"} ${line} ${unit}`;
  if (fam === "min") {
    if (cat === "goals") return under ? "Both teams to score — No" : "Both teams to score";
    return cat === "cards" ? "Both teams to be carded" : `Both teams ${line + 0.5}+ ${unit}`;
  }
  if (cat === "goals" && line === 0.5) return under ? `${subj} not to score` : `${subj} to score`;
  return `${subj} ${under ? "under" : "over"} ${line} ${unit}`;
}
function evidenceLabel(side, metric) {
  const nm = side.team.name, where = S.venue === "all" ? "" : side.side + " ";
  if (metric === "team") return S.venue === "all" ? nm : `${nm} ${side.side}`;
  if (metric === "opp") return `${nm}'s ${where}opponents`;
  return `${nm} ${where}games`;
}

// Each candidate = a family (category, period, market type, subject, over/under) and a line.
// Legs: what is measured in the home sample and in the away sample.
function buildTips(minN = TIP_MIN_N) {
  const A = S.analysis;
  const out = [];
  for (const cat of ["goals", "corners", "cards"]) {
    for (const period of ["FT", "H1", "H2"]) {
      for (const fam of ["total", "min", "team"]) {
        const subjects = fam === "team"
          ? [{ key: "home", name: A.home.team.name, legs: { home: "team", away: "opp" } }, { key: "away", name: A.away.team.name, legs: { home: "opp", away: "team" } }]
          : [{ key: "match", name: "", legs: { home: fam, away: fam } }];
        for (const dir of ["over", "under"]) {
          const lines = LADDER[cat][fam] && LADDER[cat][fam][dir] && LADDER[cat][fam][dir][period];
          if (!lines) continue;
          const ordered = dir === "over" ? [...lines].reverse() : lines; // boldest first
          for (const subj of subjects) {
            for (const line of ordered) {
              const under = dir === "under";
              const mkH = { metric: subj.legs.home, line, under }, mkA = { metric: subj.legs.away, line, under };
              const h = evalSide(A.home, mkH, cat, period), a = evalSide(A.away, mkA, cat, period);
              if (h.n < minN || a.n < minN || h.pct < TIP_MIN_RATE || a.pct < TIP_MIN_RATE) continue;
              const hits = h.hits + a.hits, n = h.n + a.n, pooled = (100 * hits) / n;
              if (pooled < TIP_MIN_POOLED) continue;
              out.push({ cat, period, fam, dir, line, subj: subj.key,
                label: tipLabel(cat, fam, subj.name, line, under),
                legs: [{ side: A.home, mk: mkH, res: h, label: evidenceLabel(A.home, mkH.metric) }, { side: A.away, mk: mkA, res: a, label: evidenceLabel(A.away, mkA.metric) }],
                hits, n, pooled, score: wilsonLB(hits, n), strong: h.pct >= 80 && a.pct >= 80 && n >= 14,
                key: [cat, period, fam, dir, subj.key].join("|"), small: h.n < TIP_MIN_N || a.n < TIP_MIN_N });
              break; // boldest passing line only
            }
          }
        }
      }
    }
  }
  return out.sort((x, y) => y.score - x.score || Math.min(y.legs[0].res.pct, y.legs[1].res.pct) - Math.min(x.legs[0].res.pct, x.legs[1].res.pct));
}

// All legs together in the same match, per sample.
function comboRate(legs, sideKey) {
  const A = S.analysis, side = A[sideKey];
  const per = legs.map((t) => evalSide(side, t.legs[sideKey === "home" ? 0 : 1].mk, t.cat, t.period));
  let n = 0, hits = 0;
  side.sample.forEach((_, i) => {
    if (per.every((r) => r.rows[i] && r.rows[i].v)) { n++; if (per.every((r) => r.rows[i].hit)) hits++; }
  });
  return { n, hits, pct: n ? (100 * hits) / n : null };
}

function renderTips() {
  const A = S.analysis, L = S.loading;
  const tips = buildTips();
  const shortSides = [A.home, A.away].filter((x) => x.sample.length >= TIP_SMALL_N && x.sample.length < TIP_MIN_N);
  const small = shortSides.length ? buildTips(TIP_SMALL_N).filter((t) => t.small && !tips.some((x) => x.key === t.key)).slice(0, 6) : [];
  S.tips = [...tips, ...small];
  let html = "";
  if (L.total && L.done < L.total) html += `<div class="card progress">Loading match stats ${L.done}/${L.total} — corner & card tips appear as each match arrives<div class="bar"><i style="width:${(100 * L.done) / L.total}%"></i></div></div>`;
  html += `<div class="card tips-head"><div class="th-title">★ Best bets from the stats</div><p>Every tip below landed in at least ${TIP_MIN_RATE}% of <b>${esc(A.home.team.name)}'s home</b> games <b>and</b> ${TIP_MIN_RATE}% of <b>${esc(A.away.team.name)}'s away</b> games (min ${TIP_MIN_N} each). Ranked so bigger samples count for more. Tap a tip to see every match.</p></div>`;
  if (!tips.length) {
    const few = [A.home, A.away].filter((x) => x.sample.length < TIP_MIN_N);
    html += `<div class="card empty">${ICON.ball}<h3>No full-strength tips</h3><p>${few.length ? `${few.map((x) => `${esc(x.team.name)} have only ${x.sample.length} ${x.side} match${x.sample.length === 1 ? "" : "es"} in this competition`).join(" and ")} — full-strength tips need ${TIP_MIN_N}+.` : `No market reached ${TIP_MIN_RATE}%+ for both teams. That's a useful signal too — the trends disagree.`}</p></div>`;
  } else {
    html += `<div class="section-title"><h2>Top picks</h2><span class="aside">${tips.length} qualifying</span></div>`;
    tips.slice(0, 5).forEach((t, i) => { html += tipCard(t, i, i + 1); });
    // Combo idea: best tip from each category, if they also landed together often enough
    const legs = []; for (const cat of ["goals", "corners", "cards"]) { const t = tips.find((x) => x.cat === cat); if (t) legs.push(t); }
    if (legs.length >= 2) {
      const ch = comboRate(legs, "home"), ca = comboRate(legs, "away");
      const n = ch.n + ca.n, pooled = n ? (100 * (ch.hits + ca.hits)) / n : null;
      if (ch.n >= TIP_MIN_N && ca.n >= TIP_MIN_N && pooled !== null) {
        html += `<div class="section-title"><h2>Combo idea</h2><span class="aside">all legs in the same match</span></div>
        <div class="card combo"><div class="combo-top">${ring(pooled)}<div style="flex:1"><div class="lbl">${legs.length}-leg combo</div><div class="sub">All legs landed together in ${ch.hits + ca.hits} of ${n} games</div></div></div>
        <ol class="legs">${legs.map((t) => `<li><b>${esc(t.label)}</b> <span class="dim">· ${PERIOD_SHORT[t.period]}</span></li>`).join("")}</ol>
        <div class="evi"><span>${esc(A.home.team.name)} home</span><b style="color:${colorOf({ pct: ch.pct, n: ch.n })}">${ch.hits}/${ch.n}</b></div>
        <div class="evi"><span>${esc(A.away.team.name)} away</span><b style="color:${colorOf({ pct: ca.pct, n: ca.n })}">${ca.hits}/${ca.n}</b></div>
        ${pooled < 60 ? `<p class="warn-t small" style="margin:8px 0 0;font-weight:600">The legs rarely landed together — singles look stronger than the combo here.</p>` : ""}</div>`;
      }
    }
    // More, grouped by category
    const rest = tips.slice(5);
    for (const cat of ["goals", "corners", "cards"]) {
      const list = rest.filter((t) => t.cat === cat).slice(0, 4);
      if (!list.length) continue;
      html += `<div class="section-title"><h2>More ${TAB_NAMES[cat].toLowerCase()} tips</h2></div>`;
      list.forEach((t) => { html += tipCard(t, tips.indexOf(t), null); });
    }
  }
  if (small.length) {
    html += `<div class="section-title"><h2>Small-sample tips</h2><span class="aside">extra caution</span></div>
    <div class="card note small" style="margin-top:0;border-color:rgba(255,184,77,.3)">${shortSides.map((x) => `<b>${esc(x.team.name)}</b> have only <b>${x.sample.length}</b> ${x.side} matches in this competition`).join(" and ")}, so these rest on very few games. One result can swing them a lot.</div>`;
    small.forEach((t, j) => { html += tipCard(t, tips.length + j, null); });
  } else if (!tips.length && [A.home, A.away].some((x) => x.sample.length < TIP_SMALL_N)) {
    html += `<p class="muted small" style="margin:10px 2px 0">Small-sample tips need at least ${TIP_SMALL_N} matches per side.</p>`;
  }
  html += `<div class="note card small"><b>Read this before betting.</b> Tips are <b>historical hit rates from these samples only</b> — not predictions or probabilities, and they don't know team news, injuries, motivation or the odds. A line that hit 80% can still lose. Check your bookmaker's settlement rules (especially for cards). 18+ · Only bet what you can afford to lose · BeGambleAware.org · GAMSTOP</div>`;
  html += `<div class="footer">Data: PitchAPI${A.fdEnabled ? " · football-data.org" : ""} · ${esc(A.rule)}</div>`;
  return html;
}

function tipCard(t, idx, rank) {
  return `<button class="card tip" data-action="tip" data-i="${idx}">
    <div class="tip-top">${rank ? `<span class="rank">${rank}</span>` : ""}<div class="tip-main"><div class="tip-label">${esc(t.label)}</div><div class="tip-sub">${PERIOD_SHORT[t.period]} · ${TAB_NAMES[t.cat]}${t.small ? ` · <span class="warn-t">Small sample</span>` : t.strong ? ` · <span class="ok-t">Strong trend</span>` : ""}</div></div>${ring(t.pooled, 48)}</div>
    ${t.legs.map((l) => `<div class="evi"><span>${esc(l.label)}</span><i class="evbar"><i style="width:${l.res.pct}%;background:${colorOf(l.res)}"></i></i><b style="color:${colorOf(l.res)}">${l.res.hits}/${l.res.n}</b></div>`).join("")}
    ${typeof tipPrice === "function" && typeof BR !== "undefined" && BR.data ? priceHtml(tipPrice((BR.data.fixtures || []).find((x) => x.id === S.analysis.fixture.id), t), t.hits, t.n) : ""}
  </button>`;
}

function openTip(i) {
  const t = S.tips && S.tips[i]; if (!t) return;
  openSheet({ title: t.label, sub: `${PERIOD_SHORT[t.period]} · ${TAB_NAMES[t.cat]} · ${t.dir} ${t.line} · ${t.hits}/${t.n} combined (${Math.round(t.pooled)}%)`,
    tab: t.cat, period: t.period, sides: t.legs.map((l) => ({ side: l.side, mk: l.mk, label: l.label })) });
}

function closeSheet() { $("#sheet").classList.remove("open"); $("#scrim").classList.remove("open"); }

function matchRow(r, t, tab, period, mk, totalsMode) {
  const m = r.m, d = r.d;
  const g = goalsFor(m, d);
  const ftTxt = m.score ? `${m.score[0]}-${m.score[1]}` : "";
  const htTxt = g.ht ? `HT ${g.ht[0]}-${g.ht[1]}` : "HT n/a";
  const me0 = t === 0, me1 = t === 1;
  let badge = "";
  if (m.fd?.status === "verified") badge = `<span class="badge ok" title="football-data.org matched this fixture and score">FD ✓</span>`;
  else if (m.fd?.status === "score_mismatch") badge = `<span class="badge warn" title="football-data.org has a different score">FD ≠ ${m.fd.ft ? m.fd.ft.join("-") : ""}</span>`;
  let val = "", res;
  if (r.v) {
    let sub = "";
    if (tab === "cards" && r.cards) sub = `${r.cards.y[0] + r.cards.y[1]}Y ${r.cards.r[0] + r.cards.r[1]}R`;
    else if (mk.metric === "total") sub = S.split ? `${short3(t === 0 ? r.m.home.name : r.m.away.name)} ${r.v[t]} · opp ${r.v[1 - t]}` : `${r.v[0]}+${r.v[1]}`;
    else sub = mk.metric === "team" ? "team" : mk.metric === "opp" ? "opp" : `${r.v[0]} & ${r.v[1]}`;
    val = `${r.x}<small>${sub}</small>`;
    res = totalsMode ? `<span class="res x">${r.x}</span>` : `<span class="res ${r.hit ? "w" : "l"}">${r.hit ? "✓" : "✗"}</span>`;
  } else { val = `<small style="color:var(--dim)">n/a</small>`; res = `<span class="res x">–</span>`; }
  const flags = [];
  if (!r.v && r.missing && !r.pending) flags.push(r.missing);
  if (g.conflict) flags.push(`PitchAPI events give HT ${d.ht.join("-")}; official football-data.org HT used`);
  const rel = tab === "goals" ? /extra time|goal events/i : tab === "corners" ? /corner|extra time|team stats/i : /card|extra time|no events|events request/i;
  if (d && d.flags) for (const x of d.flags) if (rel.test(x) && !flags.includes(x)) flags.push(x);
  const extra = tab === "cards" && r.cards ? ` · ${r.cards.y[0]}Y${r.cards.r[0] ? " " + r.cards.r[0] + "R" : ""} – ${r.cards.y[1]}Y${r.cards.r[1] ? " " + r.cards.r[1] + "R" : ""}` : tab === "corners" && r.v ? ` · corners ${r.v[0]}-${r.v[1]}` : "";
  return `<div class="mrow"><div class="dt">${fmtShortDate(m.time)}</div>
    <div class="fx"><div class="ln ${me0 ? "me" : ""}"><span>${esc(m.home.name)}</span><span class="sc">${m.score ? m.score[0] : ""}</span></div>
    <div class="ln ${me1 ? "me" : ""}"><span>${esc(m.away.name)}</span><span class="sc">${m.score ? m.score[1] : ""}</span></div>
    <div class="ht">FT ${ftTxt} · ${htTxt}${g.htSrc ? ` (${g.htSrc === "football-data.org" ? "official" : "events"})` : ""}${extra}${badge} · <span class="dim">${esc(m.id)}</span></div>
    ${flags.length ? `<div class="flags">${flags.map(esc).join(" · ")}</div>` : ""}</div>
    <div class="val">${val}</div>${res}</div>`;
}

// ---------- Search ----------
async function viewSearch() {
  setNav("search");
  app().innerHTML = `<div class="search">${ICON.ball.replace("<svg", '<svg width="18" height="18"')}<input id="q" placeholder="Search a team or league…" autocomplete="off" value="${esc(S.lastQ || "")}"></div><div id="sRes" style="margin-top:10px">${skeleton(4)}</div>`;
  const input = $("#q");
  input.addEventListener("input", () => { S.lastQ = input.value; renderSearch(); });
  try { await loadComps(); await loadFixtures("ALL"); } catch (e) { $("#sRes").innerHTML = errorBox(e, "reload"); return; }
  if (S.route === "search") { renderSearch(); input.focus(); }
}
function renderSearch() {
  const el = $("#sRes"); if (!el) return;
  const q = (S.lastQ || "").trim().toLowerCase();
  const all = S.fixtures.ALL ? S.fixtures.ALL.list : [];
  const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const list = !q ? all.slice(0, 30) : all.filter((f) => {
    const comp = (S.comps || []).find((c) => c.code === f.comp);
    return [f.home.name, f.away.name, comp?.name || "", comp?.short || ""].some((s) => fold(s).includes(fold(q)));
  });
  el.innerHTML = (!q ? `<div class="section-title"><h2>Next up across all leagues</h2></div>` : `<div class="section-title"><h2>${list.length} fixture${list.length === 1 ? "" : "s"}</h2></div>`) + fixtureList(list, true);
}

// ---------- Favourites ----------
async function viewFavs() {
  setNav("favourites");
  const teams = Object.values(S.favTeams);
  let html = favPropsSection() + `<div class="section-title"><h2>Favourite leagues</h2><span class="aside">Tap to pin</span></div>`;
  app().innerHTML = html + skeleton(1, 40) + skeleton(3);
  try { await loadComps(); } catch (e) { app().innerHTML = errorBox(e, "reload"); return; }
  html += `<div class="chips">${S.comps.map((c) => `<button class="chip ${S.favComps.includes(c.code) ? "active" : ""}" data-action="favComp" data-code="${c.code}">${compLogo(c)}${esc(c.name)}</button>`).join("")}</div>`;
  html += `<div class="section-title"><h2>Favourite teams</h2></div>`;
  if (!teams.length) html += `<div class="card empty">${ICON.starO.replace("<svg", '<svg width="40" height="40"')}<h3>No favourite teams yet</h3><p>Open any fixture and tap the ☆ under a team.</p></div>`;
  else html += `<div class="chips">${teams.map((t) => `<button class="chip" data-action="unfav" data-id="${esc(t.id)}">${crest(t)}${esc(t.name)} ✕</button>`).join("")}</div><div class="section-title"><h2>Their upcoming fixtures</h2></div><div id="favFx">${skeleton(3)}</div>`;
  app().innerHTML = html;
  if (!teams.length) return;
  try {
    const all = await loadFixtures("ALL");
    if (S.route !== "favourites") return;
    const mine = all.filter((f) => S.favTeams[f.home.id] || S.favTeams[f.away.id]);
    $("#favFx").innerHTML = fixtureList(mine, true);
  } catch (e) { $("#favFx").innerHTML = errorBox(e, "reload"); }
}

// ---------- Data servers ----------
const PROVIDERS = [
  { id: "pitch", name: "PitchAPI", required: true, get: "https://pitchapi.dev/get-api-key", site: "pitchapi.dev", placeholder: "pk_live_…",
    role: "Matches, results back to 2021, corners by half, cards and goal timelines." },
  { id: "fd", name: "football-data.org", required: false, get: "https://www.football-data.org/client/register", site: "football-data.org", placeholder: "your token",
    role: "Optional. Official half-time scores and a second check on each result (current season)." },
];

async function viewSources() {
  setNav("sources");
  const k = store.get("keys", {});
  app().innerHTML = `<div class="card hero" style="margin-top:2px"><h1 style="font-size:27px">Data servers</h1><p>Connect a server once — matches, corners and cards then flow in automatically. Keys are stored only on this phone.</p></div>
  <div class="section-title"><h2>Your servers</h2><span class="aside" id="chkAt"></span></div>
  ${PROVIDERS.map((p) => `<div class="card provider">
    <div class="ph"><span class="dot ${k[p.id] ? "" : "off"}" id="dot-${p.id}"></span><b>${p.name}</b><span class="tag ${p.required ? "req" : ""}">${p.required ? "Required" : "Optional"}</span></div>
    <div class="role">${esc(p.role)}</div>
    <div class="field"><label for="key-${p.id}">API key</label><input id="key-${p.id}" placeholder="${p.placeholder}" value="${esc(k[p.id] || "")}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
    <div class="field"><div class="row"><button class="btn primary" data-action="connect" data-id="${p.id}" style="flex:1">${k[p.id] ? "Save & re-test" : "Connect"}</button>${k[p.id] ? `<button class="btn" data-action="disconnect" data-id="${p.id}">Disconnect</button>` : ""}</div></div>
    <div class="st" id="st-${p.id}">${k[p.id] ? `<span class="muted">Testing connection…</span>` : `Not connected · <a href="${p.get}" target="_blank" rel="noopener">get a free key at ${p.site}</a>`}</div>
  </div>`).join("")}
  <div class="card provider"><div class="ph"><span class="dot ${store.get("aiUrl", "") ? "" : "off"}"></span><b>AI & refresh helper</b><span class="tag">Optional · free</span></div>
    <div class="role">Your free Cloudflare helper: answers "Ask" questions with AI for everyone using the app, and keeps the research updating every 30 minutes.</div>
    <div class="field"><label for="aiUrlIn">Helper address</label><input id="aiUrlIn" placeholder="https://dayleestatcardz.yourname.workers.dev" value="${esc(store.get("aiUrl", ""))}" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
    <div class="field"><button class="btn primary" data-action="saveAiUrl" style="width:100%">Save helper</button></div></div>
  <div class="section-title"><h2>Leagues</h2><span class="aside">Server league used for each</span></div><div id="mapTbl" class="card">${k.pitch ? skeleton(1, 120) : `<p class="muted small" style="padding:12px 14px;margin:0">Connect PitchAPI to see the leagues.</p>`}</div>
  <div class="section-title"><h2>What each statistic comes from</h2></div>
  <div class="card" style="overflow-x:auto"><table class="table"><tr><th>Statistic</th><th>Server</th><th>Periods</th></tr>
    <tr><td>Fixtures, results, history</td><td>PitchAPI (2021 →)</td><td>—</td></tr>
    <tr><td>Full-time goals</td><td>PitchAPI final score<br><span class="dim">checked against football-data.org when connected</span></td><td><span class="ok-t">FT</span></td></tr>
    <tr><td>Half-time goals</td><td>football-data.org official HT, or PitchAPI goal timeline (only if it adds up to the final score)</td><td><span class="ok-t">1H · 2H</span></td></tr>
    <tr><td>Corners</td><td>PitchAPI team stats</td><td><span class="ok-t">1H · 2H · FT</span></td></tr>
    <tr><td>Cards (Y / R)</td><td>PitchAPI card events</td><td><span class="ok-t">1H · 2H · FT</span></td></tr>
    <tr><td>Referee</td><td>PitchAPI</td><td>Name only</td></tr>
  </table></div>
  ${cardRulesNote(false)}
  <div class="section-title"><h2>Check raw server data</h2></div>
  <div class="card provider"><p class="muted small" style="margin:0">Every match row shows its ID (like <code>m_ab12CD</code>). Paste one here to see exactly what PitchAPI sent.</p>
    <div class="field"><div class="row"><input id="rawId" placeholder="m_xxxxxx" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn" data-action="raw" data-part="stats">Stats</button><button class="btn" data-action="raw" data-part="events">Events</button></div></div><div id="rawOut"></div></div>
  <div class="section-title"><h2>Phone storage</h2></div>
  <div class="card provider"><p class="muted small" style="margin:0">Finished matches are saved on this phone so they open instantly. Fixtures and samples refresh each time you open the app or tap refresh.</p><div class="field"><button class="btn block" data-action="clearCache">Clear saved match data</button></div></div>
  <div class="footer">Football data provided by PitchAPI and the Football-Data.org API. Club names and crests belong to their owners and are shown for identification only. Historical statistics — not betting advice. 18+ · BeGambleAware.org</div>`;
  if (k.pitch || k.fd) runSourceCheck();
}

async function runSourceCheck() {
  try {
    const d = await api("sources");
    if (S.route !== "sources") return;
    $("#chkAt").textContent = "Checked " + fmtTime(d.checkedAt);
    for (const p of d.providers) {
      const dot = $("#dot-" + p.id), st = $("#st-" + p.id); if (!dot || !st) continue;
      if (!p.keyConfigured) continue;
      dot.className = "dot " + (p.ok ? "ok" : "bad");
      st.innerHTML = p.ok ? `<span class="ok-t">Connected</span> · ${esc(p.detail || "")}${p.latencyMs ? ` · ${p.latencyMs} ms` : ""}${p.id === "pitch" ? ` · <a href="#/">See matches →</a>` : ""}`
        : `<span class="bad-t">Couldn't connect:</span> ${esc(p.error)}${p.hint ? `<div class="warn-t" style="margin-top:4px;font-weight:600">${esc(p.hint)}</div>` : ""}`;
    }
    const map = $("#mapTbl");
    if (map && d.competitions && d.competitions.length) {
      const opts = [...d.pitchLeagues].sort((x, y) => x.name.localeCompare(y.name));
      map.innerHTML = `<table class="table"><tr><th>League</th><th>Server league</th></tr>${d.competitions.map((c) => `<tr><td><b>${esc(c.name)}</b><br>${c.resolved ? `<span class="ok-t small">${c.how === "override" ? "Picked by you" : "Matched automatically"}</span>` : `<span class="bad-t small">Needs picking</span>`}</td>
        <td><select data-action="mapLeague" data-code="${c.code}"><option value="">${c.resolved && c.how !== "override" ? "Automatic: " + esc(c.leagueName) + (c.leagueCC ? " (" + esc(c.leagueCC) + ")" : "") : "Automatic"}</option>${opts.map((l) => `<option value="${esc(l.id)}" ${c.how === "override" && c.leagueId === l.id ? "selected" : ""}>${esc(l.name)}${l.cc ? " (" + esc(l.cc) + ")" : ""}</option>`).join("")}</select></td></tr>`).join("")}</table>`;
    } else if (map && store.get("keys", {}).pitch) map.innerHTML = `<p class="muted small" style="padding:12px 14px;margin:0">Leagues appear once PitchAPI connects.</p>`;
  } catch (e) { const st = $("#st-pitch"); if (st) st.innerHTML = `<span class="bad-t">${esc(e.message)}</span>`; }
}

// ---------------------------------------------------------------------
// Router + events
// ---------------------------------------------------------------------
function route() {
  closeSheet();
  const h = location.hash.replace(/^#\/?/, "");
  const parts = h.split("/");
  window.scrollTo(0, 0);
  if (parts[0] === "match" && parts[1] && parts[2]) { S.route = "match"; return viewMatch(parts[1], parts[2]); }
  if (parts[0] === "search") { S.route = "search"; return typeof viewAsk === "function" ? viewAsk() : viewSearch(); }
  if (parts[0] === "brief" && typeof viewBrief === "function") { S.route = "brief"; return viewBrief(); }
  if (parts[0] === "method" && parts[1] && parts[2] && typeof viewMethod === "function") { S.route = "method"; return viewMethod(parts[1], parts[2], parts[3] ? decodeURIComponent(parts[3]) : null); }
  if (parts[0] === "live" && typeof viewLive === "function") { S.route = "live"; return viewLive(); }
  if (parts[0] === "hot" && typeof viewHot === "function") { S.route = "hot"; return viewHot(); }
  if (parts[0] === "slate" && typeof viewSlate === "function") { S.route = "slate"; return viewSlate(); }
  if (parts[0] === "cardlog" && typeof viewCardLog === "function") { S.route = "cardlog"; return viewCardLog(); }
  if (parts[0] === "players") { S.route = "players"; return viewPlayers(); }
  if (parts[0] === "favourites") { S.route = "favourites"; return viewFavs(); }
  if (parts[0] === "sources") { S.route = "sources"; return viewSources(); }
  S.route = "home"; return viewHome();
}

document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-action]"); if (!b) return;
  const a = b.dataset.action;
  if (a === "comp") {
    S.comp = b.dataset.code; store.set("lastComp", S.comp);
    document.querySelectorAll(".chip[data-action=comp]").forEach((c) => c.classList.toggle("active", c.dataset.code === S.comp));
    $("#fxWrap").innerHTML = skeleton(5);
    try { const list = await loadFixtures(S.comp); $("#fxWrap").innerHTML = fixtureList(list, false); $("#hsFix") && ($("#hsFix").textContent = list.length); }
    catch (e) { $("#fxWrap").innerHTML = errorBox(e, "reload"); }
  } else if (a === "venue") {
    S.venue = b.dataset.v; store.set("venue", S.venue);
    const y = window.scrollY; renderMatch(); window.scrollTo(0, y);
    const A = S.analysis, id = A.fixture.id;
    loadDetails([...new Set([...A.home.sample, ...A.away.sample].map((m) => m.id))], () => { if (S.route === "match" && S.analysis && S.analysis.fixture.id === id) renderMatchBody(); });
  } else if (a === "tab") {
    const wasPlayers = S.tab === "players";
    S.tab = b.dataset.tab; store.set("tab", S.tab);
    if (S.period === "TIPS" && S.tab !== "players") { S.period = S.lastPeriod || "FT"; store.set("period", S.period); }
    if (wasPlayers || S.tab === "players") { const y = window.scrollY; renderMatch(); window.scrollTo(0, y); return; }
    document.querySelectorAll(".tabbar button").forEach((x) => x.classList.toggle("active", x.dataset.tab === S.tab));
    document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("active", x.dataset.period === S.period));
    renderMatchBody();
  } else if (a === "period") {
    S.period = b.dataset.period; store.set("period", S.period);
    if (S.period !== "TIPS") S.lastPeriod = S.period;
    document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("active", x.dataset.period === S.period));
    document.querySelectorAll(".tabbar button").forEach((x) => x.classList.toggle("active", S.period !== "TIPS" && x.dataset.tab === S.tab));
    renderMatchBody();
  } else if (a === "tip") openTip(Number(b.dataset.i));
  else if (a === "hero") { S.hero[S.tab] = b.dataset.id; renderMatchBody(); }
  else if (a === "market") openMarket(b.dataset.id);
  else if (a === "split") { S.split = !S.split; store.set("split", S.split); if (S.route === "match") renderMatchBody(); }
  else if (a === "totals") openTotals(b.dataset.side);
  else if (a === "closeSheet") closeSheet();
  else if (a === "favTeam") {
    const t = S.analysis.fixture[b.dataset.side];
    if (S.favTeams[t.id]) { delete S.favTeams[t.id]; toast("Removed from favourites"); } else { S.favTeams[t.id] = t; toast("★ Added to favourites"); }
    store.set("favTeams", S.favTeams); renderMatch();
  } else if (a === "unfav") { delete S.favTeams[b.dataset.id]; store.set("favTeams", S.favTeams); viewFavs(); }
  else if (a === "favComp") {
    const c = b.dataset.code; S.favComps = S.favComps.includes(c) ? S.favComps.filter((x) => x !== c) : [...S.favComps, c];
    store.set("favComps", S.favComps); b.classList.toggle("active");
  } else if (a === "connect" || a === "disconnect") {
    const id = b.dataset.id, keys = store.get("keys", {});
    if (a === "connect") {
      const v = ($("#key-" + id).value || "").trim();
      if (!v) { toast("Paste your key first"); return; }
      keys[id] = v; toast("Connecting…");
    } else { delete keys[id]; toast("Disconnected"); }
    store.set("keys", keys);
    window.Engine.refresh();
  if (typeof PL !== "undefined") { PL.scans = {}; PL.lineups.clear(); PL.err.clear(); } S.comps = null; S.fixtures = {}; S.analysis = null;
    viewSources();
  }
  else if (a === "clearCache") {
    for (const id of store.get("mIndex", [])) store.del("m:" + id);
    store.del("mIndex"); S.details.clear(); toast("Saved match data cleared");
  } else if (a === "raw") {
    const id = $("#rawId").value.trim(), out = $("#rawOut");
    out.innerHTML = skeleton(1, 80);
    try { const d = await api(`raw?id=${encodeURIComponent(id)}&part=${b.dataset.part}`); out.innerHTML = `<p class="dim small">${esc(d.endpoint)}</p><pre class="raw">${esc(JSON.stringify(d.data, null, 2))}</pre>`; }
    catch (e) { out.innerHTML = `<p class="bad-t small">${esc(e.message)}</p>`; }
  } else if (a === "reload") route();
});

$("#scrim").addEventListener("click", closeSheet);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
document.addEventListener("change", (ev) => {
  const sel = ev.target.closest("select[data-action=mapLeague]"); if (!sel) return;
  window.Engine.setLeagueOverride(sel.dataset.code, sel.value);
  window.Engine.refresh(); S.comps = null; S.fixtures = {}; S.analysis = null;
  toast(sel.value ? "League updated" : "Back to automatic"); runSourceCheck();
});
$("#refreshBtn").addEventListener("click", async () => {
  const b = $("#refreshBtn"); b.classList.add("spin");
  window.Engine.refresh();
  S.fixtures = {}; S.comps = null; S.analysis = null;
  await route(); b.classList.remove("spin"); toast("Data refreshed");
});
window.addEventListener("hashchange", route);
document.addEventListener("DOMContentLoaded", route);
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-action=saveAiUrl]"); if (!b) return;
  const v = (document.getElementById("aiUrlIn").value || "").trim().replace(/\/+$/, "");
  if (v && !/^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(v)) { toast("Paste the https://….workers.dev address"); return; }
  store.set("aiUrl", v); toast(v ? "Helper saved" : "Helper removed"); viewSources();
});

// ---------- keep everything current: refresh when the app comes back and every few minutes ----------
let lastRefresh = Date.now();
function autoRefresh(reason) {
  if (["home", "brief", "slate", "search", "cardlog", "players", "hot"].includes(S.route) || (S.route === "method" && !/\/method\/[^/]+\/[^/]+\/./.test(location.hash))) {
    if (typeof BR !== "undefined") BR.at = 0;
    if (typeof CM !== "undefined") CM.at = 0;
    for (const k of Object.keys(S.fixtures || {})) S.fixtures[k].at = 0;
    lastRefresh = Date.now();
    route();
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - lastRefresh > 3 * 60000) autoRefresh("resume"); });
setInterval(() => { if (document.visibilityState === "visible" && Date.now() - lastRefresh > 10 * 60000 && !document.activeElement?.matches?.("input,textarea,select")) autoRefresh("timer"); }, 60000); // runs once every script (incl. players.js) has loaded

// No service worker needed: inside the Android app everything is bundled.
