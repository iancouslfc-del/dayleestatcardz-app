// =====================================================================
//  Real bookmaker prices (OddsPapi free plan: 250 requests a month).
//  Once a day (first research run after 07:00 UK) it prices the day's
//  strongest fixtures: 1 request per competition for the fixture list +
//  1 per fixture for the odds (bet365 + Pinnacle). DAILY_BUDGET keeps it
//  to ~7 a day (~215 a month). Prices are kept and reused by every later
//  run that day, so the app always shows them.
//  Nothing is ever printed about the account or the key.
// =====================================================================
const BASE = "https://api.oddspapi.io/v4";
const DAILY_BUDGET = Number(process.env.ODDS_DAILY || 7);
const TOURN = { PL: 17, ELC: 18, PD: 8, SA: 23, BL1: 35, FL1: 34, CL: 7, EL: 679, ECL: 34480, BSA: 325 };
const PER = { fulltime: "FT", p1: "H1", p2: "H2" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\b(fc|afc|cf|sc|ac|ssc|as|us|cd|ud|rc|rcd|sd|ca|club|calcio|de|the)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const sim = (a, b) => { const A = new Set(norm(a).split(" ").filter((w) => w.length > 2)), B = new Set(norm(b).split(" ").filter((w) => w.length > 2)); if (!A.size || !B.size) return 0; let k = 0; for (const w of A) if (B.has(w) || [...B].some((x) => x.startsWith(w) || w.startsWith(x))) k++; return k / Math.min(A.size, B.size); };

export async function addOdds(brief, store, log) {
  const KEY = process.env.ODDSPAPI;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const hourUK = Number(new Date().toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }));
  const saved = JSON.parse(store["odds:saved"] || "{}"); // briefFixtureId -> odds
  // drop prices for fixtures that kicked off more than 3 hours ago
  for (const [id, o] of Object.entries(saved)) if (Date.parse(o.ko) < Date.now() - 3 * 3600e3) delete saved[id];
  let used = 0;
  const get = async (p) => {
    if (used >= DAILY_BUDGET) throw new Error("daily odds budget used");
    used++; await sleep(1300);
    const r = await fetch(`${BASE}${p}${p.includes("?") ? "&" : "?"}apiKey=${KEY}`);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new Error(`OddsPapi HTTP ${r.status}`);
    return r.json();
  };
  if (KEY && store["odds:day2"] !== today && hourUK >= 7) {
    store["odds:day2"] = today;
    try {
      // the day's strongest fixtures in the next 30 hours that aren't priced yet
      const soon = brief.fixtures.filter((f) => TOURN[f.comp] && !saved[f.id] && Date.parse(f.time) > Date.now() && Date.parse(f.time) < Date.now() + 30 * 3600e3);
      const strength = (f) => (f.tips || []).filter((t) => !t.small).reduce((s, t) => s + t.score, 0) + 0.2 * (f.players || []).length;
      soon.sort((a, b) => strength(b) - strength(a));
      const comps = [...new Set(soon.map((f) => f.comp))];
      const pick = [];
      const lists = {};
      // fixture lists first (1 request per competition), then odds for the best fixtures we can afford
      for (const c of comps) {
        if (DAILY_BUDGET - used <= 1 + pick.length) break;
        const from = today, to = new Date(Date.now() + 2 * 86400e3).toISOString().slice(0, 10);
        const d = await get(`/fixtures?tournamentId=${TOURN[c]}&from=${from}&to=${to}`);
        lists[c] = Array.isArray(d) ? d : d?.fixtures || [];
        for (const f of soon.filter((x) => x.comp === c)) {
          const m = lists[c].find((o) => Math.abs(Date.parse(o.startTime) - Date.parse(f.time)) < 20 * 60e3 && sim(o.participant1Name, f.home.name) >= 0.5 && sim(o.participant2Name, f.away.name) >= 0.5)
            || lists[c].find((o) => Math.abs(Date.parse(o.startTime) - Date.parse(f.time)) < 20 * 60e3 && (sim(o.participant1Name, f.home.name) >= 0.5 || sim(o.participant2Name, f.away.name) >= 0.5));
          if (m && m.hasOdds !== false) pick.push({ f, m });
        }
      }
      pick.sort((a, b) => strength(b.f) - strength(a.f));
      for (const { f, m } of pick) {
        if (used >= DAILY_BUDGET) break;
        const d = await get(`/odds?fixtureId=${m.fixtureId}&bookmakers=bet365,pinnacle,paddypower`);
        if (!d || !d.bookmakerOdds) continue;
        const b = flatten(d.bookmakerOdds.bet365, store), pn = flatten(d.bookmakerOdds.pinnacle, store), pp = flatten(d.bookmakerOdds.paddypower, store);
        saved[f.id] = { ko: f.time, at: new Date().toISOString(), b365: b.t, pin: pn.t, pp: pp.t, pl: mergePlayers({ bet365: b.p, paddypower: pp.p, pinnacle: pn.p }) };
        log(`odds: ${f.home.name} v ${f.away.name} — bet365 ${Object.keys(b.t).length} team prices + ${Object.keys(b.p).length} players, Paddy Power ${Object.keys(pp.t).length} + ${Object.keys(pp.p).length} players, Pinnacle ${Object.keys(pn.t).length}`);
      }
    } catch (e) { brief.errors.push("Odds: " + e.message); log("odds: " + e.message); }
    log(`odds: ${used} OddsPapi requests used today`);
  }
  store["odds:saved"] = JSON.stringify(saved);
  for (const f of brief.fixtures) if (saved[f.id]) f.odds = saved[f.id];
}

// Market ids follow a pattern but we don't hard-code them: the market list (1 request, refreshed monthly)
// tells us what each id is.
// Team keys:   "<stat>|<type>|<FT|H1|H2>|<line>|<Over|Under|Yes|No>"   stat: score | corners | bookings | goal_attempts | saves
// Player keys: pl[playerName][stat][k] = price for "k or more"   stat: shots sot tackles fouls cards saves goals assists
const PSTAT = { players_shots: "shots", players_shots_on_goal: "sot", players_tackles: "tackles", players_fouls: "fouls", players_bookings: "cards", players_saves: "saves", players_goals: "goals", players_assists: "assists" };
function flatten(bk, store) {
  const t = {}, p = {};
  if (!bk || !bk.markets) return { t, p };
  const M = JSON.parse(store["odds:markets2"] || "{}");
  for (const [mid, mk] of Object.entries(bk.markets)) {
    const def = M[mid]; if (!def) continue;
    const per = PER[def.p] || (def.p === "result" ? "FT" : null); if (!per) continue;
    for (const [oid, o] of Object.entries(mk.outcomes || {})) {
      const on = (def.o || {})[oid]; if (!on) continue;
      for (const [plid, pr] of Object.entries(o.players || {})) {
        if (!pr || pr.active === false || !pr.price) continue;
        if (!def.pp) {
          if (plid !== "0") continue;
          const type = def.t.replace(/-(corners|bookings|shots|saves|red-cards|yellow-cards)/, "");
          const k = `${def.s}|${type}|${per}|${def.h}|${on}`;
          if (per === "FT" && def.p === "result" && t[k]) continue; // prefer the plain full-time market
          t[k] = pr.price;
        } else {
          const st = PSTAT[def.s]; if (!st || per !== "FT" || !pr.playerName) continue;
          let k = null;
          if (/^\d+\+$/.test(on)) k = parseInt(on, 10);
          else if (on === "Over") k = Math.round(Number(def.h) + 0.5);
          else if (on === "Yes" && /anytime|foulscommitted|cards/.test(def.t)) k = 1;
          if (!k) continue;
          const nm = pr.playerName.includes(",") ? pr.playerName.split(",").map((x) => x.trim()).reverse().join(" ") : pr.playerName;
          ((p[nm] ||= {})[st] ||= {})[k] = pr.price;
        }
      }
    }
  }
  return { t, p };
}
// best price per player line across bookmakers, remembering which bookie
function mergePlayers(books) {
  const out = {};
  for (const [bk, p] of Object.entries(books)) for (const [nm, stats] of Object.entries(p || {})) for (const [st, ks] of Object.entries(stats)) for (const [k, price] of Object.entries(ks)) {
    const cur = ((out[nm] ||= {})[st] ||= {})[k];
    if (!cur || price > cur[0]) out[nm][st][k] = [price, bk === "bet365" ? "b365" : bk === "paddypower" ? "pp" : "pin"];
  }
  return out;
}

export async function ensureMarkets(store, log) {
  const KEY = process.env.ODDSPAPI;
  if (!KEY) return;
  const age = Date.now() - Number(store["odds:marketsAt"] || 0);
  if (store["odds:markets2"] && age < 30 * 86400e3) return;
  try {
    await sleep(1300);
    const r = await fetch(`${BASE}/markets?sportId=10&apiKey=${KEY}`);
    if (r.status !== 200) throw new Error("HTTP " + r.status);
    const list = await r.json();
    const M = {};
    for (const m of Array.isArray(list) ? list : list.markets || []) {
      const mt = m.marketType || "";
      const keep = m.playerProp ? !!PSTAT[m.statType] && /^(players|playertotals)-/.test(mt)
        : /^(totals|teamtotals-team1|teamtotals-team2|bothteamsscore|1x2)(-|$)|^(totals|teamtotals)-(corners|bookings|shots|saves|yellow-cards|red-cards)/.test(mt) && /^(score|corners|bookings|goal_attempts|saves|yellow_cards|red_cards)$/.test(m.statType || "");
      if (!keep) continue;
      M[m.marketId] = { s: m.statType, t: mt, p: m.period, h: m.handicap, pp: !!m.playerProp, o: Object.fromEntries((m.outcomes || []).map((o) => [o.outcomeId, o.outcomeName])) };
    }
    store["odds:markets2"] = JSON.stringify(M); store["odds:marketsAt"] = String(Date.now()); delete store["odds:markets"];
    const stats = {}; for (const v of Object.values(M)) stats[v.s] = (stats[v.s] || 0) + 1;
    log(`odds: market list loaded — ${Object.keys(M).length} markets (${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  } catch (e) { log("odds: market list " + e.message); }
}
