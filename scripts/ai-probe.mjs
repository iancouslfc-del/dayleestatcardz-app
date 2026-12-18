// Probe free keyless AI endpoints (no secrets used).
const sys = "You are a football stats assistant. Answer in one sentence.";
const q = "Which is more likely: over 0.5 cards or over 4.5 cards in a match?";
const tests = [
  ["GET text.pollinations.ai", () => fetch(`https://text.pollinations.ai/${encodeURIComponent(q)}?model=openai&system=${encodeURIComponent(sys)}`)],
  ["POST text.pollinations.ai/openai", () => fetch("https://text.pollinations.ai/openai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "openai", messages: [{ role: "system", content: sys }, { role: "user", content: q }] }) })],
  ["POST text.pollinations.ai/", () => fetch("https://text.pollinations.ai/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "openai", messages: [{ role: "system", content: sys }, { role: "user", content: q }] }) })],
  ["GET gen.pollinations.ai (no key)", () => fetch(`https://gen.pollinations.ai/text/${encodeURIComponent(q)}`)],
];
for (const [name, f] of tests) {
  const t0 = Date.now();
  try { const r = await f(); const b = await r.text(); console.log(`${name}: ${r.status} ${Date.now() - t0}ms :: ${b.slice(0, 300).replace(/\s+/g, " ")}`); }
  catch (e) { console.log(`${name}: ERROR ${e.message}`); }
  await new Promise((ok) => setTimeout(ok, 16000));
}
