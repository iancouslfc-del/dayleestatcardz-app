/* =====================================================================
   DayleeStatCardz — LIVE (in-play signals)
   PitchAPI's free live feed (/v1/matches/{id}/live, ~10 s fresh) gives the
   clock, score, team stats and each player's stats so far.
   Live chance = what's already happened + what each team normally does in
   the time that's left (their pre-match averages per half). Backtested at
   half-time on 150 finished matches: the teams' normal rates predicted the
   second half better than chasing the first-half pace, so we don't.
   ===================================================================== */
"use strict";

const LV = { snaps: new Map(), timer: null, busy: false, lastPoll: 0 };
const LV_WINDOW = 130 * 60e3; // a match is "live" from kick-off to 130 min after

const lvPois = (lam, k) => { if (k <= 0) return 1; let t = Math.exp(-Math.max(lam, 0)), c = t; for (let i = 1; i < k; i++) { t *= lam / i; c += t; } return Math.max(0, Math.min(1, 1 - c)); };
const lvIsLive = (f) => { const t = Date.parse(f.time); return t <= Date.now() + 60e3 && Date.now() - t < LV_WINDOW; };

function lvFixtures() {
  const d = BR.data; if (!d || !d.fixtures) return { live: [], soon: [] };
  const live = d.fixtures.filter(lvIsLive).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const soon = d.fixtures.filter((f) => Date.parse(f.time) > Date.now() + 60e3 && Date.parse(f.time) < Date.now() + 3 * 3600e3).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  return { live, soon };
}

async function lvPoll(ids) {
  if (LV.busy) return; LV.busy = true;
  try {
    for (const id of ids) {
      try { const r = await window.Engine.call(`live?id=${encodeURIComponent(id)}`); if (r) LV.snaps.set(id, { s: r, at: Date.now() }); }
      catch (e) { LV.snaps.set(id, { err: e.message, at: Date.now(), s: (LV.snaps.get(id) || {}).s }); }
    }
    LV.lastPoll = Date.now();
  } finally { LV.busy = false; }
}

// ---------- the model ----------
// Pre-match expected count for the whole match, each half, and each team, from the brief's samples.
function lvPriors(f, cat) {
  const T = f.totals && f.totals[cat]; if (!T) return null;
  const per = (p) => {
    const x = T[p]; if (!x || !x.home.n || !x.away.n) return null;
    return { tot: (x.home.total / x.home.n + x.away.total / x.away.n) / 2, home: (x.home.team / x.home.n + x.away.opp / x.away.n) / 2, away: (x.away.team / x.away.n + x.home.opp / x.home.n) / 2 };
  };
  const h1 = per("H1"), h2 = per("H2"); if (!h1 || !h2) return null;
  return { H1: h1, H2: h2 };
}
// How much of each half is still to play (with a little stoppage time).
function lvLeft(s) {
  const m = s.minute || 0, P = s.period;
  if (/FT|END|AET|PEN/.test(P) || s.status === "finished") return { h1: 0, h2: 0, over: true };
  if (/HT|BREAK/.test(P)) return { h1: 0, h2: 1 };
  if (/2H/.test(P) || m > 45 && !/1H/.test(P)) return { h1: 0, h2: Math.max(0, 94 - Math.max(m, 46)) / 49 };
  return { h1: Math.max(0, 47 - m) / 47, h2: 1 };
}
function lvCurrent(s, cat, scope) {
  // scope: "FT" | "H1"; returns [home, away] or null
  if (cat === "goals") return s.score; // H1 scope is only used during the first half, when the score is the 1st-half score
  const src = scope === "H1" ? s.h1 : s.ft;
  return src && src[cat] ? src[cat] : null;
}
const LV_CAT = { goals: "goals", corners: "corners", cards: "cards" };

function lvSignals(f, s) {
  const out = [], left = lvLeft(s);
  if (left.over) return out;
  for (const cat of ["goals", "corners", "cards"]) {
    const pr = lvPriors(f, cat); if (!pr) continue;
    const cur = lvCurrent(s, cat, "FT"); if (!cur) continue;
    const scopes = [{ k: "FT", lab: "", cur, rem: { tot: pr.H1.tot * left.h1 + pr.H2.tot * left.h2, home: pr.H1.home * left.h1 + pr.H2.home * left.h2, away: pr.H1.away * left.h1 + pr.H2.away * left.h2 } }];
    if (left.h1 > 0.05) { const c1 = lvCurrent(s, cat, "H1"); if (c1) scopes.push({ k: "H1", lab: " (1st half)", cur: c1, rem: { tot: pr.H1.tot * left.h1, home: pr.H1.home * left.h1, away: pr.H1.away * left.h1 } }); }
    for (const sc of scopes) {
      const subj = [["tot", "", sc.cur[0] + sc.cur[1]], ["home", f.home.name + " ", sc.cur[0]], ["away", f.away.name + " ", sc.cur[1]]];
      for (const [who, name, c] of subj) {
        const lam = sc.rem[who];
        if (who !== "tot" && cat === "cards") continue; // keep the list short: team cards are noisy
        // boldest OVER line still at 70%+
        let best = null;
        for (let L = Math.floor(c) + 0.5; L < c + 12; L += 1) { const p = lvPois(lam, L + 0.5 - c); if (p >= 0.7) best = { L, p }; else break; }
        if (best && best.p <= 0.97) out.push({ cat, scope: sc.k, label: `${name}over ${best.L} ${cat}${sc.lab}`, p: best.p, cur: c, need: best.L + 0.5 - c, exp: lam, who });
        // safest UNDER line at 70%+ (only worth showing when it isn't miles away)
        for (let L = Math.floor(c) + 0.5; L < c + 6; L += 1) { const p = 1 - lvPois(lam, L + 0.5 - c); if (p >= 0.7) { if (p <= 0.95 && who === "tot") out.push({ cat, scope: sc.k, label: `${name}under ${L} ${cat}${sc.lab}`, p, cur: c, need: null, room: L - 0.5 - c, exp: lam, who }); break; } }
      }
    }
  }
  return out.sort((a, b) => b.p - a.p);
}

// Player bets from the research (best lines) tracked live.
function lvPlayers(f, s) {
  const out = []; const left = lvLeft(s);
  for (const p of f.players || []) {
    const lp = (s.players || []).find((x) => x.id === p.player.id);
    const avg = p.ladA && p.ladA.n ? p.ladA.avg : (p.rows || []).filter((r) => r.v != null).reduce((t, r, _, a) => t + r.v / a.length, 0);
    const cur = lp ? (lp.s[p.stat] ?? 0) : 0;
    const on = !!lp && lp.off == null && /on_pitch|playing|started/.test(lp.status || "on_pitch");
    const minsLeft = on ? (left.h1 * 47 + left.h2 * 49) : 0;
    const need = p.line + 0.5 - cur;
    const pr = need <= 0 ? 1 : lvPois((avg || 0) * minsLeft / 90, need);
    out.push({ p, lp, cur, need, pr, on, avg });
  }
  return out;
}

// ---------- BETS TO PLACE: the research's picks, fixed at kick-off, then tracked live ----------
// Player picks use the backtested Realistic %; team tips use the cautious low end of their record.
function lvRecsNow(f) {
  const recs = [];
  for (const p of f.players || []) {
    if (p.real === undefined || p.real < 70) continue;
    const pr = typeof propPrice === "function" ? propPrice(f, p.player.name, p.stat, p.line + 0.5) : null;
    recs.push({ k: "p|" + p.player.id + "|" + p.stat + "|" + p.line, kind: "player", label: p.label, who: p.player.name, team: p.team && p.team.name, pid: p.player.id, stat: p.stat, line: p.line, pre: p.real, rec: `${p.hits}/${p.n}`, status: p.status || "", odds: pr ? { price: pr.price, bk: pr.bk } : null });
  }
  for (const t of f.tips || []) {
    if (t.small || !t.fam || t.fam === "min") continue;
    const pre = 100 * hpWilsonLow(t.hits, t.n); if (pre < 65) continue;
    const pr = typeof tipPrice === "function" ? tipPrice(f, t) : null;
    recs.push({ odds: pr ? { price: pr.b365 || pr.pin, bk: pr.b365 ? "bet365" : "Pinnacle" } : null, k: `t|${t.cat}|${t.period}|${t.label}`, kind: "team", label: t.label + (t.period === "H1" ? " (1st half)" : t.period === "H2" ? " (2nd half)" : ""), who: `${PERIOD_SHORT[t.period] || t.period} · ${t.cat}`, cat: t.cat, period: t.period, fam: t.fam, subj: t.subj, dir: t.dir, line: t.line, pre, rec: `${t.hits}/${t.n}`, price: pr });
  }
  // one bet per player (their strongest line), best first
  const seen = new Set();
  return recs.sort((a, b) => b.pre - a.pre).filter((r) => { const id = r.kind === "player" ? r.pid : r.k; if (seen.has(id)) return false; seen.add(id); return true; }).slice(0, 6);
}
// Frozen at kick-off so the live screen tracks what was recommended, not what happened to land.
function lvRecs(f) {
  const key = "dsc:recs:" + f.id, ko = Date.parse(f.time);
  let saved = null; try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch {}
  if (Date.now() < ko) { const now = lvRecsNow(f); try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), recs: now })); } catch {} return { recs: now, frozen: false }; }
  if (saved && saved.recs && saved.recs.length) return { recs: saved.recs, frozen: true, at: saved.at };
  return { recs: lvRecsNow(f), frozen: false };
}
// Live state of one recommended bet: landed / lost / still running with a live chance.
function lvRecState(f, s, r) {
  const left = lvLeft(s), over = left.over || s.status === "finished";
  if (r.kind === "player") {
    const lp = (s.players || []).find((x) => x.id === r.pid);
    const cur = lp ? (lp.s[r.stat] ?? 0) : 0;
    if (cur > r.line) return { st: "won", cur };
    const fp = (f.players || []).find((p) => p.player.id === r.pid && p.stat === r.stat);
    const avg = fp && fp.ladA && fp.ladA.n ? fp.ladA.avg : null;
    const on = !!lp && lp.off == null;
    if (!lp && over) return { st: "void", cur, why: "didn't play — bookies usually void this" };
    if (over || (lp && lp.off != null)) return { st: "lost", cur, why: over ? "full time" : "subbed off" };
    if (!lp) return { st: "wait", cur, why: "not on yet" };
    const p = avg === null ? null : lvPois(avg * (left.h1 * 47 + left.h2 * 49) / 90, r.line + 0.5 - cur);
    return { st: "run", cur, p, need: r.line + 0.5 - cur, on };
  }
  // team tip
  const per = r.period, src = per === "H1" ? s.h1 : per === "H2" ? s.h2 : s.ft;
  const gH1 = () => { const g = [0, 0]; for (const e of s.events || []) if (/goal/.test(e.type) && e.side !== null && (e.minute || 0) <= 45) g[e.side]++; return g; };
  const pair = r.cat === "goals" ? (per === "FT" ? s.score : per === "H1" ? (/1H/.test(s.period) ? s.score : gH1()) : /2H|FT/.test(s.period) ? [s.score[0] - gH1()[0], s.score[1] - gH1()[1]] : null) : src && src[r.cat];
  if (!pair) return { st: "wait", why: per === "H2" && !/2H/.test(s.period) ? "2nd half" : "no live stat yet" };
  const cur = r.fam === "total" ? pair[0] + pair[1] : pair[r.subj === "home" ? 0 : 1];
  const ended = over || (per === "H1" && !/1H/.test(s.period));
  const isOver = r.dir !== "under";
  if (isOver && cur > r.line) return { st: "won", cur };
  if (!isOver && cur > r.line) return { st: "lost", cur, why: "too many" };
  if (ended) return isOver ? { st: "lost", cur, why: "time up" } : { st: "won", cur };
  const pr = lvPriors(f, r.cat);
  if (!pr) return { st: "run", cur, p: null };
  const w = r.fam === "total" ? "tot" : r.subj === "home" ? "home" : "away";
  const lam = per === "H1" ? pr.H1[w] * left.h1 : per === "H2" ? pr.H2[w] * (/2H/.test(s.period) ? left.h2 : 1) : pr.H1[w] * left.h1 + pr.H2[w] * left.h2;
  const pOver = lvPois(lam, r.line + 0.5 - cur);
  return { st: "run", cur, p: isOver ? pOver : 1 - pOver, need: isOver ? r.line + 0.5 - cur : null };
}
const lvMinPrice = (pct) => (pct > 0 ? (100 / pct).toFixed(2) : "—");
function lvRecRow(r, state, i) {
  const badge = !state ? `<b>${Math.round(r.pre)}%</b>` : state.st === "won" ? `<b class="ok-t">✓ Won</b>` : state.st === "lost" ? `<b class="bad-t">✗</b>` : state.st === "void" ? `<b class="dim">Void</b>` : state.p != null ? lvPct(state.p) : `<b class="dim">…</b>`;
  const sub = !state ? `${esc(r.kind === "player" ? r.team || "" : r.who)} · record ${r.rec} · take it at <b>${lvMinPrice(r.pre)}</b>+${r.odds && r.odds.price ? ` · <b class="${r.odds.price >= 100 / r.pre ? "ok-t" : "warn-t"}">${esc(r.odds.bk)} ${r.odds.price.toFixed(2)}${r.odds.price >= 100 / r.pre ? " ✓ value" : " too short"}</b>` : ""}`
    : state.st === "won" ? `landed${state.cur != null ? ` · ${state.cur} so far` : ""}` : state.st === "lost" ? `lost · ${esc(state.why || "")}` : state.st === "void" ? esc(state.why) : state.st === "wait" ? esc(state.why || "waiting") : `${state.cur} so far${state.need ? ` · needs ${state.need} more` : ""}`;
  return `<div class="lv-sig${i === 0 ? " best" : ""}"><div><b>${i === 0 ? "★ " : ""}${r.kind === "player" ? esc(r.who) + " · " : ""}${esc(r.label)}</b><span>${sub}</span></div>${badge}</div>`;
}
function lvRecsHtml(f, s) {
  const { recs, frozen } = lvRecs(f);
  if (!recs.length) return `<div class="lv-sub">Bets to place</div><div class="dim small" style="padding:6px 0">No pick at 70%+ in the research for this match.</div>`;
  const states = s ? recs.map((r) => lvRecState(f, s, r)) : null;
  const won = states ? states.filter((x) => x.st === "won").length : 0, lost = states ? states.filter((x) => x.st === "lost").length : 0;
  return `<div class="lv-sub">${s ? `Bets placed before kick-off · ${won} won · ${lost} lost · ${recs.length - won - lost} running` : "Bets to place · ★ = best bet"}</div>
    ${recs.map((r, i) => lvRecRow(r, states && states[i], i)).join("")}
    ${!s ? `<div class="dim small" style="margin-top:6px">% = realistic chance (backtested). "Take it at" = the lowest price worth backing. These are saved at kick-off and tracked live.</div>` : !frozen ? `<div class="dim small" style="margin-top:6px">Picks rebuilt from today's research (this phone didn't see them before kick-off).</div>` : ""}`;
}
// The one in-play bet worth looking at now: strongest live chance that still has a decent price.
function lvBestNow(sig) {
  const c = sig.filter((x) => x.p >= 0.7 && x.p <= 0.9);
  return c.length ? c[0] : null;
}

// ---------- rendering ----------
const lvPct = (p) => `<b style="color:${colorOf({ pct: 100 * p, n: 10 })}">${Math.round(100 * p)}%</b>`;
function lvStatLine(s) {
  const st = s.ft || {};
  const pair = (k, ic) => (st[k] ? `<span>${ic} ${st[k][0]}–${st[k][1]}</span>` : "");
  return `<div class="lv-stats">${pair("corners", "⚑")}${pair("cards", "🟨")}${pair("shots", "Shots")}${pair("sot", "On tgt")}</div>`;
}
function lvClock(s) {
  if (!s) return `<span class="lv-min dim">…</span>`;
  if (s.status === "finished" || /FT/.test(s.period)) return `<span class="lv-min">FT</span>`;
  if (/HT/.test(s.period)) return `<span class="lv-min on">HT</span>`;
  return `<span class="lv-min on">● ${esc(s.display || s.minute + "'")}</span>`;
}
function lvSignalRows(sig, max) {
  if (!sig.length) return `<div class="dim small" style="padding:6px 0">No line at 70%+ right now.</div>`;
  return sig.slice(0, max).map((x) => `<div class="lv-sig"><div><b>${esc(x.label.replace(/^./, (c) => c.toUpperCase()))}</b><span>${x.need != null ? `needs ${x.need} more · ~${x.exp.toFixed(1)} expected in the time left` : (x.room > 0 ? `${x.cur} so far · room for ${x.room} more` : `${x.cur} so far · no more allowed`)}</span></div>${lvPct(x.p)}</div>`).join("");
}
function lvPlayerRows(rows) {
  if (!rows.length) return "";
  return `<div class="lv-sub">Player bets from today's research</div>` + rows.map((r) => {
    const done = r.need <= 0;
    return `<div class="lv-sig"><div><b>${esc(r.p.player.name)} · ${esc(r.p.label)}</b><span>${done ? "✓ landed" : r.on ? `${r.cur} so far · needs ${r.need} more` : r.lp ? `${r.cur} — not on the pitch` : "not involved yet"}</span></div>${done ? `<b class="ok-t">✓</b>` : lvPct(r.pr)}</div>`;
  }).join("");
}
function lvCard(f, full) {
  const e = LV.snaps.get(f.id), s = e && e.s;
  const sig = s ? lvSignals(f, s) : [];
  return `<div class="card lv-card">
    <a class="lv-top" href="#/match/${f.comp}/${f.id}">${crest(f.home)}<b>${esc(f.home.name)}</b><span class="lv-score">${s ? `${s.score[0]} – ${s.score[1]}` : "v"}</span><b>${esc(f.away.name)}</b>${crest(f.away)}</a>
    <div class="lv-meta">${lvClock(s)}<span class="dim">${esc(f.compName || f.comp)}</span>${s && s.stale ? `<span class="warn-t">feed delayed</span>` : ""}${e && e.err && !s ? `<span class="warn-t">${esc(e.err)}</span>` : ""}</div>
    ${s ? lvStatLine(s) : `<div class="dim small">Loading the live feed…</div>`}
    ${lvRecsHtml(f, s)}
    ${s && !lvLeft(s).over ? (() => { const b = lvBestNow(sig); return `<div class="lv-sub">Best bet now (in-play)</div>${b ? `<div class="lv-sig now"><div><b>${esc(b.label.replace(/^./, (c) => c.toUpperCase()))}</b><span>${b.need != null ? `needs ${b.need} more` : `no more than ${b.room} more`} · back it at <b>${lvMinPrice(100 * b.p)}</b> or bigger</span></div>${lvPct(b.p)}</div>` : `<div class="dim small" style="padding:6px 0">Nothing between 70% and 90% right now.</div>`}${full && sig.length > 1 ? `<div class="lv-sub">Other live chances</div>${lvSignalRows(sig.filter((x) => x !== b), 10)}` : ""}`; })() : ""}
  </div>`;
}

async function viewLive() {
  setNav("live");
  app().innerHTML = `<div class="card hero"><div class="kicker-s">In-play</div><h1 style="font-size:26px">Live bets</h1><p>Live score and stats, refreshed every 30 seconds.</p></div>${skeleton(2, 160)}`;
  await loadBrief(false);
  if (S.route !== "live") return;
  lvRender();
  const { live } = lvFixtures();
  await lvPoll(live.map((f) => f.id));
  if (S.route === "live") lvRender();
  lvStart();
}
function lvRender() {
  if (S.route !== "live") return;
  const { live, soon } = lvFixtures();
  const y = window.scrollY;
  app().innerHTML = `<div class="card hero"><div class="kicker-s">In-play</div><h1 style="font-size:26px">Live bets</h1>
      <p>Live chance = what's already happened plus what these teams normally do in the time left. We tested this on 150 finished matches at half-time: the teams' usual rates predicted the rest of the game better than a hot or cold start did.</p>
      <p class="dim small">Refreshes every 30 s${LV.lastPoll ? ` · last ${new Date(LV.lastPoll).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : ""}. Real in-play odds aren't free anywhere, so check the price in your bookie's app.</p></div>
    ${live.length ? live.map((f) => lvCard(f, false)).join("") : `<div class="card empty"><b>Nothing live right now</b><p class="dim">Matches from your competitions appear here at kick-off.</p></div>`}
    ${soon.length ? `<div class="section-h">Kicking off soon</div>` + soon.slice(0, 8).map((f) => { const r = lvRecs(f).recs[0]; return `<a class="card lv-soon" href="#/match/${f.comp}/${f.id}">${crest(f.home)}<div><b>${esc(f.home.name)} v ${esc(f.away.name)}</b>${r ? `<small>★ ${r.kind === "player" ? esc(r.who) + " · " : ""}${esc(r.label)} · ${Math.round(r.pre)}% · take at ${lvMinPrice(r.pre)}+</small>` : ""}</div><span>${kickoff(f.time)}</span></a>`; }).join("") : ""}`;
  window.scrollTo(0, y);
}

// Match page: a live panel when this fixture is in play.
function lvMatchPanel() {
  const el = document.getElementById("mLive"); if (!el || !S.analysis) return;
  const id = S.analysis.fixture.id, f = BR.data && (BR.data.fixtures || []).find((x) => x.id === id);
  const fx = S.analysis.fixture;
  if (!lvIsLive({ time: fx.time })) {
    el.innerHTML = f && Date.parse(fx.time) > Date.now() ? `<div class="card lv-card">${lvRecsHtml(f, null)}</div>` : "";
    return;
  }
  const ff = f || lvFixtureFromAnalysis(S.analysis);
  el.innerHTML = lvCard(ff, true);
  if (!LV.snaps.has(id)) lvPoll([id]).then(() => lvMatchPanel());
  lvStart();
}
// Not in the research brief? Build the same priors from the match screen's own samples.
function lvFixtureFromAnalysis(A) {
  const totals = {};
  for (const cat of ["goals", "corners", "cards"]) {
    totals[cat] = {};
    for (const per of ["FT", "H1", "H2"]) { const h = sideTotals(A.home, cat, per), a = sideTotals(A.away, cat, per); totals[cat][per] = { home: { n: h.n, total: h.total, team: h.team, opp: h.opp }, away: { n: a.n, total: a.total, team: a.team, opp: a.opp } }; }
  }
  return { id: A.fixture.id, comp: A.competition.code, compName: A.competition.name, time: A.fixture.time, home: A.fixture.home, away: A.fixture.away, totals, players: [] };
}

function lvStart() {
  if (LV.timer) return;
  LV.timer = setInterval(async () => {
    if (document.visibilityState === "hidden") return;
    if (S.route === "live") { const { live } = lvFixtures(); if (live.length) { await lvPoll(live.map((f) => f.id)); lvRender(); } }
    else if (S.route === "match" && S.analysis && lvIsLive({ time: S.analysis.fixture.time })) { await lvPoll([S.analysis.fixture.id]); lvMatchPanel(); }
    else { clearInterval(LV.timer); LV.timer = null; }
  }, 30000);
}
