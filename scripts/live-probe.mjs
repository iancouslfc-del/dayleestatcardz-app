// Live probe: waits for the next kick-off, then records what PitchAPI's
// /v1/matches/{id}/live snapshot contains. Report → "liveprobe" branch.
import fs from "node:fs";
const KEY = process.env.PITCHAPI_KEY, B = "https://api.pitchapi.dev";
const out = []; const say = (...a) => { const s = a.join(" "); out.push(s); console.log(s); };
const get = async (p) => { const r = await fetch(B + p, { headers: { "X-API-KEY": KEY, Accept: "application/json" } }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, j, t }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WANT = /premier league|championship|laliga|la liga|serie a|bundesliga|ligue 1|eredivisie|primeira|scottish|league one|league two/i;
const leagues = (await get("/v1/leagues")).j?.data || [];
const list = (Array.isArray(leagues) ? leagues : leagues.leagues || []).filter((l) => WANT.test(l.name || ""));
say("leagues checked:", list.length);
let fx = [];
for (const l of list.slice(0, 40)) {
  const r = await get(`/v1/leagues/${l.id}/matches?status=upcoming`);
  for (const m of r.j?.data?.matches || []) fx.push({ id: m.id, t: Date.parse(m.time_utc), name: `${m.home_team?.name} v ${m.away_team?.name}`, league: l.name, status: m.status });
}
fx = fx.filter((m) => m.t > Date.now() - 100 * 60e3).sort((a, b) => a.t - b.t);
say("next fixtures:", fx.slice(0, 6).map((m) => `${new Date(m.t).toISOString().slice(11, 16)} ${m.name} (${m.league}) ${m.status}`).join(" | "));
const target = fx[0]; if (!target) { say("no fixture found"); process.exit(0); }
const wait = target.t + 14 * 60e3 - Date.now();
if (wait > 0) { say(`waiting ${Math.round(wait / 60e3)} min for ${target.name}`); await sleep(Math.min(wait, 80 * 60e3)); }
const live = fx.filter((m) => m.t <= Date.now() && m.t > Date.now() - 110 * 60e3).slice(0, 3);
for (const m of live) {
  const r = await get(`/v1/matches/${m.id}/live`);
  say(`\n=== LIVE ${m.name} · HTTP ${r.status}`);
  const d = r.j?.data ?? r.j;
  const trim = (x, depth = 0) => {
    if (Array.isArray(x)) return x.length > 3 ? [...x.slice(0, 3).map((y) => trim(y, depth + 1)), `…(${x.length} items)`] : x.map((y) => trim(y, depth + 1));
    if (x && typeof x === "object") { const o = {}; for (const [k, v] of Object.entries(x)) o[k] = trim(v, depth + 1); return o; }
    return x;
  };
  say(JSON.stringify(trim(d), null, 1).slice(0, 18000));
  const s = await get(`/v1/matches/${m.id}`); say("summary status:", s.j?.data?.status, "score", s.j?.data?.score_home, s.j?.data?.score_away);
  const st = await get(`/v1/matches/${m.id}/stats`); say("stats endpoint during live: HTTP", st.status, (st.t || "").slice(0, 600));
}
for (const l of list.slice(0, 3)) { for (const s of ["live", "started", "inplay"]) { const r = await get(`/v1/leagues/${l.id}/matches?status=${s}`); say(`league ${l.name} status=${s}: HTTP ${r.status} ${(r.j?.data?.matches || []).length} matches ${(r.t || "").slice(0, 150)}`); } }
fs.mkdirSync("out-live", { recursive: true }); fs.writeFileSync("out-live/live.txt", out.join("\n"));
