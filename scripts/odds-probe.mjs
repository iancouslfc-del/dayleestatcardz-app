// OddsPapi probe — uses ~5 of the 250 free monthly requests. Records
// tournament IDs, market IDs and the odds shape. Report → "probe" branch.
import fs from "node:fs";
const K = process.env.ODDSPAPI, B = "https://api.oddspapi.io/v4";
const out = []; const say = (...a) => { const s = a.join(" "); out.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => { await sleep(1500); const r = await fetch(`${B}${p}${p.includes("?") ? "&" : "?"}apiKey=${K}`); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} say(`GET ${p} → ${r.status} (${t.length} bytes) remaining=${r.headers.get("x-requests-remaining") || r.headers.get("x-ratelimit-remaining") || "?"}`); return { s: r.status, j, t }; };
if (!K) { say("ODDSPAPI secret missing"); process.exit(0); }
const tz = await get("/tournaments?sportId=10");
const T = Array.isArray(tz.j) ? tz.j : tz.j?.tournaments || [];
const want = /^(premier league|championship|laliga|la liga|serie a|bundesliga|ligue 1|uefa champions league|uefa europa league|uefa conference league|brasileiro serie a|brasileirao)/i;
for (const t of T.filter((t) => want.test(t.tournamentName || "") && /england|spain|italy|germany|france|international|europe|brazil/i.test(t.categoryName || ""))) say(`T ${t.tournamentId} ${t.categoryName} / ${t.tournamentName} future ${t.futureFixtures} upcoming ${t.upcomingFixtures}`);
const mk = await get("/markets?sportId=10");
const M = Array.isArray(mk.j) ? mk.j : mk.j?.markets || [];
say("markets total:", M.length, "sample keys:", JSON.stringify(M[0] || {}).slice(0, 400));
for (const m of M.filter((m) => /total|over|corner|card|booking|both teams/i.test(JSON.stringify(m))).slice(0, 120)) say("M", JSON.stringify(m).slice(0, 300));
const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 2 * 86400e3).toISOString().slice(0, 10);
const fx = await get(`/fixtures?tournamentId=17&from=${from}&to=${to}`);
const F = Array.isArray(fx.j) ? fx.j : fx.j?.fixtures || [];
say("PL fixtures:", F.length, JSON.stringify(F[0] || {}).slice(0, 500));
const f = F.find((x) => x.hasOdds) || F[0];
if (f) {
  const od = await get(`/odds?fixtureId=${f.fixtureId}&bookmakers=bet365,pinnacle`);
  const bo = od.j?.bookmakerOdds || {};
  for (const [bk, v] of Object.entries(bo)) {
    const ms = v.markets || {};
    say(`bookmaker ${bk}: ${Object.keys(ms).length} markets: ${Object.keys(ms).slice(0, 80).join(",")}`);
    const first = Object.entries(ms).slice(0, 2);
    for (const [id, m] of first) say(`  market ${id}: ${JSON.stringify(m).slice(0, 700)}`);
  }
  say("top-level keys:", Object.keys(od.j || {}).join(","));
}
const acct = await get("/account");
say("account:", acct.t.slice(0, 400));
fs.mkdirSync("out-probe", { recursive: true }); fs.writeFileSync("out-probe/odds.txt", out.join("\n"));
