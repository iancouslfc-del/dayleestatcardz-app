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
