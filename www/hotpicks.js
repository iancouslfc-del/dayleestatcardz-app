/* =====================================================================
   DayleeStatCardz — Find your next bet + Ask AI
   Hot picks are ranked by "heat": the low end of an 80% range on the hit
   rate, so 10/10 beats 3/3 and a streak only counts once it has sample size.
   Explanations: AI-written by the GitHub research run when a free Gemini key
   is set there (shared with everyone), otherwise written by the app from the
   numbers. Live questions go to the optional free helper server; without it
   the app answers from the same data.
   Also loaded by scripts/daily-brief.mjs (no DOM use at load time).
   ===================================================================== */
"use strict";

const HP = { filter: "all", aiBusy: false, aiLog: [] };
const HP_PER = { FT: "Full match", H1: "1st half", H2: "2nd half" };
function hpWilsonLow(k, n, z = 1.2816) {
  if (!n) return 0;
  const p = k / n, z2 = z * z, d = 1 + z2 / n;
  return Math.max(0, (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d);
}
const hpHeat = (k, n) => Math.round(100 * hpWilsonLow(k, n));

// ---------- Real bookmaker prices (from the research run, OddsPapi free plan) ----------
const ODDS_STAT = { goals: ["score"], corners: ["corners"], cards: ["cards", "bookings", "yellowcards"] };
// t: a tip with cat, period, fam ("total" | "team"), subj ("home" | "away"), dir, line.
// Returns { b365, pin, fair } — fair = the bookies' real chance (Pinnacle with its margin removed).
function tipPrice(f, t) {
  if (!f || !f.odds || !t || !t.fam) return null;
  const type = t.fam === "total" ? "totals" : t.fam === "team" ? (t.subj === "home" ? "teamtotals-team1" : "teamtotals-team2") : null;
  if (!type) return null;
  const on = t.dir === "under" ? "Under" : "Over", off = on === "Over" ? "Under" : "Over";
  for (const st of ODDS_STAT[t.cat] || []) {
    const k = (o) => `${st}|${type}|${t.period}|${t.line}|${o}`;
    const b = f.odds.b365 && f.odds.b365[k(on)], p = f.odds.pin && f.odds.pin[k(on)], po = f.odds.pin && f.odds.pin[k(off)], bo = f.odds.b365 && f.odds.b365[k(off)];
    if (!b && !p) continue;
    const fair = p && po ? (1 / p) / (1 / p + 1 / po) : b && bo ? (1 / b) / (1 / b + 1 / bo) : 1 / (p || b);
    return { b365: b || null, pin: p || null, fair, at: f.odds.at };
  }
  return null;
}
// Our cautious chance (low end of the record's range) vs the bookies' chance.
function priceHtml(pr, hits, n) {
  if (!pr) return "";
  const ours = hpWilsonLow(hits, n), edge = ours - pr.fair;
  const best = Math.max(pr.b365 || 0, pr.pin || 0);
  return `<div class="px-row">${pr.b365 ? `<span>bet365 <b>${pr.b365.toFixed(2)}</b></span>` : ""}${pr.pin ? `<span>Pinnacle <b>${pr.pin.toFixed(2)}</b></span>` : ""}<span>Bookies' chance <b>${Math.round(100 * pr.fair)}%</b></span>${edge > 0.03 ? `<span class="px-val">Value ✓ ours ${Math.round(100 * ours)}%</span>` : `<span class="px-no">No edge</span>`}</div>${edge > 0.03 && best ? "" : ""}`;
}

// Every pick in the brief, ranked. Keys are stable so the GitHub AI notes line up with app cards.
function hotPicks(d) {
  const out = [];
  if (!d || !d.fixtures) return out;
  for (const f of d.fixtures) {
    const fx = `${f.home.name} v ${f.away.name}`;
    for (const p of f.players || []) {
      const vals = (p.rows || []).filter((r) => r.v !== null && r.v !== undefined);
      const avg = vals.length ? vals.reduce((a, r) => a + r.v, 0) / vals.length : null;
      out.push({ key: "p|" + p.key, type: "player", f, fx, title: p.label, who: p.player.name, sub: p.team.name, player: p.player, team: p.team,
        hits: p.hits, n: p.n, streak: p.streak, heat: p.real !== undefined ? Math.round(p.real) : hpHeat(p.hits, p.n), avg, line: p.line, desc: p.desc, status: p.status,
        chips: vals.slice(0, 10).map((r) => ({ v: r.v, hit: !!r.hit })), link: `#/match/${f.comp}/${f.id}`, tab: "players" });
    }
    for (const t of f.tips || []) {
      if (t.small) continue;
      out.push({ key: `t|${f.id}|${t.cat}|${t.period}|${t.label}`, type: "team", f, fx, title: `${t.label}`, who: fx, sub: `${HP_PER[t.period] || t.period} · ${t.cat}`,
        hits: t.hits, n: t.n, heat: hpHeat(t.hits, t.n), legs: t.legs, cat: t.cat, period: t.period, tip: t, price: tipPrice(f, t), link: `#/match/${f.comp}/${f.id}`, tab: t.cat });
    }
    for (const c of (f.cm && f.cm.picks) || []) {
      out.push({ key: `c|${f.id}|${c.pid}`, type: "card", f, fx, title: "To be carded", who: c.name, sub: `${c.team}${c.role ? " · " + c.role : ""}`,
        hits: c.booked, n: c.n, heat: hpHeat(c.booked, c.n), backAt: c.backAt, range: c.range, conf: c.conf, referee: f.referee,
        link: `#/method/${f.comp}/${f.id}/${encodeURIComponent(c.pid)}` });
    }
  }
  return out.sort((a, b) => b.heat - a.heat || b.n - a.n);
}

// The app's own explanation, from the numbers only.
function hpWhy(p) {
  const pct = p.n ? Math.round((100 * p.hits) / p.n) : 0;
  if (p.type === "player") {
    return `${p.who} has hit ${p.title.toLowerCase()} in ${p.hits} of his last ${p.n} games (${pct}%)${p.streak >= 3 ? `, ${p.streak} in a row` : ""}.` +
      (p.avg !== null ? ` He averages ${p.avg.toFixed(1)} against a line of ${p.line}.` : "") + ` Sample: ${p.desc}. ${p.status ? p.status + "." : ""}`;
  }
  if (p.type === "team") {
    return `${p.legs.map((l) => `${l.label}: ${l.hits}/${l.n}`).join(" · ")}. Both sides clear the line — ${pct}% across ${p.n} games, ${p.sub.toLowerCase()}.`;
  }
  return `Booked in ${p.hits} of his last ${p.n} comparable games${p.range ? ` (range ${Math.round(p.range[0] * 100)}–${Math.round(p.range[1] * 100)}%)` : ""}. The Card Method rates him ${p.conf}; back at ${hpOdds(p.backAt)} or bigger.${p.referee ? ` Referee: ${p.referee}.` : ""}`;
}
function hpOdds(d) { return typeof fracOf === "function" ? fracOf(d) || d.toFixed(2) : d.toFixed(2); }
const hpAiWhy = (p) => (typeof BR !== "undefined" && BR.data && BR.data.ai && BR.data.ai.why && BR.data.ai.why[p.key]) || null;

// ---------- card ----------
function hpCard(p, i) {
  const ko = kickoff(p.f.time), ai = hpAiWhy(p);
  const right = p.type === "card" ? `<span class="hp-price">${esc(hpOdds(p.backAt))}+<small>back at</small></span>`
    : `<span class="hp-price">${Math.round((100 * p.hits) / p.n)}%<small>min ${(1 / Math.max(hpWilsonLow(p.hits, p.n), 0.01)).toFixed(2)}</small></span>`;
  const chips = p.type === "player" ? p.chips.map((c) => `<i class="${c.hit ? "h" : "m"}">${c.v}</i>`).join("")
    : p.type === "team" ? p.legs.map((l) => `<em class="hp-leg">${esc(l.label.replace(/ games$/, ""))} <b>${l.hits}/${l.n}</b></em>`).join("")
    : `<em class="hp-leg">Booked <b>${p.hits}/${p.n}</b></em><em class="hp-leg">${esc(p.conf)}</em>`;
  const face = p.type === "player" ? playerPhoto(p.player, p.team) : p.type === "card" ? `<span class="hp-ic y">🟨</span>` : `<span class="hp-ic">${p.tab === "corners" ? "⚑" : p.tab === "cards" ? "▮" : "⚽"}</span>`;
  return `<div class="hp-card" data-i="${i}">
    <span class="hp-heat">🔥 ${p.heat}</span>
    <a class="hp-top" href="${p.link}" data-action="hpOpen" data-tab="${p.tab || ""}">${crest(p.f.home)}${crest(p.f.away)}<span>${esc(p.fx)}</span><em>${ko}</em></a>
    <a class="hp-main" href="${p.link}" data-action="hpOpen" data-tab="${p.tab || ""}">${face}<div><b>${esc(p.title)}</b><span>${esc(p.type === "team" ? p.sub : p.who + " · " + p.sub)}</span></div>${right}</a>
    <div class="hp-chips">${chips}<span class="hp-n">${p.hits}/${p.n}</span></div>
    ${p.type === "team" ? priceHtml(p.price, p.hits, p.n) : ""}
    <button class="hp-why" data-action="hpWhy" data-i="${i}">${ai ? "✦ AI: why it's hot" : "Why it's hot"} ›</button>
    <div class="hp-why-t" hidden>${esc(ai || hpWhy(p))}</div>
  </div>`;
}

// ---------- Home strip ----------
async function hotStrip() {
  const box = document.getElementById("hotStrip"); if (!box) return;
  const d = await loadBrief(false);
  const b2 = document.getElementById("hotStrip"); if (!b2) return;
  if (!d || !d.fixtures.length) { b2.innerHTML = ""; return; }
  const picks = hotPicks(d);
  CMH.list = picks;
  const show = (HP.filter === "all" ? hpMix(picks) : picks.filter((p) => p.type === HP.filter)).slice(0, 10);
  const ai = d.ai && d.ai.summary;
  b2.innerHTML = `<div class="card hp-box"><div class="hp-h"><b>Find your next bet</b><a href="#/hot" class="link">See all ›</a></div>
    <div class="hp-sub">Hottest picks · ${picks.length} researched · updated ${updatedTxt(d)}</div>
    <div class="hp-filters">${[["all", "All"], ["player", "Players"], ["team", "Teams"], ["card", "Cards"]].map(([k, l]) => `<button class="${HP.filter === k ? "on" : ""}" data-action="hpFilter" data-f="${k}">${l}</button>`).join("")}</div>
    <div class="hp-row">${show.map((p) => hpCard(p, picks.indexOf(p))).join("") || `<p class="muted small">No picks in this group right now.</p>`}</div>
    ${ai ? `<div class="hp-ai"><span>✦ AI · what looks hot</span><p>${esc(ai)}</p></div>` : ""}
    <a class="hp-ask" href="#/search">Ask about today's bets ›</a></div>`;
}
const CMH = { list: [] };
// "All": interleave the best of each kind so one type can't take every slot.
function hpMix(picks) {
  const by = { player: [], team: [], card: [] };
  for (const p of picks) by[p.type].push(p);
  const out = [];
  for (let i = 0; out.length < 30 && (by.player[i] || by.team[i] || by.card[i]); i++) for (const k of ["player", "team", "card"]) if (by[k][i]) out.push(by[k][i]);
  return out;
}

// ---------- See all ----------
async function viewHot() {
  setNav("home");
  app().innerHTML = `<a class="back" href="#/">${ICON.back} Home</a>${skeleton(3, 150)}`;
  try { await loadComps(); } catch {}
  const d = await loadBrief(false);
  if (S.route !== "hot") return;
  if (!d) { app().innerHTML = `<a class="back" href="#/">${ICON.back} Home</a>` + errorBox(new Error("The research brief isn't available yet."), "reload"); return; }
  const picks = hotPicks(d); CMH.list = picks;
  const list = HP.filter === "all" ? picks : picks.filter((p) => p.type === HP.filter);
  app().innerHTML = `<a class="back" href="#/">${ICON.back} Home</a>
    <div class="card hero"><div class="kicker-s">Find your next bet</div><h1 style="font-size:26px">Hottest picks</h1><p>Ranked by heat — the hit rate's low end, so long, consistent records beat short lucky runs. Updated ${updatedTxt(d)}.</p></div>
    ${d.ai && d.ai.summary ? `<div class="card hp-ai big"><span>✦ AI · what looks hot today</span><p>${esc(d.ai.summary)}</p><small class="dim">Written by AI from the stats below — check the numbers.</small></div>` : ""}
    <div class="hp-filters wide">${[["all", "All"], ["player", "Players"], ["team", "Teams"], ["card", "Cards"]].map(([k, l]) => `<button class="${HP.filter === k ? "on" : ""}" data-action="hpFilter" data-f="${k}">${l}</button>`).join("")}</div>
    <div class="hp-grid">${list.slice(0, 60).map((p) => hpCard(p, picks.indexOf(p))).join("")}</div>
    <div class="note card small">Historical hit rates, not predictions. "min" = the smallest decimal price that is still value at the low end of the hit rate. 18+ · BeGambleAware.org</div>`;
}

// ---------- Ask AI ----------
const AI_DEFAULT_URL = "https://dayleestatcardz.iancous-lfc.workers.dev"; // the shared free helper (Cloudflare)
const aiUrl = () => (store.get("aiUrl", "") || AI_DEFAULT_URL).replace(/\/+$/, "");
function aiBox() {
  const has = !!aiUrl();
  return `<div class="card ai-box"><div class="ai-h"><span class="ai-ic">✦</span><div><b>Ask about today's bets</b><span>${has ? "AI answers from today's researched stats" : "Answers from today's researched stats · AI helper not connected"}</span></div></div>
    <div class="ai-q">${["What looks hot today?", "Safest player bet?", "Best card bet and why?", "Best corners bet?"].map((q) => `<button data-action="aiAsk" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    <div class="ai-in"><input id="aiQ" placeholder="e.g. Why is the Fullkrug shot bet hot?" maxlength="300"><button class="btn primary" data-action="aiAsk">Ask</button></div>
    <div id="aiOut">${HP.aiLog.map(aiMsg).join("")}</div></div>`;
}
const aiMsg = (m) => `<div class="ai-msg ${m.who}">${m.who === "you" ? `<b>You</b>` : `<b>${m.src === "ai" ? "✦ AI" : "DayleeStatCardz"}</b>`}<p>${esc(m.text).replace(/\n/g, "<br>")}</p></div>`;

// Built-in answers: rule-based, from the brief only.
function localAnswer(q, d) {
  const picks = hotPicks(d), ql = q.toLowerCase();
  const fmt = (p, i) => `${i + 1}. ${p.type === "team" ? p.fx + " — " + p.title : p.who + " — " + p.title} (${p.hits}/${p.n}, heat ${p.heat}). ${hpAiWhy(p) || hpWhy(p)}`;
  const named = picks.filter((p) => ql.length > 3 && [p.who, p.fx, p.sub].some((s) => s && s.toLowerCase().split(/[\s·v]+/).some((w) => w.length > 3 && ql.includes(w))));
  let list, head;
  if (named.length) { list = named.slice(0, 4); head = "Here's what the stats say:"; }
  else if (/card|book|yellow|referee/.test(ql)) { list = picks.filter((p) => p.type === "card").slice(0, 3); head = "Top Yellow Card Method picks:"; }
  else if (/corner/.test(ql)) { list = picks.filter((p) => p.type === "team" && p.cat === "corners").slice(0, 3); head = "Strongest corners bets:"; }
  else if (/goal|btts|score/.test(ql)) { list = picks.filter((p) => (p.type === "team" && p.cat === "goals") || /goal|shot/i.test(p.title)).slice(0, 3); head = "Strongest goals-related bets:"; }
  else if (/safe|banker|sure/.test(ql)) { list = picks.filter((p) => p.type !== "card").slice(0, 3); head = "Most consistent records (nothing is safe — these have the strongest history):"; }
  else if (/player|shot|tackle|foul/.test(ql)) { list = picks.filter((p) => p.type === "player").slice(0, 4); head = "Hottest player lines:"; }
  else { list = hpMix(picks).slice(0, 4); head = "Hottest picks right now:"; }
  if (!list.length) return "Nothing in today's research matches that. Try a team or player playing in the next 48 hours.";
  return `${head}\n${list.map(fmt).join("\n")}\n\nPast hit rates, not guarantees.`;
}
async function aiAsk(q) {
  q = (q || "").trim(); if (!q || HP.aiBusy) return;
  HP.aiBusy = true; HP.aiLog.push({ who: "you", text: q });
  const out = document.getElementById("aiOut");
  if (out) out.innerHTML = HP.aiLog.map(aiMsg).join("") + `<div class="ai-msg bot"><b>…</b><p>Thinking…</p></div>`;
  const d = await loadBrief(false);
  let text = null, src = "app";
  if (aiUrl()) {
    try {
      const r = await window.Engine.fetchText(`${aiUrl()}/ask?q=${encodeURIComponent(q)}`);
      const j = r.status === 200 ? JSON.parse(r.body) : null;
      if (j && j.answer) { text = j.answer; src = "ai"; }
      else if (j && j.error) text = `(AI busy: ${j.error}) ` ;
    } catch {}
  }
  if (!text || src !== "ai") text = (text || "") + (d ? localAnswer(q, d) : "Today's research isn't loaded yet.");
  HP.aiLog.push({ who: "bot", text, src });
  HP.aiLog = HP.aiLog.slice(-12);
  HP.aiBusy = false;
  const o2 = document.getElementById("aiOut"); if (o2) o2.innerHTML = HP.aiLog.map(aiMsg).join("");
}

// ---------- events ----------
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-action]"); if (!b) return;
  const a = b.dataset.action;
  if (a === "hpFilter") { HP.filter = b.dataset.f; S.route === "hot" ? viewHot() : hotStrip(); }
  else if (a === "hpWhy") { const t = b.nextElementSibling; if (t) { t.hidden = !t.hidden; b.classList.toggle("on", !t.hidden); } }
  else if (a === "hpOpen" && b.dataset.tab && b.dataset.tab !== "card") { S.tab = b.dataset.tab; store.set("tab", S.tab); }
  else if (a === "aiAsk") { const inp = document.getElementById("aiQ"); const q = b.dataset.q || (inp && inp.value); if (inp) inp.value = ""; aiAsk(q); }
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target && ev.target.id === "aiQ") { const q = ev.target.value; ev.target.value = ""; aiAsk(q); } });
