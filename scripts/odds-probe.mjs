// OddsPapi probe #2 — what side markets exist (corners, bookings/cards, fouls, player props)?
// Uses 2 requests. Prints market names only — never the key or any account details.
import fs from "node:fs";
const K = process.env.ODDSPAPI, B = "https://api.oddspapi.io/v4";
const out = []; const say = (...a) => { const s = a.join(" "); out.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => { await sleep(1500); const r = await fetch(`${B}${p}${p.includes("?") ? "&" : "?"}apiKey=${K}`); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} say(`GET ${p.replace(/apiKey=[^&]*/, "")} → ${r.status}`); return j; };
if (!K) { say("ODDSPAPI secret missing"); }
else {
  const M = await get("/markets?sportId=10");
  const list = Array.isArray(M) ? M : M?.markets || [];
  const byId = new Map(list.map((m) => [String(m.marketId), m]));
  const fam = new Map();
  for (const m of list) { const k = `${m.statType} | ${m.marketType} | ${m.period} | prop=${m.playerProp}`; fam.set(k, (fam.get(k) || 0) + 1); }
  say(`\n=== market families (${list.length} markets) ===`);
  for (const [k, n] of [...fam].sort()) say(`${n}\t${k}`);
  say("\n=== sample names for non-score markets ===");
  const seen = new Set();
  for (const m of list) { const k = m.statType + m.marketType + m.playerProp; if (m.statType === "score" && !m.playerProp) continue; if (seen.has(k)) continue; seen.add(k); say(`${m.marketId} ${m.marketName} | ${m.statType}/${m.marketType}/${m.period} h=${m.handicap} prop=${m.playerProp} outcomes=${(m.outcomes || []).map((o) => o.outcomeName).join("/")}`); }
  // one fixture's odds: which side markets do bet365 / Pinnacle actually price?
  const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10);
  const fx = await get(`/fixtures?tournamentId=17&from=${from}&to=${to}`);
  const F = (Array.isArray(fx) ? fx : fx?.fixtures || []).filter((x) => x.hasOdds && Date.parse(x.startTime) > Date.now());
  const f = F[0];
  if (f) {
    say(`\nfixture ${f.participant1Name || f.participant1Id} v ${f.participant2Name || f.participant2Id} ${f.startTime}`);
    const od = await get(`/odds?fixtureId=${f.fixtureId}&bookmakers=bet365,pinnacle,williamhill,skybet,paddypower,betfair-ex`);
    for (const [bk, v] of Object.entries(od?.bookmakerOdds || {})) {
      const c = new Map();
      for (const [mid, mk] of Object.entries(v.markets || {})) { const d = byId.get(mid); const k = d ? `${d.statType}/${d.marketType}${d.playerProp ? "/PLAYER" : ""}` : "unknown"; c.set(k, (c.get(k) || 0) + 1); }
      say(`\nbookmaker ${bk}: ${Object.keys(v.markets || {}).length} markets → ${[...c].map(([k, n]) => `${k} ${n}`).join(", ")}`);
      let shown = 0;
      for (const [mid, mk] of Object.entries(v.markets || {})) { const d = byId.get(mid); if (!d || (d.statType === "score" && !d.playerProp)) continue; if (shown++ > 12) break; const o = Object.entries(mk.outcomes || {})[0]; const pl = o && o[1].players ? Object.values(o[1].players)[0] : null; say(`  ${d.marketName} h=${d.handicap} ${d.period}: ${o ? (d.outcomes || []).find((x) => String(x.outcomeId) === o[0])?.outcomeName : "?"} @ ${pl?.price}${pl?.playerName ? " (" + pl.playerName + ")" : ""}`); }
    }
  } else say("no upcoming PL fixture with odds");
}
fs.mkdirSync("out-probe", { recursive: true }); fs.writeFileSync("out-probe/odds.txt", out.join("\n"));
