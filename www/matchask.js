/* =====================================================================
   DayleeStatCardz — Ask AI on every match
   1. The app works the number out itself from the real games
      (e.g. "Alisson 4+ saves" → his hit rate home/away and combined,
      his average, and a Poisson model from that average, blended).
   2. Those facts are sent to the shared AI helper, which explains them.
      If the AI is busy, the app's own worked answer is still shown.
   Nothing is estimated without saying so; every figure names its sample.
   ===================================================================== */
"use strict";

const MA = { log: new Map(), busy: false };

const MA_STATS = [
  { stat: "saves", re: /\bsaves?\b/, name: "saves" },
  { stat: "sot", re: /on target|\bsot\b/, name: "shots on target" },
  { stat: "shots", re: /\bshots?\b/, name: "shots" },
  { stat: "tackles", re: /\btackl/, name: "tackles" },
  { stat: "fouled", re: /fouled|fouls? won|win (a )?fouls?|draws? fouls?/, name: "times fouled" },
  { stat: "fouls", re: /\bfouls?\b|commit/, name: "fouls committed" },
  { stat: "assists", re: /\bassists?\b/, name: "assists" },
  { stat: "goals", re: /\bgoals?\b|\bscore\b|scorer/, name: "goals" },
  { stat: "cards", re: /\bcards?\b|booked|yellow/, name: "cards" },
];
const maPct = (h, n) => (n ? Math.round((100 * h) / n) : 0);

// Every player in this match's samples, with each 45+ minute game flagged home/away-rule and combined.
function maPlayers(A) {
  const out = new Map();
  for (const key of ["home", "away"]) {
    const team = A[key].team;
    const vIds = new Set(plSample(A, key, "venue").map((m) => m.id)), aIds = new Set(plSample(A, key, "all").map((m) => m.id));
    const ms = [...plSample(A, key, "all")]; for (const m of plSample(A, key, "venue")) if (!aIds.has(m.id)) ms.push(m);
    ms.sort((x, y) => Date.parse(y.time) - Date.parse(x.time));
    for (const m of ms) {
      const pd = PL.data.get(m.id); if (!pd) continue;
      const isHome = m.home.id === team.id || tName(m.home.name) === tName(team.name);
      const tId = isHome ? pd.homeId : pd.awayId;
      for (const p of pd.players) {
        if (!p.t || p.t !== tId) continue;
        if (p.s.min !== null && p.s.min !== undefined && p.s.min < PL_MIN_MIN) continue;
        let r = out.get(p.id);
        if (!r) { r = { id: p.id, name: p.n, pos: p.pos, team, key, apps: [] }; out.set(p.id, r); }
        r.apps.push({ s: p.s, cardsOk: pd.cardsOk, v: vIds.has(m.id), a: aIds.has(m.id), opp: isHome ? m.away.name : m.home.name, home: isHome, date: m.time });
      }
    }
  }
  return [...out.values()];
}

function maFindPlayer(players, ql) {
  const words = ql.split(/[^a-zà-ÿ]+/i).filter((w) => w.length >= 3);
  let best = null, bestScore = 0;
  for (const p of players) {
    const parts = tName(p.name) ? p.name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[\s-]+/) : [];
    let sc = 0;
    for (const w of words) { const wn = w.normalize("NFD").replace(/[̀-ͯ]/g, ""); if (parts.includes(wn)) sc += wn === parts[parts.length - 1] ? 3 : 2; else if (parts.some((x) => x.length > 3 && x.startsWith(wn) && wn.length >= 4)) sc += 1; }
    if (sc > bestScore || (sc === bestScore && sc > 0 && p.apps.length > best.apps.length)) { best = p; bestScore = sc; }
  }
  return bestScore ? best : null;
}

// P(X >= k) for a Poisson with mean lam
function poissonAtLeast(lam, k) {
  if (k <= 0) return 1;
  let term = Math.exp(-lam), cdf = term;
  for (let i = 1; i < k; i++) { term *= lam / i; cdf += term; }
  return Math.max(0, 1 - cdf);
}

function maParse(q) {
  const ql = q.toLowerCase();
  const st = MA_STATS.find((x) => x.re.test(ql)) || null;
  let k = null;
  const m1 = ql.match(/(?:over|o)\s*(\d+(?:\.\d)?)/), m2 = ql.match(/(\d+)\s*\+/), m3 = ql.match(/(\d+)\s*(?:or more\s*)?(?:saves?|shots?|tackles?|fouls?|goals?|assists?|cards?|sot|on target|times)/), m4 = ql.match(/\b(\d+)\b/);
  if (m1) k = Math.floor(parseFloat(m1[1])) + 1;
  else if (m2) k = +m2[1];
  else if (m3) k = +m3[1];
  else if (m4 && st) k = +m4[1];
  if (k !== null && (k < 1 || k > 15)) k = null;
  const half = /first half|1st half|\bfh\b|1h/.test(ql) ? "H1" : /second half|2nd half|2h/.test(ql) ? "H2" : "FT";
  return { ql, st, k, half };
}

const maVal = (stat, a) => {
  if (stat === "cards") return a.cardsOk ? (a.s.cards ?? null) : null;
  const v = a.s[stat]; return v === undefined ? null : v;
};

// Player question: real hit rates (both samples), average, Poisson model, blended estimate.
function maPlayerCalc(p, st, k) {
  const all = p.apps.filter((a) => a.a).map((a) => ({ a, v: maVal(st.stat, a) })).filter((x) => x.v !== null);
  const ven = p.apps.filter((a) => a.v).map((a) => ({ a, v: maVal(st.stat, a) })).filter((x) => x.v !== null);
  if (!all.length) return null;
  const K = k || (st.stat === "cards" || st.stat === "goals" || st.stat === "assists" ? 1 : null);
  const avg = all.reduce((t, x) => t + x.v, 0) / all.length;
  const ladder = [];
  for (let j = 1; j <= Math.max(3, Math.min(8, Math.ceil(Math.max(...all.map((x) => x.v))) + 1)); j++) ladder.push({ k: j, hv: ven.filter((x) => x.v >= j).length, nv: ven.length, ha: all.filter((x) => x.v >= j).length, na: all.length });
  const res = { p, st, k: K, avg, all, ven, ladder };
  if (K) {
    res.hv = ven.filter((x) => x.v >= K).length; res.ha = all.filter((x) => x.v >= K).length;
    res.model = poissonAtLeast(avg, K);
    // Realistic = the lower of his combined record and the model (the measure that matched real results in the backtest).
    res.blend = Math.min(res.ha / all.length, res.model);
  }
  return res;
}

function maPlayerFacts(c, A) {
  const nm = c.p.name, s = c.st.name, sideTxt = `${c.p.team.name} ${c.p.key} games`;
  const last = c.all.slice(0, 10).map((x) => `${x.v} v ${x.a.opp} (${x.a.home ? "H" : "A"})`).join(", ");
  let t = `${nm} (${c.p.team.name}) ${s}, this season, games of ${PL_MIN_MIN}+ minutes. Average ${c.avg.toFixed(2)} per game over ${c.all.length} games.`;
  if (c.k) t += ` ${c.k}+ ${s}: home/away rule (${sideTxt}) ${c.hv}/${c.ven.length} = ${maPct(c.hv, c.ven.length)}%; combined (all games) ${c.ha}/${c.all.length} = ${maPct(c.ha, c.all.length)}%. Poisson model from his average: ${Math.round(100 * c.model)}%. Realistic chance (the lower of the combined record and the model — this measure matched real results in a 2,130-bet backtest, where raw home/away hit rates of ~85% only won ~65%): ${Math.round(100 * c.blend)}%.`;
  t += ` Ladder (combined): ${c.ladder.map((l) => `${l.k}+ ${l.ha}/${l.na}`).join(", ")}.`;
  t += ` Last 10 (newest first): ${last}.`;
  return t;
}

function maPlayerHtml(c) {
  const row = (l) => `<tr class="${c.k === l.k ? "on" : ""}"><td><b>${l.k}+</b></td><td>${l.nv ? `${maPct(l.hv, l.nv)}% <span class="dim">${l.hv}/${l.nv}</span>` : "—"}</td><td>${maPct(l.ha, l.na)}% <span class="dim">${l.ha}/${l.na}</span></td><td>${Math.round(100 * poissonAtLeast(c.avg, l.k))}%</td></tr>`;
  let h = `<div class="calc"><b>${esc(c.p.name)}</b> · ${esc(c.st.name)} · avg <b>${c.avg.toFixed(1)}</b> a game (${c.all.length} games, ${PL_MIN_MIN}+ mins)`;
  if (c.k) h += `<div style="margin-top:6px"><b class="big">${Math.round(100 * c.blend)}%</b> chance of <b>${c.k}+ ${esc(c.st.name)}</b><div class="dim small">Realistic chance: the lower of his real record (${c.ha}/${c.all.length}) and a model from his average (${Math.round(100 * c.model)}%). Backtested: it's the figure that matches what really happens.</div></div>`;
  h += `<table class="ma-t"><tr><th>Line</th><th>Home/away</th><th>Combined</th><th>Model</th></tr>${c.ladder.map(row).join("")}</table></div>`;
  return h;
}

// Team question (corners / cards / goals totals): real hit rates from the match's team samples.
function maTeamCalc(A, pq) {
  const cat = /corner/.test(pq.ql) ? "corners" : /card|booking|yellow/.test(pq.ql) ? "cards" : /goal|btts/.test(pq.ql) ? "goals" : null;
  if (!cat) return null;
  const m = pq.ql.match(/(\d+(?:\.\d)?)/); if (!m) return null;
  let line = parseFloat(m[1]); if (Number.isInteger(line)) line -= 0.5;
  const under = /under|less than|fewer/.test(pq.ql);
  const mk = { metric: "total", line, under };
  const h = evalSide(A.home, mk, cat, pq.half), a = evalSide(A.away, mk, cat, pq.half);
  if (!h.n && !a.n) return null;
  return { cat, line, under, h, a, half: pq.half };
}
const maTeamFacts = (c, A) => `${A.fixture.home.name} v ${A.fixture.away.name}: ${c.under ? "under" : "over"} ${c.line} total ${c.cat} (${PERIODS[c.half]}). ${A.home.team.name} sample: ${c.h.hits}/${c.h.n}. ${A.away.team.name} sample: ${c.a.hits}/${c.a.n}. Combined record ${c.h.hits + c.a.hits}/${c.h.n + c.a.n}.`;
const maTeamHtml = (c, A) => `<div class="calc"><b>${c.under ? "Under" : "Over"} ${c.line} ${c.cat}</b> · ${PERIODS[c.half]}<div style="margin-top:6px"><b class="big">${maPct(c.h.hits + c.a.hits, c.h.n + c.a.n)}%</b> <span class="dim">${c.h.hits + c.a.hits}/${c.h.n + c.a.n} games</span></div><div class="dim small">${esc(A.home.team.name)} ${c.h.hits}/${c.h.n} · ${esc(A.away.team.name)} ${c.a.hits}/${c.a.n} (${S.venue === "all" ? "any venue" : "home/away rule"})</div></div>`;

// General match facts for the AI: best tips, best player lines, referee.
function maMatchFacts(A) {
  const f = A.fixture, out = [`Match: ${f.home.name} v ${f.away.name}, ${A.competition.name}, kick-off ${new Date(f.time).toUTCString().slice(0, 22)} UTC, referee ${f.referee || "TBC"}. Sample: ${S.venue === "all" ? "each team's last 10 at any venue" : "home team's last 10 home, away team's last 10 away"}.`];
  try { for (const t of buildTips().slice(0, 8)) out.push(`Tip: ${t.label} (${PERIODS[t.period]}, ${t.cat}) — ${t.legs.map((l) => `${l.label} ${l.res.hits}/${l.res.n}`).join(", ")}`); } catch {}
  try { for (const p of plFilterList(buildPlayerProps(A, PL.mode || "venue", { chip: "best" }), "best", 10)) out.push(`Player: ${p.player.name} (${p.team.name}) ${p.label} — ${p.hits}/${p.n}, streak ${p.streak}, ${p.desc}${p.status ? ", " + p.status : ""}`); } catch {}
  return out.join("\n");
}

function maSuggest(A) {
  const qs = ["Best bet in this match?", "Best corners bet?", "Best card bet?"];
  try {
    const gk = maPlayers(A).find((p) => p.key === "home" && p.apps.some((a) => a.s.saves !== null && a.s.saves !== undefined));
    if (gk) qs.splice(1, 0, `${gk.name.split(" ").pop()} 3+ saves %?`);
    const top = plFilterList(buildPlayerProps(A, PL.mode || "venue", { chip: "best" }), "best", 1)[0];
    if (top && top.stat !== "saves") qs.splice(2, 0, `${top.player.name.split(" ").pop()} ${top.line + 1.5}+ ${PROP_DEFS.find((d) => d.stat === top.stat).short || top.stat} %?`);
  } catch {}
  return qs.slice(0, 5);
}

function matchAskBox() {
  const el = document.getElementById("mAsk"); if (!el || !S.analysis) return;
  const A = S.analysis, id = A.fixture.id, log = MA.log.get(id) || [];
  el.innerHTML = `<div class="card ai-box mask"><div class="ai-h"><span class="ai-ic">✦</span><div><b>Ask AI about this match</b><span>e.g. “Alisson 4+ saves?” — worked out from his real games</span></div></div>
    <div class="ai-q">${maSuggest(A).map((q) => `<button data-action="maAsk" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    <div class="ai-in"><input id="maQ" placeholder="Ask anything about ${esc(A.fixture.home.name)} v ${esc(A.fixture.away.name)}" maxlength="200"><button class="btn primary" data-action="maAsk">Ask</button></div>
    <div id="maOut">${log.map(maMsg).join("")}</div></div>`;
}
const maMsg = (m) => `<div class="ai-msg ${m.who}">${m.who === "you" ? "<b>You</b>" : `<b>${m.src === "ai" ? "✦ AI" : "DayleeStatCardz"}</b>`}${m.html || ""}${m.text ? `<p>${esc(m.text).replace(/\n/g, "<br>")}</p>` : ""}</div>`;

async function maEnsurePlayers(A) {
  const ids = [...new Set([...plIds(A, "venue"), ...plIds(A, "all")])].filter((x) => !PL.data.has(x) && !PL.err.has(x));
  if (ids.length) await plLoad(ids, () => {});
}

async function maAsk(q) {
  q = (q || "").trim(); const A = S.analysis; if (!q || MA.busy || !A) return;
  const id = A.fixture.id, log = MA.log.get(id) || []; MA.log.set(id, log);
  MA.busy = true; log.push({ who: "you", text: q });
  const paint = (extra = "") => { const o = document.getElementById("maOut"); if (o && S.analysis && S.analysis.fixture.id === id) o.innerHTML = log.map(maMsg).join("") + extra; };
  paint(`<div class="ai-msg bot"><b>…</b><p>Checking the real games…</p></div>`);
  let html = "", facts = "", local = "";
  try {
    const pq = maParse(q);
    let calc = null;
    if (pq.st && !["cards"].includes(pq.st.stat) || /save|shot|tackl|foul|assist/.test(pq.ql)) {
      await maEnsurePlayers(A);
      const pl = maFindPlayer(maPlayers(A), pq.ql);
      if (pl && pq.st) calc = maPlayerCalc(pl, pq.st, pq.k);
      if (calc) { html = maPlayerHtml(calc); facts = maPlayerFacts(calc, A); local = calc.k ? `${calc.p.name} has had ${calc.k}+ ${calc.st.name} in ${calc.ha} of ${calc.all.length} games this season (${maPct(calc.ha, calc.all.length)}%). His average is ${calc.avg.toFixed(1)}, which a Poisson model turns into ${Math.round(100 * calc.model)}%. Taking the lower of the two, the realistic chance is ${Math.round(100 * calc.blend)}%.` : `${calc.p.name} averages ${calc.avg.toFixed(1)} ${calc.st.name} a game. The table shows every line.`; }
    }
    if (!calc && pq.st && pq.st.stat === "cards") {
      await maEnsurePlayers(A);
      const pl = maFindPlayer(maPlayers(A), pq.ql);
      if (pl) { calc = maPlayerCalc(pl, pq.st, 1); if (calc) { html = maPlayerHtml(calc); facts = maPlayerFacts(calc, A); local = `${calc.p.name} has been carded in ${calc.ha} of ${calc.all.length} games this season (${maPct(calc.ha, calc.all.length)}%).`; } }
    }
    if (!calc) {
      const tc = maTeamCalc(A, pq);
      if (tc) { html = maTeamHtml(tc, A); facts = maTeamFacts(tc, A); local = `That line has landed in ${tc.h.hits + tc.a.hits} of ${tc.h.n + tc.a.n} games across both teams' samples.`; }
    }
    if (!facts) { await maEnsurePlayers(A).catch(() => {}); facts = ""; local = ""; }
  } catch (e) { local = "Couldn't work that out: " + e.message; }
  const ctx = (facts ? facts + "\n" : "") + maMatchFacts(A);
  let text = null, src = "app";
  if (typeof aiUrl === "function" && aiUrl()) {
    try {
      const r = await window.Engine.fetchText(`${aiUrl()}/ask?q=${encodeURIComponent(q)}&ctx=${encodeURIComponent(ctx.slice(0, 2800))}`);
      const j = r.status === 200 ? JSON.parse(r.body) : null;
      // An older helper ignores the match facts and may say it has no data: then the app's own working is better.
      if (j && j.answer && j.answer.length > 80 && !(local && /(do(es)? not|don't|doesn't) (cover|contain|include|have)|no (data|stats|information)/i.test(j.answer))) { text = j.answer; src = "ai"; }
    } catch {}
  }
  if (!text) {
    if (local) text = local + "\n\nPast hit rates, not guarantees.";
    else { const tips = (() => { try { return buildTips().slice(0, 3); } catch { return []; } })(); text = tips.length ? "Strongest records in this match:\n" + tips.map((t, i) => `${i + 1}. ${t.label} — ${t.hits}/${t.n}`).join("\n") + "\n\nPast hit rates, not guarantees." : "I couldn't match that to a player or market in this game. Try e.g. “Salah 2+ shots” or “over 9.5 corners”."; }
  }
  log.push({ who: "bot", html, text, src });
  if (log.length > 10) log.splice(0, log.length - 10);
  MA.busy = false; paint();
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-action='maAsk']"); if (!b) return;
  const inp = document.getElementById("maQ"); const q = b.dataset.q || (inp && inp.value); if (inp) inp.value = ""; maAsk(q);
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target && ev.target.id === "maQ") { const q = ev.target.value; ev.target.value = ""; maAsk(q); } });
