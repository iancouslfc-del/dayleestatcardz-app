// UI check: opens the real app in a headless phone-sized browser on GitHub's machines, with the real
// data server, and saves screenshots to out-ui/ (published to the "diagnostics" branch).
// Env: PITCHAPI_KEY, UI_ROUTES (comma list of extra hash routes, optional)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out-ui");
fs.mkdirSync(OUT, { recursive: true });
const log = [];
const say = (...a) => { const s = a.join(" "); log.push(s); console.log(s); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
// Same native bridge the Android app provides: requests go out from Node, not the page (no CORS).
await ctx.exposeBinding("__nh", async (_src, url, headers) => {
  try { const r = await fetch(url, { headers: JSON.parse(headers || "{}") }); return JSON.stringify({ status: r.status, body: await r.text(), retryAfter: r.headers.get("retry-after") }); }
  catch (e) { return JSON.stringify({ status: 0, error: String(e) }); }
});
await ctx.addInitScript((key) => {
  window.NativeHttp = { request: (id, url, h) => { window.__nh(url, h).then((p) => window.__nativeHttpDone(id, p)); } };
  if (!sessionStorage.getItem("init")) { localStorage.clear(); sessionStorage.setItem("init", "1"); }
  localStorage.setItem("dsc:keys", JSON.stringify({ pitch: key, fd: "" }));
}, process.env.PITCHAPI_KEY);
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/ERR_|favicon|Failed to load resource/.test(m.text())) errs.push("console: " + m.text().slice(0, 300)); });
const base = "file://" + path.join(ROOT, "www", "index.html");
const settle = async (ms) => { await page.waitForTimeout(ms); try { await page.waitForFunction(() => !document.querySelector(".skeleton, .skel"), null, { timeout: 60000 }); } catch {} await page.waitForTimeout(800); };
async function shot(name, hash, wait = 4000) {
  await page.goto(base + hash);
  await settle(wait);
  await page.screenshot({ path: path.join(OUT, name + ".png"), fullPage: true });
  say(`shot ${name} ${hash}`);
}
await shot("01-home", "#/", 6000);
await shot("02-slate", "#/slate", 8000);
const methodHref = await page.evaluate(() => document.querySelector(".cm-slate")?.getAttribute("href"));
const brief = await page.evaluate(() => (typeof BR !== "undefined" && BR.data ? BR.data.fixtures.length : null));
say("brief fixtures:", brief, "first method link:", methodHref);
if (methodHref) {
  await shot("03-method", methodHref, 15000);
  const cand = await page.evaluate(() => document.querySelector(".cm-cand, .cm-pl")?.getAttribute("href"));
  if (cand) await shot("04-player", cand, 6000);
  const match = methodHref.replace("#/method/", "#/match/");
  await page.evaluate(() => { localStorage.setItem("dsc:tab", JSON.stringify("cards")); });
  await shot("05-match-cards", match, 10000);
  const summary = await page.evaluate(() => ({ ref: document.querySelector("#refWatch")?.innerText.slice(0, 400), answer: document.querySelector(".cm-answer")?.innerText }));
  say("referee watch:", JSON.stringify(summary.ref));
  // ACCA + prices
  await shot("15-hot-acca", "#/hot", 12000);
  say("acca:", JSON.stringify(await page.evaluate(() => document.querySelector(".acca")?.innerText.slice(0, 1400))));
  say("priced picks:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".hp-card")].filter((c) => c.querySelector(".px-row")).slice(0, 6).map((c) => c.innerText.replace(/\n+/g, " | ").slice(0, 260)))));
  await page.evaluate(() => document.querySelector("[data-action=accaAi]")?.click()); await page.waitForTimeout(20000);
  say("acca ai:", JSON.stringify(await page.evaluate(() => document.querySelector("#accaAi")?.innerText.slice(0, 900))));
  // LIVE screen
  await shot("13-live", "#/live", 30000);
  const lv = await page.evaluate(() => ({ cards: document.querySelectorAll(".lv-card").length, text: document.querySelector("#app")?.innerText.slice(0, 1500), snaps: [...LV.snaps.values()].map((e) => e.err || (e.s && `${e.s.display} ${e.s.score} corners ${JSON.stringify(e.s.ft && e.s.ft.corners)} cards ${JSON.stringify(e.s.ft && e.s.ft.cards)} players ${e.s.players.length}`)) }));
  say("live:", JSON.stringify(lv));
  const liveHref = await page.evaluate(() => document.querySelector(".lv-card a.lv-top")?.getAttribute("href"));
  if (liveHref) { await shot("14-live-match", liveHref, 40000); say("live panel:", JSON.stringify(await page.evaluate(() => document.querySelector("#mLive")?.innerText.slice(0, 1200)))); }
  // Players tab with ladders
  await page.evaluate(() => document.querySelector("[data-action=tab][data-tab=players]")?.click());
  await page.waitForTimeout(35000);
  await page.screenshot({ path: path.join(OUT, "10b-match-players.png"), fullPage: true });
  const lad = await page.evaluate(() => ({ cards: document.querySelectorAll(".pcard").length, ladders: document.querySelectorAll(".pc-lad").length, first: document.querySelector(".pc-lad")?.innerText.slice(0, 300) }));
  say("ladders:", JSON.stringify(lad));
  // tap a ladder line
  await page.evaluate(() => { const b = document.querySelectorAll(".pc-lad .lr")[1]; b && b.click(); });
  await page.waitForTimeout(800);
  say("after tap:", JSON.stringify(await page.evaluate(() => document.querySelector(".pcard .pc-prop")?.innerText)));
  // Ask AI on the match: goalkeeper saves question
  const gk = await page.evaluate(() => { try { const p = maPlayers(S.analysis).find((x) => x.apps.some((a) => a.s.saves !== null && a.s.saves !== undefined)); return p ? p.name.split(" ").pop() : null; } catch (e) { return "ERR " + e.message; } });
  say("goalkeeper:", gk);
  await page.evaluate((g) => maAsk(`What's the percentage of ${g} making 4 saves?`), gk || "keeper");
  await page.waitForTimeout(25000);
  const ans = await page.evaluate(() => document.querySelector("#maOut")?.innerText.slice(0, 1500));
  say("match ask:", JSON.stringify(ans));
  await page.evaluate(() => document.querySelector("#mAsk")?.scrollIntoView());
  await page.screenshot({ path: path.join(OUT, "11-match-ask.png"), fullPage: true });
  await page.evaluate(() => maAsk("over 9.5 corners")); await page.waitForTimeout(12000);
  say("corners ask:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("#maOut .ai-msg")].pop()?.innerText.slice(0, 600))));
  // Combined toggle on a team tab
  await page.evaluate(() => document.querySelector("[data-action=tab][data-tab=corners]")?.click());
  await page.waitForTimeout(1000);
  await page.evaluate(() => document.querySelector("[data-action=venue][data-v=all]")?.click());
  await page.waitForTimeout(15000);
  await page.screenshot({ path: path.join(OUT, "12-match-combined.png"), fullPage: true });
  say("combined rule:", JSON.stringify(await page.evaluate(() => document.querySelector(".card.rule")?.innerText)));
}
await shot("08-hot", "#/hot", 6000);
await page.goto(base + "#/search"); await settle(5000);
await page.evaluate(() => typeof aiAsk === "function" && aiAsk("What looks hot today?")); await page.waitForTimeout(4000);
await page.screenshot({ path: path.join(OUT, "09-ask.png"), fullPage: true }); say("shot 09-ask");
await shot("06-brief", "#/brief", 6000);
await shot("07-cardlog", "#/cardlog", 6000);
for (const r of (process.env.UI_ROUTES || "").split(",").filter(Boolean)) await shot("x-" + r.replace(/[^a-z0-9]+/gi, "-"), r, 12000);
say("errors:", errs.length ? "\n" + errs.join("\n") : "none");
fs.writeFileSync(path.join(OUT, "log.txt"), log.join("\n") + "\n");
await browser.close();
