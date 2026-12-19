// Probe free keyless AI endpoints (no secrets used).
const sys = "You are a football stats assistant. Answer in one sentence.";
const q = "Which is more likely: over 0.5 cards or over 4.5 cards in a match?";
const tests = [
  ["POST /openai model openai-fast", () => fetch("https://text.pollinations.ai/openai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "openai-fast", messages: [{ role: "system", content: sys }, { role: "user", content: q }] }) })],
  ["GET model openai-fast", () => fetch(`https://text.pollinations.ai/${encodeURIComponent(q)}?model=openai-fast&system=${encodeURIComponent(sys)}`)],
];
for (const [name, f] of tests) {
  const t0 = Date.now();
  try { const r = await f(); const b = await r.text(); console.log(`${name}: ${r.status} ${Date.now() - t0}ms :: ${b.slice(0, 300).replace(/\s+/g, " ")}`); }
  catch (e) { console.log(`${name}: ERROR ${e.message}`); }
  await new Promise((ok) => setTimeout(ok, 50000));
}

// Helper check: does the live Cloudflare helper use match facts (ctx)?
try {
  const H = "https://dayleestatcardz.iancous-lfc.workers.dev";
  const st = await (await fetch(H + "/status")).text();
  console.log("helper status:", st);
  const ctx = "Lawrence Vigouroux (Swansea City) saves, this season, games of 45+ minutes. Average 2.80 per game over 20 games. 4+ saves: home/away rule 4/10 = 40%; combined 6/20 = 30%. Poisson model from his average: 30%. Realistic chance (the lower of record and model): 30%.";
  const r = await fetch(`${H}/ask?q=${encodeURIComponent("What's the percentage of Vigouroux making 4 saves?")}&ctx=${encodeURIComponent(ctx)}`);
  console.log("helper ask:", r.status, (await r.text()).slice(0, 1200));
} catch (e) { console.log("helper error:", e.message); }
