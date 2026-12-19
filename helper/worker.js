// =====================================================================
//  DayleeStatCardz helper — free Cloudflare Worker
//  1. /ask?q=...  answers questions with AI (Google Gemini free tier) using
//     ONLY today's researched stats (brief.json from GitHub). Your Gemini key
//     stays here, so everyone using the app gets AI without a key of their own.
//  2. Every 30 minutes (Cron Trigger) it starts the GitHub research run, because
//     GitHub's own timer only fires a few times a day.
//  Settings → Variables and Secrets:  GEMINI (secret), GITHUB (secret,
//  fine-grained token with "Actions: read and write" on dayleestatcardz-app).
// =====================================================================
const REPO = "iancouslfc-del/dayleestatcardz-app";
const BRIEF = `https://raw.githubusercontent.com/${REPO}/daily-brief/brief.json`;
const MODELS = ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-3.8-flash"];
const recent = new Map(); // light per-visitor rate limit (best effort)
// Accept short secret names too (phone keyboards mangle underscores).
const geminiKey = (env) => env.GEMINI_API_KEY || env.GEMINI || "";
const ghToken = (env) => env.GH_TOKEN || env.GITHUB || "";

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
const low = (k, n, z = 1.2816) => { if (!n) return 0; const p = k / n, z2 = z * z, d = 1 + z2 / n; return Math.max(0, (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d); };

function facts(b) {
  const rows = [], now = Date.now() - 2 * 3600e3;
  for (const f of b.fixtures || []) {
    if (Date.parse(f.time) < now) continue;
    const fx = `${f.home.name} v ${f.away.name} (${f.compName || f.comp}, ${new Date(f.time).toUTCString().slice(0, 22)} UTC, ref ${f.referee || "TBC"})`;
    for (const p of f.players || []) rows.push([p.real !== undefined ? p.real / 100 : low(p.hits, p.n), `${fx}: ${p.player.name} (${p.team.name}) ${p.label} — hit ${p.hits}/${p.n}${p.real !== undefined ? `, realistic ${Math.round(p.real)}%` : ""}, streak ${p.streak}, ${p.desc}, ${p.status || ""}`]);
    for (const t of f.tips || []) if (!t.small) rows.push([low(t.hits, t.n), `${fx}: ${t.label} (${t.period}, ${t.cat}) — ${t.legs.map((l) => `${l.label} ${l.hits}/${l.n}`).join(", ")}`]);
    for (const c of (f.cm && f.cm.picks) || []) rows.push([c.points / Math.max(c.coverage, 1) * 0.6, `${fx}: Yellow Card Method — ${c.name} (${c.team}) to be carded, booked ${c.booked}/${c.n}, back at decimal ${c.backAt}+, confidence ${c.conf}`]);
    if (f.cm) rows.push([0.2, `${fx}: weather ${f.cm.wx || "?"}; card triage ${f.cm.rating}`]);
  }
  return rows.sort((a, b) => b[0] - a[0]).slice(0, 120).map((r) => r[1]).join("\n");
}

async function ask(q, env, ctx) {
  const KEY = geminiKey(env);
  if (!KEY) return { error: "AI key not set on the helper" };
  const b = await (await fetch(BRIEF, { cf: { cacheTtl: 300 } })).json();
  const prompt = ctx
    ? `You are DayleeStatCardz, a football betting-stats assistant. The user is looking at ONE match. Answer using ONLY the facts below, which the app calculated from real games. If a percentage is given, lead with it and explain in plain words how it was worked out (real record home/away and combined, the player's average, the Poisson model, and the realistic chance = the lower of record and model). Point out when a line looks too safe to be worth backing and suggest a bolder line from the ladder. Never invent odds, injuries, news or numbers. Under 170 words. End with "Past hit rates, not guarantees. 18+".
MATCH FACTS:
${ctx}

QUESTION: ${q}`
    : `You are DayleeStatCardz, a football betting-stats assistant. Answer the user's question using ONLY the facts below (historical hit rates from our data, updated ${b.generatedAt}). Never invent odds, injuries, news or numbers. If the facts don't cover it, say so. Be direct and specific: name the bet, the record (e.g. 9/10), its realistic % and why it's strong. Rank by realistic %, not raw hit rate (raw rates run ~20 points high). Under 160 words. End with "Past hit rates, not guarantees. 18+".
FACTS:
${facts(b)}

QUESTION: ${q}`;
  for (const model of MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 2048 } }) });
    if (r.status === 429) return { error: "AI is busy — try again in a minute" };
    if (r.status !== 200) continue;
    const j = await r.json();
    const c = j?.candidates?.[0];
    const text = c?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
    if (text && (c.finishReason !== "MAX_TOKENS" || text.length > 300)) return { answer: text, model };
  }
  return { error: "AI unavailable right now" };
}

async function kick(env) {
  if (!ghToken(env)) return "no GitHub token";
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/daily-brief.yml/dispatches`, {
    method: "POST", headers: { Authorization: `Bearer ${ghToken(env)}`, Accept: "application/vnd.github+json", "User-Agent": "dayleestatcardz-helper" },
    body: JSON.stringify({ ref: "main" }) });
  return r.status === 204 ? "started" : "GitHub said " + r.status;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } });
    if (url.pathname === "/ask") {
      const q = (url.searchParams.get("q") || "").trim().slice(0, 300);
      if (!q) return json({ error: "No question" }, 400);
      const ip = req.headers.get("CF-Connecting-IP") || "x", last = recent.get(ip) || 0;
      if (Date.now() - last < 6000) return json({ error: "One question every few seconds, please" }, 429);
      recent.set(ip, Date.now());
      const ctx = (url.searchParams.get("ctx") || "").trim().slice(0, 3000);
      try { return json(await ask(q, env, ctx)); } catch (e) { return json({ error: "Helper error: " + e.message }, 500); }
    }
    if (url.pathname === "/status") return json({ ok: true, ai: !!geminiKey(env), refresh: !!ghToken(env) });
    return json({ ok: true, name: "DayleeStatCardz helper", ask: "/ask?q=What looks hot today?" });
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(kick(env)); },
};
